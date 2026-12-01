"""Build persisted scenario coaching instructions from server-owned inputs."""

from schemas.session import SessionCreate, SpeakingDifficulty
from services.material_catalog import get_material_catalog
from services.session_goal_binding import ResolvedGoalBinding

_DIFFICULTY_RULES: dict[SpeakingDifficulty, str] = {
    "basic": (
        "Use short sentences and common everyday words from the very first reply. "
        "Keep each turn to one or two short sentences; ask only one simple question "
        "at a time. Offer two simple choices or a sentence starter when the learner "
        "needs help. Avoid idioms, complex grammar and unexpected complications."
    ),
    "intermediate": (
        "Use natural everyday vocabulary and moderately long sentences from the "
        "first reply. Ask one open-ended question at a time, with a single focused "
        "follow-up in a later turn. Offer a short hint or useful phrase when needed; "
        "let the learner formulate their own answer."
    ),
    "advanced": (
        "Use varied, natural vocabulary and more complex sentences from the first "
        "reply. Introduce realistic unexpected constraints and ask the learner to "
        "compare options, explain reasons or justify a decision. Keep each turn "
        "focused on one main question, with a brief related follow-up if useful. "
        "Offer clarification or a targeted hint rather than a ready-made answer."
    ),
}


class ScenarioPromptValidationError(ValueError):
    """The selected scenario is unavailable or conflicts with its goal binding."""


def build_scenario_prompt(
    body: SessionCreate, binding: ResolvedGoalBinding | None = None
) -> str | None:
    """Resolve new scenario options only; legacy sessions have no new context."""
    difficulty = body.effective_speaking_difficulty
    if body.mode != "scenario" or difficulty is None:
        return None

    scenario = None
    if body.scenario_name is not None or binding is not None:
        for material in get_material_catalog():
            if binding is not None and material.id != binding.material_id:
                continue
            if (
                body.scenario_name is not None
                and material.scenario_name != body.scenario_name
            ):
                continue
            scenario = material
            break
        if scenario is None:
            raise ScenarioPromptValidationError(
                "scenario_name does not reference a current catalog scenario "
                "consistent with goal_binding"
            )

    if scenario is None:
        setting = "Conduct a general English speaking practice scenario."
    else:
        # The catalog describes the material; its CEFR is not the speaking level.
        description = scenario.document.removesuffix(
            f" Level: {scenario.difficulty_cefr}."
        )
        setting = (
            f"Practice the catalog scenario: {scenario.scenario_name}. {description}"
        )

    return (
        f"[Scenario Speaking Difficulty: {difficulty}]\n"
        f"{setting}\n"
        f"{_DIFFICULTY_RULES[difficulty]}\n"
        "Apply this selected speaking level to the first spoken reply and every "
        "subsequent turn, including after reconnecting. "
        "When the learner is anxious, encourage and simplify within the selected "
        "level, without switching levels or abandoning the scenario. Adapt material "
        "content to this speaking level, not the material's CEFR."
    )
