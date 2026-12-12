"""Deterministic scenario-goal rule engine for pilot and practice goals.

Pure standard-library function with no database, worker, generator or LLM
dependency. The caller guarantees ``user_utterances`` contains only student
speech.

Each goal resolves to one of four terminal states:

* ``achieved``: evidence clearly and affirmatively satisfies the goal.
* ``not_achieved``: explicit refusal or an observed target-form error in practice.
* ``unknown``: evidence is missing, ambiguous, quoted, negated, hypothetical
  or contradictory.
* ``not_assessed``: unsupported goal id or version.

The rules use narrow template patterns with local grammatical constraints
between an action verb and its object (for example an order verb followed
immediately by a food/drink noun), plus small closed vocabularies. They stay
conservative: phrasing that cannot be matched reliably falls back to
``unknown``.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Sequence

from models.goal_evaluation import GoalResult
from services.goal_evidence import is_non_direct as _is_non_direct
from services.practice_goals import PRACTICE_HANDLERS

EVALUATOR_VERSION = "deterministic-goal-v3"

SUPPORTED_GOAL_IDS = frozenset(
    {
        "mat_biz_greet_b1:introduce_name_and_role",
        "mat_biz_greet_b1:ask_other_work_question",
        "mat_hotel_checkin_b1:express_checkin_reservation_status",
        "mat_hotel_checkin_b1:ask_checkout_time",
        "mat_restaurant_b1:order_one_dish_or_drink",
        "mat_restaurant_b1:state_preference_or_no_requirements",
        *PRACTICE_HANDLERS,
    }
)


def _norm(text: str) -> str:
    text = text.replace("\u2019", "'").replace("\u2018", "'")
    return re.sub(r"\s+", " ", text.lower()).strip()


_REFUSAL_MARKER_RES = (
    re.compile(r"\bi refuse\b"),
    re.compile(r"\bi (?:don't|do not) want\b"),
    re.compile(r"\bi (?:won't|will not)\b"),
    re.compile(r"\bi(?:'m| am) not going to\b"),
    re.compile(r"\bi(?:'d| would) rather not\b"),
)


def _has_refusal_marker(text: str) -> bool:
    return any(pattern.search(text) for pattern in _REFUSAL_MARKER_RES)


def _refusal(text: str, action_words: tuple[str, ...]) -> bool:
    if not _has_refusal_marker(text):
        return False
    return any(word in text for word in action_words)


_NEGATED_MENTION_RES = (
    re.compile(
        r"\b(?:did not|didn't|do not|don't|does not|doesn't)\s+"
        r"(?:ask|say|mention|tell|order|request|state|introduce|give|offer)\b"
    ),
    re.compile(
        r"\b(?:i am not|i'm not)\s+"
        r"(?:asking|saying|mentioning|telling|ordering|requesting|stating|"
        r"introducing)\b"
    ),
)


def _is_negated_mention(text: str) -> bool:
    return any(pattern.search(text) for pattern in _NEGATED_MENTION_RES)


_ROLE_NOUNS = frozenset(
    {
        "accountant",
        "actor",
        "actress",
        "administrator",
        "analyst",
        "architect",
        "artist",
        "assistant",
        "attorney",
        "banker",
        "barista",
        "businessman",
        "businesswoman",
        "cashier",
        "ceo",
        "chef",
        "clerk",
        "consultant",
        "coordinator",
        "cook",
        "cfo",
        "cto",
        "dancer",
        "data scientist",
        "dentist",
        "designer",
        "developer",
        "director",
        "doctor",
        "driver",
        "editor",
        "electrician",
        "engineer",
        "entrepreneur",
        "farmer",
        "founder",
        "graphic designer",
        "journalist",
        "lawyer",
        "librarian",
        "manager",
        "marketer",
        "mechanic",
        "musician",
        "nurse",
        "officer",
        "owner",
        "pharmacist",
        "photographer",
        "pilot",
        "plumber",
        "product manager",
        "product owner",
        "professor",
        "programmer",
        "project manager",
        "receptionist",
        "reporter",
        "researcher",
        "salesperson",
        "sales",
        "scientist",
        "secretary",
        "singer",
        "software engineer",
        "specialist",
        "student",
        "supervisor",
        "teacher",
        "technician",
        "trader",
        "translator",
        "writer",
        "waiter",
        "waitress",
    }
)


_DIRECT_SELF_CLAUSE_PREFIX = r"(?:^|[.!?;,]\s*|\b(?:and|but)\s+)"
_NAME_EXPLICIT_RE = re.compile(
    rf"{_DIRECT_SELF_CLAUSE_PREFIX}(?:my name (?:is|'s)\s+"
    r"['\"]?([a-z][a-z'-]*))",
    re.IGNORECASE,
)
_NAME_SELF_RE = re.compile(
    rf"{_DIRECT_SELF_CLAUSE_PREFIX}(?:(?:i am|i'm)\s+"
    r"['\"]?([a-z][a-z'-]*))",
    re.IGNORECASE,
)
_NEGATED_NAME_RE = re.compile(
    r"\bmy name (?:is|'s)\s+not\b|\bmy name isn't\b",
    re.IGNORECASE,
)


def _has_name(raw: str) -> bool:
    stripped = raw.strip()
    text = _norm(stripped)
    if _is_negated_mention(text) or _NEGATED_NAME_RE.search(text):
        return False
    match = _NAME_EXPLICIT_RE.search(stripped)
    if match and match.group(1):
        return match.group(1).casefold() != "not"
    match = _NAME_SELF_RE.search(stripped)
    return bool(
        match
        and match.group(1)
        and match.group(1).casefold() != "not"
        and match.group(1)[0].isupper()
    )


_ROLE_ARTICLE_RE = re.compile(
    rf"{_DIRECT_SELF_CLAUSE_PREFIX}(?:(?:i am|i'm)\s+(?:a|an)\s+"
    r"([a-z][a-z\- ]*?)"
    r"(?=\s+(?:and|but|or|so|because|which|who|that|where|when|if|"
    r"although|though|while|on)\b|[,.!?;]|$))",
    re.IGNORECASE,
)


def _is_role_phrase(phrase: str) -> bool:
    words = [word for word in phrase.split() if word]
    if not words:
        return False
    if " ".join(words) in _ROLE_NOUNS:
        return True
    return words[-1] in _ROLE_NOUNS


def _has_role(text: str) -> bool:
    if _is_negated_mention(text):
        return False
    match = _ROLE_ARTICLE_RE.search(text)
    if match:
        return _is_role_phrase(match.group(1).strip(" ,.-"))
    return False


_INTRODUCE_ACTION = (
    "name",
    "job",
    "role",
    "work",
    "introduce",
    "myself",
    "occupation",
    "profession",
)


def _introduce_name_and_role(utterances: Sequence[str]) -> GoalResult:
    has_name = False
    has_role = False
    refusal = False
    for raw in utterances:
        low = _norm(raw)
        if _is_non_direct(low):
            continue
        if _refusal(low, _INTRODUCE_ACTION):
            refusal = True
        if not has_name and _has_name(raw):
            has_name = True
        if not has_role and _has_role(low):
            has_role = True
    if refusal and (has_name or has_role):
        return GoalResult.unknown
    if refusal:
        return GoalResult.not_achieved
    if has_name and has_role:
        return GoalResult.achieved
    return GoalResult.unknown


_ASK_WORK_RES = (
    re.compile(r"\bwhat (?:do|did) you do for (?:work|a living)\b", re.IGNORECASE),
    re.compile(
        r"\bwhat is your (?:job|occupation|profession|role|work)\b",
        re.IGNORECASE,
    ),
    re.compile(r"\bwhere do you work\b", re.IGNORECASE),
    re.compile(r"\bwhat (?:kind|type|sort) of work do you do\b", re.IGNORECASE),
)


def _ask_other_work_positive(text: str) -> bool:
    if _is_negated_mention(text):
        return False
    return any(pattern.search(text) for pattern in _ASK_WORK_RES)


_ASK_WORK_ACTION = ("ask", "job", "work", "role", "question")


def _ask_other_work_question(utterances: Sequence[str]) -> GoalResult:
    return _single_condition(
        utterances,
        _ask_other_work_positive,
        lambda text: _refusal(text, _ASK_WORK_ACTION),
    )


_CHECK_IN = r"check[\s-]?in\b"
_CHECK_ME_IN = r"check me in\b"
_CHECKIN_RES = (
    re.compile(rf"\b(?:i'd like|i would like|i want|i need|i'd love) to {_CHECK_IN}"),
    re.compile(r"\b(?:i'm|i am) (?:here to )?check(?:ing)?[\s-]?in\b"),
    re.compile(rf"^(?:(?:can|could|will|would) you )?(?:please )?{_CHECK_ME_IN}"),
    re.compile(rf"^(?:i'd like|i would like|i want) you to {_CHECK_ME_IN}"),
)


def _checkin_request(text: str) -> bool:
    return any(pattern.search(text) for pattern in _CHECKIN_RES)


_RESERVATION_RES = (
    re.compile(
        r"\b(?:i have|i've got|i made|i booked)\s+(?:a\s+)?"
        r"(?:reservation|booking)\b",
        re.IGNORECASE,
    ),
    re.compile(
        r"\b(?:i have|i've got|i made|i booked)\s+no\s+"
        r"(?:reservation|booking)\b",
        re.IGNORECASE,
    ),
    re.compile(
        r"\b(?:i don't have|i do not have|i haven't made|i have not made)\s+"
        r"(?:a\s+)?(?:reservation|booking)\b",
        re.IGNORECASE,
    ),
    re.compile(r"\b(?:no|without)\s+(?:a\s+)?(?:reservation|booking)\b", re.IGNORECASE),
)


def _reservation_status(text: str) -> bool:
    return any(pattern.search(text) for pattern in _RESERVATION_RES)


_HOTEL_CLAUSE = re.compile(r"[.!?;,]|\b(?:but|and|yet)\b")
# A pause immediately after a negated speech verb can introduce its object.
# Once an object is already present, a comma still starts a new clause.
_HOTEL_DENIED_SPEECH = re.compile(
    rf"(?P<verb>{'|'.join(rule.pattern for rule in _NEGATED_MENTION_RES)})"
    r"(?: (?:you|them|the receptionist))?"
    r'(?:\s*,?\s*by the way)?\s*(?:,\s*|(?=["“«]))'
    r'(?P<quote>"[^"]*"|“[^”]*”|«[^»]*»)?'
)
# Normalization folds curly quotes. An apostrophe in I'd or didn't is
# neither an opening delimiter nor the end of a quoted example.
_HOTEL_INLINE_QUOTE = re.compile(r"(?<!\w)'.*?'(?!\w)")
_CHECKIN_REFUSAL_ACTION = re.compile(
    rf" (?:(?:to )?{_CHECK_IN}|(?:(?:you |the receptionist |them )?to )?{_CHECK_ME_IN})"
)
_CHECKOUT = r"check[\s-]?out\b"
_CHECKOUT_QUESTION = (
    rf"(?:(?:what time|when) (?:is|(?:do|should) i) {_CHECKOUT}|"
    rf"what is the {_CHECKOUT} time\b)"
)
_CHECKOUT_QUESTION_RE = re.compile(rf"\b{_CHECKOUT_QUESTION}")
# Indirect word order is evidence only as the object of a refused "ask".
# Require the whole clause ending so "when checkout is available" stays out.
_INDIRECT_CHECKOUT_QUESTION = (
    rf"(?:(?:when|what time) (?:{_CHECKOUT} is|i should {_CHECKOUT})|"
    rf"what (?:the )?{_CHECKOUT} time is)$"
)
_CHECKOUT_REFUSAL_ACTION = re.compile(
    r" (?:to )?ask (?:you |the receptionist )?"
    rf"(?:(?:about |for )?(?:the )?{_CHECKOUT} time\b|"
    rf"{_CHECKOUT_QUESTION}|{_INDIRECT_CHECKOUT_QUESTION})"
)


def _hotel_clauses(utterances: Sequence[str]) -> list[str]:
    # Splitting first could turn a quoted or reported example into evidence.
    clauses = []
    for raw in utterances:
        # Mask only a bounded quote belonging to the denial. Otherwise join
        # the verb to its object, leaving the next clause boundary intact.
        text = _HOTEL_DENIED_SPEECH.sub(
            lambda m: ";" if m["quote"] else m["verb"] + " ", _norm(raw)
        )
        if _is_non_direct(text):
            continue
        text = _HOTEL_INLINE_QUOTE.sub(";", text)
        for part in _HOTEL_CLAUSE.split(text):
            clause = part.strip()
            # A disavowed statement is neither a request nor a refusal.
            if clause and not _is_negated_mention(clause):
                clauses.append(clause)
    return clauses


def _hotel_refusal(clause: str, action: re.Pattern[str]) -> bool:
    return any(
        action.match(clause, marker.end())
        for pattern in _REFUSAL_MARKER_RES
        for marker in pattern.finditer(clause)
    )


def _express_checkin_reservation(utterances: Sequence[str]) -> GoalResult:
    has_checkin = False
    has_reservation = False
    refusal = False
    for low in _hotel_clauses(utterances):
        if _hotel_refusal(low, _CHECKIN_REFUSAL_ACTION):
            refusal = True
            continue
        if not has_checkin and _checkin_request(low):
            has_checkin = True
        if not has_reservation and _reservation_status(low):
            has_reservation = True
    if refusal and (has_checkin or has_reservation):
        return GoalResult.unknown
    if refusal:
        return GoalResult.not_achieved
    if has_checkin and has_reservation:
        return GoalResult.achieved
    return GoalResult.unknown


def _ask_checkout_positive(text: str) -> bool:
    if _has_refusal_marker(text):
        return False
    return bool(_CHECKOUT_QUESTION_RE.search(text))


def _ask_checkout_time(utterances: Sequence[str]) -> GoalResult:
    has_question = False
    refusal = False
    for clause in _hotel_clauses(utterances):
        if _hotel_refusal(clause, _CHECKOUT_REFUSAL_ACTION):
            refusal = True
        elif _ask_checkout_positive(clause):
            has_question = True
    if refusal and has_question:
        return GoalResult.unknown
    if refusal:
        return GoalResult.not_achieved
    return GoalResult.achieved if has_question else GoalResult.unknown


_ORDER_DETERMINERS = (
    r"a cup of|a glass of|a bottle of|a plate of|a bowl of|"
    r"a slice of|a piece of|a|an|the|some|one|two|three"
)
_ORDER_VERBS = (
    r"i'd like to order|i want to order|"
    r"i'll have|i will have|i'd like|i would like|i'll take|i will take|"
    r"i'd love|i want|i'll get|i will get|i'll order|"
    r"can i have|could i have|may i have|can i get|could i get|give me"
)
_ORDER_RE = re.compile(
    rf"\b(?:{_ORDER_VERBS})\s+(?:(?:{_ORDER_DETERMINERS})\s+)?([a-z]+)"
)


_FOOD_DRINK_WORDS = frozenset(
    {
        "apple",
        "appetizer",
        "bacon",
        "banana",
        "beer",
        "beef",
        "beverage",
        "bread",
        "burger",
        "burrito",
        "cake",
        "cappuccino",
        "cheese",
        "chicken",
        "chips",
        "chocolate",
        "cocktail",
        "coffee",
        "coke",
        "cookie",
        "cookies",
        "crab",
        "curry",
        "dessert",
        "drink",
        "dumplings",
        "egg",
        "eggs",
        "entree",
        "espresso",
        "fish",
        "fries",
        "fruit",
        "ham",
        "hamburger",
        "juice",
        "lamb",
        "lasagna",
        "latte",
        "lemonade",
        "lobster",
        "meat",
        "milk",
        "milkshake",
        "noodles",
        "omelet",
        "omelette",
        "orange",
        "pancake",
        "pancakes",
        "pasta",
        "pie",
        "pizza",
        "pork",
        "ravioli",
        "rice",
        "salad",
        "salmon",
        "sandwich",
        "sausage",
        "shrimp",
        "smoothie",
        "soda",
        "soup",
        "spaghetti",
        "starter",
        "steak",
        "sushi",
        "tacos",
        "tea",
        "toast",
        "tuna",
        "vegetable",
        "vegetables",
        "waffle",
        "waffles",
        "water",
        "wine",
    }
)


def _order_positive(text: str) -> bool:
    if _is_negated_mention(text):
        return False
    match = _ORDER_RE.search(text)
    if not match:
        return False
    return match.group(1) in _FOOD_DRINK_WORDS


_ORDER_ACTION = ("order", "anything", "meal", "food", "drink")


def _order_one_dish_or_drink(utterances: Sequence[str]) -> GoalResult:
    return _single_condition(
        utterances,
        _order_positive,
        lambda text: _refusal(text, _ORDER_ACTION),
    )


_NO_REQUIREMENT_RE = re.compile(
    r"\bno\s+(?:special\s+|dietary\s+)?"
    r"(?:requirements?|restrictions?|preferences?|requests?)\b",
    re.IGNORECASE,
)

_INGREDIENTS = frozenset(
    {
        "butter",
        "cilantro",
        "dairy",
        "garlic",
        "gluten",
        "nuts",
        "onion",
        "onions",
        "peanut",
        "peanuts",
        "pepper",
        "salt",
        "sugar",
        "shellfish",
        "soy",
        "spice",
        "spices",
    }
)

_ALLERGY_RE = re.compile(r"\b(?:allergic|allergy)\s+to\s+([a-z]+)", re.IGNORECASE)
_DIETARY_RE = re.compile(
    r"\b(?:don't|do not|can't|cannot)\s+(?:eat|drink)\s+"
    r"(?:a|an|the|some|any)?\s*([a-z]+)",
    re.IGNORECASE,
)
_NO_FOOD_RE = re.compile(r"\bno\s+([a-z]+)", re.IGNORECASE)


def _preference_positive(text: str) -> bool:
    if _is_negated_mention(text):
        return False
    if _NO_REQUIREMENT_RE.search(text):
        return True
    food_or_ingredient = _FOOD_DRINK_WORDS | _INGREDIENTS
    for pattern in (_ALLERGY_RE, _DIETARY_RE, _NO_FOOD_RE):
        match = pattern.search(text)
        if match and match.group(1) in food_or_ingredient:
            return True
    return False


_PREFERENCE_ACTION = (
    "preference",
    "requirement",
    "allergy",
    "allergic",
    "dietary",
    "tell",
    "restriction",
)


def _state_preference_or_no_requirements(
    utterances: Sequence[str],
) -> GoalResult:
    return _single_condition(
        utterances,
        _preference_positive,
        lambda text: _refusal(text, _PREFERENCE_ACTION),
    )


def _single_condition(
    utterances: Sequence[str],
    positive_fn: Callable[[str], bool],
    refusal_fn: Callable[[str], bool],
) -> GoalResult:
    has_positive = False
    has_refusal = False
    for raw in utterances:
        low = _norm(raw)
        if _is_non_direct(low):
            continue
        if refusal_fn(low):
            has_refusal = True
        if positive_fn(low):
            has_positive = True
    if has_refusal and has_positive:
        return GoalResult.unknown
    if has_refusal:
        return GoalResult.not_achieved
    if has_positive:
        return GoalResult.achieved
    return GoalResult.unknown


_GOAL_HANDLERS = {
    "mat_biz_greet_b1:introduce_name_and_role": _introduce_name_and_role,
    "mat_biz_greet_b1:ask_other_work_question": _ask_other_work_question,
    "mat_hotel_checkin_b1:express_checkin_reservation_status": (
        _express_checkin_reservation
    ),
    "mat_hotel_checkin_b1:ask_checkout_time": _ask_checkout_time,
    "mat_restaurant_b1:order_one_dish_or_drink": _order_one_dish_or_drink,
    "mat_restaurant_b1:state_preference_or_no_requirements": (
        _state_preference_or_no_requirements
    ),
    **PRACTICE_HANDLERS,
}


def evaluate_goal(
    goal_id: str,
    goal_version: int,
    user_utterances: Sequence[str],
) -> GoalResult:
    """Adjudicate one goal from its student-only utterance evidence."""
    if goal_id not in SUPPORTED_GOAL_IDS:
        return GoalResult.not_assessed
    if goal_version != 1:
        return GoalResult.not_assessed
    return _GOAL_HANDLERS[goal_id](list(user_utterances))
