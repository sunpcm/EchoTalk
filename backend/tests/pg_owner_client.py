"""Share the authenticated synthetic learner and isolated PostgreSQL checks."""

import os
import uuid
from typing import Any
from urllib.parse import urlsplit

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.engine import make_url

from auth import CurrentUser
from database import get_db
from dependencies import get_current_user
from main import app

_DATABASE_PROFILES = {
    ("127.0.0.1", 55446, "echotalk_b2_main_test"): "echotalk_b2_main_test",
    ("localhost", 5432, "echotalk_test"): "echotalk",
}


def isolated_pg_url():
    raw = os.environ.get("DATABASE_URL")
    if not raw:
        pytest.fail("SGEC pipeline requires explicit test DATABASE_URL", pytrace=False)
    try:
        parsed = make_url(raw)
        split = urlsplit(raw)
        target = (parsed.host, parsed.port, parsed.database)
        valid = (
            parsed.drivername in {"postgresql", "postgresql+asyncpg"}
            and target in _DATABASE_PROFILES
            and parsed.username == _DATABASE_PROFILES[target]
            and not parsed.query
            and not split.fragment
        )
    except Exception:
        pytest.fail("SGEC pipeline test DATABASE_URL is invalid", pytrace=False)
    if not valid:
        pytest.fail("SGEC pipeline test database boundary mismatch", pytrace=False)
    return parsed.set(drivername="postgresql+asyncpg")


class OwnerClient:
    def __init__(
        self,
        session_factory,
        user_id: uuid.UUID,
        *,
        override_user: bool = True,
    ):
        self.session_factory = session_factory
        self.user_id = user_id
        self.override_user = override_user
        self.client: AsyncClient | None = None
        self._saved_overrides: dict[Any, Any] = {}

    async def __aenter__(self) -> AsyncClient:
        self._saved_overrides = {
            get_db: app.dependency_overrides.get(get_db),
            get_current_user: app.dependency_overrides.get(get_current_user),
        }

        async def override_db():
            async with self.session_factory() as db:
                try:
                    yield db
                    await db.commit()
                except Exception:
                    await db.rollback()
                    raise

        app.dependency_overrides[get_db] = override_db
        if self.override_user:

            async def override_current_user() -> CurrentUser:
                return CurrentUser(
                    id=self.user_id,
                    email=f"learner-{self.user_id}@example.test",
                    issuer="urn:echotalk:test",
                    subject=str(self.user_id),
                )

            app.dependency_overrides[get_current_user] = override_current_user
        else:
            app.dependency_overrides.pop(get_current_user, None)

        self.client = AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://testserver",
        )
        return self.client

    async def __aexit__(self, exc_type, exc_val, exc_tb):
        if self.client:
            await self.client.aclose()
        for dependency, saved in self._saved_overrides.items():
            if saved is None:
                app.dependency_overrides.pop(dependency, None)
            else:
                app.dependency_overrides[dependency] = saved
