"""Narrow, versioned form checks for the five practice skills.

These report an observed expression in a student turn, never BKT mastery.
Unclear, quoted, incompatible or absent evidence stays unknown.
"""

import re
from collections.abc import Callable, Sequence

from models.goal_evaluation import GoalResult
from services.goal_evidence import is_non_direct

_HOUR = (
    r"(?:0?[1-9]|1[0-2]|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)"
)
_CLOCK = (
    rf"(?:{_HOUR}(?: o'clock| thirty| fifteen)?(?: [ap]\.?m)?"
    r"|(?:0?[1-9]|1[0-2]):[0-5][0-9](?: [ap]\.?m)?"
    r"|(?:[01]?[0-9]|2[0-3]):[0-5][0-9])"
)
_UNAMBIGUOUS_CLOCK = rf"(?!{_HOUR}(?: at the station)?$){_CLOCK}"
# Match pairs before splitting sentences. Never treat a possessive apostrophe
# (parents' car) or the apostrophe in a contraction as an opening quote.
_QUOTED = re.compile(r'"[^"]*"|“[^”]*”|«[^»]*»' r"|(?<!\w)'.*?'(?!\w)")
_EXPLICIT_LEAD = re.compile(
    r"(?:\b(?:said|says|told me)(?: this| that| the following)?"
    r"|^(?:(?:here|this)(?: is|'s) (?:just )?|for |let me read )(?:an? |the )?"
    r"(?:example(?: aloud)?|sample (?:sentence|answer|question)|sentence to repeat)"
    r"|^(?:(?:well|now),? )?(?:please )?(?:repeat after me|"
    r"(?:explain|translate|recite) the following (?:sentence|phrase)|"
    r"(?:imagine|suppose) (?:this|that))"
    r"|^how (?:do|should|would|can) (?:i|we|you) (?:say|pronounce) (?:this|that)"
    r"|^what (?:is the meaning of (?:this|that)|(?:does|do|would|did) .{1,60}? mean)"
    r")[:,]?$"
)
_FRAMED = re.compile(
    r"\b(?:examples?|samples?|demonstrat(?:e|ion)|"
    r"repeat|recite|read (?:out|aloud)|"
    r"what (?:does|do|would|did) .{1,60}? mean|meaning of|explain|translate|"
    r"translation|how (?:do|should|would|can) (?:i|you|we) (?:say|pronounce)|"
    r"what if|imagine|suppose|quot(?:e|ed|ation)|said|says|told me|according to)\b"
)
_QUOTE_MARK = re.compile(r"""["“”«»]|(?<!\w)'""")
_APOSTROPHES = str.maketrans("‘’", "''")
_BOUNDARY = re.compile(r"(?:[?!;。！？；]+|\.+(?=\s|$))")
_REPAIR = re.compile(r"^(?:sorry|i mean|actually)[, ]+")
_DESTINATION = (
    r"(?:(?:a|the|my|our) (?:park|beach|store|museum|office|shop|market|mall|"
    r"cafe|airport|station|library|cinema|supermarket|gym|bank|hospital|zoo|school|restaurant)"
    r"|school|work|london|paris|shanghai|beijing|singapore|tokyo|new york|guangzhou|shenzhen|hangzhou|hong kong)"
)
_FORMS = {
    "verb_tense_past": (
        rf"(?:yesterday,? )?i went to {_DESTINATION}(?: with (?:my )?(?:friends|family))?(?: yesterday)?",
        rf"(?:yesterday,? i go to {_DESTINATION}|i go to {_DESTINATION} yesterday)",
    ),
    "article_usage": (
        r"(?:i'd like|i would like|can i (?:have|get)|i'll have) (?:an apple|a sandwich)(?:,? please)?",
        r"(?:i'd like|i would like|can i (?:have|get)|i'll have) (?:a apple|an sandwich)(?:,? please)?",
    ),
    "verb_tense_present": (
        r"i (?:usually )?(?:take the (?:bus|train|subway)|walk|cycle) to work(?: every day)?",
        r"i (?:usually )?(?:takes the (?:bus|train|subway)|walks|cycles) to work(?: every day)?",
    ),
    "subject_verb_agreement": (
        rf"(?:she|he) (?:works (?:in|at|for) {_DESTINATION}|takes the (?:bus|train|subway) to work)",
        rf"(?:she|he) (?:work (?:in|at|for) {_DESTINATION}|take the (?:bus|train|subway) to work)",
    ),
    "preposition": (
        rf"(?:let's|we can|shall we|can we) meet (?:at the station )?at {_CLOCK}(?: at the station)?",
        rf"(?:let's|we can|shall we|can we) meet (?:at the station )?(?:in|on) {_UNAMBIGUOUS_CLOCK}(?: at the station)?",
    ),
}


def _mask_quote(match: re.Match[str]) -> str:
    # A closing quote can follow the sentence terminator. Keep that boundary
    # so the next answer is not joined to the speaker's introduction.
    body = match[0][1:-1].rstrip()
    return " … ; " if _BOUNDARY.search(body) else " … "


def _check_form(positive: str, negative: str) -> Callable[[Sequence[str]], GoalResult]:
    expected, mistake = re.compile(positive), re.compile(negative)

    def check(utterances: Sequence[str]) -> GoalResult:
        observed: set[GoalResult] = set()
        uncertain: set[GoalResult] = set()
        for turn in utterances:
            text = " ".join(turn.casefold().translate(_APOSTROPHES).split())
            # A cue in later narration does not frame the preceding answer.
            # Only an explicit introduction can exclude the whole example.
            sentences = _BOUNDARY.split(_QUOTED.sub(_mask_quote, text))
            if _EXPLICIT_LEAD.search(sentences[0].strip()):
                continue
            # "I said hello" and "free samples" may be ordinary narration.
            # Retain possible counterevidence without awarding credit for it.
            ambiguous = (
                is_non_direct(text) or _FRAMED.search(text) or _QUOTE_MARK.search(text)
            )
            evidence = uncertain if ambiguous else observed
            for sentence in sentences:
                answer = _REPAIR.sub("", sentence.strip())
                if expected.fullmatch(answer):
                    evidence.add(GoalResult.achieved)
                elif mistake.fullmatch(answer):
                    evidence.add(GoalResult.not_achieved)
        if len(observed) != 1 or not uncertain.issubset(observed):
            return GoalResult.unknown
        return observed.pop()

    return check


PRACTICE_SKILLS = {
    f"mat_practice_{tag}{variant}:use_target_form": tag
    for tag in _FORMS
    for variant in ("", "_b2")
}
PRACTICE_HANDLERS = {
    goal_id: _check_form(*_FORMS[tag]) for goal_id, tag in PRACTICE_SKILLS.items()
}
