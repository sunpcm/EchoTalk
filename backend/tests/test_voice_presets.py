"""Offline HTTP, credential isolation, admission and Agent regressions."""

import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, call, patch

import pytest
from cryptography.fernet import Fernet
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient

from database import get_db
from livekit_agent.agent import _build_custom_plugins
from livekit_agent.credential_resolver import CredentialResolver
from livekit_agent.log_redaction import redact_text
from livekit_agent.plugin_factory import PluginFactory, PluginInitError
from main import app
from models.user import (
    LLMProvider,
    STTProvider,
    SubscriptionTier,
    TTSProvider,
    UserSettings,
)
from routers import health
from services.session_admission import verify_session_admission
from services.validation_service import (
    ProviderValidationResult,
    ProviderValidationService,
)
from utils import crypto
from utils.crypto import decrypt_api_key as read_fixture_key
from voice_presets import PLATFORM_MODELS

URL = "/api/user/settings"
CUSTOM = dict(
    is_custom_mode=True,
    voice_preset="custom",
    stt_provider="deepgram",
    llm_provider="siliconflow",
    tts_provider="cartesia",
)
PAIRS = [("siliconflow", "openrouter"), ("openrouter", "siliconflow")]


def test_voice_write_contract_declares_sanitized_failures():
    responses = app.openapi()["paths"][URL]["put"]["responses"]
    for status, schema in (
        ("409", "SettingsConflictResponse"),
        ("422", "SettingsValidationResponse"),
    ):
        content = responses[status]["content"]["application/json"]
        assert content["schema"] == {"$ref": f"#/components/schemas/{schema}"}


def preset(provider, key=None):
    return dict(is_custom_mode=True, voice_preset=provider, platform_key=key)


def custom_row():
    return UserSettings(
        user_id=uuid.uuid4(),
        theme="warm",
        voice_preset="custom",
        voice_revision=0,
        is_custom_mode=True,
        is_custom_verified=True,
        platform_is_valid=False,
        stt_provider=STTProvider.deepgram,
        llm_provider=LLMProvider.siliconflow,
        tts_provider=TTSProvider.cartesia,
        llm_model="retained-model",
        stt_is_valid=True,
        llm_is_valid=True,
        tts_is_valid=True,
        encrypted_stt_key="old-stt",
        encrypted_llm_key="old-llm",
        encrypted_tts_key="old-tts",
        stt_key_version="old",
        llm_key_version="old",
        tts_key_version="old",
    )


def platform_row(provider):
    row = custom_row()
    row.voice_preset = provider
    row.platform_is_valid = True
    row.encrypted_platform_key = "platform-cipher"
    row.platform_key_version = "platform-version"
    return row


@pytest.fixture
def state(monkeypatch):
    owner = SimpleNamespace(
        settings=custom_row(), subscription_tier=SubscriptionTier.pro
    )
    db = AsyncMock()
    db.add = MagicMock(side_effect=lambda row: setattr(owner, "settings", row))

    def execute(stmt):
        result = MagicMock()
        result.scalar_one_or_none.return_value = (
            owner.settings if "FROM user_settings" in str(stmt) else owner
        )
        return result

    db.execute.side_effect = execute
    monkeypatch.setitem(app.dependency_overrides, get_db, lambda: db)
    key = Fernet(Fernet.generate_key())
    monkeypatch.setattr(crypto, "_get_fernet", lambda version: key)
    monkeypatch.setattr(crypto.settings, "ACTIVE_CREDENTIAL_KEY_VERSION", "test-v2")
    check = AsyncMock(return_value=ProviderValidationResult(True, "verified"))
    monkeypatch.setattr(ProviderValidationService, "validate_llm_key", check)
    with (
        patch("utils.crypto.decrypt_api_key", side_effect=AssertionError) as decrypt,
        patch(
            "services.user_settings_service.decrypt_api_key", side_effect=AssertionError
        ) as service_decrypt,
        patch("aiohttp.ClientSession.get", side_effect=AssertionError) as network,
    ):
        yield owner, db, check
        decrypt.assert_not_called()
        service_decrypt.assert_not_called()
        network.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("first,second", PAIRS)
async def test_platform_lifecycle_and_independent_get(state, first, second):
    owner, db, check = state
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        missing = await client.put(URL, json=preset(first))
        assert missing.status_code == 422
        check.assert_not_awaited()
        response = await client.put(URL, json=preset(first, "  platform-secret  "))
        assert response.status_code == 200
        check.assert_awaited_once_with(first, "platform-secret")
        row = owner.settings
        assert row.platform_key_version == "test-v2"
        assert (
            read_fixture_key(
                row.encrypted_platform_key, row.platform_key_version
            ).plaintext
            == "platform-secret"
        )
        assert row.encrypted_llm_key == "old-llm" and row.llm_key_version == "old"
        assert row.encrypted_stt_key == "old-stt" and row.encrypted_tts_key == "old-tts"

        # Load a distinct object containing only the persisted mapped columns.
        owner.settings = UserSettings(
            **{c.name: getattr(row, c.name) for c in UserSettings.__table__.columns}
        )
        fetched = await client.get(URL)
        assert fetched.status_code == 200 and fetched.json() == response.json()
        data = fetched.json()
        assert data["voice_revision"] == 1
        assert data["voice_preset"] == first and data["has_platform_key"]
        assert data["is_custom_verified"] and data["platform_status"] == "verified"
        assert (
            data["llm_model"] == "retained-model"
            and data["llm_provider"] == "siliconflow"
        )
        for value in (
            "platform-secret",
            "old-llm",
            "test-v2",
            row.encrypted_platform_key,
        ):
            assert value not in fetched.text
        assert (
            not {"platform_key", "encrypted_platform_key", "platform_key_version"}
            & data.keys()
        )

        before = vars(owner.settings).copy()
        for body in (
            preset(second),
            {"is_custom_mode": True},
            {"llm_model": "stale"},
            {"llm_provider": "openrouter", "llm_key": "stale"},
            {"platform_key": "unbound"},
            dict(preset(first), llm_key="mixed"),
            dict(CUSTOM, platform_key="mixed"),
            {"voice_preset": "custom", "is_custom_mode": True},
            {"is_custom_mode": False, "platform_key": "mixed"},
        ):
            response = await client.put(URL, json=dict(body, voice_revision=1))
            assert response.status_code == 422
            assert vars(owner.settings) == before
        assert check.await_count == 1
        check.return_value = ProviderValidationResult(False, "auth_error")
        failed = await client.put(
            URL, json=dict(preset(second, "failed-key"), voice_revision=1)
        )
        assert failed.status_code == 422
        assert failed.json()["detail"]["providers"] == {"platform": "auth_error"}
        assert vars(owner.settings) == before

        for body, expected_revision in (
            ({"theme": "dark"}, 1),
            ({"is_custom_mode": False, "voice_revision": 1}, 2),
            (dict(preset(first), voice_revision=2), 3),
        ):
            saved = await client.put(URL, json=body)
            assert (
                saved.status_code == 200
                and saved.json()["voice_revision"] == expected_revision
            )
            assert owner.settings.encrypted_platform_key == row.encrypted_platform_key
        assert owner.settings.is_custom_mode and owner.settings.theme == "dark"
        assert check.await_count == 2

        check.return_value = ProviderValidationResult(True, "verified")
        assert (
            await client.put(
                URL, json=dict(preset(second, "second-key"), voice_revision=3)
            )
        ).status_code == 200
        assert owner.settings.voice_preset == second
        assert (
            read_fixture_key(owner.settings.encrypted_platform_key, "test-v2").plaintext
            == "second-key"
        )
        switched = await client.put(URL, json=dict(CUSTOM, voice_revision=4))
        assert switched.json()["voice_revision"] == 5
        assert switched.status_code == 200 and switched.json()["is_custom_verified"]
        assert switched.json()["platform_status"] == "unconfigured"
        assert owner.settings.voice_preset == "custom"
        assert owner.settings.encrypted_platform_key is None
        assert (
            owner.settings.platform_key_version is None
            and owner.settings.platform_is_valid is False
        )
        assert owner.settings.encrypted_llm_key == "old-llm"
        assert check.await_args_list == [
            call(first, "platform-secret"),
            call(second, "failed-key"),
            call(second, "second-key"),
        ]


@pytest.mark.asyncio
async def test_first_save_locks_owner_and_reloads_settings(state):
    owner, db, check = state
    owner.settings = None

    # Simulate ORM defaults applied on flush.
    async def flush():
        owner.settings.theme = "warm"

    db.flush.side_effect = flush
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        initial = (await client.get(URL)).json()
        assert initial["voice_preset"] == "custom" and initial["voice_revision"] == 0
        db.execute.reset_mock()
        response = await client.put(URL, json=preset("openrouter", "first-key"))
        assert response.status_code == 200
        assert response.json()["voice_revision"] == 1
        assert response.json()["has_llm_key"] is False
        assert owner.settings.encrypted_llm_key is None
        check.assert_awaited_once_with("openrouter", "first-key")
        db.add.assert_called_once_with(owner.settings)
        assert db.execute.await_count == 2
        for invocation, table in zip(
            db.execute.await_args_list, ("users", "user_settings"), strict=True
        ):
            statement = invocation.args[0]
            assert f"FROM {table}" in str(statement) and "FOR UPDATE" in str(statement)
            assert statement.get_execution_options()["populate_existing"] is True
        assert (
            await client.put(URL, json=dict(CUSTOM, voice_revision=1))
        ).status_code == 422
        assert owner.settings.voice_preset == "openrouter"


@pytest.mark.asyncio
@pytest.mark.parametrize("first,second", PAIRS)
async def test_stale_key_only_write_never_infers_destination(state, first, second):
    owner, db, check = state
    owner.settings.llm_provider = LLMProvider(first)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        changed = await client.put(
            URL,
            json={
                "is_custom_mode": True,
                "voice_preset": "custom",
                "voice_revision": 0,
                "llm_provider": second,
                "llm_key": "second-key",
                "llm_model": "retained-model",
            },
        )
        assert changed.status_code == 200 and changed.json()["llm_model"] is None
        before = vars(owner.settings).copy()
        for payload in (
            {"llm_key": "old-client"},
            {"llm_key": "old-client", "llm_provider": None},
            {"llm_provider": first},
        ):
            response = await client.put(URL, json=dict(payload, voice_revision=1))
            assert response.status_code == 422 and "old-client" not in response.text
            assert vars(owner.settings) == before
        check.assert_awaited_once_with(second, "second-key")
        check.return_value = ProviderValidationResult(False, "auth_error")
        failed = await client.put(
            URL,
            json=dict(
                CUSTOM,
                llm_provider=first,
                llm_key="failed-key",
                theme="dark",
                voice_revision=1,
            ),
        )
        assert failed.status_code == 422 and vars(owner.settings) == before
        check.assert_awaited_with(first, "failed-key")
        unchanged = await client.put(
            URL, json={"llm_provider": second, "voice_revision": 1}
        )
        assert unchanged.status_code == 200 and check.await_count == 2


@pytest.mark.asyncio
async def test_invalid_settings_never_echo_input(state):
    owner, db, check = state
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        for payload in (
            {"platform_key": {"canary": 1}},
            {"voice_revision": "canary"},
            {"voice_revision": 1.5},
            {"voice_revision": True},
            {"voice_revision": None},
            {"voice_revision": -1},
            dict(CUSTOM, is_custom_mode="true", llm_key="canary"),
            dict(CUSTOM, is_custom_mode=1, llm_key="canary"),
            preset("siliconflow", "canary invalid"),
            preset("openrouter", "canary非ASCII"),
            {"llm_key": ["canary"]},
            {"stt_key": "canary\nother"},
            {"tts_key": "canary\x00"},
            {"voice_preset": "canary"},
            {"base_url": "canary"},
            ["canary"],
        ):
            response = await client.put(URL, json=payload)
            assert response.status_code == 422 and "canary" not in response.text
        broken = await client.put(
            URL,
            content='{"platform_key":"canary",',
            headers={"content-type": "application/json"},
        )
        assert broken.status_code == 422 and "canary" not in broken.text
    db.flush.assert_not_awaited()
    check.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", PLATFORM_MODELS)
async def test_agent_uses_single_verified_key_and_isolated_hint_client(provider):
    from livekit_agent import platform_audio

    row = platform_row(provider)
    secret = "single-platform-canary"
    with (
        patch(
            "livekit_agent.credential_resolver.decrypt_api_key",
            return_value=crypto.DecryptedCredential(" " + secret + " ", False),
        ) as decrypt,
        patch(
            "livekit_agent.platform_audio.create_platform_stt",
            wraps=platform_audio.create_platform_stt,
        ) as stt,
        patch(
            "livekit_agent.platform_audio.create_platform_tts",
            wraps=platform_audio.create_platform_tts,
        ) as tts,
        patch.object(PluginFactory, "create_vad", return_value="vad"),
        patch.object(PluginFactory, "from_system_defaults", side_effect=AssertionError),
    ):
        plugins = _build_custom_plugins(row)
        voice = plugins["llm"]
        hints = plugins.hint_llm_factory()
        try:
            decrypt.assert_called_once_with("platform-cipher", "platform-version")
            stt.assert_called_once_with(provider, secret)
            tts.assert_called_once_with(provider, secret)
            assert plugins["stt"].provider == plugins["tts"].provider == provider
            assert platform_audio.PLATFORM_AUDIO_PROFILES[provider].base_url == str(
                voice._client.base_url
            ).rstrip("/")
            assert voice is not hints
            for llm in (voice, hints):
                assert llm._client.api_key == secret
                assert llm._client._client.follow_redirects is False
                assert llm._opts.model == PLATFORM_MODELS[provider]
                assert llm._opts.model != row.llm_model
                assert (
                    llm._client.base_url.host
                    == {
                        "siliconflow": "api.siliconflow.cn",
                        "openrouter": "openrouter.ai",
                    }[provider]
                )
            assert secret not in redact_text(secret)
        finally:
            await voice.aclose()
            await hints.aclose()
            await plugins["stt"].aclose()
            await plugins["tts"].aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "field,value",
    [
        (None, None),
        ("voice_preset", "unknown"),
        ("platform_is_valid", False),
        ("is_custom_verified", False),
        ("encrypted_platform_key", " "),
        ("platform_key_version", None),
    ],
)
async def test_admission_and_readiness_use_only_selected_platform(
    state, monkeypatch, field, value
):
    owner, db, _ = state
    row = owner.settings = platform_row("openrouter")
    if field:
        setattr(row, field, value)
    else:
        row.encrypted_llm_key = None
        row.stt_is_valid = False
    monkeypatch.setattr(
        health,
        "settings",
        SimpleNamespace(
            USE_MOCK_DB=False,
            USE_MOCK_LIVEKIT=True,
            USE_MOCK_STT=False,
            USE_MOCK_LLM=False,
            USE_MOCK_TTS=False,
        ),
    )
    with patch(
        "livekit_agent.credential_resolver.decrypt_api_key", side_effect=AssertionError
    ) as decrypt:
        if field:
            with pytest.raises(HTTPException) as err:
                await verify_session_admission(db, row.user_id)
            assert err.value.status_code == 400
            with pytest.raises(HTTPException) as err:
                await health.readiness_check(SimpleNamespace(id=row.user_id), db)
            assert err.value.status_code == 503
            with pytest.raises(PluginInitError):
                CredentialResolver.resolve_custom(row, "default")
        else:
            await verify_session_admission(db, row.user_id)
            assert await health.readiness_check(
                SimpleNamespace(id=row.user_id), db
            ) == {"status": "ready"}
        row.is_custom_mode = False
        owner.subscription_tier = SubscriptionTier.free
        with pytest.raises(HTTPException) as err:
            await verify_session_admission(db, row.user_id)
        assert err.value.status_code == 403
        owner.subscription_tier = SubscriptionTier.pro
        await verify_session_admission(db, row.user_id)
        decrypt.assert_not_called()


def test_platform_secret_safe_on_decrypt_and_plugin_failure():
    row = platform_row("siliconflow")
    with patch(
        "livekit_agent.credential_resolver.decrypt_api_key",
        side_effect=ValueError("canary"),
    ):
        with pytest.raises(PluginInitError) as err:
            _build_custom_plugins(row)
        assert "canary" not in str(err.value)
    with (
        patch(
            "livekit_agent.credential_resolver.decrypt_api_key",
            return_value=crypto.DecryptedCredential("canary\nunsafe", False),
        ),
        patch("livekit_agent.platform_audio.create_platform_stt") as stt,
    ):
        resolved = CredentialResolver.resolve_custom(row, "default")
        assert "canary" not in repr(resolved)
        with pytest.raises(PluginInitError):
            _build_custom_plugins(row)
        stt.assert_not_called()
    assert "canary" not in redact_text(
        "platform_key=canary encrypted_platform_key=canary"
    )


@pytest.mark.asyncio
async def test_reupgraded_platform_requires_fresh_verification(state):
    owner, db, check = state
    row = owner.settings
    row.is_custom_verified = False
    row.stt_is_valid = row.llm_is_valid = row.tts_is_valid = False
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        for payload in (
            {},
            {"theme": "cool"},
            {"is_custom_mode": True},
            {"llm_model": "preference", "voice_revision": 1},
            dict(CUSTOM, voice_revision=2),
        ):
            updated = await client.put(URL, json=payload)
            assert (
                updated.status_code == 200 and not updated.json()["is_custom_verified"]
            )
            with pytest.raises(HTTPException):
                await verify_session_admission(db, row.user_id)
        with patch("livekit_agent.credential_resolver.decrypt_api_key") as decrypt:
            with pytest.raises(PluginInitError):
                _build_custom_plugins(row)
            decrypt.assert_not_called()
        check.assert_not_called()
        with (
            patch.object(
                ProviderValidationService, "validate_stt_key", return_value=True
            ),
            patch.object(
                ProviderValidationService, "validate_tts_key", return_value=True
            ),
        ):
            restored = await client.put(
                URL,
                json=dict(
                    CUSTOM,
                    voice_revision=3,
                    stt_key="stt-new",
                    llm_key="llm-new",
                    tts_key="tts-new",
                ),
            )
        assert restored.status_code == 200 and restored.json()["is_custom_verified"]
        check.assert_awaited_once_with("siliconflow", "llm-new")
        await verify_session_admission(db, row.user_id)


@pytest.mark.asyncio
async def test_platform_status_error_blocks_empty_resave(state):
    owner, _, check = state
    owner.settings = platform_row("openrouter")
    owner.settings.platform_is_valid = False
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        fetched = await client.get(URL)
        assert fetched.json()["platform_status"] == "error"
        assert not fetched.json()["is_custom_verified"]
        assert (await client.put(URL, json=preset("openrouter"))).status_code == 422
        check.assert_not_called()
        assert (
            await client.put(URL, json=preset("openrouter", "replacement"))
        ).status_code == 200
        check.assert_awaited_once_with("openrouter", "replacement")


@pytest.mark.asyncio
@pytest.mark.parametrize("source,destination", PAIRS)
@pytest.mark.parametrize("saved", ["initial", "source", "destination"])
async def test_legacy_full_form_never_probes_a_carried_over_draft(
    state, source, destination, saved
):
    owner, db, check = state
    if saved == "initial":
        owner.settings = None
    else:
        owner.settings.llm_provider = LLMProvider(
            source if saved == "source" else destination
        )
    before = vars(owner.settings).copy() if owner.settings else None
    legacy = dict(
        CUSTOM,
        llm_provider=destination,
        stt_key="fresh-stt",
        tts_key="fresh-tts",
        llm_key="draft-canary",
    )
    legacy.pop("voice_preset")
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        with (
            patch.object(
                ProviderValidationService,
                "validate_parallel",
                side_effect=AssertionError,
            ) as batch,
            patch(
                "routers.user.encrypt_api_key", side_effect=AssertionError
            ) as encrypt,
        ):
            for payload in (
                legacy,
                dict(legacy, voice_revision=0),
                dict(legacy, voice_preset="custom", is_custom_mode=None),
                dict(legacy, voice_preset="custom", llm_provider=None),
            ):
                rejected = await client.put(URL, json=payload)
                assert rejected.status_code == 422
                assert "draft-canary" not in rejected.text
                assert (
                    rejected.json()["detail"]["code"] == "voice_client_update_required"
                )
                assert "更新客户端" in rejected.json()["detail"]["message"]
            batch.assert_not_called()
            encrypt.assert_not_called()
            check.assert_not_called()
            db.add.assert_not_called()
            db.flush.assert_not_awaited()
            assert (vars(owner.settings) if owner.settings else None) == before
        accepted = await client.put(
            URL,
            json=dict(
                CUSTOM, voice_revision=0, llm_provider=destination, llm_key="new-key"
            ),
        )
        assert accepted.status_code == 200 and accepted.json()["voice_revision"] == 1
        check.assert_awaited_once_with(destination, "new-key")


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", PLATFORM_MODELS)
async def test_stale_custom_form_cannot_switch_back_until_refreshed(state, provider):
    owner, db, check = state
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        opened = (await client.get(URL)).json()
        assert opened["voice_revision"] == 0
        stale = dict(
            CUSTOM, voice_revision=opened["voice_revision"], llm_model="late-model"
        )
        first = await client.put(
            URL, json=dict(preset(provider, "new-platform-key"), voice_revision=0)
        )
        assert first.status_code == 200 and first.json()["voice_revision"] == 1
        before = vars(owner.settings).copy()
        db.flush.reset_mock()
        with (
            patch.object(
                ProviderValidationService,
                "validate_parallel",
                side_effect=AssertionError,
            ) as batch,
            patch(
                "routers.user.encrypt_api_key", side_effect=AssertionError
            ) as encrypt,
        ):
            for payload in (
                stale,
                dict(stale, llm_key="late-key", theme="dark"),
                {"llm_model": "late-model"},
                {"is_custom_mode": False},
                {"llm_key": "ambiguous-old-draft"},
                preset(provider, "replacement"),
                dict(preset(provider), voice_revision=2),
            ):
                rejected = await client.put(URL, json=payload)
                assert rejected.status_code == 409
                assert rejected.json() == {
                    "detail": {"code": "voice_settings_conflict"}
                }
                assert vars(owner.settings) == before
            batch.assert_not_called()
            encrypt.assert_not_called()
            db.flush.assert_not_awaited()
        for payload in ({"theme": "dark"}, {}, {"voice_revision": 1}):
            saved = await client.put(URL, json=payload)
            assert saved.status_code == 200 and saved.json()["voice_revision"] == 1
            assert (
                owner.settings.encrypted_platform_key
                == before["encrypted_platform_key"]
            )
        refreshed = (await client.get(URL)).json()
        active = await client.put(
            URL, json=dict(stale, voice_revision=refreshed["voice_revision"])
        )
        assert active.status_code == 200
        assert (
            active.json()["voice_revision"] == 2
            and active.json()["voice_preset"] == "custom"
        )
        assert (
            not active.json()["has_platform_key"]
            and owner.settings.encrypted_platform_key is None
        )
        assert (
            active.json()["llm_model"] == "late-model"
            and active.json()["theme"] == "dark"
        )
        check.assert_awaited_once_with(provider, "new-platform-key")


@pytest.mark.asyncio
async def test_model_only_role_and_managed_writes_share_one_voice_revision(state):
    owner, db, check = state
    owner.settings.voice_revision = 7
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        for revision, body in enumerate(
            (
                {"llm_model": "model-only"},
                {"llm_provider": "siliconflow", "llm_key": None},
                {"is_custom_mode": False},
                dict(CUSTOM, llm_key="fresh"),
            ),
            start=7,
        ):
            assert (await client.put(URL, json=body)).status_code == 409
            payload = dict(body, voice_revision=revision)
            response = await client.put(URL, json=payload)
            assert response.status_code == 200
            assert response.json()["voice_revision"] == revision + 1
            assert (await client.put(URL, json=payload)).status_code == 409
            assert owner.settings.voice_revision == revision + 1
        check.assert_awaited_once_with("siliconflow", "fresh")
        owner.subscription_tier = SubscriptionTier.free
        assert (
            await client.put(URL, json={"is_custom_mode": False, "voice_revision": 10})
        ).status_code == 409
        assert (
            await client.put(URL, json={"is_custom_mode": False, "voice_revision": 11})
        ).status_code == 403
        assert owner.settings.voice_revision == 11


@pytest.mark.parametrize("deployed", PLATFORM_MODELS)
@pytest.mark.parametrize("chosen", PLATFORM_MODELS)
@pytest.mark.parametrize("explicit", [None, "user-selected-model"])
def test_custom_model_matches_provider_for_call_and_hints(deployed, chosen, explicit):
    row = custom_row()
    row.llm_provider = LLMProvider(chosen)
    row.llm_model = explicit
    deployment_model = "configured-for-" + deployed
    expected = explicit or (
        deployment_model if chosen == deployed else PLATFORM_MODELS[chosen]
    )
    runtime = SimpleNamespace(
        DEFAULT_LLM_PROVIDER=deployed, DEFAULT_LLM_MODEL=deployment_model
    )
    with (
        patch("livekit_agent.agent._get_runtime_settings", return_value=runtime),
        patch(
            "livekit_agent.credential_resolver.decrypt_api_key",
            side_effect=lambda ciphertext, version: crypto.DecryptedCredential(
                "plain-" + ciphertext, False
            ),
        ),
        patch.object(PluginFactory, "create_stt"),
        patch.object(PluginFactory, "create_tts"),
        patch.object(PluginFactory, "create_vad"),
        patch.object(PluginFactory, "create_llm", side_effect=["call", "hints"]) as llm,
    ):
        plugins = _build_custom_plugins(row)
        assert plugins["llm"] == "call" and plugins.hint_llm_factory() == "hints"
        assert llm.call_args_list == [call(chosen, "plain-old-llm", expected)] * 2
