"""启动补偿的离线契约、真实 PostgreSQL 互斥和统计边界。"""

import asyncio
import uuid
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from auth import CurrentUser
from config import settings
from models.analysis import AnalysisJob
from models.call_lease import CallLease
from models.goal_evaluation import GoalRun
from models.scenario_goals import GoalCatalogVersion
from models.session import Session, SessionStatus, Transcript, TranscriptRole
from models.user import SubscriptionTier, User, UserSettings
from routers import conversation, sessions
from schemas.conversation import ChatRequest
from schemas.scenario_goals import GoalDefinition
from tests.pg_owner_client import OwnerClient, isolated_pg_url
from tests.schema_head import HEAD_REVISION
from time_utils import utc_now

pytestmark = pytest.mark.asyncio


def _owner(uid):
    return CurrentUser(
        id=uid, email=f"{uid}@example.invalid", issuer="urn:startup", subject=str(uid)
    )


@pytest.mark.parametrize("cloud", [False, True])
async def test_unit_existing_dispatch_is_not_repeated(cloud, monkeypatch):
    monkeypatch.setattr(
        settings, "CALL_LEASE_MODE", "livekit_cloud" if cloud else "disabled"
    )
    user = _owner(uuid.uuid4())
    session = Session(id=uuid.uuid4(), user_id=user.id, status=SessionStatus.active)
    db = AsyncMock()
    db.execute.return_value = MagicMock()
    db.execute.return_value.scalar_one_or_none.return_value = session
    with (
        patch.object(
            sessions,
            "verify_call_lease_for_token_or_dispatch",
            return_value=(None, session),
        ),
        patch.object(sessions, "LiveKitAPI") as api,
    ):
        dispatch = api.return_value.__aenter__.return_value.agent_dispatch
        dispatch.list_dispatch.return_value = [object()]
        assert await sessions.dispatch_agent(session.id, current_user=user, db=db) == {
            "dispatched": True
        }
        dispatch.list_dispatch.assert_awaited_once_with(str(session.id))
        dispatch.create_dispatch.assert_not_awaited()


@pytest.mark.parametrize("operation", ["token", "cancel"])
async def test_unit_pending_commit_failure_cannot_return_success(
    operation, monkeypatch
):
    monkeypatch.setattr(settings, "CALL_LEASE_MODE", "disabled")
    user, key = _owner(uuid.uuid4()), uuid.uuid4()
    session = Session(
        id=uuid.uuid4(),
        user_id=user.id,
        status=SessionStatus.active,
        request_idempotency_key=key,
        startup_pending=True,
        transcripts=[],
    )
    db = AsyncMock()
    db.execute.return_value = MagicMock()
    db.execute.return_value.scalar_one_or_none.return_value = session
    db.scalar.return_value = None
    db.commit.side_effect = RuntimeError("commit failed")
    with (
        patch.object(sessions, "verify_session_admission"),
        patch.object(sessions, "AccessToken"),
        pytest.raises(RuntimeError, match="commit failed"),
    ):
        if operation == "token":
            await sessions.get_session_token(session.id, current_user=user, db=db)
        else:
            await sessions.cancel_session_start(session.id, str(key), user, db)
    assert session.startup_pending is False
    stmt = db.execute.await_args.args[0]
    assert "FOR UPDATE" in str(stmt)
    assert stmt.get_execution_options()["populate_existing"] is True


@pytest.fixture
async def startup(monkeypatch):
    url = isolated_pg_url()
    engine = create_async_engine(url)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    user = _owner(uuid.uuid4())
    material_id = f"mat_startup_{user.id.hex}"
    goal = GoalDefinition.create(
        material_id=material_id,
        slug="greet",
        goal_version=1,
        description_en="Greet the guest.",
        description_zh="问候来宾。",
        criteria=("Greet the guest.",),
        evidence_types=("transcript",),
    )
    material = SimpleNamespace(id=material_id, material_version=1, goals=(goal,))
    monkeypatch.setattr(
        "services.session_goal_binding.get_material_catalog", lambda: (material,)
    )
    monkeypatch.setattr(settings, "CALL_LEASE_MODE", "disabled")
    verified = False
    try:
        async with factory.begin() as db:
            identity = (
                await db.execute(
                    text(
                        "SELECT current_database(), current_user, current_setting('server_version_num'), "
                        "(SELECT version_num FROM alembic_version)"
                    )
                )
            ).one()
            assert identity == (
                url.database,
                url.username,
                "150019",
                HEAD_REVISION,
            )
            db.add(
                User(
                    id=user.id, email=user.email, subscription_tier=SubscriptionTier.pro
                )
            )
            await db.flush()
            db.add(UserSettings(user_id=user.id, is_custom_mode=False))
        verified = True
        with patch.object(sessions, "AccessToken") as token:
            token.return_value.to_jwt.return_value = "offline"
            async with OwnerClient(factory, user.id) as client:
                yield SimpleNamespace(
                    factory=factory,
                    user=user,
                    client=client,
                    token=token,
                    headers={"Idempotency-Key": str(uuid.uuid4())},
                    body={
                        "mode": "scenario",
                        "goal_binding": {
                            "material_id": material_id,
                            "material_version": 1,
                        },
                    },
                )
    finally:
        if verified:
            async with factory.begin() as db:
                ids = select(Session.id).where(Session.user_id == user.id)
                await db.execute(delete(CallLease).where(CallLease.user_id == user.id))
                for model in (AnalysisJob, Transcript):
                    await db.execute(delete(model).where(model.session_id.in_(ids)))
                # 删除自己的 Session 级联清理快照和目标任务。
                await db.execute(delete(Session).where(Session.user_id == user.id))
                await db.execute(
                    delete(GoalCatalogVersion).where(
                        GoalCatalogVersion.material_id == material_id
                    )
                )
                await db.execute(
                    delete(UserSettings).where(UserSettings.user_id == user.id)
                )
                await db.execute(delete(User).where(User.id == user.id))
        await engine.dispose()


async def _create(ctx):
    result = await ctx.client.post("/api/sessions", json=ctx.body, headers=ctx.headers)
    assert result.status_code == 200
    assert "startup_pending" not in result.json()
    return result.json()


async def _check_outcome(ctx, created, status, *, turns=0):
    sid = uuid.UUID(created["id"])
    expected = int(status == "completed")
    async with ctx.factory() as db:
        session = await db.get(Session, sid)
        assert session.status.value == status
        assert session.startup_pending is False
        assert len(session.transcripts) == turns
        for model in (AnalysisJob, GoalRun):
            jobs = await db.scalars(select(model).where(model.session_id == sid))
            assert len(jobs.all()) == expected
    active = await ctx.client.get("/api/sessions/active")
    assert [item["id"] for item in active.json()["items"]] == (
        [str(sid)] if status == "active" else []
    )
    start = datetime.fromisoformat(created["started_at"]).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    daily = await ctx.client.get(
        "/api/sessions/daily-progress",
        params={
            "start": start.isoformat(),
            "end": (start + timedelta(days=1)).isoformat(),
        },
    )
    assert daily.json() == {"completed_sessions": expected, "total_turns": turns}
    weekly = await ctx.client.get(
        "/api/sessions/weekly-progress",
        params={"end_date": start.date().isoformat(), "timezone": "UTC"},
    )
    assert [day["completed_sessions"] for day in weekly.json()["days"]] == [0] * 6 + [
        expected
    ]


async def test_pg_cancel_rejects_foreign_and_invalid_requests_then_replays(startup):
    ctx = startup
    created = await _create(ctx)
    path = f"/api/sessions/{created['id']}"
    cancel = path + "/cancel-start"
    async with OwnerClient(ctx.factory, uuid.uuid4()) as other:
        assert (await other.post(cancel, headers=ctx.headers)).status_code == 404
    wrong = {"Idempotency-Key": str(uuid.uuid4())}
    for headers, code in (({}, 400), ({"Idempotency-Key": "bad"}, 400), (wrong, 409)):
        assert (await ctx.client.post(cancel, headers=headers)).status_code == code
    assert await _create(ctx) == created
    with patch.object(sessions, "AccessToken", side_effect=RuntimeError("sign failed")):
        with pytest.raises(RuntimeError, match="sign failed"):
            await ctx.client.get(path + "/token")
    first, retry = await asyncio.gather(
        *(ctx.client.post(cancel, headers=ctx.headers) for _ in range(2))
    )
    assert first.status_code == retry.status_code == 200
    assert first.json() == retry.json()
    assert first.json()["status"] == "cancelled" and first.json()["ended_at"]
    assert (await ctx.client.post(cancel, headers=wrong)).status_code == 409
    assert (await ctx.client.get(path + "/token")).status_code == 400
    assert (await ctx.client.post(path + "/end")).status_code == 400
    ctx.token.assert_not_called()
    assert await _create(ctx) == first.json()
    await _check_outcome(ctx, created, "cancelled")


async def test_pg_silent_session_ends_once_and_replays_without_catalog(
    startup, monkeypatch
):
    ctx = startup
    created = await _create(ctx)
    path = f"/api/sessions/{created['id']}"
    assert (await ctx.client.get(path + "/token")).status_code == 200
    assert (
        await ctx.client.post(path + "/cancel-start", headers=ctx.headers)
    ).status_code == 409
    assert (await ctx.client.get(path + "/token")).status_code == 200
    ended = await ctx.client.post(path + "/end")
    assert ended.status_code == 200
    assert (await ctx.client.post(path + "/end")).json() == ended.json()
    assert (
        await ctx.client.post(path + "/cancel-start", headers=ctx.headers)
    ).status_code == 409
    monkeypatch.setattr(
        "services.session_goal_binding.get_material_catalog", lambda: ()
    )
    assert await _create(ctx) == ended.json()
    assert (await ctx.client.get(path + "/token")).status_code == 400
    await _check_outcome(ctx, created, "completed")


@pytest.mark.parametrize("case", ["legacy", "no_key", "cloud", "transcript", "held"])
async def test_pg_unsafe_start_remains_active(startup, case, monkeypatch):
    ctx = startup
    if case == "legacy":
        # 模拟旧写入端，SQL 故意省略新增列，验证数据库默认值。
        sid = uuid.uuid4()
        async with ctx.factory.begin() as db:
            await db.execute(
                text(
                    "INSERT INTO sessions (id,user_id,mode,status,started_at,request_idempotency_key) "
                    "VALUES (:sid,:uid,'free_talk','active',now(),:key)"
                ),
                {
                    "sid": sid,
                    "uid": ctx.user.id,
                    "key": uuid.UUID(ctx.headers["Idempotency-Key"]),
                },
            )
    elif case == "no_key":
        res = await ctx.client.post("/api/sessions", json=ctx.body)
        sid = uuid.UUID(res.json()["id"])
    else:
        if case == "cloud":
            monkeypatch.setattr(settings, "CALL_LEASE_MODE", "livekit_cloud")
        sid = uuid.UUID((await _create(ctx))["id"])
        monkeypatch.setattr(settings, "CALL_LEASE_MODE", "disabled")
    async with ctx.factory.begin() as db:
        row = await db.get(Session, sid)
        assert row.startup_pending == (case in {"held", "transcript"})
        if case == "transcript":
            db.add(
                Transcript(
                    session_id=sid,
                    role=TranscriptRole.assistant,
                    content="hello",
                    timestamp_ms=1,
                )
            )
        if case == "held":
            db.add(
                CallLease(
                    user_id=ctx.user.id,
                    session_id=sid,
                    state="held",
                    generation=1,
                    device_id=uuid.uuid4(),
                    expires_at=utc_now() - timedelta(seconds=2),
                )
            )
    response = await ctx.client.post(
        f"/api/sessions/{sid}/cancel-start", headers=ctx.headers
    )
    assert response.status_code == 409
    async with ctx.factory() as db:
        row = await db.get(Session, sid)
        assert row.status == SessionStatus.active and row.ended_at is None
        assert row.analysis_job is None


@pytest.mark.parametrize("issue", [False, True])
async def test_pg_cloud_claim_survives_release_and_mode_switch(
    startup, issue, monkeypatch
):
    ctx = startup
    created = await _create(ctx)
    sid = uuid.UUID(created["id"])
    path = f"/api/sessions/{sid}"
    device = str(uuid.uuid4())
    monkeypatch.setattr(settings, "CALL_LEASE_MODE", "livekit_cloud")
    assert (
        await ctx.client.post(path + "/cancel-start", headers=ctx.headers)
    ).status_code == 409
    claim = await ctx.client.post(path + "/call/claim", json={"device_id": device})
    assert claim.status_code == 200
    generation = claim.json()["generation"]
    if issue:
        # 模拟旧版已占用但未清标记，Cloud 签发自身也必须清除。
        async with ctx.factory.begin() as db:
            (await db.get(Session, sid)).startup_pending = True
        response = await ctx.client.get(
            path + "/token",
            headers={"X-Call-Device-Id": device, "X-Call-Generation": str(generation)},
        )
        assert response.status_code == 200
    async with ctx.factory() as db:
        assert not (await db.get(Session, sid)).startup_pending
    with patch("services.call_leases.revoke_cloud_participant") as revoke:
        released = await ctx.client.post(
            path + "/call/release", json={"device_id": device, "generation": generation}
        )
        assert released.status_code == 200
        revoke.assert_awaited_once()
    monkeypatch.setattr(settings, "CALL_LEASE_MODE", "disabled")
    assert (
        await ctx.client.post(path + "/cancel-start", headers=ctx.headers)
    ).status_code == 409
    await _check_outcome(ctx, created, "active")


async def _wait_for_session_lock(holder, pid, contender):
    while not await holder.scalar(
        text("SELECT pg_backend_pid() = ANY(pg_blocking_pids(:pid))"), {"pid": pid}
    ):
        assert not contender.done(), "the competing request bypassed the session lock"
        await asyncio.sleep(0.01)


@pytest.mark.parametrize(
    "winner,waiter,code,status",
    [
        ("token", "cancel", 409, "active"),
        ("cancel", "token", 400, "cancelled"),
        ("end", "cancel", 409, "completed"),
        ("cancel", "end", 400, "cancelled"),
        ("end", "token", 400, "completed"),
        ("cancel", "claim", 400, "cancelled"),
        ("claim", "cancel", 409, "active"),
    ],
)
async def test_pg_startup_race_refreshes_preloaded_row(
    startup, winner, waiter, code, status
):
    """让第二个事务确实排队在第一个事务的会话行锁上，不靠 sleep 猜顺序。"""
    ctx = startup
    created = await _create(ctx)
    sid = uuid.UUID(created["id"])

    async def run(action, db):
        if action == "token":
            return await sessions.get_session_token(sid, current_user=ctx.user, db=db)
        if action == "end":
            return await sessions.end_session(sid, current_user=ctx.user, db=db)
        if action == "claim":
            return await sessions.claim_call_lease(
                db, ctx.user.id, sid, uuid.uuid4(), False
            )
        return await sessions.cancel_session_start(
            sid, ctx.headers["Idempotency-Key"], ctx.user, db
        )

    async with asyncio.timeout(10), ctx.factory() as first, ctx.factory() as second:
        await first.scalar(
            select(Session.id).where(Session.id == sid).with_for_update()
        )
        cached = await second.get(Session, sid)
        assert cached.startup_pending and cached.status == SessionStatus.active
        pid = await second.scalar(text("SELECT pg_backend_pid()"))
        task = asyncio.create_task(run(waiter, second))
        try:
            await _wait_for_session_lock(first, pid, task)
            ctx.token.assert_not_called()
            await run(winner, first)
            await first.commit()
            with pytest.raises(HTTPException) as rejected:
                await task
            assert rejected.value.status_code == code
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
    assert ctx.token.return_value.to_jwt.call_count == int(winner == "token")
    await _check_outcome(ctx, created, status)


@pytest.mark.parametrize(
    "action,code", [("cancel-start", 400), ("end", 400), ("delete", 404)]
)
async def test_pg_chat_discards_late_reply_without_holding_transaction(
    startup, action, code
):
    """模型仍在等待回复时，另一个请求可以先提交，旧对象不能覆盖新状态。"""
    ctx = startup
    created = await _create(ctx)
    sid = uuid.UUID(created["id"])
    path = f"/api/sessions/{sid}"
    async with ctx.factory() as db:
        cached = await db.get(Session, sid)
        assert cached.status == SessionStatus.active

        async def slow_reply(messages):
            assert not db.in_transaction()
            assert messages[-1] == {"role": "user", "content": "hello"}
            async with asyncio.timeout(5):
                if action == "delete":
                    async with ctx.factory.begin() as other:
                        await other.execute(delete(Session).where(Session.id == sid))
                else:
                    response = await ctx.client.post(
                        f"{path}/{action}", headers=ctx.headers
                    )
                    assert response.status_code == 200
            return "late reply"

        with (
            patch.object(conversation, "chat_completion", slow_reply),
            pytest.raises(HTTPException) as late,
        ):
            await conversation.send_message(
                ChatRequest(session_id=sid, message="hello"), ctx.user, db
            )
        assert late.value.status_code == code
        assert not db.new
    if action != "delete":
        await _check_outcome(
            ctx, created, "cancelled" if action == "cancel-start" else "completed"
        )
    async with ctx.factory() as check:
        assert (
            await check.scalar(
                select(Transcript.id).where(Transcript.session_id == sid)
            )
            is None
        )
    with patch.object(conversation, "chat_completion") as llm:
        retry = await ctx.client.post(
            "/api/conversation/chat", json={"session_id": str(sid), "message": "retry"}
        )
        assert retry.status_code == code
        llm.assert_not_awaited()


@pytest.mark.parametrize("action", ["chat", "token"])
async def test_pg_lost_success_response_blocks_concurrent_cancel(startup, action):
    """真实提交前让取消排队，提交后模拟丢包，取消必须读到永久失效的启动资格。"""
    ctx = startup
    created = await _create(ctx)
    sid = uuid.UUID(created["id"])
    async with asyncio.timeout(10), ctx.factory() as writer, ctx.factory() as other:
        cached = await other.get(Session, sid)
        assert cached.startup_pending
        pid = await other.scalar(text("SELECT pg_backend_pid()"))
        commit = writer.commit
        cancel = None

        async def commit_then_disconnect():
            nonlocal cancel
            # 文字第一段只读事务在调用模型前正常结束。
            if action == "chat" and not reply.await_count:
                await commit()
                return
            cancel = asyncio.create_task(
                sessions.cancel_session_start(
                    sid, ctx.headers["Idempotency-Key"], ctx.user, other
                )
            )
            await _wait_for_session_lock(writer, pid, cancel)
            await commit()
            raise ConnectionError("response lost")

        try:
            with (
                patch.object(
                    conversation, "chat_completion", return_value="welcome"
                ) as reply,
                patch.object(writer, "commit", commit_then_disconnect),
                pytest.raises(ConnectionError, match="response lost"),
            ):
                if action == "chat":
                    await conversation.send_message(
                        ChatRequest(session_id=sid, message="hello"), ctx.user, writer
                    )
                else:
                    await sessions.get_session_token(
                        sid, current_user=ctx.user, db=writer
                    )
            assert cancel is not None
            with pytest.raises(HTTPException) as rejected:
                await cancel
            assert rejected.value.status_code == 409
        finally:
            if cancel is not None:
                cancel.cancel()
                await asyncio.gather(cancel, return_exceptions=True)
    path = f"/api/sessions/{sid}"
    assert (
        await ctx.client.post(path + "/cancel-start", headers=ctx.headers)
    ).status_code == 409
    replay = await _create(ctx)
    assert replay["id"] == str(sid) and replay["status"] == "active"
    async with ctx.factory() as check:
        stored = await check.get(Session, sid)
        assert stored.startup_pending is False
        turns = sorted(stored.transcripts, key=lambda t: t.id)
        assert [(t.role.value, t.content) for t in turns] == (
            [("user", "hello"), ("assistant", "welcome")] if action == "chat" else []
        )
    assert (await ctx.client.post(path + "/end")).status_code == 200
    await _check_outcome(ctx, created, "completed", turns=2 if action == "chat" else 0)
