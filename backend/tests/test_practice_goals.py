"""A correction leads to a dedicated, evidence-bearing speaking activity."""

import pytest

from models.goal_evaluation import GoalResult
from models.knowledge import SEED_SKILLS
from schemas.session import SessionCreate
from services.curriculum_recommendations import practice_for
from services.goal_rules import evaluate_goal
from services.practice_goals import PRACTICE_HANDLERS, PRACTICE_SKILLS
from services.rag_service import retrieve_materials
from services.scenario_prompt import build_scenario_prompt
from services.session_goal_binding import resolve_goal_binding

CASES = {
    "verb_tense_past": (
        "Yesterday, I went to the park.",
        "I go to the park yesterday.",
    ),
    "article_usage": ("I'd like an apple, please.", "I'd like a apple."),
    "verb_tense_present": ("I usually walk to work.", "I usually walks to work."),
    "subject_verb_agreement": ("She works at the bank.", "She work at the bank."),
    "preposition": ("Let's meet at 8:30.", "Let's meet on 8:30."),
}


def test_all_grammar_skills_have_targeted_material_at_every_recommended_level():
    assert {item["id"] for item in SEED_SKILLS if item["category"] == "grammar"} == set(
        CASES
    )
    assert set(PRACTICE_HANDLERS) == {
        f"mat_practice_{skill}{variant}:use_target_form"
        for skill in CASES
        for variant in ("", "_b2")
    }
    assert practice_for("other") is None
    assert practice_for("linking_sounds") is None
    for level in ("A2", "B1", "B2"):
        for skill in CASES:
            options = retrieve_materials([skill], level, 3)
            assert skill in options[0].skill_tags
            mixed = retrieve_materials(list(CASES), level, 1, preferred_skill=skill)
            assert skill in mixed[0].skill_tags
            (goal,) = resolve_goal_binding(mixed[0].id, 1).goals
            assert PRACTICE_SKILLS[goal.goal_id] == skill
            assert (
                evaluate_goal(goal.goal_id, 1, [CASES[skill][0]]) == GoalResult.achieved
            )


@pytest.mark.parametrize("skill", CASES)
@pytest.mark.parametrize("variant", ["", "_b2"])
def test_whole_turn_context_precedes_sentence_matching(skill, variant):
    target = f"mat_practice_{skill}{variant}:use_target_form"
    correct, error = CASES[skill]
    for example in (correct, error):
        for lead in (
            "Let me read the example aloud.",
            "Let me read this aloud.",
            "Here's a model answer.",
            "Here is the model answer.",
            "The model answer is:",
            "I’ll read the sample response out loud.",
            "Let me give you an example.",
            "My teacher said this.",
            "I said:",
            "She says:",
            "My friend told me the following.",
            "Um, my teacher said this, uh...",
            "Um, let me read the example aloud.",
            "Here is the model answer, um...",
            "Uh, here is the model answer:",
            "What does this sentence mean?",
            "What does this mean?",
            "What would that mean?",
            "This is just an example.",
            "Here is a sample answer.",
            "Please explain the following sentence.",
            "What is the meaning of this?",
            "Imagine this.",
            "Well, imagine this.",
            "For example.",
            "How do I say this?",
            "Here is the sentence to repeat.",
            "Repeat after me.",
        ):
            assert evaluate_goal(target, 1, [f"{lead} {example}"]) == GoalResult.unknown
            assert evaluate_goal(target, 1, [lead, example]) == GoalResult.unknown
            assert (
                evaluate_goal(target, 1, [f"{lead} {example}", correct])
                == GoalResult.achieved
            )
            assert (
                evaluate_goal(target, 1, [error, f"{lead} {example}"])
                == GoalResult.not_achieved
            )
    assert evaluate_goal(target, 1, [f"{correct} Thank you."]) == GoalResult.achieved
    assert (
        evaluate_goal(target, 1, [f"{error} I mean, {correct}"]) == GoalResult.unknown
    )
    assert (
        evaluate_goal(target, 1, [f"Repeat after me. {error}", correct])
        == GoalResult.achieved
    )


@pytest.mark.parametrize("skill", CASES)
@pytest.mark.parametrize("variant", ["", "_b2"])
def test_split_reading_cue_only_frames_the_example(skill, variant):
    target = f"mat_practice_{skill}{variant}:use_target_form"
    correct, error = CASES[skill]
    lead = "Let me read the example aloud."

    def result(*turns):
        return evaluate_goal(target, 1, turns)

    assert result("Okay. " + lead, "  ", "...", correct) == GoalResult.unknown
    assert result(lead, "Here is the model answer.", error) == GoalResult.unknown
    assert result(correct, lead, error) == GoalResult.achieved
    assert result(error, lead, correct) == GoalResult.not_achieved
    assert result(lead, error, correct) == GoalResult.achieved
    assert result(lead, correct, error) == GoalResult.not_achieved
    assert result(lead, f"Hello. {correct}") == GoalResult.unknown
    assert result(lead, f"Hello. {error}", correct) == GoalResult.achieved
    assert result(f'{lead} "{error}"', correct) == GoalResult.achieved
    assert result(lead, error, correct, error) == GoalResult.unknown


@pytest.mark.parametrize("skill", CASES)
@pytest.mark.parametrize("variant", ["", "_b2"])
def test_reading_cue_survives_only_pauses_and_hesitations(skill, variant):
    target = f"mat_practice_{skill}{variant}:use_target_form"
    correct, error = CASES[skill]

    def result(*turns):
        return evaluate_goal(target, 1, turns)

    for cue in (
        ["Let me read the example aloud…"],
        ["Here is the model answer.", "Um."],
        ["Let me read the example aloud.", "Uh..."],
        ["Here is the model answer…", "…", "Um, uhh.", "Hmm…"],
        ["Let me read this aloud. Um.", "UH!"],
    ):
        for example in (correct, error):
            assert result(*cue, example) == GoalResult.unknown
            assert result(*cue, example, correct) == GoalResult.achieved
            assert result(*cue, example, error) == GoalResult.not_achieved
        assert result(*cue, "Um. I was busy.", correct) == GoalResult.achieved
        assert result(*cue, '"I was busy."', error) == GoalResult.not_achieved

    assert result("Um.", correct) == GoalResult.achieved
    assert result("Uh...", error) == GoalResult.not_achieved
    assert result("Um.", correct, "Uh…", error) == GoalResult.unknown
    assert result(f"Um, {correct}") == GoalResult.unknown
    assert result(f"{error.rstrip('.')}, uh...") == GoalResult.unknown


@pytest.mark.parametrize("skill", CASES)
@pytest.mark.parametrize("variant", ["", "_b2"])
def test_only_a_complete_introduction_carries_into_the_next_turn(skill, variant):
    target = f"mat_practice_{skill}{variant}:use_target_form"
    correct, error = CASES[skill]

    def result(*turns):
        return evaluate_goal(target, 1, turns)

    for narration in (
        "That's not what I said.",
        "That's what she says.",
        "That's what my teacher told me.",
        "Um, I already know the model answer.",
        "Here is the model answer, um, from yesterday.",
    ):
        assert result(correct, narration, error) == GoalResult.unknown
        assert result(error, narration, correct) == GoalResult.unknown
        assert result(narration, correct) == GoalResult.achieved
        assert result(narration, error) == GoalResult.not_achieved

    # Preserve the existing same-turn reporting guard.
    assert result(correct, f"That's not what I said. {error}") == GoalResult.achieved
    assert (
        result(error, f"That's not what I said. {correct}") == GoalResult.not_achieved
    )


@pytest.mark.parametrize("skill", CASES)
@pytest.mark.parametrize("variant", ["", "_b2"])
@pytest.mark.parametrize(
    "narration",
    [
        "I read a book there.",
        "I read the news on the way.",
        "She writes reports every day.",
        "Do you have any free samples?",
        "They had a free sample.",
        "It's my parents' favorite place.",
        "It’s my parents’ favorite place.",
        "I said hello to my friends.",
        "She says hello every day.",
        "I asked him to repeat the address.",
        "The sign reads 'Welcome'.",
        "The sign reads 'Welcome.'",
        "The sign reads ‘Welcome.’",
        'The sign reads "Welcome."',
        "The sign reads “Welcome.”",
        "The sign reads «Welcome!»",
        "The sign reads ‘Welcome?’",
    ],
)
def test_narration_never_hides_opposing_evidence(skill, variant, narration):
    target = f"mat_practice_{skill}{variant}:use_target_form"
    correct, error = CASES[skill]
    for first, second in ((correct, error), (error, correct)):
        for turns in (
            [first, second, narration],
            [first, f"{second} {narration}"],
            [f"{narration} {first}", second],
            [f"{first} {second} {narration}"],
        ):
            assert evaluate_goal(target, 1, turns) == GoalResult.unknown
    assert evaluate_goal(target, 1, [narration, correct]) == GoalResult.achieved
    assert (
        evaluate_goal(target, 1, [f"This is an example. {error}", correct])
        == GoalResult.achieved
    )


@pytest.mark.parametrize("variant", ["", "_b2"])
def test_quoted_speech_is_not_a_second_answer_but_ordinary_speech_can_conflict(variant):
    target = f"mat_practice_verb_tense_past{variant}:use_target_form"
    good = "I went to the park yesterday."
    bad = "I go to the park yesterday."
    for lead in ("My teacher said this.", "Repeat after me.", "Here is an example."):
        assert evaluate_goal(target, 1, [good, f"{lead} {bad}"]) == GoalResult.achieved
    for quote in (f"'{bad}'", f"“Hello. {bad} Thanks.”", f"‘Hello. {bad} Thanks.’"):
        assert evaluate_goal(target, 1, [good, quote]) == GoalResult.achieved
        assert evaluate_goal(target, 1, [bad, f"{good} {quote}"]) == GoalResult.unknown
    assert evaluate_goal(target, 1, [f"{good} I said hello."]) == GoalResult.unknown
    assert (
        evaluate_goal(target, 1, [f"{good} My parents' car broke down."])
        == GoalResult.achieved
    )


@pytest.mark.parametrize("skill", CASES)
def test_target_is_frozen_and_checked_separately_from_mastery(skill):
    material = practice_for(skill)
    assert material is not None
    assert skill in material.focus_skills
    binding = material.goal_binding
    assert binding and len(binding.goals) == 1
    snapshot = resolve_goal_binding(binding.material_id, binding.material_version)
    assert tuple(binding.goals) == snapshot.goals
    body = SessionCreate(
        mode="scenario",
        scenario_name=material.scenario_name,
        speaking_difficulty="intermediate",
        goal_binding={
            "material_id": binding.material_id,
            "material_version": binding.material_version,
        },
    )
    prompt = build_scenario_prompt(body, snapshot)
    assert "Difficulty: intermediate" in prompt and material.scenario_name in prompt
    goal = binding.goals[0]
    correct, error = CASES[skill]

    def result(turns):
        return evaluate_goal(goal.goal_id, goal.goal_version, turns)

    assert result([correct]) == GoalResult.achieved
    assert result([error]) == GoalResult.not_achieved
    for ambiguous in (
        [],
        ["Thanks."],
        [correct, error],
        [correct, f"{error} It was sunny."],
        [f"{correct} It was sunny.", error],
        [error, f"Sorry, {correct}"],
        [f"{error} Actually, {correct}"],
        [f'She said, "Hello. {correct}"'],
        [f"She said, 'Hello. {correct}'"],
        [f"She said: {correct}"],
        [correct[:3], correct[3:]],
    ):
        assert result(ambiguous) == GoalResult.unknown
    assert evaluate_goal(goal.goal_id, 2, [correct]) == GoalResult.not_assessed


@pytest.mark.parametrize(
    "clock", ["18 pm", "25:00", "12:99", "21:45 am", "09:15 thirty"]
)
def test_invalid_clock_time_cannot_earn_credit(clock):
    goal = PRACTICE_HANDLERS["mat_practice_preposition:use_target_form"]
    assert goal([f"Let's meet at {clock}."]) == GoalResult.unknown


@pytest.mark.parametrize("duration", ["ten", "5", "ten minutes", "5 at the station"])
def test_possible_duration_is_not_a_clock_error(duration):
    goal = PRACTICE_HANDLERS["mat_practice_preposition:use_target_form"]
    assert goal([f"Let's meet in {duration}."]) == GoalResult.unknown
