"""Protect built-in skill mappings from claim to ledger commit."""

import uuid
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import pytest
from alembic.script import ScriptDirectory
from sqlalchemy import delete, func, select, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from models.analysis import AnalysisJob, AnalysisJobStatus
from models.base import Base
from models.exercise import GrammarError, PronunciationAssessment
from models.knowledge import SEED_SKILLS, KnowledgeState, Skill
from models.learning_event import LearningEvent
from models.session import Session, SessionContext, Transcript
from models.user import User
from seed_reference_data import missing_skill_ids, seed_skills
from services import analysis_jobs, learning_events
from services.learning_event_replay import (
    FROZEN_BKT_PARAMS,
    FROZEN_BKT_VERSION,
    validate_learning_event_replay,
)
from tests.test_learning_event_write import (
    TH_ALIGNMENT,
    LedgerHarness,
    _coverage_for,
    get_events,
    get_knowledge_states,
    install_analysis,
    require_b1_database_url,
)


@pytest.mark.asyncio
@pytest.mark.parametrize("skill", [item["id"] for item in SEED_SKILLS])
async def test_missing_builtin_fails_closed_without_exposing_external_tags(skill):
    db = MagicMock(spec=AsyncSession)
    result = MagicMock()
    result.all.return_value = [("registered_extra",)]
    db.execute.return_value = result
    with pytest.raises(analysis_jobs.AnalysisExecutionError) as failure:
        await learning_events._read_skill_ids(
            db, {skill, "registered_extra", "unknown_extra"}
        )
    assert failure.value.retryable
    assert failure.value.code == "analysis_failed"
    assert "built-in skill" in str(failure.value)
    assert "extra" not in str(failure.value)
    db.execute.assert_awaited_once()


@pytest.mark.asyncio
async def test_one_ordered_key_share_query_preserves_extension_semantics():
    db = MagicMock(spec=AsyncSession)
    result = MagicMock()
    result.all.return_value = [("article_usage",), ("registered_extra",)]
    db.execute.return_value = result
    assert await learning_events._read_skill_ids(db, set()) == set()
    db.execute.assert_not_awaited()
    candidates = {"registered_extra", "article_usage", "unknown_extra"}
    assert await learning_events._read_skill_ids(db, candidates) == candidates - {
        "unknown_extra"
    }
    db.execute.assert_awaited_once()
    sql = str(db.execute.await_args.args[0].compile(dialect=postgresql.dialect()))
    assert "ORDER BY skills.id FOR KEY SHARE" in sql
    assert "SKIP LOCKED" not in sql


@pytest.mark.asyncio
@pytest.mark.parametrize("removed", ["article_usage", "th_sounds", None])
async def test_writer_checks_persisted_candidates_before_completed_marker(
    monkeypatch, removed
):
    db = MagicMock(spec=AsyncSession)
    session = Session(
        id=uuid.uuid4(), user_id=uuid.uuid4(), ended_at=analysis_jobs.utc_now()
    )
    job = AnalysisJob(
        id=uuid.uuid4(), session_id=session.id, status=AnalysisJobStatus.running
    )
    db.scalar.return_value = session.user_id
    facts = dict(
        session_id=session.id,
        source="provider",
        model_version="v1",
        is_synthetic=False,
        confidence=0.9,
    )
    assessment = PronunciationAssessment(
        id=uuid.uuid4(), provider="elsa", phoneme_alignment=TH_ALIGNMENT, **facts
    )
    errors = [
        GrammarError(
            id=uuid.uuid4(),
            provider="llm",
            skill_tag=tag,
            error_type="missing_article",
            **facts,
        )
        for tag in ("article_usage", "registered_extra", "unknown_extra")
    ]
    present = {"article_usage", "th_sounds", "registered_extra"} - {removed}

    def result(value):
        rows = MagicMock()
        rows.scalar_one_or_none.return_value = value
        rows.scalars.return_value.all.return_value = value
        rows.all.return_value = value
        return rows

    db.execute.side_effect = [
        result(None),  # lifecycle barrier
        result(job),
        result(job),
        result(session),
        result(assessment),
        result(errors),
        result([(skill,) for skill in present]),
        result([]),
    ]
    insert = AsyncMock(return_value=1)
    update = AsyncMock()
    monkeypatch.setattr(learning_events, "_insert_event", insert)
    monkeypatch.setattr(learning_events, "_apply_bkt_updates", update)

    async def write():
        await learning_events.write_learning_events(
            db=db,
            job=job,
            session=session,
            user_id=session.user_id,
            assessment=assessment,
            grammar_errors=errors,
            coverage=_coverage_for(assessment, errors),
        )

    if removed:
        with pytest.raises(
            analysis_jobs.AnalysisExecutionError, match="built-in skill"
        ):
            await write()
        insert.assert_not_awaited()
        update.assert_not_awaited()
    else:
        await write()
        completed, *observations = [call.args[1] for call in insert.await_args_list]
        assert completed["details"]["unmapped"] == {"pronunciation": 0, "grammar": 1}
        assert {event["skill_id"] for event in observations} == present
        assert {
            event["skill_id"] for event in update.await_args.kwargs["observations"]
        } == present


@pytest.fixture
async def isolated_ledger():
    """Use the existing B1 DSN guard and a private schema, never delete shared skills."""
    url = require_b1_database_url()
    head = ScriptDirectory(
        str(Path(__file__).resolve().parents[1] / "alembic")
    ).get_current_head()
    schema = "skill_guard_" + uuid.uuid4().hex
    admin = create_async_engine(url)
    isolated = create_async_engine(
        url, connect_args={"server_settings": {"search_path": schema}}
    )
    created = False
    try:
        async with admin.begin() as connection:
            identity = (
                await connection.execute(
                    text(
                        "SELECT current_database(), current_user, current_setting('server_version_num')"
                    )
                )
            ).one()
            assert identity == (url.database, url.username, "150019")
            assert (
                await connection.scalar(text("SELECT version_num FROM alembic_version"))
                == head
            )
            await connection.execute(text(f'CREATE SCHEMA "{schema}"'))
        created = True
        async with isolated.begin() as connection:
            assert await connection.scalar(text("SELECT current_schema()")) == schema
            tables = [
                model.__table__
                for model in (
                    User,
                    Session,
                    SessionContext,
                    Transcript,
                    AnalysisJob,
                    GrammarError,
                    PronunciationAssessment,
                    Skill,
                    LearningEvent,
                    KnowledgeState,
                )
            ]
            await connection.run_sync(Base.metadata.create_all, tables=tables)
        factory = async_sessionmaker(isolated, expire_on_commit=False)
        async with factory() as db, db.begin():
            await seed_skills(db)
        yield LedgerHarness(factory, isolated)
    finally:
        await isolated.dispose()
        if created:
            async with admin.begin() as connection:
                await connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        await admin.dispose()


async def _claim_batch(pg, monkeypatch):
    user = await pg.new_user()
    session = await pg.new_session(user)
    job = await pg.new_job(session)
    install_analysis(
        monkeypatch,
        {
            session: (
                TH_ALIGNMENT,
                [
                    {"skill_tag": "article_usage", "error_type": "missing_article"},
                    {"skill_tag": "unknown_extension"},
                    {"skill_tag": "registered_extension"},
                ],
            )
        },
    )
    async with pg.factory() as db, db.begin():
        db.add(Skill(id="registered_extension", name="Extension", category="grammar"))
        assert not await missing_skill_ids(db)
        assert await analysis_jobs.claim_next_job(db) == job
    return user, job


@pytest.mark.asyncio
@pytest.mark.parametrize("removed", ["article_usage", "th_sounds"])
async def test_postgres_removed_after_claim_rolls_back_then_replays_cleanly(
    isolated_ledger, monkeypatch, removed
):
    pg = isolated_ledger
    user, job_id = await _claim_batch(pg, monkeypatch)
    async with pg.factory() as db, db.begin():
        await db.execute(delete(Skill).where(Skill.id == removed))

    await analysis_jobs.process_job(job_id, pg.factory)
    async with pg.factory() as db, db.begin():
        job = await db.get(AnalysisJob, job_id)
        assert job.status == AnalysisJobStatus.pending
        assert job.attempt_count == 1
        assert job.last_error_code == "analysis_failed"
        assert "built-in skill" in job.last_error
        assert job.next_retry_at is not None
        for model in (
            GrammarError,
            PronunciationAssessment,
            LearningEvent,
            KnowledgeState,
        ):
            assert await db.scalar(select(func.count()).select_from(model)) == 0
        assert await seed_skills(db) == 1
        assert await analysis_jobs.claim_next_job(db, now=job.next_retry_at) == job_id

    await analysis_jobs.process_job(job_id, pg.factory)
    async with pg.factory() as db:
        job = await db.get(AnalysisJob, job_id)
        assert job.status == AnalysisJobStatus.succeeded
        assert job.attempt_count == 2
    completed, *observations = await get_events(pg.factory, user)
    assert completed.details["unmapped"] == {"pronunciation": 0, "grammar": 1}
    expected = {"th_sounds", "article_usage", "registered_extension"}
    assert len(observations) == 3
    assert {row.skill_id for row in observations} == expected
    assert {
        row.skill_id for row in await get_knowledge_states(pg.factory, user)
    } == expected
    report = await validate_learning_event_replay(
        pg.factory, algorithm_versions={FROZEN_BKT_VERSION: FROZEN_BKT_PARAMS}
    )
    assert report.issues == ()


@pytest.mark.asyncio
async def test_postgres_concurrent_delete_blocked_before_first_event(
    isolated_ledger, monkeypatch
):
    pg = isolated_ledger
    user, job = await _claim_batch(pg, monkeypatch)
    read = learning_events._read_skill_ids
    checked = []

    async def attempt_delete(db, candidates):
        valid = await read(db, candidates)
        # The writer has no event or state FK yet. Only its key lock can block DELETE.
        with pytest.raises(DBAPIError) as failure:
            async with pg.factory() as other, other.begin():
                await other.execute(text("SET LOCAL lock_timeout = '300ms'"))
                await other.execute(delete(Skill).where(Skill.id == "article_usage"))
        assert failure.value.orig.sqlstate == "55P03"
        checked.append(valid)
        return valid

    monkeypatch.setattr(learning_events, "_read_skill_ids", attempt_delete)
    async with pg.factory() as db, db.begin():
        await analysis_jobs.execute_claimed_job(job, db)
    assert checked == [{"article_usage", "th_sounds", "registered_extension"}]
    assert len(await get_events(pg.factory, user)) == 4
