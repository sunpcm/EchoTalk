"""Real job entrypoint/RPC and isolated provider tests without external services."""

import asyncio
import json
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from livekit import rtc
from livekit.agents import llm

from livekit_agent import answer_hints as module
from livekit_agent.agent import entrypoint
from livekit_agent.answer_hints import RPC_METHOD, AnswerHints, scenario_difficulty
from livekit_agent.credential_resolver import ResolvedCustomCredentials
from livekit_agent.plugin_factory import PluginFactory
from services.agent_prompt import SCENARIO_PROMPT_CONTENT_TYPE


class FakeStream:
    def __init__(self, *, output='{"hints":["I would choose the train."]}', wait=None):
        self.output = output
        self.wait = wait
        self.entered = asyncio.Event()
        self.closed = False

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        self.closed = True

    async def __aiter__(self):
        self.entered.set()
        if self.wait:
            await self.wait.wait()
        if isinstance(self.output, Exception):
            raise self.output
        for part in (self.output[:8], self.output[8:]):
            yield llm.ChatChunk(id="chunk", delta=llm.ChoiceDelta(content=part))


class FailingSDKStream(llm.LLMStream):
    async def _run(self):
        raise RuntimeError("synthetic SDK error")


class FailingSDKModel(llm.LLM):
    def __init__(self):
        super().__init__()
        self.chat_calls = []
        self.closed = False

    def chat(self, *, chat_ctx, tools=None, conn_options, **kwargs):
        self.chat_calls.append(chat_ctx)
        return FailingSDKStream(
            self, chat_ctx=chat_ctx, tools=tools or [], conn_options=conn_options
        )

    async def aclose(self):
        self.closed = True
        await super().aclose()


def _provider(stream):
    return SimpleNamespace(chat=MagicMock(return_value=stream), aclose=AsyncMock())


def _request(text, turn_id="SG_example", caller="learner", **extra):
    return rtc.RpcInvocationData(
        request_id="rpc-example",
        caller_identity=caller,
        payload=json.dumps({"turn_id": turn_id, "text": text, **extra}),
        response_timeout=12.0,
    )


def _item(role, text, item_id="item", *, interrupted=False):
    return llm.ChatMessage(
        role=role, content=[text], id=item_id, interrupted=interrupted
    )


def _service(factory, *, difficulty="basic"):
    return AnswerHints(
        llm_factory=factory,
        difficulty=difficulty,
        participant_identity="learner",
        is_linked=lambda: True,
    )


async def _publish(service, text, *, item_id="assistant-1", committed=None):
    service.agent_state("thinking")
    await service.capture_text(text[:4])
    service.agent_state("speaking")
    await service.capture_text(text[4:])
    service.flush()
    service.observe_message(_item("assistant", committed or text, item_id))
    service.agent_state("listening")


@pytest.mark.asyncio
async def test_real_sync_segment_and_commit_before_paid_request():
    provider = _provider(FakeStream())
    factory = MagicMock(return_value=provider)
    service = _service(factory)
    service.observe_message(_item("user", "I need to get to the airport.", "user-1"))
    question = "How will you get there?"
    service.agent_state("thinking")
    await service.capture_text("<expr affect='happy'/>")
    service.agent_state("speaking")
    await service.capture_text(question)
    service.flush()
    assert json.loads(await service.rpc(_request(question)))["status"] == "pending"
    service.observe_message(
        _item("assistant", "<expr affect='happy'/>" + question, "assistant-other-id")
    )
    assert json.loads(await service.rpc(_request(question)))["status"] == "pending"
    factory.assert_not_called()
    service.agent_state("listening")
    assert (
        json.loads(await service.rpc(_request("No matching dialogue")))["status"]
        == "none"
    )
    denied = json.loads(await service.rpc(_request(question, caller="other")))
    assert denied["status"] == "unavailable"
    assert denied["retryable"] is False
    assert (
        json.loads(await service.rpc(_request(question, difficulty="advanced")))[
            "status"
        ]
        == "unavailable"
    )
    factory.assert_not_called()
    response = json.loads(await service.rpc(_request(question)))
    assert response == {
        "turn_id": "SG_example",
        "status": "ready",
        "hints": ["I would choose the train."],
    }
    assert provider.chat.call_args.kwargs["conn_options"].max_retry == 0
    assert provider.chat.call_args.kwargs["tools"] == []
    context = provider.chat.call_args.kwargs["chat_ctx"]
    assert "directly speakable" in context.items[0].text_content
    assert json.loads(context.items[1].text_content) == [
        {"role": "user", "text": "I need to get to the airport."},
        {"role": "assistant", "text": question},
    ]
    assert (
        json.loads(await service.rpc(_request(question, "SG_another_id")))["status"]
        == "ready"
    )
    factory.assert_called_once()
    provider.aclose.assert_awaited_once()
    assert provider.chat.return_value.closed
    await service.close()


@pytest.mark.asyncio
async def test_latest_segment_fallback_and_answered_turn_rejected():
    provider = _provider(FakeStream(output='{"hints":[]}'))
    factory = MagicMock(return_value=provider)
    service = _service(factory)
    service.agent_state("thinking")
    service.agent_state("speaking")
    await service.capture_text("That makes sense.")
    service.flush()
    await service.capture_text("The train station is nearby.")
    service.flush()
    service.observe_message(
        _item("assistant", "That makes sense. The train station is nearby.")
    )
    service.agent_state("listening")
    assert (
        json.loads(await service.rpc(_request("That makes sense.")))["status"] == "none"
    )
    assert (
        json.loads(await service.rpc(_request("station is nearby.")))["status"]
        == "none"
    )
    assert (
        json.loads(await service.rpc(_request("The train station is nearby.")))[
            "status"
        ]
        == "none"
    )
    factory.assert_called_once()  # model decides none, not a question-mark regex
    assert (
        json.loads(await service.rpc(_request("The train station is nearby.")))[
            "status"
        ]
        == "none"
    )
    factory.assert_called_once()
    service.user_state("speaking")
    assert (
        json.loads(await service.rpc(_request("The train station is nearby.")))[
            "status"
        ]
        == "none"
    )
    factory.assert_called_once()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("level", "expected"),
    [
        ("basic", "directly speakable"),
        ("intermediate", "sentence starters"),
        ("advanced", "reasoning strategies"),
    ],
)
async def test_scenario_levels_and_natural_invitation(level, expected):
    assert (
        scenario_difficulty(
            f"[Scenario Speaking Difficulty: {level}]\nsample", scenario_prompt=True
        )
        == level
    )
    assert (
        scenario_difficulty(
            f"[Scenario Speaking Difficulty: {level}]\nsample", scenario_prompt=False
        )
        == "basic"
    )
    provider = _provider(FakeStream(output='{"hints":["Start with a reason."]}'))
    service = _service(lambda: provider, difficulty=level)
    await _publish(service, "Tell me about your trip.")
    assert (
        json.loads(await service.rpc(_request("Tell me about your trip.")))["status"]
        == "ready"
    )
    assert expected in provider.chat.call_args.kwargs["chat_ctx"].items[0].text_content
    await service.close()


@pytest.mark.asyncio
async def test_dedupe_stale_cancel_and_same_text_new_turn():
    question = "What would you do?"
    first = _provider(FakeStream(wait=asyncio.Event()))
    second = _provider(FakeStream())
    factory = MagicMock(side_effect=[first, second])
    service = _service(factory)
    await _publish(service, question)
    one = asyncio.create_task(service.rpc(_request(question, "SG_one")))
    await first.chat.return_value.entered.wait()
    duplicate = asyncio.create_task(service.rpc(_request(question, "SG_two")))
    await asyncio.sleep(0)
    factory.assert_called_once()
    # One RPC cancellation must not cancel the shared provider task.
    duplicate.cancel()
    with pytest.raises(asyncio.CancelledError):
        await duplicate
    assert not first.chat.return_value.closed
    service.user_state("speaking")
    assert json.loads(await one)["status"] == "none"
    assert first.chat.return_value.closed
    first.aclose.assert_awaited_once()
    service.user_state("listening")
    await _publish(service, question, item_id="assistant-2")
    assert (
        json.loads(await service.rpc(_request(question, "SG_new")))["status"] == "ready"
    )
    assert factory.call_count == 2
    await service.close()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "bad_output",
    [
        RuntimeError("sensitive-raw-provider-error"),
        "not JSON",
        '{"hints":["", "bad"]}',
        '{"hints":["中文"]}',
        '{"hints":["a","b","c","d"]}',
        '{"hints":["' + "a" * 4097 + '"]}',
    ],
)
async def test_failed_provider_is_bounded_retryable_and_redacted(bad_output, caplog):
    first = _provider(FakeStream(output=bad_output))
    second = _provider(FakeStream(output=bad_output))
    factory = MagicMock(side_effect=[first, second])
    service = _service(factory)
    await _publish(service, "What would you do?")
    for index, retryable in enumerate((True, False, False)):
        request = _request("What would you do?", turn_id=f"SG_{index}")
        response = json.loads(await service.rpc(request))
        assert response["retryable"] is retryable
        assert response["status"] == "unavailable"
        assert response["hints"] == []
    assert factory.call_count == 2
    first.aclose.assert_awaited_once()
    second.aclose.assert_awaited_once()
    assert "sensitive-raw-provider-error" not in caplog.text
    await service.close()


@pytest.mark.asyncio
async def test_pending_window_ends_without_generation(monkeypatch):
    factory = MagicMock()
    service = _service(factory)
    service.agent_state("speaking")
    await service.capture_text("How are you doing?")
    service.flush()
    assert (
        json.loads(await service.rpc(_request("How are you doing?")))["status"]
        == "pending"
    )
    monkeypatch.setattr(module, "PENDING_WINDOW", -1)
    assert (
        json.loads(await service.rpc(_request("How are you doing?")))["status"]
        == "none"
    )
    factory.assert_not_called()


@pytest.mark.asyncio
async def test_provider_close_failure_is_isolated(caplog):
    provider = _provider(FakeStream())
    provider.aclose.side_effect = RuntimeError("private-close-error")
    service = _service(lambda: provider)
    await _publish(service, "Tell me about your trip.")
    response = json.loads(await service.rpc(_request("Tell me about your trip.")))
    assert response["status"] == "ready"
    assert "private-close-error" not in caplog.text
    provider.aclose.assert_awaited_once()
    await service.close()


@pytest.mark.asyncio
async def test_generation_timeout_and_shutdown_cancel(monkeypatch):
    monkeypatch.setattr(module, "GENERATION_TIMEOUT", 0.02)
    provider = _provider(FakeStream(wait=asyncio.Event()))
    service = _service(lambda: provider)
    await _publish(service, "Tell me about your job.")
    assert (
        json.loads(await service.rpc(_request("Tell me about your job.")))["status"]
        == "unavailable"
    )
    provider.aclose.assert_awaited_once()
    assert provider.chat.return_value.closed
    new = _provider(FakeStream(wait=asyncio.Event()))
    active = _service(lambda: new)
    await _publish(active, "What changed?")
    request = asyncio.create_task(active.rpc(_request("What changed?")))
    await new.chat.return_value.entered.wait()
    await active.close()
    assert json.loads(await request)["status"] == "none"
    new.aclose.assert_awaited_once()
    assert (
        json.loads(await active.rpc(_request("What changed?")))["status"]
        == "unavailable"
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("custom", [False, True])
async def test_actual_entrypoint_rpc_uses_same_config_but_isolated_llm(custom):
    owner = uuid.uuid4()
    identity = f"{owner}:7" if custom else str(owner)
    participant = SimpleNamespace(identity=identity)
    ctx = MagicMock()
    ctx.room.name = str(uuid.uuid4())
    ctx.room.remote_participants = {identity: participant}
    ctx.connect = AsyncMock()
    ctx.wait_for_participant = AsyncMock(return_value=participant)
    ctx.room.disconnect = AsyncMock()
    session = MagicMock()
    session.start = AsyncMock()
    session.room_io.linked_participant = participant
    handlers = {}
    room_handlers = {}
    shutdown = []
    ctx.add_shutdown_callback = shutdown.append

    def on(mapping, name):
        def register(callback):
            mapping[name] = callback
            return callback

        return register

    session.on.side_effect = lambda name: on(handlers, name)
    ctx.room.on.side_effect = lambda name: on(room_handlers, name)
    sink = MagicMock()
    sink.close = AsyncMock(return_value=True)
    voice = FailingSDKModel()
    isolated = FailingSDKModel()
    voice_error = MagicMock()
    hint_error = MagicMock()
    voice.on("error", voice_error)
    isolated.on("error", hint_error)
    settings = SimpleNamespace(
        DEFAULT_LLM_PROVIDER="siliconflow",
        DEFAULT_LLM_MODEL="configured-model",
        SILICONFLOW_API_KEY="synthetic-system-key",
        DEEPGRAM_API_KEY="synthetic-stt",
        CARTESIA_API_KEY="synthetic-tts",
    )
    resolved = ResolvedCustomCredentials(
        stt_provider="deepgram",
        llm_provider="openrouter",
        tts_provider="cartesia",
        stt_key="synthetic-stt",
        llm_key="synthetic-byok",
        tts_key="synthetic-tts",
        model="byok-model",
    )
    context = SimpleNamespace(
        content_type=SCENARIO_PROMPT_CONTENT_TYPE,
        document_content=None,
        custom_prompt="[Scenario Speaking Difficulty: advanced]\nExample",
    )

    with (
        patch(
            "livekit_agent.agent._fetch_user_settings",
            AsyncMock(
                return_value=SimpleNamespace(user_id=owner, is_custom_mode=custom)
            ),
        ),
        patch(
            "livekit_agent.agent._fetch_session_context",
            AsyncMock(return_value=context),
        ),
        patch("livekit_agent.agent._get_runtime_settings", return_value=settings),
        patch("livekit_agent.plugin_factory._get_settings", return_value=settings),
        patch(
            "livekit_agent.agent.CredentialResolver.resolve_custom",
            return_value=resolved,
        ),
        patch.object(
            PluginFactory, "create_llm", side_effect=[voice, isolated]
        ) as create_llm,
        patch.object(PluginFactory, "create_stt"),
        patch.object(PluginFactory, "create_tts"),
        patch.object(PluginFactory, "create_vad"),
        patch("livekit_agent.agent.AgentSession", return_value=session),
        patch("livekit_agent.agent.TranscriptSink", return_value=sink),
        patch("livekit_agent.agent.EchoTalkAgent") as make_agent,
    ):
        await entrypoint(ctx)
        create_llm.assert_called_once()
        assert make_agent.call_args.kwargs["llm"] is voice
        method, rpc = ctx.room.local_participant.register_rpc_method.call_args.args
        assert method == RPC_METHOD
        options = session.start.call_args.kwargs["room_options"]
        assert options.participant_identity == identity
        output = options.text_output.next_in_chain
        handlers["agent_state_changed"](SimpleNamespace(new_state="thinking"))
        await output.capture_text("Tell me about your trip.")
        handlers["agent_state_changed"](SimpleNamespace(new_state="speaking"))
        output.flush()
        handlers["conversation_item_added"](
            SimpleNamespace(item=_item("assistant", "Tell me about your trip."))
        )
        handlers["agent_state_changed"](SimpleNamespace(new_state="listening"))
        result = json.loads(
            await rpc(_request("Tell me about your trip.", caller=identity))
        )
        assert result["status"] == "unavailable"
        assert create_llm.call_count == 2
        assert create_llm.call_args_list[0] == create_llm.call_args_list[1]
        if custom:
            assert create_llm.call_args.args == (
                "openrouter",
                "synthetic-byok",
                "byok-model",
            )
        else:
            assert create_llm.call_args.kwargs == {
                "provider": "siliconflow",
                "api_key": "synthetic-system-key",
                "model": "configured-model",
            }
        assert not voice.chat_calls and not voice.closed
        voice_error.assert_not_called()
        hint_error.assert_called_once()
        assert isolated.closed
        assert "reasoning strategies" in isolated.chat_calls[0].items[0].text_content
        assert sink.submit.call_count == 1  # only teacher conversation item
        ctx.room.disconnect.assert_not_awaited()
        await shutdown[0]()
        ctx.room.local_participant.unregister_rpc_method.assert_called_once_with(
            RPC_METHOD
        )
        sink.close.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("retry_succeeds", [True, False])
async def test_cleanup_does_not_spend_next_turn_attempts(retry_succeeds):
    closing = asyncio.Event()
    release = asyncio.Event()

    async def delayed_close():
        closing.set()
        await release.wait()

    old = _provider(FakeStream(wait=asyncio.Event()))
    old.aclose.side_effect = delayed_close
    first = _provider(FakeStream(output=RuntimeError()))
    retry = _provider(FakeStream() if retry_succeeds else FakeStream(output="invalid"))
    factory = MagicMock(side_effect=[old, first, retry])
    service = _service(factory)
    async with asyncio.timeout(3):
        await _publish(service, "Old question?")
        task = asyncio.create_task(service.rpc(_request("Old question?")))
        await old.chat.return_value.entered.wait()
        question = "What is new?"
        await _publish(service, question, item_id="assistant-2")
        await closing.wait()
        for _ in range(2):
            blocked = json.loads(await service.rpc(_request(question)))
            assert blocked == {
                "turn_id": "SG_example",
                "status": "unavailable",
                "hints": [],
                "retryable": True,
                "waiting_for_close": True,
            }
        factory.assert_called_once()
        release.set()
        assert json.loads(await task)["status"] == "none"
        failed = json.loads(await service.rpc(_request(question)))
        assert failed["status"] == "unavailable" and failed["retryable"] is True
        assert "waiting_for_close" not in failed
        assert factory.call_count == 2
        for turn_id in ("SG_retry", "SG_replay"):
            result = json.loads(await service.rpc(_request(question, turn_id)))
            assert result["status"] == ("ready" if retry_succeeds else "unavailable")
            if not retry_succeeds:
                assert result["retryable"] is False
            assert "waiting_for_close" not in result
        assert factory.call_count == 3
        await service.close()
