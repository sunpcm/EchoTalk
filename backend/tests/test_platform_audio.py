"""Offline contract tests through LiveKit 1.6.10, with synthetic PCM only."""

import asyncio
import io
import traceback
import wave
from contextlib import aclosing
from dataclasses import FrozenInstanceError
from email.parser import BytesParser
from email.policy import default
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import aiohttp
import numpy as np
import pytest
from livekit import rtc
from livekit.agents import (
    Agent,
    AgentSession,
    APIConnectOptions,
    APIError,
    APIStatusError,
    APITimeoutError,
    ErrorEvent,
    stt,
    tts,
)
from livekit.agents.voice.agent import ModelSettings
from livekit.agents.voice.agent_activity import AgentActivity
from livekit.agents.voice.audio_recognition import _STTPipeline
from livekit.plugins import silero
from livekit.plugins.silero import onnx_model

from livekit_agent import platform_audio as audio
from livekit_agent.credential_resolver import (
    ResolvedCustomCredentials,
    ResolvedPlatformCredential,
)
from livekit_agent.error_mapper import AgentErrorMapper
from livekit_agent.job_orchestrator import AgentJobOrchestrator
from livekit_agent.plugin_errors import PluginInitError
from livekit_agent.plugin_factory import PluginFactory
from livekit_agent.provider_registry import ProviderRegistry

KEY = "synthetic-private-bearer"
TEXT = "I go yesterday to the hotel."
SAMPLE = b"private-synthetic-sample"
PCM = SAMPLE * 400
CANARY = f"{KEY} {TEXT} {SAMPLE.decode()}"
BASES = {
    "siliconflow": "https://api.siliconflow.cn/v1/audio",
    "openrouter": "https://openrouter.ai/api/v1/audio",
}


class Response:
    def __init__(self, *chunks, mime="audio/pcm", status=200):
        self.chunks = chunks
        self.content = self
        self.content_type = mime
        self.content_length = None
        self.status = status
        self.headers = {
            "Content-Type": mime,
            "Location": "https://other.invalid/",
            "X-Request-Id": CANARY,
        }
        self.closed = False
        self.read = False

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        self.closed = True

    async def iter_chunked(self, size):
        self.read = True
        for chunk in self.chunks:
            if isinstance(chunk, asyncio.Event):
                await chunk.wait()
            elif isinstance(chunk, Exception):
                raise chunk
            else:
                for offset in range(0, len(chunk), size):
                    yield chunk[offset : offset + size]


@pytest.fixture
def http(monkeypatch):
    calls = []
    replies = []

    async def request(session, method, url, **kwargs):
        calls.append((session, method, url, kwargs))
        if kwargs.get("data") is not None:
            kwargs["data"] = await multipart(kwargs["data"])
        return replies.pop(0)

    monkeypatch.setattr(aiohttp.ClientSession, "_request", request)
    return calls, replies


def check_call(call, provider, path):
    session, method, url, options = call
    assert session.closed and not session.trust_env and not session.auto_decompress
    assert method == "POST"
    assert url == f"{BASES[provider]}/{path}"
    assert options["allow_redirects"] is False
    assert options["headers"] == {
        "Authorization": f"Bearer {KEY}",
        "Accept-Encoding": "identity",
    }
    return options


def frame(data=PCM, rate=16_000):
    return rtc.AudioFrame(data, rate, 1, len(data) // 2)


def offline_agent(**plugins):
    # Use the real session and activity resolution without starting room I/O.
    agent = Agent(instructions="English practice")
    agent._activity = AgentActivity(agent, AgentSession(**plugins))
    return agent


async def source(*items):
    for item in items:
        yield item


async def multipart(form):
    writer = form()
    assert writer.content_type.startswith("multipart/form-data;")
    header = f"Content-Type: {writer.content_type}\r\n\r\n".encode()
    message = BytesParser(policy=default).parsebytes(header + await writer.as_bytes())
    return {
        part.get_param("name", header="content-disposition"): part
        for part in message.iter_parts()
    }


def test_profiles_are_read_only():
    assert set(audio.PLATFORM_AUDIO_PROFILES) == {"siliconflow", "openrouter"}
    with pytest.raises(TypeError):
        audio.PLATFORM_AUDIO_PROFILES["other"] = None
    with pytest.raises(FrozenInstanceError):
        audio.PLATFORM_AUDIO_PROFILES["openrouter"].base_url = "https://other.invalid"


@pytest.mark.parametrize(
    "factory", [audio.create_platform_stt, audio.create_platform_tts]
)
def test_fail_closed_at_construction(factory):
    for provider, key in [
        (CANARY, KEY),
        ("openrouter/", KEY),
        ("siliconflow", ""),
        ("siliconflow", None),
        ("openrouter", KEY + "\n"),
        ("openrouter", KEY + "\x00"),
        ("openrouter", "a b"),
        ("openrouter", "密钥"),
    ]:
        with pytest.raises(PluginInitError) as error:
            factory(provider, key)
        assert KEY not in str(error.value)
    assert KEY not in repr(factory("openrouter", KEY))


@pytest.mark.parametrize("provider", BASES)
async def test_wav_upload_and_final_transcript(http, provider):
    calls, replies = http
    replies.append(
        Response(
            b'{"text":"I go ', b'yesterday to the hotel."}', mime="application/json"
        )
    )
    recognizer = audio.create_platform_stt(provider, KEY)
    assert isinstance(recognizer, stt.STT)
    assert not recognizer.capabilities.streaming
    assert not recognizer.capabilities.interim_results
    assert recognizer.provider == provider
    metrics = []
    recognizer.on("metrics_collected", metrics.append)
    event = await recognizer.recognize(
        [frame(PCM, 48_000), frame(SAMPLE, 48_000)],
        conn_options=APIConnectOptions(timeout=3),
    )
    assert event.type == stt.SpeechEventType.FINAL_TRANSCRIPT
    assert event.alternatives[0].text == TEXT
    assert event.alternatives[0].language == "en"
    assert event.request_id and event.request_id == metrics[0].request_id
    assert len(calls) == 1
    assert calls[0][0].timeout.sock_read == 3
    options = check_call(calls[0], provider, "transcriptions")
    assert options["json"] is None
    parts = options["data"]
    file = parts.pop("file")
    assert file.get_filename() == "speech.wav"
    assert file.get_content_type() == "audio/wav"
    with wave.open(io.BytesIO(file.get_payload(decode=True))) as wav:
        assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (
            48_000,
            1,
            2,
        )
        assert wav.readframes(wav.getnframes()) == PCM + SAMPLE
    expected = (
        {"model": "openai/whisper-1", "language": "en"}
        if provider == "openrouter"
        else {"model": "FunAudioLLM/SenseVoiceSmall"}
    )
    assert recognizer.model == expected["model"]
    assert {key: part.get_content() for key, part in parts.items()} == expected


async def test_default_agent_stt_uses_silero_and_ignores_empty_turn(http, monkeypatch):
    calls, replies = http
    # Mock only ONNX inference; exercise Silero's buffering and speech transitions.
    monkeypatch.setattr(onnx_model, "new_inference_session", lambda *a, **kw: None)
    monkeypatch.setattr(
        onnx_model.OnnxModel, "__call__", lambda self, x: float(x.any())
    )
    agent = offline_agent(
        stt=audio.create_platform_stt("siliconflow", KEY), vad=silero.VAD.load()
    )
    replies.extend(
        [
            Response(b'{"text":"   "}', mime="application/json"),
            Response(b'{"text":"I go yesterday."}', mime="application/json"),
        ]
    )
    turn = [frame(b"\x01\x02" * 512)] * 10 + [frame(bytes(1024))] * 30
    events = []
    async with (
        asyncio.timeout(5),
        aclosing(agent.stt_node(source(*turn, *turn), ModelSettings())) as stream,
    ):
        async for event in stream:
            events.append(event.type)
            if event.type == stt.SpeechEventType.FINAL_TRANSCRIPT:
                assert event.alternatives[0].text == "I go yesterday."
                break
    assert len(calls) == 2
    assert events == [
        stt.SpeechEventType.START_OF_SPEECH,
        stt.SpeechEventType.END_OF_SPEECH,
    ] * 2 + [stt.SpeechEventType.FINAL_TRANSCRIPT]


@pytest.mark.parametrize("provider", BASES)
async def test_pcm_chunks_arrive_before_eof_and_preserve_samples(http, provider):
    calls, replies = http
    release = asyncio.Event()
    response = Response(PCM[:1], PCM[1:6001], release, PCM[6001:])
    replies.append(response)
    voice = audio.create_platform_tts(provider, KEY)
    assert isinstance(voice, tts.TTS) and voice.capabilities.streaming
    assert voice.provider == provider
    async with asyncio.timeout(3), voice.synthesize(TEXT) as stream:
        first = await anext(stream)
        assert not response.closed and not first.is_final
        release.set()
        events = [first] + [event async for event in stream]
    assert response.closed
    assert events[-1].is_final and all(not e.is_final for e in events[:-1])
    assert all(
        e.frame.sample_rate == 24_000 and e.frame.num_channels == 1 for e in events
    )
    assert b"".join(e.frame.data.tobytes() for e in events) == PCM
    assert len(calls) == 1
    options = check_call(calls[0], provider, "speech")
    assert options["data"] is None
    expected = {"input": TEXT, "response_format": "pcm"}
    if provider == "siliconflow":
        expected.update(
            model="FunAudioLLM/CosyVoice2-0.5B",
            voice="FunAudioLLM/CosyVoice2-0.5B:alex",
            stream=True,
            sample_rate=24_000,
        )
    else:
        expected.update(
            model="microsoft/mai-voice-2.1-flash",
            voice="en-US-Harper:MAI-Voice-2.1-Flash",
        )
    assert voice.model == expected["model"]
    assert options["json"] == expected


@pytest.mark.parametrize("interrupt", [False, True])
async def test_agent_sentence_stream_and_interruption(http, interrupt):
    calls, replies = http
    first = Response(PCM, asyncio.Event()) if interrupt else Response(PCM)
    replies.extend([first, Response(PCM)])
    voice = audio.create_platform_tts("openrouter", KEY)
    agent = offline_agent(tts=voice)
    errors = []
    voice.on("error", errors.append)
    second = "Can I check in before noon?"
    async with (
        asyncio.timeout(3),
        aclosing(
            agent.tts_node(source(TEXT[:5], TEXT[5:], " " + second), ModelSettings())
        ) as stream,
    ):
        assert (await anext(stream)).samples_per_channel > 0
        if not interrupt:
            assert [f async for f in stream]
    assert not errors
    assert first.closed and all(call[0].closed for call in calls)
    assert [c[3]["json"]["input"] for c in calls] == (
        [TEXT] if interrupt else [TEXT, second]
    )


async def test_cancel_stt_closes_transport_without_errors(http):
    calls, replies = http
    response = Response(asyncio.Event(), mime="application/json")
    replies.append(response)
    recognizer = audio.create_platform_stt("siliconflow", KEY)
    events = []
    recognizer.on("error", events.append)
    recognizer.on("metrics_collected", events.append)
    task = asyncio.create_task(recognizer.recognize(frame()))
    async with asyncio.timeout(3):
        while not response.read:
            await asyncio.sleep(0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert response.closed and calls[0][0].closed and not events


@pytest.mark.parametrize("role", ["stt", "tts"])
@pytest.mark.parametrize("status", [302, 307, 308, 401, 403, 429, 499, 503])
async def test_rejection_never_follows_or_replays(http, caplog, role, status):
    calls, replies = http
    response = Response(CANARY.encode(), status=status)
    replies.append(response)
    error = await fail(role)
    if status != 499:
        assert isinstance(error, APIStatusError)
        assert error.status_code == status and error.request_id is None
    assert response.closed and not response.read and len(calls) == 1
    check_call(calls[0], "openrouter", "speech" if role == "tts" else "transcriptions")
    assert_sanitized(error, caplog)


async def fail(role):
    errors = []
    plugin = (
        audio.create_platform_stt("openrouter", KEY)
        if role == "stt"
        else audio.create_platform_tts("openrouter", KEY)
    )
    plugin.on("error", errors.append)
    with pytest.raises(APIError) as raised:
        if role == "stt":
            await plugin.recognize(frame())
        else:
            async with plugin.synthesize(TEXT) as stream:
                async for _ in stream:
                    pass
    assert len(errors) == 1 and not errors[0].recoverable
    assert errors[0].error is raised.value
    return raised.value


def assert_sanitized(error, caplog):
    assert error.body is None and not error.retryable
    details = "".join(traceback.format_exception(error)) + caplog.text
    while error is not None:
        details += repr(error)
        error = error.__context__
    for marker in (KEY, TEXT, SAMPLE.decode()):
        assert marker not in details


@pytest.mark.parametrize("role", ["stt", "tts"])
@pytest.mark.parametrize(
    "exception", [TimeoutError, aiohttp.ClientPayloadError, ValueError]
)
async def test_transport_failure_no_raw_cause_or_replay(http, caplog, role, exception):
    calls, replies = http
    response = Response(
        PCM,
        exception(CANARY),
        mime="audio/pcm" if role == "tts" else "application/json",
    )
    replies.append(response)
    error = await fail(role)
    assert_sanitized(error, caplog)
    assert isinstance(error, APITimeoutError) == (exception is TimeoutError)
    assert len(calls) == 1 and response.closed and calls[0][0].closed


@pytest.mark.parametrize(
    "role,mime,data",
    [
        ("tts", "audio/pcm", b""),
        ("tts", "audio/pcm", PCM + b"!"),
        ("tts", "application/json", CANARY.encode()),
        ("tts", "audio/mpeg", PCM),
        ("stt", "application/json", CANARY.encode()),
        ("stt", "application/json", b'{"error":true,"text":"I went yesterday."}'),
        ("stt", "application/json", b'{"text":10}'),
        ("stt", "application/json", rb'{"text":"\ud800"}'),
        ("stt", "application/json", b"[]"),
        ("stt", "text/html", b'{"text":"hello"}'),
    ],
)
async def test_malformed_output_is_safe(http, caplog, role, mime, data):
    calls, replies = http
    response = Response(data, mime=mime)
    replies.append(response)
    assert_sanitized(await fail(role), caplog)
    assert len(calls) == 1 and response.closed


@pytest.mark.parametrize("role", ["stt", "tts"])
async def test_response_budget_is_cumulative(http, monkeypatch, role):
    calls, replies = http
    monkeypatch.setattr(audio, "_MAX_PCM_BYTES", 8)
    monkeypatch.setattr(audio, "_MAX_JSON_BYTES", 8)
    response = (
        Response(b"123456", b"7890")
        if role == "tts"
        else Response(b'{"text"', b':"ok"}', mime="application/json")
    )
    replies.append(response)
    assert "too large" in str(await fail(role))
    assert response.closed and len(calls) == 1


async def test_input_limits_before_network(http, monkeypatch):
    recognizer = audio.create_platform_stt("openrouter", KEY)
    for buffer in [
        [],
        frame(b""),
        frame(rate=0),
        rtc.AudioFrame(PCM, 16_000, 2, len(PCM) // 4),
        rtc.AudioFrame(PCM, 16_000, 1, 1),
        [frame(), frame(rate=48_000)],
        [frame(bytes(2 * 16_000))] * 62,
    ]:
        with pytest.raises(APIError):
            await recognizer.recognize(buffer)
    monkeypatch.setattr(audio, "_MAX_WAV_BYTES", len(PCM) + 43)
    with pytest.raises(APIError):
        await recognizer.recognize(frame())
    voice = audio.create_platform_tts("openrouter", KEY)
    for text in ["   ", "a" * 4097, "字" * 1400, "\ud800"]:
        async with voice.synthesize(text) as stream, asyncio.timeout(3):
            with pytest.raises(APIError):
                await anext(stream)
    assert not http[0]


async def test_concurrent_platforms_do_not_share_authorization(http):
    calls, replies = http
    replies.extend([Response(PCM), Response(PCM)])

    async def synthesize(provider):
        voice = audio.create_platform_tts(provider, f"{KEY}-{provider}")
        async with voice.synthesize(TEXT) as stream:
            await stream.collect()

    await asyncio.gather(*(synthesize(provider) for provider in BASES))
    assert len(calls) == 2
    assert {
        url: options["headers"]["Authorization"] for _, _, url, options in calls
    } == {
        f"{base}/speech": f"Bearer {KEY}-{provider}" for provider, base in BASES.items()
    }


async def test_empty_audio_through_sentence_adapter_does_not_echo_text(http, caplog):
    calls, replies = http
    replies.append(Response(b""))
    agent = offline_agent(tts=audio.create_platform_tts("openrouter", KEY))
    async with (
        asyncio.timeout(3),
        aclosing(agent.tts_node(source(TEXT), ModelSettings())) as stream,
    ):
        with pytest.raises(APIError) as error:
            await anext(stream)
    assert_sanitized(error.value, caplog)
    assert len(calls) == 1


async def test_explicit_binary_mime_and_reject_over_budget_before_playback(http):
    calls, replies = http
    response = Response(PCM, mime="application/octet-stream")
    oversized = Response(PCM)
    oversized.content_length = 24_000 * 2 * 120 + 1
    replies.extend([response, oversized])
    voice = audio.create_platform_tts("siliconflow", KEY)
    async with voice.synthesize(TEXT) as stream:
        assert (await stream.collect()).data.tobytes() == PCM
    assert "too large" in str(await fail("tts"))
    assert not oversized.read and oversized.closed
    assert len(calls) == 2


@pytest.fixture
def offline_plugins(monkeypatch):
    # Keep real Silero windowing, resampling, speech detection and buffering.
    monkeypatch.setattr(onnx_model, "new_inference_session", lambda *a, **kw: None)
    monkeypatch.setattr(
        onnx_model.OnnxModel, "__call__", lambda self, x: float(abs(x).max() > 0.05)
    )
    monkeypatch.setattr(PluginFactory, "create_llm", lambda *args: None)

    def create(provider):
        return ProviderRegistry.from_custom(ResolvedPlatformCredential(provider, KEY))

    return create


async def bind_platform_room(plugins, *, identity="learner:7", rpc_failure=False):
    # The real SDK STT -> AgentActivity -> AgentSession event chain, no room I/O.
    participant = SimpleNamespace(identity=identity)
    ctx = MagicMock()
    ctx.connect = AsyncMock()
    ctx.wait_for_participant = AsyncMock(return_value=participant)
    ctx.room.name = "test-room"
    ctx.room.events = rtc.EventEmitter()
    ctx.room.on = ctx.room.events.on
    ctx.room.remote_participants = {identity: participant}
    ctx.room.local_participant.sid = "PA_current"
    ctx.room.local_participant.publish_data = AsyncMock()
    if rpc_failure:
        ctx.room.local_participant.register_rpc_method.side_effect = RuntimeError()
    agent = Agent(instructions="English practice", **plugins)
    session = AgentSession()
    session.start = AsyncMock()
    session._room_io = SimpleNamespace(linked_participant=participant)
    agent._activity = AgentActivity(agent, session)
    plugins["stt"].on("error", agent._activity._on_error)
    job = AgentJobOrchestrator(
        ctx, session_factory=lambda: session, send_error_fn=AsyncMock()
    )
    job.configure_answer_hints(
        llm_factory=MagicMock(), owner_id="learner", difficulty="basic"
    )
    await job.run(lambda *_: asyncio.sleep(0, result=(agent, True)))
    assert job.started
    return agent, job


@pytest.mark.parametrize("rate", [16_000, 24_000])
async def test_long_utterance_is_rejected_and_next_wav_is_clean(
    http, offline_plugins, rate
):
    calls, replies = http
    plugins = offline_plugins("siliconflow")
    recognizer = plugins["stt"]
    agent, job = await bind_platform_room(plugins, rpc_failure=rate == 24_000)
    metrics = []
    recognizer.on("metrics_collected", metrics.append)
    activity = agent._get_activity_or_raise()
    errors = []
    activity.session.on("error", errors.append)
    replies.append(Response(b'{"text":"short reply"}', mime="application/json"))
    # 32 ms matches one real Silero inference window. The initial turn is
    # longer than both the 61 s application budget and Silero's own capacity.
    samples = rate * 32 // 1000
    first = frame(b"\x00\x20" * samples, rate)
    silence = frame(bytes(samples * 2), rate)
    second = frame(b"\x00\x40" * samples, rate)
    events = []

    async def stt_node(frames, settings):
        async with aclosing(agent.stt_node(frames, settings)) as node:
            async for event in node:
                events.append(event.type)
                yield event

    async with (
        asyncio.timeout(10),
        recognizer,
        plugins["tts"],
        aclosing(_STTPipeline(stt_node)) as pipeline,
    ):
        for part in [first] * 2000 + [silence] * 30:
            pipeline.audio_ch.send_nowait(part)
        while not errors and not calls:
            await asyncio.sleep(0.005)
        assert len(calls) == 0
        assert len(errors) == 1
        error = errors[0].error
        assert isinstance(error, stt.STTError) and error.recoverable
        # The failed turn must not make the BYOK error handler disconnect the room.
        assert (
            AgentErrorMapper.classify_runtime_error(error, error.error, is_custom=True)
            is None
        )
        assert isinstance(error.error, APIError) and not error.error.retryable
        assert "61" in str(error.error)
        assert stt.SpeechEventType.FINAL_TRANSCRIPT not in events
        # Recovery after seeing the explicit error must work on this same node.
        for part in [second] * 20 + [silence] * 30:
            pipeline.audio_ch.send_nowait(part)
        async for event in pipeline.event_ch:
            if event.type == stt.SpeechEventType.FINAL_TRANSCRIPT:
                assert event.alternatives[0].text == "short reply"
                break
    await job.close()
    job.ctx.room.local_participant.publish_data.assert_awaited_once_with(
        b"PA_current:1",
        reliable=True,
        destination_identities=["learner:7"],
        topic="echotalk.speech_limit.v2",
    )
    job._send_error_fn.assert_not_called()
    job.ctx.room.disconnect.assert_not_called()
    assert not job.error_tasks
    assert len(metrics) == 1 and metrics[0].streamed
    assert events.count(stt.SpeechEventType.FINAL_TRANSCRIPT) == 1
    assert len(calls) == len(errors) == 1
    options = check_call(calls[0], "siliconflow", "transcriptions")
    with wave.open(io.BytesIO(options["data"]["file"].get_payload(decode=True))) as wav:
        actual = wav.readframes(wav.getnframes())
        assert wav.getframerate() == rate
        assert metrics[0].audio_duration == pytest.approx(wav.getnframes() / rate)
        assert actual.count(b"\x00\x40") == 20 * samples
        assert b"\x00\x20" not in actual


async def test_reused_tts_does_not_retain_turn_listeners(http):
    calls, replies = http
    voice = PluginFactory.create_platform_tts("openrouter", KEY)
    agent = offline_agent(tts=voice)
    activity = agent._get_activity_or_raise()
    errors, metrics = [], []
    activity.session.on("error", errors.append)
    voice.on("error", activity._on_error)
    voice.on("metrics_collected", metrics.append)
    initial = len(voice._events["metrics_collected"])
    async with asyncio.timeout(5), voice:
        for turn in range(32):
            interrupted = turn % 2
            response = Response(PCM, asyncio.Event()) if interrupted else Response(PCM)
            replies.append(response)
            async with aclosing(
                agent.tts_node(source(TEXT), ModelSettings())
            ) as stream:
                assert (await anext(stream)).samples_per_channel > 0
                if not interrupted:
                    assert [item async for item in stream]
            assert response.closed and calls[-1][0].closed
            assert len(voice._events["metrics_collected"]) == initial
        assert not errors
        assert len(metrics) == 32
        replies.append(Response(status=401))
        async with aclosing(agent.tts_node(source(TEXT), ModelSettings())) as stream:
            with pytest.raises(APIStatusError) as exc:
                await anext(stream)
        assert len(errors) == 1 and errors[0].source is voice
        assert errors[0].error.error is exc.value and exc.value.status_code == 401
        assert len(calls) == 33
    assert voice._events["metrics_collected"] == {metrics.append}


@pytest.mark.filterwarnings("error::ResourceWarning")
@pytest.mark.parametrize("cancel", [False, True])
async def test_large_wav_reaches_real_aiohttp_request(monkeypatch, cancel):
    # Only the connector is replaced. ClientSession builds the multipart
    # ClientRequest with ResourceWarning promoted to an error.
    requests = []
    entered = asyncio.Event()

    async def connect(connector, request, **kwargs):
        requests.append(request)
        entered.set()
        if cancel:
            await asyncio.Event().wait()
        raise aiohttp.ClientConnectionError("offline")

    monkeypatch.setattr(aiohttp.TCPConnector, "connect", connect)
    recognizer = audio.create_platform_stt("openrouter", KEY)
    pcm = bytes(22 * 24_000 * 2)
    async with asyncio.timeout(3):
        task = asyncio.create_task(recognizer.recognize(frame(pcm, 24_000)))
        if cancel:
            while not entered.is_set() and not task.done():
                await asyncio.sleep(0)
            task.cancel()
        with pytest.raises(asyncio.CancelledError if cancel else APIError):
            await task
    assert len(requests) == 1
    request = requests[0]
    assert isinstance(request, aiohttp.ClientRequest)
    assert request.headers["Content-Type"].startswith("multipart/form-data;")
    assert int(request.headers["Content-Length"]) > len(pcm)
    file = next(part for part, _, _ in request.body if part.content_type == "audio/wav")
    assert file.size == len(pcm) + 44
    assert isinstance(file, aiohttp.payload.BytesIOPayload)
    assert file._value.closed


async def test_stt_limit_at_exact_sample_boundary(http):
    calls, replies = http
    recognizer = audio.create_platform_stt("openrouter", KEY)
    rate = 24_000
    pcm = bytes(61 * rate * 2)
    replies.append(Response(b'{"text":"complete"}', mime="application/json"))
    event = await recognizer.recognize(frame(pcm, rate))
    assert event.alternatives[0].text == "complete"
    file = calls[0][3]["data"]["file"]
    with wave.open(io.BytesIO(file.get_payload(decode=True))) as wav:
        assert wav.getnframes() == 61 * rate
    with pytest.raises(APIError, match="61"):
        await recognizer.recognize([frame(pcm, rate), frame(bytes(2), rate)])
    assert len(calls) == 1


@pytest.mark.parametrize(
    "rate,first_seconds,gap_ms,partial_queue",
    [
        (24_000, 4, 650, False),  # control at the same 32 ms window boundary
        (16_000, 64, 650, False),
        (24_000, 64, 650, False),  # entire next turn queued
        (24_000, 64, 650, True),  # first four frames of next turn queued
        (24_000, 64, 590, False),  # 10 ms of speech inside the boundary frame
        (24_000, 64, 580, False),  # 20 ms inside the boundary frame
        (24_000, 61, 650, False),  # over budget with silence, below capacity
    ],
)
async def test_continuous_queued_speech(
    http, offline_plugins, rate, first_seconds, gap_ms, partial_queue
):
    # Distinct markers catch dropped, duplicated or reordered 50 ms frames.
    second = b"".join(bytes((0, 64 + i)) * (rate // 20) for i in range(13))
    await _check_queued_turns(
        http,
        offline_plugins("openrouter"),
        rate=rate,
        first=b"\x00\x20" * (rate * first_seconds),
        gap_ms=gap_ms,
        second=second,
        third=b"\x00\x60" * (rate * 700 // 1000),
        reject_first=first_seconds >= 61,  # includes trailing silence
        partial_queue=partial_queue,
    )


@pytest.mark.parametrize("rate", [16_000, 24_000, 44_100])
async def test_saturated_prefix_with_quiet_onset_across_windows(
    http, offline_plugins, rate
):
    # The quiet marker starts before END and continues for several windows
    # after it. Some stale padding has already rolled out by the next START.
    quiet_onset = b"".join(bytes((i, 1)) * (rate // 100) for i in range(30))
    await _check_queued_turns(
        http,
        offline_plugins("siliconflow"),
        rate=rate,
        first=b"\x00\x20" * (rate * 64),
        gap_ms=430,
        second=quiet_onset + b"\x00\x40" * (rate // 2),
        third=b"\x00\x60" * (rate // 2),
        reject_first=True,
    )


def _synthetic_vowels(pitch, speed):
    """Two seconds of voiced harmonics with moving formants and a soft onset."""
    rate = 24_000
    t = np.arange(2 * rate) / rate
    f0 = pitch + 16 * np.sin(2 * np.pi * 1.1 * t) + 10 * np.sin(2 * np.pi * 3.22 * t)
    phase = np.cumsum(2 * np.pi * f0 / rate)
    position = (t * speed) % 4
    vowels = np.array(
        [
            [760, 1280, 2520],
            [370, 2220, 2740],
            [540, 1040, 2470],
            [420, 1880, 2450],
            [760, 1280, 2520],
        ]
    )
    formants = np.stack([np.interp(position, np.arange(5), f) for f in vowels.T])
    widths = np.array([[86], [100], [152]])
    weights = np.array([[1.0], [0.58], [0.23]])
    signal = np.zeros_like(t)
    for harmonic in range(1, 38):
        distances = (f0 * harmonic - formants) / widths
        gain = np.sum(np.exp(-0.5 * distances**2) * weights, axis=0)
        if harmonic == 1:
            gain += 0.45
        signal += np.sin(harmonic * phase) * gain
    signal *= 0.14 + 0.86 * np.sin(np.pi * position) ** 2
    signal *= np.clip(np.minimum(t, 2 - t) * 90, 0, 1)
    return np.rint(signal / abs(signal).max() * 14_000).astype("<i2").tobytes()


@pytest.mark.parametrize("provider", BASES)
@pytest.mark.parametrize(
    "first_ms,gap_ms",
    [
        (4_000, 600),
        (60_800, 600),  # over budget, original VAD prefix still valid
        (4_000, 620),
        (64_000, 620),  # saturated, onset already in the final inference window
        (64_000, 650),  # saturated, onset after the previous END
    ],
)
async def test_real_silero_preserves_adjacent_onset(
    http, monkeypatch, provider, first_ms, gap_ms
):
    # Use the bundled CPU ONNX model. A level threshold misses this boundary.
    monkeypatch.setattr(PluginFactory, "create_llm", lambda *args: None)
    plugins = ProviderRegistry.from_custom(ResolvedPlatformCredential(provider, KEY))
    rate = 24_000
    cycles = (first_ms + 1999) // 2000
    first = (_synthetic_vowels(133, 5) * cycles)[: first_ms * rate // 1000 * 2]
    await _check_queued_turns(
        http,
        plugins,
        rate=rate,
        first=first,
        gap_ms=gap_ms,
        second=_synthetic_vowels(204, 5),
        third=_synthetic_vowels(103, 3),
        reject_first=first_ms != 4_000,
    )


async def _check_queued_turns(
    http,
    plugins,
    *,
    rate,
    first,
    gap_ms,
    second,
    third,
    reject_first,
    partial_queue=False,
):
    from livekit_agent.agent import EchoTalkAgent, _create_agent_session

    calls, replies = http
    recognizer = plugins["stt"]
    metrics = []
    recognizer.on("metrics_collected", metrics.append)
    session = _create_agent_session()
    agent = EchoTalkAgent(
        session_id="offline", instructions="English practice", **plugins
    )
    activity = AgentActivity(agent, session)
    # Keep both real VAD streams, only stop downstream reply generation.
    errors, transcripts, turns = [], [], []

    def record_error(event):
        errors.append((event.error, len(calls), len(transcripts)))

    session.on("error", record_error)
    session.on("user_input_transcribed", transcripts.append)
    on_end = activity.on_end_of_speech

    def record_end(event):
        turns.append(event.timestamp)
        on_end(event)

    expected = ["second", "third"] if reject_first else ["first", "second", "third"]
    for word in expected:
        replies.append(
            Response(('{"text":"' + word + '"}').encode(), mime="application/json")
        )

    # Queue 50 ms frames without waiting at the utterance boundary.
    frame_bytes = 2 * (rate // 20)
    gap = bytes(rate * gap_ms // 1000 * 2)
    silence = bytes(rate * 2)
    pcm = first + gap + second + silence + third + silence
    with (
        patch.object(activity, "on_end_of_turn", return_value=False),
        patch.object(activity, "on_end_of_speech", record_end),
        patch.object(recognizer, "stream", wraps=recognizer.stream) as streams,
    ):
        # Keep the downstream hook isolated through the SDK's final drain.
        async with (
            asyncio.timeout(15),
            recognizer,
            plugins["tts"],
            aclosing(activity),
        ):
            await activity.start()
            for offset in range(0, len(pcm), frame_bytes):
                if partial_queue and offset == len(first) + len(gap) + 4 * frame_bytes:
                    while not errors:
                        await asyncio.sleep(0.005)
                activity.push_audio(frame(pcm[offset : offset + frame_bytes], rate))
            while len(turns) < 3 or len(transcripts) < len(expected):
                await asyncio.sleep(0.005)
        assert streams.call_count == 1
    assert len(turns) == 3
    assert len(errors) == int(reject_first)
    if reject_first:
        error, uploads, finals = errors[0]
        assert isinstance(error.error, audio.SpeechLimitError)
        assert error.recoverable and not error.error.retryable
        assert uploads == finals == 0
    assert [event.transcript for event in transcripts if event.is_final] == expected
    assert len(calls) == len(metrics) == len(expected)
    for call, metric, valid in zip(
        calls[-2:], metrics[-2:], [second, third], strict=True
    ):
        options = check_call(call, recognizer.provider, "transcriptions")
        with wave.open(
            io.BytesIO(options["data"]["file"].get_payload(decode=True))
        ) as wav:
            actual = wav.readframes(wav.getnframes())
            assert wav.getframerate() == rate
            assert metric.audio_duration == pytest.approx(wav.getnframes() / rate)
            start = actual.find(valid)
            if start < 0:
                # A matched suffix distinguishes a missing onset from other damage.
                midpoint = len(valid) // 4 * 2
                suffix = actual.find(valid[midpoint:])
                if 0 <= suffix < midpoint:
                    pytest.fail(f"Missing {(midpoint - suffix) // 2} onset samples")
                pytest.fail("Incomplete or altered audio")
            assert start % 2 == 0
            assert not any(actual[:start]) and not any(actual[start + len(valid) :])


@pytest.mark.parametrize("cancel", [False, True])
async def test_queued_limits_do_not_mask_auth_or_cancellation(
    http, offline_plugins, cancel
):
    calls, replies = http
    plugins = offline_plugins("siliconflow")
    recognizer = plugins["stt"]
    errors, metrics = [], []
    recognizer.on("error", errors.append)
    recognizer.on("metrics_collected", metrics.append)
    response = (
        Response(asyncio.Event(), mime="application/json")
        if cancel
        else Response(status=401)
    )
    replies.append(response)
    loud = frame(b"\x00\x20" * 512)
    quiet = frame(bytes(1024))
    short = frame(b"\x00\x40" * 512)
    async with (
        asyncio.timeout(10),
        recognizer,
        plugins["tts"],
        recognizer.stream() as stream,
    ):
        for part in ([loud] * 2000 + [quiet] * 20) * 2 + [short] * 20 + [quiet] * 30:
            stream.push_frame(part)
        if cancel:
            while not response.read:
                await asyncio.sleep(0.005)
        else:
            stream.end_input()
            with pytest.raises(APIStatusError) as raised:
                async for event in stream:
                    assert event.type != stt.SpeechEventType.FINAL_TRANSCRIPT
            auth = errors.pop()
            assert auth.error is raised.value and auth.error.status_code == 401
            assert not auth.recoverable
            code, _ = AgentErrorMapper.classify_runtime_error(
                auth, auth.error, is_custom=True
            )
            assert code == "ERR_CUSTOM_RUNTIME_AUTH"
    assert len(errors) == 2 and not metrics
    assert all(
        isinstance(e.error, audio.SpeechLimitError) and e.recoverable for e in errors
    )
    assert all(e.error.__traceback__ is None for e in errors)
    assert len(calls) == 1 and response.closed
    options = check_call(calls[0], "siliconflow", "transcriptions")
    with wave.open(io.BytesIO(options["data"]["file"].get_payload(decode=True))) as wav:
        data = wav.readframes(wav.getnframes())
        assert data.count(b"\x00\x40") == 20 * 512
        assert b"\x00\x20" not in data


def test_non_platform_calls_keep_default_silero(monkeypatch):
    settings = SimpleNamespace(
        DEFAULT_LLM_PROVIDER="siliconflow",
        DEFAULT_LLM_MODEL="offline",
        SILICONFLOW_API_KEY=KEY,
        DEEPGRAM_API_KEY=KEY,
        CARTESIA_API_KEY=KEY,
    )
    monkeypatch.setattr("livekit_agent.plugin_factory._get_settings", lambda: settings)
    monkeypatch.setattr(onnx_model, "new_inference_session", lambda *a, **kw: None)
    monkeypatch.setattr(PluginFactory, "create_llm", lambda *args, **kw: None)
    monkeypatch.setattr(PluginFactory, "create_stt", lambda provider, key: provider)
    monkeypatch.setattr(PluginFactory, "create_tts", lambda provider, key: provider)
    advanced = ResolvedCustomCredentials(
        "deepgram", "siliconflow", "cartesia", KEY, KEY, KEY, "offline"
    )
    with (
        patch.object(silero.VAD, "load", wraps=silero.VAD.load) as load,
        patch.object(silero.VAD, "update_options") as update,
    ):
        for plugins in (
            ProviderRegistry.from_system_defaults(),
            ProviderRegistry.from_custom(advanced),
        ):
            assert plugins["stt"] == "deepgram" and plugins["tts"] == "cartesia"
            assert isinstance(plugins["vad"], silero.VAD)
        assert load.call_count == 2
        assert all(not call.args and not call.kwargs for call in load.call_args_list)
        update.assert_not_called()


def emit_limit(agent, error=None):
    agent.stt.emit(
        "error",
        stt.STTError(
            timestamp=1,
            label=agent.stt.label,
            recoverable=True,
            error=error or audio.SpeechLimitError("private", retryable=False),
        ),
    )


@pytest.mark.parametrize("identity", ["learner", "learner:8", "other"])
async def test_notice_requires_current_linked_owner(offline_plugins, identity):
    plugins = offline_plugins("openrouter")
    agent, job = await bind_platform_room(plugins, identity=identity)
    room = job.ctx.room
    publish = room.local_participant.publish_data
    async with plugins["stt"], plugins["tts"]:
        emit_limit(agent, APIError("ordinary error"))
        async with audio.create_platform_stt("openrouter", KEY) as other:
            job.agent_session.emit(
                "error",
                ErrorEvent(
                    source=other,
                    error=stt.STTError(
                        timestamp=1,
                        label=other.label,
                        recoverable=True,
                        error=audio.SpeechLimitError("private", retryable=False),
                    ),
                ),
            )
        await asyncio.sleep(0)
        publish.assert_not_called()
        emit_limit(agent)
        await asyncio.sleep(0)
        assert publish.await_count == int(identity != "other")
        publish.reset_mock()
        emit_limit(agent)
        # A replacement between the event and the async send must not receive it.
        replacement = SimpleNamespace(identity=identity)
        room.remote_participants[identity] = replacement
        job.agent_session.room_io.linked_participant = replacement
        await asyncio.sleep(0)
        emit_limit(agent)
        await asyncio.sleep(0)
        publish.assert_not_called()
        await job.close()
        emit_limit(agent)
        await asyncio.sleep(0)
        publish.assert_not_called()
        job._send_error_fn.assert_not_called()
        room.disconnect.assert_not_called()


@pytest.mark.parametrize(
    "exit_event", ["shutdown", "participant_disconnected", "disconnected"]
)
async def test_notice_delivery_is_bounded_and_cancelled(
    offline_plugins, caplog, exit_event
):
    plugins = offline_plugins("openrouter")
    agent, job = await bind_platform_room(plugins)
    publish = job.ctx.room.local_participant.publish_data
    async with plugins["stt"], plugins["tts"]:
        publish.side_effect = RuntimeError("private-delivery-error")
        emit_limit(agent)
        await asyncio.sleep(0)

        async def blocked(*args, **kwargs):
            await asyncio.Event().wait()

        publish.side_effect = blocked
        job.NOTICE_TIMEOUT_SECONDS = 0.01
        emit_limit(agent)
        async with asyncio.timeout(1):
            await asyncio.wait(job.error_tasks)
            await asyncio.sleep(0)
        assert not job.error_tasks
        job.NOTICE_TIMEOUT_SECONDS = 30
        emit_limit(agent)
        await asyncio.sleep(0)
        assert [call.args[0] for call in publish.await_args_list] == [
            b"PA_current:1",
            b"PA_current:2",
            b"PA_current:3",
        ]
        async with asyncio.timeout(1):
            if exit_event != "shutdown":
                job.ctx.room.events.emit(
                    exit_event, job.agent_session.room_io.linked_participant
                )
                await asyncio.wait(job.error_tasks)
                emit_limit(agent)
                await asyncio.sleep(0)
                assert publish.await_count == 3
            await job.close()
        assert not job.error_tasks
        job._send_error_fn.assert_not_called()
        job.ctx.room.disconnect.assert_not_called()
        assert "private-delivery-error" not in caplog.text


async def test_limit_notice_binds_sid_before_async_send(offline_plugins):
    plugins = offline_plugins("openrouter")
    agent, job = await bind_platform_room(plugins)
    local = job.ctx.room.local_participant
    async with plugins["stt"], plugins["tts"]:
        for sid in ("", None, "PA_bad:1", "PA_x\n", "a" * 129, "非 ASCII"):
            local.sid = sid
            emit_limit(agent)
            await asyncio.sleep(0)
        local.sid = "PA_old"
        emit_limit(agent)
        local.sid = "PA_new"
        await asyncio.sleep(0)
        local.publish_data.assert_not_called()
        emit_limit(agent)
        await asyncio.sleep(0)
        local.publish_data.assert_awaited_once_with(
            b"PA_new:2",
            reliable=True,
            destination_identities=["learner:7"],
            topic="echotalk.speech_limit.v2",
        )
        await job.close()
        job._send_error_fn.assert_not_called()
