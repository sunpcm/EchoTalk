"""按句识别、按句输入并流式输出 PCM。分句和中断交给 Agent 默认节点。"""

from __future__ import annotations

import asyncio
import io
import json
import math
import time
from collections import deque
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import aclosing
from dataclasses import dataclass, field, replace
from types import MappingProxyType
from typing import Final

import aiohttp
from livekit import rtc
from livekit.agents import (
    DEFAULT_API_CONNECT_OPTIONS,
    NOT_GIVEN,
    APIConnectionError,
    APIConnectOptions,
    APIError,
    APIStatusError,
    APITimeoutError,
    NotGivenOr,
    stt,
    tts,
    utils,
    vad,
)

from agent_analysis_contract import SAFE_ERROR_MESSAGES, KnownAgentErrorCode
from livekit_agent.plugin_errors import PluginInitError
from provider_catalog import LLM_PROVIDER_CATALOG


@dataclass(frozen=True, slots=True)
class AudioProfile:
    provider: str
    base_url: str
    stt_model: str
    tts_model: str
    voice: str


PLATFORM_AUDIO_PROFILES: Final = MappingProxyType(
    {
        "siliconflow": AudioProfile(
            provider="siliconflow",
            base_url=LLM_PROVIDER_CATALOG["siliconflow"].base_url,
            stt_model="FunAudioLLM/SenseVoiceSmall",
            tts_model="FunAudioLLM/CosyVoice2-0.5B",
            voice="FunAudioLLM/CosyVoice2-0.5B:alex",
        ),
        "openrouter": AudioProfile(
            provider="openrouter",
            base_url=LLM_PROVIDER_CATALOG["openrouter"].base_url,
            stt_model="openai/whisper-1",
            tts_model="microsoft/mai-voice-2.1-flash",
            voice="en-US-Harper:MAI-Voice-2.1-Flash",
        ),
    }
)
PCM_SAMPLE_RATE: Final = 24_000
# Includes the VAD pre-roll and trailing silence. Keep the Silero buffer
# strictly larger so even a saturated buffer is rejected before upload.
MAX_STT_SECONDS: Final = 61
# Silero's default pre-roll is shorter than its 550 ms end-of-speech silence.
_PRE_ROLL_SECONDS: Final = 0.5
_MAX_WAV_BYTES = 6 * 1024 * 1024
_MAX_JSON_BYTES = 64 * 1024
_MAX_TEXT_BYTES = 4096
_MAX_PCM_BYTES = 120 * PCM_SAMPLE_RATE * 2


@dataclass(frozen=True, slots=True)
class _Endpoint:
    profile: AudioProfile
    key: str = field(repr=False)

    async def post[T](
        self,
        options: APIConnectOptions,
        read: Callable[[aiohttp.ClientResponse], Awaitable[T]],
        *,
        form: aiohttp.FormData | None = None,
        speech: dict[str, object] | None = None,
    ) -> T:
        path = "transcriptions" if form is not None else "speech"
        # Scope the connection to this request, including cancellation by the SDK.
        timeout = aiohttp.ClientTimeout(
            total=60, connect=options.timeout, sock_read=options.timeout
        )
        try:
            async with (
                aiohttp.ClientSession(
                    timeout=timeout,
                    trust_env=False,
                    auto_decompress=False,
                    cookie_jar=aiohttp.DummyCookieJar(),
                ) as client,
                client.post(
                    f"{self.profile.base_url}/audio/{path}",
                    headers={
                        "Authorization": f"Bearer {self.key}",
                        "Accept-Encoding": "identity",
                    },
                    allow_redirects=False,
                    data=form,
                    json=speech,
                ) as response,
            ):
                if response.status != 200:
                    # LiveKit silently discards HTTP 499. Only task cancellation
                    # means the caller actually interrupted this request.
                    if response.status == 499:
                        raise APIConnectionError(retryable=False)
                    raise APIStatusError(
                        "Audio request rejected",
                        status_code=response.status,
                        retryable=False,
                    )
                if response.headers.get("Content-Encoding", "identity") != "identity":
                    raise APIError(
                        "Unexpected audio response encoding", retryable=False
                    )
                # Consume here: raising from an async context manager's __aexit__
                # could retain the original response exception as __context__.
                return await read(response)
        except APIError:
            raise
        except TimeoutError:
            error = APITimeoutError(retryable=False)
        except Exception:
            # Never chain transport exceptions, response bodies or JSON excerpts.
            error = APIConnectionError("Invalid audio response", retryable=False)
        raise error


def _endpoint(
    provider: str, api_key: str, unsupported: KnownAgentErrorCode
) -> _Endpoint:
    if not isinstance(provider, str) or provider not in PLATFORM_AUDIO_PROFILES:
        raise PluginInitError(unsupported.value, SAFE_ERROR_MESSAGES[unsupported.value])
    if (
        not isinstance(api_key, str)
        or not api_key
        or not api_key.isascii()
        or not api_key.isprintable()
        or " " in api_key
    ):
        code = KnownAgentErrorCode.CUSTOM_KEY_INVALID.value
        raise PluginInitError(code, SAFE_ERROR_MESSAGES[code])
    return _Endpoint(PLATFORM_AUDIO_PROFILES[provider], api_key)


def create_platform_stt(provider: str, api_key: str) -> stt.STT:
    return PlatformSTT(
        _endpoint(provider, api_key, KnownAgentErrorCode.UNSUPPORTED_STT_PROVIDER)
    )


def create_platform_tts(provider: str, api_key: str) -> tts.TTS:
    return _PlatformTTS(
        _endpoint(provider, api_key, KnownAgentErrorCode.UNSUPPORTED_TTS_PROVIDER)
    )


class SpeechLimitError(APIError):
    """Reject one utterance without retrying it or ending the session."""


def _wav(buffer: utils.AudioBuffer) -> bytes:
    frames = buffer if isinstance(buffer, list) else [buffer]
    if not frames:
        raise APIError("Missing speech frames", retryable=False)
    rate = frames[0].sample_rate
    samples = 0
    for frame in frames:
        samples += frame.samples_per_channel
        if (
            not 8_000 <= rate <= 48_000
            or frame.sample_rate != rate
            or frame.num_channels != 1
            or frame.samples_per_channel <= 0
            or frame.data.nbytes != frame.samples_per_channel * 2
        ):
            raise APIError("Invalid speech frames", retryable=False)
        if samples > MAX_STT_SECONDS * rate:
            raise SpeechLimitError(
                f"Speech segment exceeds {MAX_STT_SECONDS} seconds", retryable=False
            )
        if 44 + samples * 2 > _MAX_WAV_BYTES:
            raise SpeechLimitError("Speech file too large", retryable=False)
    # Preserve the original signed PCM, including pauses and restarts.
    return rtc.combine_audio_frames(buffer).to_wav_bytes()


async def _chunks(response: aiohttp.ClientResponse, limit: int) -> AsyncIterator[bytes]:
    total = 0
    if response.content_length is not None and response.content_length > limit:
        raise APIError("Audio response too large", retryable=False)
    async for chunk in response.content.iter_chunked(16 * 1024):
        total += len(chunk)
        if total > limit:
            raise APIError("Audio response too large", retryable=False)
        yield chunk


async def _transcript(response: aiohttp.ClientResponse) -> str:
    if response.content_type != "application/json":
        raise APIError("Expected transcription JSON", retryable=False)
    body = bytearray()
    async for chunk in _chunks(response, _MAX_JSON_BYTES):
        body.extend(chunk)
    result = json.loads(body)
    if (
        not isinstance(result, dict)
        or "error" in result
        or not isinstance(result.get("text"), str)
    ):
        raise APIError("Invalid transcription", retryable=False)
    text = result["text"].strip()
    text.encode("utf-8")  # Reject invalid surrogate escapes inside the boundary.
    return text


class PlatformSTT(stt.STT):
    def __init__(self, endpoint: _Endpoint) -> None:
        super().__init__(
            capabilities=stt.STTCapabilities(streaming=False, interim_results=False)
        )
        self._endpoint = endpoint
        self._detector: vad.VAD | None = None

    def bind_vad(self, detector: vad.VAD) -> None:
        if self._detector is not None:
            raise RuntimeError("Speech detector already bound")
        self._detector = detector
        self.capabilities.streaming = True

    def stream(
        self,
        *,
        language: NotGivenOr[str] = NOT_GIVEN,
        conn_options: APIConnectOptions = DEFAULT_API_CONNECT_OPTIONS,
    ) -> stt.RecognizeStream:
        if self._detector is None:
            return super().stream(language=language, conn_options=conn_options)
        return _PlatformStream(self, self._detector, conn_options)

    @property
    def provider(self) -> str:
        return self._endpoint.profile.provider

    @property
    def model(self) -> str:
        return self._endpoint.profile.stt_model

    async def recognize(
        self,
        buffer: utils.AudioBuffer,
        *,
        language: NotGivenOr[str] = NOT_GIVEN,
        conn_options: APIConnectOptions = DEFAULT_API_CONNECT_OPTIONS,
    ) -> stt.SpeechEvent:
        # 1.6.10 STT.recognize retries even non-retryable errors and wraps
        # 401/403. Keep SDK events and metrics without replaying paid uploads.
        return await super().recognize(
            buffer, language=language, conn_options=replace(conn_options, max_retry=0)
        )

    async def _recognize_impl(
        self,
        buffer: utils.AudioBuffer,
        *,
        language: NotGivenOr[str] = NOT_GIVEN,
        conn_options: APIConnectOptions,
    ) -> stt.SpeechEvent:
        return await self._transcribe(buffer, conn_options)

    async def _transcribe(
        self, buffer: utils.AudioBuffer, conn_options: APIConnectOptions
    ) -> stt.SpeechEvent:
        # The batch and stream SDK entry points each report their own usage
        # and errors. Share the HTTP operation without nesting those wrappers.
        form = aiohttp.FormData()
        form.add_field("model", self.model)
        if self.provider == "openrouter":
            form.add_field("language", "en")
        # aiohttp streams BytesIO in chunks and leaves closing it to the caller.
        with io.BytesIO(_wav(buffer)) as upload:
            form.add_field(
                "file", upload, filename="speech.wav", content_type="audio/wav"
            )
            text = await self._endpoint.post(conn_options, _transcript, form=form)
        return stt.SpeechEvent(
            type=stt.SpeechEventType.FINAL_TRANSCRIPT,
            request_id=utils.shortuuid(),
            alternatives=[stt.SpeechData(language="en", text=text)] if text else [],
        )


class _PlatformStream(stt.RecognizeStream):
    """Keep the VAD and its queued input alive across local per-turn errors.

    The default StreamAdapter exits on any recognition exception. Use the SDK
    plugin channels for input and output, leaving the agent pump untouched.
    """

    def __init__(
        self, recognizer: PlatformSTT, detector: vad.VAD, options: APIConnectOptions
    ) -> None:
        super().__init__(stt=recognizer, conn_options=replace(options, max_retry=0))
        self._recognizer = recognizer
        self._detector = detector
        self._options = options

    async def _run(self) -> None:
        async with aclosing(self._detector.stream()) as stream:

            async def forward() -> None:
                async for item in self._input_ch:
                    if isinstance(item, rtc.AudioFrame):
                        stream.push_frame(item)
                    else:
                        stream.flush()
                stream.end_input()

            tasks = [
                asyncio.create_task(forward()),
                asyncio.create_task(self._consume(stream)),
            ]
            try:
                await asyncio.gather(*tasks)
            finally:
                await utils.aio.cancel_and_wait(*tasks)

    async def _consume(self, stream: vad.VADStream) -> None:
        # INFERENCE_DONE still carries real PCM when Silero's speech buffer
        # is full. Its last window can already contain the next soft onset.
        interval = self._detector.capabilities.update_interval
        recent: deque[rtc.AudioFrame] = deque(
            maxlen=math.ceil(_PRE_ROLL_SECONDS / interval)
        )
        pre_roll: memoryview | None = None
        fresh_samples = 0
        async for event in stream:
            if event.type == vad.VADEventType.INFERENCE_DONE:
                recent.extend(event.frames)
                if pre_roll is not None:
                    fresh_samples += sum(f.samples_per_channel for f in event.frames)
                continue
            if event.type == vad.VADEventType.START_OF_SPEECH:
                self._event_ch.send_nowait(
                    stt.SpeechEvent(stt.SpeechEventType.START_OF_SPEECH)
                )
                continue
            if event.type != vad.VADEventType.END_OF_SPEECH:
                continue

            self._event_ch.send_nowait(
                stt.SpeechEvent(stt.SpeechEventType.END_OF_SPEECH)
            )
            try:
                await self._recognize_turn(event.frames, pre_roll, fresh_samples)
                pre_roll = None
            except SpeechLimitError as error:
                # Only the trailing VAD silence is eligible for the next
                # prefix. Never source it from the rejected speech buffer.
                rate = event.frames[0].sample_rate
                count = int(min(event.silence_duration, _PRE_ROLL_SECONDS) * rate)
                pre_roll = rtc.combine_audio_frames(list(recent)).data
                pre_roll = pre_roll[max(0, len(pre_roll) - count) :]
                fresh_samples = 0
                # Report the rejected turn once. Don't retain its audio in a
                # traceback or raise through the SDK's stream reconnect loop.
                self._recognizer.emit(
                    "error",
                    stt.STTError(
                        timestamp=time.time(),
                        label=self._recognizer.label,
                        error=error.with_traceback(None),
                        recoverable=True,
                    ),
                )
            recent.clear()

    async def _recognize_turn(
        self,
        frames: list[rtc.AudioFrame],
        pre_roll: memoryview | None,
        fresh_samples: int,
    ) -> None:
        # Silero normally emits one complete mono frame. Avoid copying it.
        frame = frames[0] if len(frames) == 1 else rtc.combine_audio_frames(frames)
        if pre_roll is not None and fresh_samples < frame.samples_per_channel:
            # Only the part before the last END can be stale. Preserve the
            # original length, any real pre-roll and all post-END samples.
            overlap = frame.samples_per_channel - fresh_samples
            if overlap > len(pre_roll):
                raise APIError("Incomplete speech pre-roll", retryable=False)
            prefix = pre_roll[-overlap:]
            if frame.data[:overlap] != prefix:
                frame = rtc.AudioFrame(
                    b"".join((prefix, frame.data[overlap:])),
                    frame.sample_rate,
                    1,
                    frame.samples_per_channel,
                )

        result = await self._recognizer._transcribe(frame, self._options)
        self._event_ch.send_nowait(
            stt.SpeechEvent(
                stt.SpeechEventType.RECOGNITION_USAGE,
                request_id=result.request_id,
                recognition_usage=stt.RecognitionUsage(audio_duration=frame.duration),
            )
        )
        if result.alternatives:
            self._event_ch.send_nowait(result)


class _PlatformTTS(tts.TTS):
    def __init__(self, endpoint: _Endpoint) -> None:
        super().__init__(
            capabilities=tts.TTSCapabilities(streaming=True, aligned_transcript=True),
            sample_rate=PCM_SAMPLE_RATE,
            num_channels=1,
        )
        self._endpoint = endpoint
        # The default node would create a fresh adapter (and permanent metrics
        # listener) per turn. Own one per voice; synthesize still emits errors
        # on this same public instance, which AgentSession subscribes to.
        self._sentences = tts.StreamAdapter(tts=self)

    def stream(
        self, *, conn_options: APIConnectOptions = DEFAULT_API_CONNECT_OPTIONS
    ) -> tts.SynthesizeStream:
        return self._sentences.stream(conn_options=conn_options)

    async def aclose(self) -> None:
        await self._sentences.aclose()

    @property
    def provider(self) -> str:
        return self._endpoint.profile.provider

    @property
    def model(self) -> str:
        return self._endpoint.profile.tts_model

    def synthesize(
        self,
        text: str,
        *,
        conn_options: APIConnectOptions = DEFAULT_API_CONNECT_OPTIONS,
    ) -> tts.ChunkedStream:
        return _SpeechStream(tts=self, input_text=text, conn_options=conn_options)


class _SpeechStream(tts.ChunkedStream):
    _tts: _PlatformTTS

    async def _run(self, output_emitter: tts.AudioEmitter) -> None:
        text = self.input_text
        if (
            len(text) > _MAX_TEXT_BYTES
            or not text.strip()
            or any(0xD800 <= ord(char) <= 0xDFFF for char in text)
            or len(text.encode("utf-8")) > _MAX_TEXT_BYTES
        ):
            raise APIError("Invalid synthesis input", retryable=False)

        endpoint = self._tts._endpoint
        speech: dict[str, object] = {
            "model": self._tts.model,
            "voice": endpoint.profile.voice,
            "input": text,
            "response_format": "pcm",
        }
        if self._tts.provider == "siliconflow":
            speech.update(stream=True, sample_rate=PCM_SAMPLE_RATE)
        # OpenRouter returns raw audio by default. No SSE or sample-rate override.

        async def emit_pcm(response: aiohttp.ClientResponse) -> None:
            if response.content_type != "audio/pcm" and not (
                self._tts.provider == "siliconflow"
                and response.content_type == "application/octet-stream"
                and "Content-Type" in response.headers
            ):
                raise APIError("Expected PCM audio", retryable=False)
            output_emitter.initialize(
                request_id=utils.shortuuid(),
                sample_rate=PCM_SAMPLE_RATE,
                num_channels=1,
                mime_type="audio/pcm",
            )
            # A delayed stream can trigger an SDK flush between chunks.
            # Never hand it half a sample, even on odd HTTP boundaries.
            tail = b""
            received = False
            async for chunk in _chunks(response, _MAX_PCM_BYTES):
                data = tail + chunk
                aligned = len(data) - len(data) % 2
                tail = data[aligned:]
                if aligned:
                    output_emitter.push(data[:aligned])
                    received = True
            # Catch empty output before LiveKit embeds input_text in its error.
            if not received or tail:
                raise APIError("Missing or incomplete PCM audio", retryable=False)

        await endpoint.post(self._conn_options, emit_pcm, speech=speech)
