"""Check new real grammar findings against individual student turns, offline."""

import re
import unicodedata
from collections.abc import Sequence

from services.assessment_providers import GrammarFinding

# Never join sentences, turn boundaries, or word fragments. Keep contractions,
# compounds, and other unrecognized symbols intact instead of stripping them.
# Keep punctuation before digits attached, including leading decimals like .5.
_SENTENCE_BREAK = re.compile(r"[!?;。！？；…]+|\.(?!\d)")
_SPACING = re.compile(r'[\s"“”()（）]+|[,，](?!\d)')
_GROUP_SPACE = re.compile(r"(?<=\d)[ \u00a0\u2009\u202f](?=\d{3}(?!\d))")
_TYPOGRAPHY = str.maketrans("‘’‐‑", "''--")

# Used only to compare proposed wording. Never expand a transcript for lookup.
_CONTRACTIONS = {
    "can't": "can not",
    "cannot": "can not",
    "won't": "will not",
    "shan't": "shall not",
    "let's": "let us",
}
_SUFFIXES = {"m": "am", "re": "are", "ve": "have", "ll": "will", "s": "'s", "d": "'d"}
_AMBIGUOUS = {"'s": {"is", "has"}, "'d": {"would", "had"}}
_BE = {"am", "is", "are", "was", "were", "be", "'s"}
# These require a bare infinitive. A contracted 'd may stand for "would".
_BASE_FORM_AUXILIARIES = {
    "do",
    "does",
    "did",
    "can",
    "could",
    "may",
    "might",
    "must",
    "shall",
    "should",
    "will",
    "would",
    "'d",
}


class GrammarEvidenceError(ValueError):
    """Fixed diagnostic only. Never include model or transcript text."""


def _sentences(text: str) -> list[str]:
    normalized = unicodedata.normalize("NFC", text).translate(_TYPOGRAPHY).lower()
    # Keep a space-separated thousands group together when splitting words.
    normalized = _GROUP_SPACE.sub(",", normalized)
    sentences = []
    for part in _SENTENCE_BREAK.split(normalized):
        words = [word.strip("'") for word in _SPACING.split(part)]
        sentence = " ".join(filter(None, words))
        if sentence:
            sentences.append(sentence)
    return sentences


def _letters_and_digits(text: str) -> str:
    return "".join(char for char in text if char.isalnum())


def _expanded(text: str) -> str:
    words = []
    for word in text.split():
        head, _, suffix = word.rpartition("'")
        if word in _CONTRACTIONS:
            words.append(_CONTRACTIONS[word])
        elif word.endswith("n't") and word != "ain't":
            words.extend((word[:-3], "not"))
        elif head.isalpha() and suffix in _SUFFIXES:
            words.extend((head, _SUFFIXES[suffix]))
        else:
            words.append(word)
    return " ".join(words)


def _same_wording(left: str, right: str) -> bool:
    if _letters_and_digits(left) == _letters_and_digits(right):
        return True
    left, right = _expanded(left), _expanded(right)
    if _letters_and_digits(left) == _letters_and_digits(right):
        return True
    # A possible reading is enough to withhold a second penalty. Do not
    # conflate explicit "is" with "has" or enumerate combinations of readings.
    return _words_match(left.split(), right.split())


def _words_match(left: list[str], right: list[str]) -> bool:
    return len(left) == len(right) and all(
        x == y or x in _AMBIGUOUS.get(y, ()) or y in _AMBIGUOUS.get(x, ())
        for x, y in zip(left, right)
    )


def _locate(sentences: Sequence[str], original: str) -> tuple[int, int]:
    """Return the unique sentence index across all turns and its word offset."""
    needle = f" {original} "
    location = None
    for index, sentence in enumerate(sentences):
        start = sentence.find(needle)
        if start == -1:
            continue
        # Advance only one character to catch overlapping repetitions.
        if location is not None or sentence.find(needle, start + 1) != -1:
            raise GrammarEvidenceError("ambiguous")
        location = index, sentence.count(" ", 0, start)
    if location is None:
        raise GrammarEvidenceError("not_found")
    return location


def _changed_words(original: str, corrected: str) -> tuple[int, int, list[str]]:
    """Trim shared context and return [start, end) plus replacement words."""
    before, after = original.split(), corrected.split()
    start = 0
    while start < min(len(before), len(after)) and before[start] == after[start]:
        start += 1
    while min(len(before), len(after)) > start and before[-1] == after[-1]:
        before.pop()
        after.pop()
    return start, len(before), after[start:]


def _competing_edits(sentence: str, first: str, second: str) -> bool:
    """Check apparent neighbors on the same expanded word boundaries."""
    source = _expanded(sentence)
    (start, end, left), (other, stop, right) = sorted(
        _changed_words(source, _expanded(result)) for result in (first, second)
    )
    if end > other or (start, end) == (other, stop):
        # Expansion revealed an overlap or two insertions at the same gap.
        return True
    # A wider replacement may already include the neighboring insertion,
    # e.g. "go -> goes to" and "school -> to school".
    if start < end:
        return end == other == stop and _words_match(left[-len(right) :], right)
    if end == other and _words_match(left, right[: len(left)]):
        return True

    # Only an inserted auxiliary can compete with a rewrite of the following
    # verb. "not" may come from the insertion (including n't) or the source.
    if not left or left[1:] not in ([], ["not"]):
        return False
    words = source.split()
    verb = end
    if len(left) == 1 and words[verb : verb + 1] == ["not"]:
        verb += 1
    if not other <= verb < stop:
        return False
    if left[0] in _BASE_FORM_AUXILIARIES:
        # Withhold both alternatives without guessing inflections (go/went).
        return bool(right) and any(map(str.isalpha, words[verb]))
    return (
        left[0] in _BE
        and words[verb].endswith("ing")
        and not any(word.endswith("ing") for word in right)
    )


def validate_grammar_evidence(
    turns: Sequence[str], findings: Sequence[GrammarFinding]
) -> None:
    """Reject the batch unless every original names one unique, changed span."""
    if not findings:
        return

    # Padding enforces whole words even at the two ends of each sentence.
    sentences = [f" {s} " for turn in turns for s in _sentences(turn)]
    edits: dict[int, dict[tuple[int, int], str]] = {}
    for finding in findings:
        originals = _sentences(finding.original)
        corrections = _sentences(finding.corrected)
        if len(originals) != 1 or len(corrections) != 1:
            raise GrammarEvidenceError("invalid_span")
        original, corrected = originals[0], corrections[0]
        if not any(map(str.isalpha, original)) or not any(map(str.isalpha, corrected)):
            raise GrammarEvidenceError("invalid_span")
        if _same_wording(original, corrected):
            raise GrammarEvidenceError("unchanged")

        sentence, offset = _locate(sentences, original)
        start, end, replacement = _changed_words(original, corrected)
        start += offset
        end += offset

        # Apply each edit to the untouched sentence. Deleting either of two
        # consecutive identical words produces the same correction.
        words = sentences[sentence].split()
        words[start:end] = replacement
        result = " ".join(words)
        prior = edits.setdefault(sentence, {})
        if result in prior.values():
            raise GrammarEvidenceError("duplicate_edit")
        for (left, right), previous in prior.items():
            same_span = (start, end) == (left, right)
            if not same_span and start < right and left < end:
                raise GrammarEvidenceError("conflicting_edit")
            if _same_wording(result, previous):
                raise GrammarEvidenceError("duplicate_edit")
            if same_span:
                raise GrammarEvidenceError("duplicate_original")
            # Only a shared "not" may separate an auxiliary from its verb.
            gap = max(start, left) - min(end, right)
            if gap <= 1 and _competing_edits(sentences[sentence], result, previous):
                raise GrammarEvidenceError("conflicting_edit")
        prior[start, end] = result
