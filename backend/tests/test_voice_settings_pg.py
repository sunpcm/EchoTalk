"""Exercise two concurrent HTTP writers against real owner and settings locks."""

import asyncio
import uuid

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import delete, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from models.user import User, UserSettings
from services.session_admission import verify_session_admission
from services.validation_service import (
    ProviderValidationResult,
    ProviderValidationService,
)
from tests.pg_owner_client import OwnerClient, isolated_pg_url
from tests.schema_head import HEAD_REVISION
from utils import crypto


@pytest.mark.asyncio
@pytest.mark.parametrize("existing", [False, True])
async def test_voice_save_serializes_and_rejects_stale_client(existing, monkeypatch):
    url = isolated_pg_url()
    uid = uuid.uuid4()
    label = f"preset-{uid.hex}"
    engine = create_async_engine(
        url, connect_args={"server_settings": {"application_name": label}}
    )
    factory = async_sessionmaker(engine, expire_on_commit=False)
    keyring = Fernet(Fernet.generate_key())
    monkeypatch.setattr(crypto, "_get_fernet", lambda version: keyring)
    monkeypatch.setattr(crypto.settings, "ACTIVE_CREDENTIAL_KEY_VERSION", "synthetic")
    validating, release = asyncio.Event(), asyncio.Event()
    contacts = []

    async def check(provider, api_key):
        contacts.append(provider)
        validating.set()
        await release.wait()
        return ProviderValidationResult(True, "verified")

    monkeypatch.setattr(ProviderValidationService, "validate_llm_key", check)

    async def wait_for_lock():
        async with engine.connect() as connection:
            while not await connection.scalar(
                text(
                    "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE "
                    "application_name=:label AND wait_event_type='Lock' AND "
                    "cardinality(pg_blocking_pids(pid)) > 0)"
                ),
                {"label": label},
            ):
                await connection.rollback()
                await asyncio.sleep(0.02)

    endpoint = "/api/user/settings"
    verified = False
    try:
        async with factory() as db, db.begin():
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
            verified = True
            db.add(User(id=uid, email=f"synthetic-{uid}@example.invalid"))
            await db.flush()
            if existing:
                db.add(UserSettings(user_id=uid, voice_revision=0))

        async with OwnerClient(factory, uid) as client:
            first = {
                "is_custom_mode": True,
                "voice_revision": 0,
                "voice_preset": "siliconflow",
                "platform_key": "synthetic-sf",
            }
            stale = {
                **first,
                "voice_preset": "openrouter",
                "platform_key": "synthetic-or",
            }
            tasks = [asyncio.create_task(client.put(endpoint, json=first))]
            try:
                await asyncio.wait_for(validating.wait(), 3)
                tasks.append(asyncio.create_task(client.put(endpoint, json=stale)))
                await asyncio.wait_for(wait_for_lock(), 3)
            finally:
                release.set()
                results = await asyncio.wait_for(asyncio.gather(*tasks), 5)
            assert [r.status_code for r in results] == [200, 409]
            assert results[1].json()["detail"]["code"] == "voice_settings_conflict"
            assert contacts == ["siliconflow"]
            assert all("synthetic-" not in response.text for response in results)
            current = (await client.get(endpoint)).json()
            assert current["voice_revision"] == 1
            assert current["voice_preset"] == "siliconflow"
            assert current["platform_status"] == "verified"
            theme = await client.put(endpoint, json={"theme": "cool"})
            assert theme.status_code == 200 and theme.json()["voice_revision"] == 1
            async with factory() as db:
                row = await db.get(UserSettings, uid)
                assert row.encrypted_llm_key is None
                assert keyring.decrypt(row.encrypted_platform_key) == b"synthetic-sf"
                await verify_session_admission(db, uid)
            updated = await client.put(endpoint, json={**stale, "voice_revision": 1})
            assert updated.status_code == 200 and updated.json()["voice_revision"] == 2
            assert contacts == ["siliconflow", "openrouter"]
    finally:
        try:
            if verified:
                async with factory() as db, db.begin():
                    await db.execute(
                        delete(UserSettings).where(UserSettings.user_id == uid)
                    )
                    await db.execute(delete(User).where(User.id == uid))
        finally:
            await engine.dispose()
