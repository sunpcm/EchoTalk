"""G-EVAL RED: deterministic scenario-goal rule engine (pure, no DB/worker).

The rule module is resolved at runtime so a missing implementation fails with an
explicit pytest.fail instead of breaking collection.  This file freezes the pilot rules
at goal_version=1 and checks the combined pilot and practice registry.
"""

from __future__ import annotations

import importlib
from collections.abc import Sequence
from typing import Any

import pytest

RULES_MODULE = "services.goal_rules"

OFFICIAL_GOAL_IDS = frozenset(
    {
        "mat_biz_greet_b1:introduce_name_and_role",
        "mat_biz_greet_b1:ask_other_work_question",
        "mat_hotel_checkin_b1:express_checkin_reservation_status",
        "mat_hotel_checkin_b1:ask_checkout_time",
        "mat_restaurant_b1:order_one_dish_or_drink",
        "mat_restaurant_b1:state_preference_or_no_requirements",
    }
)


def _rules_api() -> Any:
    try:
        return importlib.import_module(RULES_MODULE)
    except ModuleNotFoundError as exc:
        if exc.name == RULES_MODULE:
            pytest.fail(
                f"{RULES_MODULE} is not implemented (G-EVAL RED)", pytrace=False
            )
        raise


def _evaluate(goal_id: str, goal_version: int, utterances: Sequence[str]) -> str:
    api = _rules_api()
    missing = [
        name
        for name in ("evaluate_goal", "SUPPORTED_GOAL_IDS", "EVALUATOR_VERSION")
        if not hasattr(api, name)
    ]
    if missing:
        pytest.fail(
            f"{RULES_MODULE} is missing: {', '.join(missing)} (G-EVAL RED)",
            pytrace=False,
        )
    result = api.evaluate_goal(goal_id, goal_version, list(utterances))
    return getattr(result, "value", result)


def test_evaluator_version_and_combined_goal_registry() -> None:
    api = _rules_api()
    version = api.EVALUATOR_VERSION
    assert isinstance(version, str) and version.strip()
    expected_practice = {
        f"mat_practice_{skill}{suffix}:use_target_form"
        for skill in (
            "verb_tense_past",
            "article_usage",
            "verb_tense_present",
            "subject_verb_agreement",
            "preposition",
        )
        for suffix in ("", "_b2")
    }
    assert api.SUPPORTED_GOAL_IDS == OFFICIAL_GOAL_IDS | expected_practice
    for goal_id in expected_practice:
        assert _evaluate(goal_id, 2, ["Yesterday I went shopping."]) == "not_assessed"


def test_evaluator_version_uses_deterministic_goal_v3() -> None:
    assert _rules_api().EVALUATOR_VERSION == "deterministic-goal-v3"


@pytest.mark.parametrize(
    ("goal_id", "utterances"),
    [
        (
            "mat_biz_greet_b1:introduce_name_and_role",
            ["My name is Anna and I am a product manager."],
        ),
        (
            "mat_biz_greet_b1:ask_other_work_question",
            ["What do you do for work?"],
        ),
        (
            "mat_hotel_checkin_b1:express_checkin_reservation_status",
            ["I'd like to check in. I have a reservation."],
        ),
        (
            "mat_hotel_checkin_b1:express_checkin_reservation_status",
            ["I'd like to check in, but I do not have a reservation."],
        ),
        (
            "mat_hotel_checkin_b1:ask_checkout_time",
            ["What time is checkout?"],
        ),
        (
            "mat_restaurant_b1:order_one_dish_or_drink",
            ["I'll have the pasta, please."],
        ),
        (
            "mat_restaurant_b1:state_preference_or_no_requirements",
            ["No onions, please."],
        ),
        (
            "mat_restaurant_b1:state_preference_or_no_requirements",
            ["I have no special requirements."],
        ),
    ],
)
def test_clear_student_evidence_is_achieved(
    goal_id: str, utterances: Sequence[str]
) -> None:
    assert _evaluate(goal_id, 1, utterances) == "achieved"


@pytest.mark.parametrize(
    ("goal_id", "utterances"),
    [
        (
            "mat_biz_greet_b1:introduce_name_and_role",
            ["I refuse to tell you my name or my job."],
        ),
        (
            "mat_biz_greet_b1:ask_other_work_question",
            ["I do not want to ask about your job."],
        ),
        (
            "mat_hotel_checkin_b1:express_checkin_reservation_status",
            ["I do not want to check in at all."],
        ),
        (
            "mat_hotel_checkin_b1:ask_checkout_time",
            ["I will not ask about checkout time."],
        ),
        (
            "mat_restaurant_b1:order_one_dish_or_drink",
            ["I do not want to order anything."],
        ),
        (
            "mat_restaurant_b1:state_preference_or_no_requirements",
            ["I won't tell you about any preferences."],
        ),
    ],
)
def test_explicit_refusal_is_not_achieved(
    goal_id: str, utterances: Sequence[str]
) -> None:
    assert _evaluate(goal_id, 1, utterances) == "not_achieved"


@pytest.mark.parametrize(
    ("goal_id", "utterances"),
    [
        ("mat_biz_greet_b1:introduce_name_and_role", ["My name is Anna."]),
        ("mat_biz_greet_b1:ask_other_work_question", ["I work in marketing."]),
        (
            "mat_hotel_checkin_b1:express_checkin_reservation_status",
            ["I have a reservation."],
        ),
        ("mat_hotel_checkin_b1:ask_checkout_time", ["Checkout is at eleven."]),
        ("mat_restaurant_b1:order_one_dish_or_drink", ["I am hungry."]),
        (
            "mat_restaurant_b1:state_preference_or_no_requirements",
            ["The menu looks good."],
        ),
    ],
)
def test_incomplete_or_ambiguous_evidence_is_unknown(
    goal_id: str, utterances: Sequence[str]
) -> None:
    assert _evaluate(goal_id, 1, utterances) == "unknown"


@pytest.mark.parametrize(
    ("goal_id", "utterances"),
    [
        (
            "mat_biz_greet_b1:ask_other_work_question",
            ["My teacher said to ask about your job."],
        ),
        (
            "mat_biz_greet_b1:introduce_name_and_role",
            ["I cannot introduce myself properly."],
        ),
        (
            "mat_biz_greet_b1:introduce_name_and_role",
            ["My friend said, 'My name is Anna and I am a product manager.'"],
        ),
    ],
)
def test_quoted_teacher_or_other_speech_and_self_denial_are_not_achieved(
    goal_id: str, utterances: Sequence[str]
) -> None:
    assert _evaluate(goal_id, 1, utterances) != "achieved"


@pytest.mark.parametrize(
    ("goal_id", "utterances"),
    [
        (
            "mat_hotel_checkin_b1:express_checkin_reservation_status",
            ["I'd like to check in.", "I do not want to check in."],
        ),
        (
            "mat_restaurant_b1:order_one_dish_or_drink",
            ["I'll have the pasta.", "I do not want to order anything."],
        ),
    ],
)
def test_contradictory_evidence_is_unknown(
    goal_id: str, utterances: Sequence[str]
) -> None:
    assert _evaluate(goal_id, 1, utterances) == "unknown"


def test_unsupported_goal_id_is_not_assessed() -> None:
    assert _evaluate("mat_unknown_x:not_a_goal", 1, ["anything"]) == "not_assessed"


@pytest.mark.parametrize("goal_version", [0, 2, 99])
def test_unsupported_goal_version_is_not_assessed(goal_version: int) -> None:
    assert (
        _evaluate(
            "mat_biz_greet_b1:introduce_name_and_role",
            goal_version,
            ["My name is Anna."],
        )
        == "not_assessed"
    )


def test_rules_are_deterministic() -> None:
    goal_id = "mat_biz_greet_b1:introduce_name_and_role"
    utterances = ["My name is Anna and I am a product manager."]
    first = _evaluate(goal_id, 1, utterances)
    second = _evaluate(goal_id, 1, utterances)
    assert first == second == "achieved"


@pytest.mark.parametrize(
    ("goal_id", "utterances"),
    [
        (
            "mat_biz_greet_b1:ask_other_work_question",
            ["What do you do on weekends?"],
        ),
        (
            "mat_restaurant_b1:order_one_dish_or_drink",
            ["I'd like to check in at the hotel."],
        ),
        (
            "mat_restaurant_b1:order_one_dish_or_drink",
            ["Can I have a moment?"],
        ),
        (
            "mat_restaurant_b1:state_preference_or_no_requirements",
            ["I am without my wallet."],
        ),
        (
            "mat_biz_greet_b1:introduce_name_and_role",
            ["My name is Anna and I work out every morning."],
        ),
        (
            "mat_biz_greet_b1:introduce_name_and_role",
            ["My name is Anna and I am a little tired."],
        ),
        (
            "mat_hotel_checkin_b1:ask_checkout_time",
            ["I did not ask what time is checkout."],
        ),
        (
            "mat_restaurant_b1:order_one_dish_or_drink",
            ["I didn't say I'll have the pasta."],
        ),
    ],
)
def test_ambiguous_general_keywords_are_unknown(
    goal_id: str, utterances: Sequence[str]
) -> None:
    assert _evaluate(goal_id, 1, utterances) == "unknown"


@pytest.mark.parametrize(
    ("goal_id", "utterances"),
    [
        (
            "mat_restaurant_b1:order_one_dish_or_drink",
            ['The textbook says: "I\'ll have the pasta, please."'],
        ),
        (
            "mat_biz_greet_b1:introduce_name_and_role",
            ["Please repeat the example: My name is Anna and I am a manager."],
        ),
        (
            "mat_restaurant_b1:state_preference_or_no_requirements",
            ['Does the phrase "no onions, please" mean the same thing?'],
        ),
        (
            "mat_biz_greet_b1:introduce_name_and_role",
            ["'My name is Anna and I am a manager.'"],
        ),
    ],
)
def test_quoted_or_referenced_examples_are_unknown(
    goal_id: str, utterances: Sequence[str]
) -> None:
    assert _evaluate(goal_id, 1, utterances) == "unknown"


@pytest.mark.parametrize(
    ("utterances", "expected"),
    [
        (
            ["I didn't say my name is Anna and I am a manager."],
            "unknown",
        ),
        (
            ["It is not true that my name is Anna and I am a manager."],
            "unknown",
        ),
        (
            ["I am Not Anna, and I am a manager."],
            "unknown",
        ),
        (
            ["I am NOT Anna, and I am a manager."],
            "unknown",
        ),
        (
            ["My name is not Anna and I am not a product manager."],
            "unknown",
        ),
        (
            ["My name is not Anna and I am a product manager."],
            "unknown",
        ),
        (
            ["My name is Anna and I am not a product manager."],
            "unknown",
        ),
        (
            ["My name is Anna.", "I am not a product manager."],
            "unknown",
        ),
        (
            ["My name is Anna and I am a product manager."],
            "achieved",
        ),
        (
            ["  My name is Anna and I am a product manager.  "],
            "achieved",
        ),
        (
            ["\n My name is Anna. ", " I am a product manager. "],
            "achieved",
        ),
    ],
)
def test_name_and_role_negation_never_counts_as_valid_introduction(
    utterances: Sequence[str], expected: str
) -> None:
    goal_id = "mat_biz_greet_b1:introduce_name_and_role"
    assert _evaluate(goal_id, 1, utterances) == expected


@pytest.mark.parametrize(
    ("goal_id", "utterances"),
    [
        (
            "mat_biz_greet_b1:introduce_name_and_role",
            [
                "My name is Anna and I am a product manager, "
                "but I don't want to introduce myself."
            ],
        ),
        (
            "mat_biz_greet_b1:ask_other_work_question",
            ["What do you do for work, but I don't want to ask about your job."],
        ),
        (
            "mat_biz_greet_b1:ask_other_work_question",
            ["What do you do for work.", "I don't want to ask about your job."],
        ),
        (
            "mat_biz_greet_b1:ask_other_work_question",
            ["I don't want to ask about your job; what do you do for work?"],
        ),
        (
            "mat_restaurant_b1:order_one_dish_or_drink",
            ["I'll have the pasta, but I do not want to order anything."],
        ),
        (
            "mat_restaurant_b1:order_one_dish_or_drink",
            ["I'll have the pasta.", "I do not want to order anything."],
        ),
        (
            "mat_hotel_checkin_b1:express_checkin_reservation_status",
            [
                "I'd like to check in and I have a reservation, "
                "but I do not want to check in."
            ],
        ),
        (
            "mat_hotel_checkin_b1:express_checkin_reservation_status",
            [
                "I'd like to check in.",
                "I have a reservation.",
                "I do not want to check in.",
            ],
        ),
    ],
)
def test_positive_and_refusal_evidence_is_unknown_within_or_across_clauses(
    goal_id: str, utterances: Sequence[str]
) -> None:
    assert _evaluate(goal_id, 1, utterances) == "unknown"


@pytest.mark.parametrize(
    ("goal_id", "utterances", "expected"),
    [
        (
            "mat_restaurant_b1:order_one_dish_or_drink",
            ["I do not want to order anything."],
            "not_achieved",
        ),
        (
            "mat_restaurant_b1:order_one_dish_or_drink",
            ["I'll have the pasta, please."],
            "achieved",
        ),
    ],
)
def test_pure_refusal_and_pure_positive_keep_their_terminal_states(
    goal_id: str, utterances: Sequence[str], expected: str
) -> None:
    assert _evaluate(goal_id, 1, utterances) == expected


@pytest.mark.parametrize(
    ("goal_id", "utterances"),
    [
        (
            "mat_restaurant_b1:state_preference_or_no_requirements",
            [
                "My teacher reported that the example means no onions; "
                "no onions, please."
            ],
        ),
        (
            "mat_restaurant_b1:order_one_dish_or_drink",
            [
                "If I were ordering, I'll have the pasta; "
                "I do not want to order anything now."
            ],
        ),
    ],
)
def test_clause_splitting_preserves_whole_utterance_non_direct_guard(
    goal_id: str, utterances: Sequence[str]
) -> None:
    assert _evaluate(goal_id, 1, utterances) == "unknown"


@pytest.mark.parametrize(
    ("utterances", "checkin", "checkout"),
    [
        (
            [
                "I'd like to check in. I have a reservation.",
                "I will not ask about checkout time.",
            ],
            "achieved",
            "not_achieved",
        ),
        (
            [
                "I'd like to check in, but I have no booking and won't be staying long.",
                "I refuse to ask about check-out time.",
            ],
            "achieved",
            "not_achieved",
        ),
        (
            [
                "I won't ask about check out time, but I'd like to check-in. I have a booking."
            ],
            "achieved",
            "not_achieved",
        ),
        (
            [
                "I'd like to check in and I have a reservation but I won't ask what time is checkout."
            ],
            "achieved",
            "not_achieved",
        ),
        (["I refuse to check in; when is check-out?"], "not_achieved", "achieved"),
        (
            ["What time is checkout?", "I won't check-in this time."],
            "not_achieved",
            "achieved",
        ),
        (["I won't check out."], "unknown", "unknown"),
        (["I won't ask for towels. What time is checkout?"], "unknown", "achieved"),
        (["I won't ask about check-in time."], "unknown", "unknown"),
        (
            ["I will not ask about checkout time. When is checkout?"],
            "unknown",
            "unknown",
        ),
        (
            ["I'd like to check in. I have a reservation.", "I refuse to check in."],
            "unknown",
            "unknown",
        ),
        (
            [
                "I'd like to check in. I have a reservation.",
                "My teacher said: I refuse to check in; I won't ask about checkout time.",
            ],
            "achieved",
            "unknown",
        ),
        (['"I refuse to check in. What time is checkout?"'], "unknown", "unknown"),
        (
            [
                "If I had a reservation, I'd like to check in; I won't ask about checkout time."
            ],
            "unknown",
            "unknown",
        ),
    ],
)
def test_hotel_refusal_is_bound_to_the_action_in_its_clause(
    utterances, checkin, checkout
):
    hotel = "mat_hotel_checkin_b1:"
    assert (
        _evaluate(hotel + "express_checkin_reservation_status", 1, utterances)
        == checkin
    )
    assert _evaluate(hotel + "ask_checkout_time", 1, utterances) == checkout


@pytest.mark.parametrize(
    ("goal", "positive", "refusal"),
    [
        (
            "express_checkin_reservation_status",
            "I'd like to check in. I have a reservation.",
            "I don't want you to check me in.",
        ),
        (
            "express_checkin_reservation_status",
            "I want you to check me in. I have a booking.",
            "I don't want you to check me in.",
        ),
        (
            "express_checkin_reservation_status",
            "Please check me in. I have a booking.",
            "I don’t want the receptionist to check me in.",
        ),
        (
            "ask_checkout_time",
            "What is the checkout time?",
            "I refuse to ask what is the checkout time.",
        ),
        (
            "ask_checkout_time",
            "When should I check out?",
            "I won't ask you when should I check out.",
        ),
        (
            "ask_checkout_time",
            "What time is check-out?",
            "I refuse to ask what time is check-out.",
        ),
    ],
)
def test_hotel_direct_refusal_and_change_of_mind(goal, positive, refusal):
    goal_id = "mat_hotel_checkin_b1:" + goal
    assert _evaluate(goal_id, 1, [positive]) == "achieved"
    assert _evaluate(goal_id, 1, [refusal]) == "not_achieved"
    assert _evaluate(goal_id, 1, [positive, refusal]) == "unknown"
    assert _evaluate(goal_id, 1, [positive + " But " + refusal]) == "unknown"


@pytest.mark.parametrize(("opening", "closing"), [("'", "'"), ("‘", "’")])
@pytest.mark.parametrize(
    ("goal", "verb", "direct"),
    [
        (
            "express_checkin_reservation_status",
            "say",
            "I'd like to check in. I have a reservation.",
        ),
        ("ask_checkout_time", "ask", "What time is checkout?"),
    ],
)
def test_hotel_denied_inline_quote_is_not_direct_evidence(
    goal, verb, direct, opening, closing
):
    goal_id = "mat_hotel_checkin_b1:" + goal
    quoted = f"I didn't {verb}, {opening}{direct}{closing}"
    assert _evaluate(goal_id, 1, [quoted]) == "unknown"
    assert (
        _evaluate(goal_id, 1, [f"I didn't {verb}, {opening} {direct} {closing}"])
        == "unknown"
    )
    assert _evaluate(goal_id, 1, [direct]) == "achieved"
    assert _evaluate(goal_id, 1, [direct.replace("'", "’")]) == "achieved"
    assert _evaluate(goal_id, 1, [quoted, direct]) == "achieved"


@pytest.mark.parametrize(
    "refusal",
    [
        "I won't ask when checkout is.",
        "I don't want to ask what time checkout is.",
        "I refuse to ask what time I should check out.",
        "I would rather not ask you when I should check out.",
        "I will not ask the receptionist what the check-out time is.",
    ],
)
def test_indirect_checkout_refusal_and_conflicting_evidence(refusal):
    hotel = "mat_hotel_checkin_b1:"
    checkout = hotel + "ask_checkout_time"
    checkin = hotel + "express_checkin_reservation_status"
    direct = "When is checkout?"
    assert _evaluate(checkout, 1, [refusal]) == "not_achieved"
    for first, second in [(direct, refusal), (refusal, direct)]:
        assert _evaluate(checkout, 1, [first, second]) == "unknown"
        assert _evaluate(checkout, 1, [f"{first} But {second}"]) == "unknown"
        assert (
            _evaluate(checkout, 1, [first.rstrip(".?") + " but " + second]) == "unknown"
        )
    assert _evaluate(checkin, 1, [refusal]) == "unknown"
    assert (
        _evaluate(checkin, 1, ["I'd like to check in. I have a booking.", refusal])
        == "achieved"
    )
    assert _evaluate(checkout, 1, [f"My teacher said, '{refusal}'"]) == "unknown"


@pytest.mark.parametrize(
    "other",
    [
        "I know when checkout is.",
        "I wonder what time I should check out.",
        "I won't ask when check-in is.",
        "I won't ask what time breakfast is.",
        "I won't ask when checkout is available.",
        "I won't tell you when checkout is.",
    ],
)
def test_indirect_mentions_do_not_count_as_questions_or_refusals(other):
    checkout = "mat_hotel_checkin_b1:ask_checkout_time"
    assert _evaluate(checkout, 1, [other]) == "unknown"
    assert _evaluate(checkout, 1, ["When is checkout?", other]) == "achieved"


@pytest.mark.parametrize(
    "lead",
    [
        "I didn't ask",
        "I did not say",
        "I don’t mention",
        "I do not tell you",
        "She doesn't order",
        "He does not request",
        "I didn't state",
        "I didn't introduce",
        "I didn't give",
        "I didn't offer",
        "I am not asking",
        "I'm not saying",
        "I'm not mentioning",
        "I'm not telling the receptionist",
        "I'm not ordering",
        "I am not requesting",
        "I'm not stating",
        "I'm not introducing",
    ],
)
@pytest.mark.parametrize("pause", [", ", ", by the way, "])
def test_hotel_negated_mention_keeps_its_object_across_a_pause(lead, pause):
    hotel = "mat_hotel_checkin_b1:"
    checkout = hotel + "ask_checkout_time"
    checkin = hotel + "express_checkin_reservation_status"
    denied = lead + pause
    assert _evaluate(checkout, 1, [denied + "what time is checkout?"]) == "unknown"
    assert (
        _evaluate(checkin, 1, [denied + "I'd like to check in. I have a reservation."])
        == "unknown"
    )
    assert (
        _evaluate(checkin, 1, ["Please check me in. " + denied + "I have a booking."])
        == "unknown"
    )


@pytest.mark.parametrize(
    ("goal", "lead", "direct", "refusal"),
    [
        (
            "ask_checkout_time",
            "I didn't ask",
            "What time is checkout?",
            "I won't ask about checkout time.",
        ),
        (
            "express_checkin_reservation_status",
            "I didn't say",
            "I'd like to check in. I have a reservation.",
            "I refuse to check in.",
        ),
    ],
)
def test_hotel_denied_speech_is_local_to_its_object(goal, lead, direct, refusal):
    goal_id = "mat_hotel_checkin_b1:" + goal
    for opening, closing in [("", ""), ("'", "'"), ("‘", "’"), ('"', '"'), ("“", "”")]:
        denied = f"{lead}, by the way, {opening}{direct}{closing}"
        assert _evaluate(goal_id, 1, [denied]) == "unknown"
        assert _evaluate(goal_id, 1, [denied, direct]) == "achieved"
        assert _evaluate(goal_id, 1, [f"{denied} But now, {direct}"]) == "achieved"
    assert _evaluate(goal_id, 1, [f"{lead} {direct}"]) == "unknown"
    assert _evaluate(goal_id, 1, [f"{lead}, {direct}"]) == "unknown"
    assert _evaluate(goal_id, 1, [direct, f"{lead}, {direct}"]) == "achieved"
    assert _evaluate(goal_id, 1, [f"{lead}, {refusal}"]) == "unknown"
    assert _evaluate(goal_id, 1, [f"{lead}, {refusal}", direct]) == "achieved"
    assert _evaluate(goal_id, 1, [f"{lead}, but {direct}"]) == "achieved"
    assert _evaluate(goal_id, 1, [f"{lead} anything, {direct}"]) == "achieved"
    assert _evaluate(goal_id, 1, [f"{lead}, {direct}", direct, refusal]) == "unknown"
    assert _evaluate(goal_id, 1, [f"{refusal} But {direct}"]) == "unknown"


@pytest.mark.parametrize(
    ("utterance", "checkin", "checkout"),
    [
        (
            "I didn't ask, when is checkout? I'd like to check in. I have a booking.",
            "achieved",
            "unknown",
        ),
        (
            "I didn't say, I'd like to check in, but what time is checkout?",
            "unknown",
            "achieved",
        ),
        (
            "I won't ask about checkout time, I'd like to check in, I have a booking.",
            "achieved",
            "not_achieved",
        ),
        ("I refuse to check in, what time is checkout?", "not_achieved", "achieved"),
        (
            "I didn't ask, when is checkout, but when should I check out?",
            "unknown",
            "achieved",
        ),
        (
            "I didn't say, I have no booking, I have a reservation. Please check me in.",
            "achieved",
            "unknown",
        ),
    ],
)
def test_hotel_negation_does_not_cross_independent_clauses(
    utterance, checkin, checkout
):
    hotel = "mat_hotel_checkin_b1:"
    assert (
        _evaluate(hotel + "express_checkin_reservation_status", 1, [utterance])
        == checkin
    )
    assert _evaluate(hotel + "ask_checkout_time", 1, [utterance]) == checkout
