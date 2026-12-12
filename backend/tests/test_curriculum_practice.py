"""Self-selection uses the original versioned session binding without BKT input."""

import uuid

import httpx
import pytest
from sqlalchemy import select

from database import get_db
from dependencies import get_current_user
from main import app
from models.knowledge import KnowledgeState
from services.curriculum_recommendations import practice_recommendations
from services.material_catalog import get_material_catalog
from services.session_goal_binding import resolve_goal_binding
from tests.test_goal_session_binding import WireHarness, _client, _test_headers
from tests.test_goal_session_binding import wire_pg as wire_pg

SKILLS = (
    "verb_tense_past",
    "article_usage",
    "verb_tense_present",
    "subject_verb_agreement",
    "preposition",
)


@pytest.mark.asyncio
async def test_practice_http_requires_login_and_returns_exact_catalog(monkeypatch):
    # Fail if this read tries to use the database beyond identity resolution.
    monkeypatch.setitem(app.dependency_overrides, get_db, lambda: None)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/api/curriculum/practice")
        assert response.status_code == 200
        with monkeypatch.context() as unauthenticated:
            unauthenticated.delitem(app.dependency_overrides, get_current_user)
            denied = await client.get("/api/curriculum/practice")
            assert denied.status_code == 401
            assert denied.headers["www-authenticate"] == "Bearer"

    assert set(response.json()) == {"recommendations"}
    rows = response.json()["recommendations"]
    assert [row["goal_binding"]["material_id"] for row in rows] == [
        f"mat_practice_{skill}{suffix}" for suffix in ("", "_b2") for skill in SKILLS
    ]
    assert len({row["scenario_name"] for row in rows}) == 10
    for index, row in enumerate(rows):
        binding = row["goal_binding"]
        assert binding["material_version"] == 1
        resolved = resolve_goal_binding(binding["material_id"], 1)
        assert binding["goals"] == [
            goal.model_dump(mode="json") for goal in resolved.goals
        ]
        assert [goal.goal_version for goal in resolved.goals] == [1]
        assert row["focus_skills"] == [SKILLS[index % len(SKILLS)]]
        assert row["difficulty_cefr"] == (
            "B2" if binding["material_id"].endswith("_b2") else "A2"
        )

    reversed_catalog = tuple(reversed(get_material_catalog()))
    monkeypatch.setattr(
        "services.curriculum_recommendations.get_material_catalog",
        lambda: reversed_catalog,
    )
    assert [item.model_dump(mode="json") for item in practice_recommendations()] == rows


@pytest.mark.asyncio
async def test_practice_session_freezes_both_variants_without_mastery(
    wire_pg: WireHarness,
):
    owner = await wire_pg.new_user("practice")
    headers = _test_headers(owner)
    async with _client(wire_pg) as client:
        initial = await client.get(
            "/api/curriculum/next?include_goals=true", headers=headers
        )
        legacy = await client.get("/api/curriculum/next", headers=headers)
        assert initial.status_code == legacy.status_code == 200
        assert all(
            "goal_binding" not in row for row in legacy.json()["recommendations"]
        )
        rows = (await client.get("/api/curriculum/practice", headers=headers)).json()[
            "recommendations"
        ]
        pair = [row for row in rows if row["focus_skills"] == ["verb_tense_past"]]
        assert [row["scenario_name"] for row in pair] == [
            "yesterdays_trip",
            "lost_city_pass",
        ]
        for row in pair:
            binding = row["goal_binding"]
            material_id = binding["material_id"]
            version = binding["material_version"]
            if await wire_pg.catalog_for(material_id, version) is None:
                wire_pg.catalog_ids.add(material_id)
            body = {
                "mode": "scenario",
                "scenario_name": row["scenario_name"],
                "speaking_difficulty": "advanced",
                "goal_binding": {
                    "material_id": material_id,
                    "material_version": version,
                },
            }
            stale = {**body["goal_binding"], "material_version": version + 1}
            rejected = await client.post(
                "/api/sessions", headers=headers, json={**body, "goal_binding": stale}
            )
            assert rejected.status_code == 422
            response = await client.post("/api/sessions", headers=headers, json=body)
            assert response.status_code == 200
            snapshot = await wire_pg.snapshot_for(uuid.UUID(response.json()["id"]))
            assert snapshot is not None
            assert (snapshot.material_id, snapshot.material_version) == (
                material_id,
                version,
            )
            catalog = await wire_pg.catalog_for(material_id, version)
            assert catalog is not None and catalog.goals == binding["goals"]

        assert len(await wire_pg.sessions_for(owner)) == 2
        for before in (initial, legacy):
            after = await client.get(before.request.url, headers=headers)
            assert after.json() == before.json()

    async with wire_pg.factory() as db:
        assert (
            await db.scalar(
                select(KnowledgeState).where(KnowledgeState.user_id == owner)
            )
            is None
        )
