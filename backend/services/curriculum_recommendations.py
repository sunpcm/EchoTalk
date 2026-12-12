"""Project only server-owned teaching material into client suggestions."""

from schemas.curriculum import CurriculumGoalBinding, CurriculumRecommendation
from services.material_catalog import CatalogMaterial, get_material_catalog
from services.practice_goals import PRACTICE_SKILLS
from services.rag_service import RetrievedMaterial


def recommendation(
    material: CatalogMaterial | RetrievedMaterial, *, goals: CatalogMaterial | None
) -> CurriculumRecommendation:
    binding = None
    if goals is not None and goals.goals and goals.material_version is not None:
        binding = CurriculumGoalBinding(
            material_id=goals.id,
            material_version=goals.material_version,
            goals=list(goals.goals),
        )
    return CurriculumRecommendation(
        scenario_name=material.scenario_name,
        difficulty_cefr=material.difficulty_cefr,
        category=material.category,
        focus_skills=list(material.skill_tags),
        system_prompt_template=_build_system_prompt_template(
            scenario_name=material.scenario_name,
            focus_skills=list(material.skill_tags),
            difficulty=material.difficulty_cefr,
            material_description=material.document,
        ),
        goal_binding=binding,
    )


def practice_recommendations() -> list[CurriculumRecommendation]:
    """Use the same goal-to-skill mapping as scoring, independent of BKT rank."""
    catalog = sorted(get_material_catalog(), key=lambda item: (item.priority, item.id))
    return [
        recommendation(item, goals=item)
        for item in catalog
        if item.material_version
        and item.goals
        and all(
            PRACTICE_SKILLS.get(goal.goal_id) == item.primary_skill
            for goal in item.goals
        )
    ]


def practice_for(skill_tag: str) -> CurriculumRecommendation | None:
    # Each dedicated activity is chosen by stable id, never by transcript text.
    for item in get_material_catalog():
        if (
            item.id == f"mat_practice_{skill_tag}"
            and item.primary_skill == skill_tag
            and item.goals
            and item.material_version
        ):
            return recommendation(item, goals=item)
    return None


def _build_system_prompt_template(
    scenario_name: str,
    focus_skills: list[str],
    difficulty: str,
    material_description: str,
) -> str:
    """为推荐场景构建 LLM System Prompt 模板。"""
    skills_str = ", ".join(focus_skills)
    return (
        f"You are a friendly AI English coach running a "
        f"'{scenario_name}' practice scenario.\n\n"
        f"[Scenario] {material_description}\n\n"
        f"[Target Level] CEFR {difficulty}\n"
        f"[Focus Skills] {skills_str}\n\n"
        f"[Instructions]\n"
        f"- Guide the conversation around the scenario topic\n"
        f"- Naturally create opportunities for the student to practice "
        f"the focus skills\n"
        f"- Use implicit recasting for error correction\n"
        f"- Keep responses concise (2-4 sentences)\n"
        f"- Adjust complexity to {difficulty} level"
    )
