"""Narrow, versioned form checks for the five practice skills.

These report an observed expression in a student turn, never BKT mastery.
Unclear, quoted, incompatible or absent evidence stays unknown.
"""

import re
from collections.abc import Callable, Sequence

from models.goal_evaluation import GoalResult
from services.goal_evidence import REPORTED_SPEAKER_PATTERN, is_non_direct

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
_EXAMPLE = (
    r"(?:example(?: answer| sentence)?|(?:sample|model) "
    r"(?:sentence|answer|response|question)|sentence to repeat)"
)
_HESITATION = re.compile(r"(?:(?:u+[hm]+|h+m+)\b[,， ]*)+")
_REPORT = r"\b(?:said|says|told me)(?: this| that| the following)?"
# A reporting verb alone can frame a sentence in this turn. Only a complete
# introduction may suppress the next turn ("That's not what I said" cannot).
_SAME_TURN_REPORT = re.compile(rf"{_REPORT}[:,]?$")
_EXPLICIT_LEAD = re.compile(
    rf"(?:{_HESITATION.pattern})?(?:(?:{REPORTED_SPEAKER_PATTERN}|i) {_REPORT}"
    r"|(?:(?:well|now|okay|so),? )?(?:"
    r"(?:(?:here|this)(?: is|'s) (?:just )?|for |"
    r"(?:let me |i'll |i will |i'm going to |i am going to )"
    r"(?:read (?:out )?|give (?:you )?))"
    rf"(?:an? |the |this |my )?{_EXAMPLE}(?: aloud| out loud)?"
    r"|(?:let me |i'll |i will )read (?:this|it|the sentence)(?: aloud| out loud)?"
    rf"|(?:an? |the )?{_EXAMPLE}(?: is| goes like this)?)"
    r"|(?:(?:well|now),? )?(?:please )?(?:repeat after me|"
    r"(?:explain|translate|recite) the following (?:sentence|phrase)|"
    r"(?:imagine|suppose) (?:this|that))"
    r"|how (?:do|should|would|can) (?:i|we|you) (?:say|pronounce) (?:this|that)"
    r"|what (?:is the meaning of (?:this|that)|(?:does|do|would|did) .{1,60}? mean)"
    rf")(?:[,， ]+{_HESITATION.pattern})?[:,]?"
)
_FRAMED = re.compile(
    r"\b(?:examples?|samples?|model (?:answer|sentence|response|question)|"
    r"demonstrat(?:e|ion)|"
    r"repeat|recite|read (?:out|aloud)|"
    r"what (?:does|do|would|did) .{1,60}? mean|meaning of|explain|translate|"
    r"translation|how (?:do|should|would|can) (?:i|you|we) (?:say|pronounce)|"
    r"what if|imagine|suppose|quot(?:e|ed|ation)|said|says|told me|according to)\b"
)
_QUOTE_MARK = re.compile(r"""["“”«»]|(?<!\w)'""")
_APOSTROPHES = str.maketrans("‘’", "''")
_BOUNDARY = re.compile(r"(?:[?!;。！？；]+|[.…]+(?=\s|$))")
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
    # The placeholder must survive sentence splitting to consume a reading cue.
    return " <quote> ; " if _BOUNDARY.search(body) else " <quote> "


def _check_form(positive: str, negative: str) -> Callable[[Sequence[str]], GoalResult]:
    expected, mistake = re.compile(positive), re.compile(negative)

    def check(utterances: Sequence[str]) -> GoalResult:
        observed: set[GoalResult] = set()
        uncertain: set[GoalResult] = set()
        awaiting_example = False
        for turn in utterances:
            text = " ".join(turn.casefold().translate(_APOSTROPHES).split())
            # A pause or a standalone "um" is not the promised example.
            # Never drop a sentence containing other words.
            sentences = [
                part.strip()
                for part in _BOUNDARY.split(_QUOTED.sub(_mask_quote, text))
                if part.strip() and not _HESITATION.fullmatch(part.strip())
            ]
            if not sentences:
                continue
            # An ASR break can separate a standalone cue from its example.
            # Treat the following turn like an example in the original turn:
            # even a multi-sentence reading cannot count as a direct answer.
            follows_cue = awaiting_example
            awaiting_example = bool(_EXPLICIT_LEAD.fullmatch(sentences[-1]))
            if (
                follows_cue
                or _EXPLICIT_LEAD.fullmatch(sentences[0])
                or _SAME_TURN_REPORT.search(sentences[0])
            ):
                continue
            # "I said hello" and "free samples" may be ordinary narration.
            # Retain possible counterevidence without awarding credit for it.
            ambiguous = (
                is_non_direct(text) or _FRAMED.search(text) or _QUOTE_MARK.search(text)
            )
            evidence = uncertain if ambiguous else observed
            for sentence in sentences:
                answer = _REPAIR.sub("", sentence)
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
