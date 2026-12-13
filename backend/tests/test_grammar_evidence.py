"""Offline evidence checks use only the student's own individual turns."""

import pytest

from services.assessment_providers import AssessmentMetadata, GrammarFinding
from services.grammar_evidence import GrammarEvidenceError, validate_grammar_evidence


def _finding(original, corrected, tag="verb_tense_past"):
    return GrammarFinding(
        tag,
        original,
        corrected,
        "wrong_tense",
        AssessmentMetadata("sgec", "sgec-llm", "test", False, None),
    )


@pytest.mark.parametrize(
    ("turns", "original", "corrected"),
    [
        (["Yesterday, “I,  GO!”"], "i go.", "I went"),
        (["I go home.", "I go to work."], "I go home", "I went home"),
        (["I go", "yesterday", "Yesterday I go to work."], "I go to", "I went to"),
        (["She didn’t\t  went home."], "didn't went", "didn't go"),
        (["I GO，yesterday。"], "I go yesterday", "I went yesterday"),
        (["A cafe\u0301 open."], "café open", "café opens"),
    ],
)
def test_unique_contiguous_evidence(turns, original, corrected):
    validate_grammar_evidence(turns, [_finding(original, corrected)])


@pytest.mark.parametrize(
    ("turns", "original"),
    [
        ([], "I go"),
        (["I went to the park yesterday."], "I go"),
        (["I", "go to the park."], "I go"),
        (["I. Go home."], "I go"),
        (["I？Go home."], "I go"),
        (["I really go"], "I go"),
        (["I goes"], "I go"),
        (["Ski go"], "I go"),
        (["Igo"], "I go"),
        (["I-go"], "I go"),
        (["I go-kart"], "I go"),
        (["I go_away"], "I go"),
        (["I go2"], "I go"),
        (["I can't"], "I can"),
        (["I’ll go"], "ll go"),
        (["I / go"], "I go"),
        (["I 🌳 go"], "I go"),
        (["I gо"], "I go"),  # Cyrillic о
    ],
)
def test_disallow_stitching_omissions_and_partial_words(turns, original):
    with pytest.raises(GrammarEvidenceError, match="^not_found$"):
        validate_grammar_evidence(turns, [_finding(original, "I went")])


@pytest.mark.parametrize(
    ("turns", "original"),
    [
        (["I go. I go!"], "I go"),
        (["I go", "i, GO."], "I go"),
        (["I go I GO"], "i go"),
        (["go go go"], "go go"),
    ],
)
def test_repeated_and_overlapping_matches_are_ambiguous(turns, original):
    with pytest.raises(GrammarEvidenceError, match="^ambiguous$"):
        validate_grammar_evidence(turns, [_finding(original, "I went")])


@pytest.mark.parametrize(
    ("original", "corrected", "reason"),
    [
        ("...", "I went", "invalid_span"),
        ("I go", "!!!", "invalid_span"),
        ("I go", "   ", "invalid_span"),
        ("I. Go.", "I went", "invalid_span"),
        ("I go", "I go", "unchanged"),
        ("I go", "i,  GO!", "unchanged"),
        ("I go", "I-go", "unchanged"),
        ("I don’t", "I don't.", "unchanged"),
    ],
)
def test_reject_empty_or_unchanged_corrections(original, corrected, reason):
    with pytest.raises(GrammarEvidenceError, match=f"^{reason}$"):
        validate_grammar_evidence([original], [_finding(original, corrected)])


def test_same_span_cannot_be_charged_twice_under_different_tags():
    with pytest.raises(GrammarEvidenceError, match="^duplicate_original$"):
        validate_grammar_evidence(
            ["He go yesterday."],
            [
                _finding("He go", "He went"),
                _finding("he GO.", "he goes", "subject_verb_agreement"),
            ],
        )


@pytest.mark.parametrize(
    ("text", "original", "corrected"),
    [
        ("I worked 2.1 hours.", "1 hours", "1 hour"),
        ("I worked .5 hours.", "5 hours", "5 hour"),
        ("My balance is 1,000 dollars.", "My balance is 1", "My balance was 1"),
        ("I worked 1,000.5 hours.", "I worked 1,000", "I work 1,000"),
        ("I work 1.000,50 hours.", "50 hours", "50 hour"),
        ("I work 2，100 hours.", "100 hours", "100 hour"),
        ("I work 1\u202f000 hours.", "000 hours", "000 hour"),
    ],
)
def test_partial_number_cannot_anchor_evidence(text, original, corrected):
    with pytest.raises(GrammarEvidenceError, match="^not_found$"):
        validate_grammar_evidence([text], [_finding(original, corrected)])


@pytest.mark.parametrize(
    "number", ["2.1", ".5", "1,000", "1,000.5", "1.000,50", "1\u202f000"]
)
def test_whole_number_remains_one_word_with_sentence_punctuation(number):
    validate_grammar_evidence(
        [f"I work {number} hours. After {number}, I left."],
        [_finding(f"I work {number} hours.", f"I worked {number} hours.")],
    )


@pytest.mark.parametrize(
    ("text", "first", "second"),
    [
        ("He go to school.", ("He go", "He goes"), ("go to school", "goes to school")),
        ("He go to school.", ("He GO!", "He GOES!"), ("go", "goes")),
        ("He goes school.", ("He goes", "He goes to"), ("school", "to school")),
        ("I went to home.", ("went to", "went"), ("to home", "home")),
        (
            "He do not like tea.",
            ("He do not", "He doesn't"),
            ("do not like tea", "doesn’t like tea"),
        ),
    ],
)
def test_same_edit_in_different_contexts_is_rejected(text, first, second):
    findings = [_finding(*first), _finding(*second, "subject_verb_agreement")]
    for batch in (findings, findings[::-1]):
        with pytest.raises(GrammarEvidenceError, match="^duplicate_edit$"):
            validate_grammar_evidence([text], batch)


@pytest.mark.parametrize(
    ("turns", "first", "second"),
    [
        (["He go to a office."], ("He go to a", "He goes to a"), ("to a", "to an")),
        (
            ["He go to a office."],
            ("He go to a office", "He goes to a office"),
            ("He go to a office", "He go to an office"),
        ),
        (["He go and she go."], ("He go", "He goes"), ("she go", "she goes")),
        (["He go. She go."], ("He go", "He goes"), ("She go", "She goes")),
        (["He go.", "She go."], ("He go", "He goes"), ("She go", "She goes")),
        (["She go.", "She went."], ("She go", "She goes"), ("She went", "She goes")),
        (["He go school."], ("He go", "He goes"), ("go school", "go to school")),
    ],
)
def test_distinct_edits_are_preserved_even_with_shared_context(turns, first, second):
    validate_grammar_evidence(
        turns, [_finding(*first), _finding(*second, "subject_verb_agreement")]
    )


@pytest.mark.parametrize(
    ("text", "first", "second", "reason"),
    [
        (
            "He do not like tea.",
            ("He do not like tea", "He does not like tea"),
            ("He do not like tea", "He doesn't like tea"),
            "conflicting_edit",
        ),
        (
            "I went to to school.",
            ("went to", "went"),
            ("to school", "school"),
            "duplicate_edit",
        ),
        (
            "We went home.",
            ("We", "We went"),
            ("home", "went home"),
            "duplicate_edit",
        ),
        (
            "We did go home.",
            ("did go", "went"),
            ("go home", "stayed inside"),
            "conflicting_edit",
        ),
        (
            "He really did go home.",
            ("really did go", "went"),
            ("did go", "did not go"),
            "conflicting_edit",
        ),
        (
            "I went back to home.",
            ("went back to", "went"),
            ("back to", "back over to"),
            "conflicting_edit",
        ),
        (
            "We go school.",
            ("go", "go to"),
            ("school", "from school"),
            "duplicate_original",
        ),
    ],
)
def test_reject_overlapping_edits_and_equivalent_sentence_results(
    text, first, second, reason
):
    findings = [_finding(*first), _finding(*second, "subject_verb_agreement")]
    for batch in (findings, findings[::-1]):
        with pytest.raises(GrammarEvidenceError, match=f"^{reason}$"):
            validate_grammar_evidence([text], batch)


@pytest.mark.parametrize(
    ("text", "first", "second"),
    [
        ("He go home.", ("He go", "He often go"), ("go", "goes")),
        ("He go school.", ("go", "goes"), ("school", "to school")),
        ("I went to home.", ("went to", "went"), ("home", "back home")),
        ("We go school.", ("We go", "We often go"), ("school", "to school")),
        ("I did went to home.", ("I did", "I"), ("to home", "home")),
        ("He go school.", ("go", "goes"), ("school", "there")),
    ],
)
def test_allow_independent_edits_at_touching_boundaries(text, first, second):
    findings = [_finding(*first), _finding(*second, "subject_verb_agreement")]
    for batch in (findings, findings[::-1]):
        validate_grammar_evidence([text], batch)


@pytest.mark.parametrize(
    ("text", "first", "second"),
    [
        ("They playing chess", "They're playing chess", "They are playing chess"),
        ("We sitting", "We’re sitting", "We are sitting"),
        ("I ready", "I'm ready", "I am ready"),
        ("You arrived", "You've arrived", "You have arrived"),
        ("He call", "He'll call", "He will call"),
        ("They not come", "They won't come", "They will not come"),
        ("I can swim", "I can't swim", "I cannot swim"),
        ("We do go", "We don't go", "We do not go"),
        ("She running", "She's running", "She is running"),
        ("She finished", "She's finished", "She has finished"),
        ("We met before", "We'd met before", "We had met before"),
        ("I rather stay", "I'd rather stay", "I would rather stay"),
        ("We should gone", "We should've gone", "We should have gone"),
        ("He could come", "He couldn't come", "He could not come"),
        ("Let go", "Let's go", "Let us go"),
        ("I log into to my account", "I log into my account", "I log in to my account"),
    ],
)
def test_equivalent_result_cannot_count_twice(text, first, second):
    findings = [
        _finding(text, first, "subject_verb_agreement"),
        _finding(text, second, "verb_tense_present"),
    ]
    for batch in (findings, findings[::-1]):
        with pytest.raises(GrammarEvidenceError, match="^duplicate_edit$"):
            validate_grammar_evidence([text], batch)


@pytest.mark.parametrize(
    ("text", "first", "second"),
    [
        ("They playing chess", "They are playing chess", "They play chess"),
        ("They playing chess", "They're playing chess", "They play chess"),
        ("We waiting", "We're waiting", "We waited"),
        ("I walking home", "I was walking home", "I walk home"),
        ("She working", "She's working", "She works"),
        ("He go home", "He will go home", "He goes home"),
        ("He go home", "He did go home", "He went home"),
        (
            "He go home every day.",
            "He does go home every day.",
            "He goes home every day.",
        ),
        ("I see you", "I do not see you", "I saw you"),
        ("She work", "She doesn't work", "She works"),
        ("They run", "They didn’t run", "They ran"),
        ("I play", "I'll play", "I played"),
        ("You leave", "You’d leave", "You left"),
        ("She know", "She won't know", "She knows"),
        ("We swim", "We cannot swim", "We swam"),
        ("He come", "He should not come", "He comes"),
        ("He not go", "He does not go", "He not goes"),
        ("He not go", "He didn't go", "He not went"),
        ("She working", "She isn't working", "She works"),
    ],
)
def test_auxiliary_insertion_and_competing_verb_rewrite_conflict(text, first, second):
    findings = [
        _finding(text, first, "verb_tense_present"),
        _finding(text, second, "subject_verb_agreement"),
    ]
    for batch in (findings, findings[::-1]):
        with pytest.raises(GrammarEvidenceError, match="^conflicting_edit$"):
            validate_grammar_evidence([text], batch)


@pytest.mark.parametrize(
    "auxiliary", ["can", "could", "may", "might", "must", "shall", "would", "can't"]
)
def test_modal_and_verb_edits_can_quote_different_fragments(auxiliary):
    findings = [
        _finding("She", f"She {auxiliary}"),
        _finding("take notes", "takes notes", "subject_verb_agreement"),
    ]
    for batch in (findings, findings[::-1]):
        with pytest.raises(GrammarEvidenceError, match="^conflicting_edit$"):
            validate_grammar_evidence(["She take notes."], batch)


@pytest.mark.parametrize(
    ("turns", "first", "second"),
    [
        (["He go home."], ("He go", "He often go"), ("go home", "goes home")),
        (["He go school."], ("He go", "He will go"), ("school", "to school")),
        (["Him go."], ("Him", "He"), ("go", "does go")),
        (["He go and she go."], ("He go", "He'll go"), ("she go", "she goes")),
        (
            ["He go now. Yes, he go home."],
            ("He go now", "He does go now"),
            ("go home", "goes home"),
        ),
        (
            ["He go now.", "Yes, he go home."],
            ("go now", "did go now"),
            ("go home", "went home"),
        ),
    ],
)
def test_auxiliary_rule_leaves_independent_edits_alone(turns, first, second):
    findings = [_finding(*first), _finding(*second, "subject_verb_agreement")]
    for batch in (findings, findings[::-1]):
        validate_grammar_evidence(turns, batch)


@pytest.mark.parametrize(
    ("text", "first", "second"),
    [
        ("They playing", ("They", "They're"), ("playing", "were playing")),
        ("They playing", ("They", "They're"), ("playing", "are learning")),
        ("He go school", ("go", "goes to"), ("school", "to school")),
        ("They go school", ("They go", "They go to"), ("school", "to class")),
    ],
)
def test_adjacent_edits_cannot_insert_the_same_or_competing_word(text, first, second):
    findings = [_finding(*first), _finding(*second, "verb_tense_present")]
    for batch in (findings, findings[::-1]):
        with pytest.raises(GrammarEvidenceError, match="^conflicting_edit$"):
            validate_grammar_evidence([text], batch)


def test_contraction_equivalence_with_different_quoted_fragments():
    findings = [
        _finding("They", "They're"),
        _finding("playing chess", "are playing chess", "verb_tense_present"),
    ]
    for batch in (findings, findings[::-1]):
        with pytest.raises(GrammarEvidenceError, match="^duplicate_edit$"):
            validate_grammar_evidence(["They playing chess."], batch)


@pytest.mark.parametrize(
    ("original", "corrected"),
    [
        ("They are here", "They're here"),
        ("You can't come", "You cannot come"),
        ("I won't go", "I will not go"),
        ("I'd go", "I would go"),
        ("He's left", "He has left"),
    ],
)
def test_contraction_only_is_not_negative_evidence(original, corrected):
    with pytest.raises(GrammarEvidenceError, match="^unchanged$"):
        validate_grammar_evidence([original], [_finding(original, corrected)])


def test_expansion_never_supplies_missing_source_words():
    with pytest.raises(GrammarEvidenceError, match="^not_found$"):
        validate_grammar_evidence(
            ["They're playing chess."], [_finding("They are playing", "They played")]
        )


@pytest.mark.parametrize(
    ("text", "first", "second"),
    [
        ("We playing at Monday", "We're playing at Monday", "We playing on Monday"),
        ("They go school", "They went school", "They go to school"),
        ("He go school", "He goes school", "He go to school"),
        ("They're go school", "They are going school", "They're go to school"),
        ("I working all days", "I'm working all days", "I working all day"),
        ("We playng", "We're playng", "We playing"),
        ("He playing", "He's playing", "He practising"),
        ("She is left now", "She has left now", "She is left already"),
    ],
)
def test_distinct_edits_remain_independent_after_expansion(text, first, second):
    findings = [_finding(text, first), _finding(text, second, "preposition")]
    for batch in (findings, findings[::-1]):
        validate_grammar_evidence([text], batch)
