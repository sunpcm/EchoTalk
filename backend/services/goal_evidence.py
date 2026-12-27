"""Detect quotation, demonstration, reported speech and hypothetical answers."""

import re

REPORTED_SPEAKER_PATTERN = (
    r"\b(?:my|your|his|her|their|our|the)?\s*"
    r"(?:friend|teacher|professor|boss|manager|colleague|classmate|"
    r"co-worker|coworker|sister|brother|mother|mom|father|dad|"
    r"he|she|they|customer|client|person|guy|man|woman|someone|somebody|"
    r"receptionist|waiter|waitress|partner|wife|husband|child|kid|"
    r"doctor|nurse)\b"
)
_REPORTED_SPEECH_RE = re.compile(
    REPORTED_SPEAKER_PATTERN
    + r"\s+(?:said|says|told|tells|asked|asks|mentioned|quoted|"
    r"explained|replied)\b"
)


def _is_reported_speech(text: str) -> bool:
    return bool(_REPORTED_SPEECH_RE.search(text))


_HYPOTHETICAL_RE = re.compile(
    r"(?:if|what if|suppose|imagine|what would|would you|should i)\b",
    re.IGNORECASE,
)


def _is_hypothetical(text: str) -> bool:
    return bool(_HYPOTHETICAL_RE.match(text.strip()))


_QUOTATION_RE = re.compile(r'["\u201c\u201d\u00ab\u00bb]')

_REPORTING_VERB_RE = re.compile(
    r"\b(?:says|said|states|stated|writes|wrote|reads|read|"
    r"quotes|quoted|according to|mentions|mentioned|reports|reported)\b",
    re.IGNORECASE,
)

_INSTRUCTION_VERB_RE = re.compile(
    r"\b(?:repeat|recite|copy|echo|read out|read aloud)\b",
    re.IGNORECASE,
)

_META_REFERENCE_RE = re.compile(
    r"\b(?:the\s+)?(?:example|phrase|sentence|word|question|"
    r"dialogue|quotation|quote|line)\b",
    re.IGNORECASE,
)

_MEANING_VERB_RE = re.compile(
    r"\b(?:mean|means|meaning|synonym|translate|translation)\b",
    re.IGNORECASE,
)


def _has_paired_single_quote(text: str) -> bool:
    """True when one whole utterance is wrapped in a pair of single quotes.

    Straight and curly single quotes are both normalized to ``'`` upstream, so
    this checks the segment boundary (leading ``'`` and trailing ``'``) only.
    Internal apostrophes such as ``I'll``, ``I'm`` or ``don't`` never sit at the
    start of the stripped utterance, so they are not mistaken for quotation.
    """
    stripped = text.strip()
    if not stripped.startswith("'"):
        return False
    end = stripped.rstrip(".?!")
    return len(end) >= 2 and end.endswith("'")


def _is_quoted_or_meta(text: str) -> bool:
    """Reject quoted, reported, demonstration or metalinguistic framing.

    A goal counts only when the student directly performs the action, so an
    utterance that quotes someone else, reports speech, instructs someone to
    repeat an example, or asks what a phrase/word means is not direct evidence.
    """
    if _QUOTATION_RE.search(text):
        return True
    if _has_paired_single_quote(text):
        return True
    if _REPORTING_VERB_RE.search(text):
        return True
    if _INSTRUCTION_VERB_RE.search(text):
        return True
    return bool(_META_REFERENCE_RE.search(text) and _MEANING_VERB_RE.search(text))


def is_non_direct(text: str) -> bool:
    """Check a normalized whole student turn before extracting sentences."""
    return (
        _is_reported_speech(text) or _is_hypothetical(text) or _is_quoted_or_meta(text)
    )
