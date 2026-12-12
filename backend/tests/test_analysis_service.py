import traceback
import uuid
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest

from models.analysis import AnalysisJob, AnalysisJobStatus
from models.exercise import GrammarError, PronunciationAssessment
from models.knowledge import KnowledgeState
from models.session import Transcript, TranscriptRole
from services import analysis_jobs, analysis_service
from services.analysis_service import (
    SessionAnalysisResult,
    _apply_bkt_updates,
    _build_ledger_coverage,
    analyze_session,
    update_knowledge,
)
from services.assessment_providers import AssessmentMetadata
from services.learning_event_rules import (
    CoverageValidationError,
    validate_ledger_coverage,
)
from services.sgec_llm import SGECLLMError, SGECLLMPayloadSource
from services.sgec_provider import SGECGrammarProvider


def test_legacy_analysis_result_isolates_ledger_coverage_from_rich_snapshot():
    legacy_coverage = {
        "pronunciation": {"status": "not_called"},
        "grammar": {"status": "evaluated"},
    }

    result = SessionAnalysisResult(coverage=legacy_coverage)

    assert result.coverage is None
    assert result.ledger_coverage == legacy_coverage
    with pytest.raises(ValueError, match="cannot be combined"):
        SessionAnalysisResult(
            coverage=legacy_coverage,
            ledger_coverage={"grammar": {"status": "evaluated"}},
        )


def test_zero_error_current_invocation_keeps_demo_source_facts():
    metadata = AssessmentMetadata(
        "demo_rule",
        None,
        "demo-grammar-rules-v1",
        True,
        0.5,
    )

    coverage = _build_ledger_coverage(
        analysis_service.DirectionCoverage(
            "not_called",
            reason="disabled",
        ),
        analysis_service.DirectionCoverage(
            "evaluated",
            result_count=0,
            reason="completed",
            metadata=metadata,
        ),
        None,
        [],
    )

    assert coverage["grammar"] == {
        "status": "evaluated",
        "reason": "completed",
        "result_count": 0,
        "reused": False,
        "metadata": {
            "source": "demo_rule",
            "provider": None,
            "model_version": "demo-grammar-rules-v1",
            "is_synthetic": True,
            "confidence": 0.5,
        },
        "basis": "current_invocation",
        "source_facts": {
            "source": "demo_rule",
            "provider": None,
            "model_version": "demo-grammar-rules-v1",
            "is_synthetic": True,
        },
    }


def test_zero_error_current_invocation_passes_shared_reader_validation():
    coverage = _build_ledger_coverage(
        analysis_service.DirectionCoverage("not_called", reason="disabled"),
        analysis_service.DirectionCoverage(
            "evaluated",
            result_count=0,
            reason="completed",
            metadata=AssessmentMetadata(
                "demo_rule",
                None,
                "demo-grammar-rules-v1",
                True,
                0.5,
            ),
        ),
        None,
        [],
    )

    validate_ledger_coverage(
        coverage,
        pronunciation_sources=[],
        grammar_sources=[],
    )


def test_evaluated_zero_error_rejects_null_source_facts():
    coverage = _build_ledger_coverage(
        analysis_service.DirectionCoverage("not_called", reason="disabled"),
        analysis_service.DirectionCoverage(
            "evaluated",
            result_count=0,
            reason="completed",
            metadata=AssessmentMetadata(
                "demo_rule",
                None,
                "demo-grammar-rules-v1",
                True,
                0.5,
            ),
        ),
        None,
        [],
    )
    coverage["grammar"]["source_facts"] = None

    with pytest.raises(
        CoverageValidationError,
        match="current-invocation source facts do not match metadata",
    ):
        validate_ledger_coverage(
            coverage,
            pronunciation_sources=[],
            grammar_sources=[],
        )


@pytest.mark.asyncio
async def test_update_knowledge_batching():
    session_id = uuid.uuid4()
    user_id = uuid.uuid4()

    skills = ["verb_tense_past", "subject_verb_agreement", "th_sounds"]

    assessment = PronunciationAssessment(
        session_id=session_id,
        phoneme_alignment=[{"type": "substitution", "expected": "TH", "position": 0}],
        source="provider",
        is_synthetic=False,
    )
    grammar_errors = [
        GrammarError(
            session_id=session_id,
            skill_tag="verb_tense_past",
            original="I go",
            corrected="I went",
            error_type="wrong_tense",
            source="provider",
            is_synthetic=False,
        ),
        GrammarError(
            session_id=session_id,
            skill_tag="subject_verb_agreement",
            original="he go",
            corrected="he goes",
            error_type="wrong_3p_verb",
            source="provider",
            is_synthetic=False,
        ),
    ]

    mock_db = AsyncMock()
    mock_db.add = MagicMock()

    mock_assessment_res = MagicMock()
    mock_assessment_res.scalar_one_or_none.return_value = assessment

    mock_grammar_res = MagicMock()
    mock_grammar_res.scalars.return_value.all.return_value = grammar_errors

    mock_skills_res = MagicMock()
    mock_skills_res.all.return_value = [(s,) for s in skills]

    existing_state = KnowledgeState(
        id=uuid.uuid4(),
        user_id=user_id,
        skill_id="verb_tense_past",
        p_mastery=0.2,
    )
    mock_ks_res = MagicMock()
    mock_ks_res.scalars.return_value.all.return_value = [existing_state]

    mock_db.execute.side_effect = [
        mock_assessment_res,
        mock_grammar_res,
        mock_skills_res,
        mock_ks_res,
    ]

    await update_knowledge(session_id, user_id, mock_db)

    # 1: PronunciationAssessment select
    # 2: GrammarError select
    # 3: Skill.id validation query
    # 4: KnowledgeState batch select query
    assert mock_db.execute.call_count == 4
    # subject_verb_agreement and th_sounds are newly created
    # (verb_tense_past already existed)
    assert mock_db.add.call_count == 2
    # updated due to incorrect grammar observation
    assert existing_state.p_mastery < 0.2


@pytest.mark.asyncio
async def test_update_knowledge_skips_synthetic_results():
    assessment = PronunciationAssessment(
        session_id=uuid.uuid4(),
        phoneme_alignment=[{"type": "substitution", "expected": "TH", "position": 0}],
        source="demo_mock",
        is_synthetic=True,
    )
    mock_db = AsyncMock()
    mock_db.add = MagicMock()
    assessment_result = MagicMock()
    assessment_result.scalar_one_or_none.return_value = assessment
    grammar_result = MagicMock()
    grammar_result.scalars.return_value.all.return_value = []
    mock_db.execute.side_effect = [assessment_result, grammar_result]

    await update_knowledge(uuid.uuid4(), uuid.uuid4(), mock_db)

    assert mock_db.execute.call_count == 2
    mock_db.add.assert_not_called()
    mock_db.flush.assert_not_awaited()


@pytest.mark.asyncio
async def test_apply_bkt_updates_batching():
    user_id = uuid.uuid4()
    job_id = uuid.uuid4()

    skills = ["verb_tense_past", "subject_verb_agreement", "th_sounds"]

    mock_db = AsyncMock()
    mock_db.add = MagicMock()

    mock_skills_res = MagicMock()
    mock_skills_res.all.return_value = [(s,) for s in skills]

    existing_state = KnowledgeState(
        id=uuid.uuid4(),
        user_id=user_id,
        skill_id="verb_tense_past",
        p_mastery=0.2,
    )
    mock_ks_res = MagicMock()
    mock_ks_res.scalars.return_value.all.return_value = [existing_state]

    mock_db.execute.side_effect = [mock_skills_res, mock_ks_res]

    prior_session_id = uuid.uuid4()
    prior_job_id = uuid.uuid4()
    prior_grammar_id = uuid.uuid4()
    prior_grammar = GrammarError(
        id=prior_grammar_id,
        session_id=prior_session_id,
        skill_tag="verb_tense_past",
        original="I go",
        corrected="I went",
        error_type="wrong_tense",
        source="provider",
        provider="llm",
        model_version="v1",
        is_synthetic=False,
        confidence=0.9,
    )
    prior_event = MagicMock()
    prior_event.event_type = "grammar_observation"
    prior_event.analysis_job_id = prior_job_id
    prior_event.grammar_error_id = prior_grammar_id
    prior_event.pronunciation_assessment_id = None
    prior_event.skill_id = "verb_tense_past"
    prior_event.source_ordinal = 0
    prior_event.source = "provider"
    prior_event.provider = "llm"
    prior_event.model_version = "v1"
    prior_event.is_synthetic = False
    prior_details = {
        "schema_version": 1,
        "coverage": {
            "pronunciation": {
                "status": "not_called",
                "reason": "disabled",
                "result_count": None,
                "reused": False,
                "metadata": None,
                "basis": "none",
                "source_facts": None,
            },
            "grammar": {
                "status": "evaluated",
                "reason": "completed",
                "result_count": 1,
                "reused": False,
                "metadata": {
                    "source": "provider",
                    "provider": "llm",
                    "model_version": "v1",
                    "is_synthetic": False,
                    "confidence": 0.9,
                },
                "basis": "current_invocation",
                "source_facts": {
                    "source": "provider",
                    "provider": "llm",
                    "model_version": "v1",
                    "is_synthetic": False,
                },
            },
        },
    }
    mock_history_res = MagicMock()
    mock_history_res.all.return_value = [(prior_event, prior_details, prior_session_id)]
    mock_assessments_res = MagicMock()
    mock_assessments_res.scalars.return_value.all.return_value = []
    mock_grammar_res = MagicMock()
    mock_grammar_res.scalars.return_value.all.return_value = [prior_grammar]
    mock_db.execute.side_effect = [
        mock_skills_res,
        mock_ks_res,
        mock_history_res,
        mock_assessments_res,
        mock_grammar_res,
    ]

    await _apply_bkt_updates(
        user_id=user_id,
        job_id=job_id,
        observations=[
            {"skill_id": "verb_tense_past", "correct": False, "is_synthetic": False},
            {
                "skill_id": "subject_verb_agreement",
                "correct": False,
                "is_synthetic": False,
            },
            {"skill_id": "th_sounds", "correct": True, "is_synthetic": False},
        ],
        db=mock_db,
    )

    # Skill validation, one KnowledgeState batch select, one history select,
    # and one batch read per historical source type are the only reads.
    assert mock_db.execute.call_count == 5
    # subject_verb_agreement and th_sounds are newly created
    # (verb_tense_past already existed)
    assert mock_db.add.call_count == 2
    # updated due to incorrect grammar observation
    assert existing_state.p_mastery < 0.2


@pytest.mark.asyncio
async def test_synthetic_results_do_not_update_knowledge():
    mock_db = AsyncMock()
    mock_db.add = MagicMock()

    await _apply_bkt_updates(
        user_id=uuid.uuid4(),
        job_id=uuid.uuid4(),
        observations=[
            {"skill_id": "verb_tense_past", "correct": False, "is_synthetic": True},
        ],
        db=mock_db,
    )

    mock_db.execute.assert_not_called()
    mock_db.add.assert_not_called()
    mock_db.flush.assert_not_awaited()


@pytest.mark.asyncio
async def test_analyze_session_without_provider_runs_grammar_only(monkeypatch):
    monkeypatch.setattr("services.analysis_service.settings.USE_MOCK_ELSA", False)
    session_id = uuid.uuid4()
    transcript = Transcript(
        session_id=session_id,
        role=TranscriptRole.user,
        content="I go yesterday.",
        timestamp_ms=1,
    )
    mock_db = AsyncMock()
    mock_db.add = MagicMock()

    transcript_result = MagicMock()
    transcript_result.scalars.return_value.all.return_value = [transcript]
    existing_pronunciation_result = MagicMock()
    existing_pronunciation_result.scalar_one_or_none.return_value = None
    existing_grammar_result = MagicMock()
    existing_grammar_result.scalars.return_value.all.return_value = []
    mock_db.execute.side_effect = [
        transcript_result,
        existing_pronunciation_result,
        existing_grammar_result,
    ]

    result = await analyze_session(session_id, mock_db)

    assert result is not None
    assert result.assessment is None
    assert len(result.grammar_errors) == 1
    assert result.grammar_errors[0].skill_tag == "verb_tense_past"
    assert result.ledger_coverage["pronunciation"]["status"] == "not_called"
    assert result.ledger_coverage["grammar"]["status"] == "evaluated"
    assert mock_db.add.call_count == 1
    added = mock_db.add.call_args[0][0]
    assert isinstance(added, GrammarError)
    assert added.skill_tag == "verb_tense_past"
    mock_db.flush.assert_awaited_once()


def _grammar_db(turns, *, existing=()):
    transcripts = MagicMock()
    transcripts.scalars.return_value.all.return_value = [
        Transcript(role=role, content=text) for role, text in turns
    ]
    pronunciation = MagicMock()
    pronunciation.scalar_one_or_none.return_value = None
    grammar = MagicMock()
    grammar.scalars.return_value.all.return_value = list(existing)
    db = AsyncMock()
    db.add = MagicMock()
    db.execute.side_effect = [transcripts, pronunciation, grammar]
    return db


def _grammar_source(monkeypatch, errors, *, synthetic=False):
    source = AsyncMock(return_value={"errors": errors})
    provider = SGECGrammarProvider(
        AssessmentMetadata("sgec", "sgec-llm", "test", synthetic, None),
        {"verb_tense_past", "verb_tense_present", "subject_verb_agreement"},
        source,
    )
    monkeypatch.setattr(analysis_service.settings, "USE_MOCK_ELSA", False)
    monkeypatch.setattr(analysis_service, "_select_grammar_provider", lambda: provider)
    return source


_TENSE = {
    "skill_tag": "verb_tense_past",
    "original": "I go",
    "corrected": "I went",
    "error_type": "wrong_tense",
    "confidence": 0.01,
}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("student", "bad", "reason"),
    [
        (["I went to the park yesterday."], _TENSE, "not_found"),
        (["I", "go yesterday."], _TENSE, "not_found"),
        (["I go", "i go!"], _TENSE, "ambiguous"),
        (["I go."], dict(_TENSE, corrected="i GO!"), "unchanged"),
        (["I go."], dict(_TENSE, original="..."), "invalid_span"),
    ],
)
async def test_unverified_batch_stops_before_any_grammar_write(
    monkeypatch, caplog, student, bad, reason
):
    good = {
        "skill_tag": "subject_verb_agreement",
        "original": "He have",
        "corrected": "He has",
        "error_type": "wrong_3p_verb",
    }
    source = _grammar_source(monkeypatch, [good, bad])
    turns = ["He have a canary.", *student]
    db = _grammar_db(
        [(TranscriptRole.user, turn) for turn in turns]
        + [(TranscriptRole.assistant, "Teacher-only: I go")]
    )
    snapshots = []
    monkeypatch.setattr(analysis_service, "_observe_coverage", snapshots.append)

    with pytest.raises(analysis_service.AnalysisServiceError) as caught:
        await analyze_session(uuid.uuid4(), db)

    source.assert_awaited_once()
    assert source.await_args.args[0].text == "\n".join(turns)
    assert caught.value.code == "analysis_failed"
    assert caught.value.retryable is False
    assert str(caught.value) == f"Grammar evidence rejected: {reason}"
    assert f"Grammar evidence rejected: reason={reason}" in caplog.messages
    assert "canary" not in caplog.text
    assert "I go" not in caplog.text
    assert snapshots[-1].outcome == "failed"
    assert snapshots[-1].direction == "grammar"
    assert snapshots[-1].phase == "evaluation"
    assert snapshots[-1].grammar.status == "failed"
    assert snapshots[-1].grammar.result_count is None
    assert all(s.grammar.status != "evaluated" for s in snapshots)
    db.add.assert_not_called()
    db.flush.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("text", "errors", "expected_message"),
    [
        (
            "I went to the park yesterday.",
            [_TENSE],
            "Grammar evidence rejected: not_found",
        ),
        (
            "I worked 2.1 hours.",
            [dict(_TENSE, original="1 hours", corrected="1 hour")],
            "Grammar evidence rejected: not_found",
        ),
        (
            "My balance is 1,000 dollars.",
            [dict(_TENSE, original="My balance is 1", corrected="My balance was 1")],
            "Grammar evidence rejected: not_found",
        ),
        (
            "He go to school.",
            [
                dict(
                    _TENSE,
                    skill_tag="subject_verb_agreement",
                    original="He go",
                    corrected="He goes",
                ),
                dict(_TENSE, original="go to school", corrected="goes to school"),
            ],
            "Grammar evidence rejected: duplicate_edit",
        ),
        (
            "He do not like tea.",
            [
                dict(
                    _TENSE,
                    skill_tag="subject_verb_agreement",
                    original="He do not like tea.",
                    corrected="He does not like tea.",
                ),
                dict(
                    _TENSE,
                    original="He do not like tea.",
                    corrected="He doesn't like tea.",
                ),
            ],
            "Grammar evidence rejected: conflicting_edit",
        ),
        (
            "He go home every day.",
            [
                dict(
                    _TENSE,
                    skill_tag="verb_tense_present",
                    original="He go home every day.",
                    corrected="He does go home every day.",
                ),
                dict(
                    _TENSE,
                    skill_tag="subject_verb_agreement",
                    original="He go home every day.",
                    corrected="He goes home every day.",
                ),
            ],
            "Grammar evidence rejected: conflicting_edit",
        ),
        (
            "They playing chess.",
            [
                dict(
                    _TENSE,
                    original="They playing chess.",
                    corrected="They're playing chess.",
                ),
                dict(
                    _TENSE,
                    skill_tag="subject_verb_agreement",
                    original="They playing chess.",
                    corrected="They are playing chess.",
                ),
            ],
            "Grammar evidence rejected: duplicate_edit",
        ),
        (
            "I log into to my account.",
            [
                dict(_TENSE, original="into to", corrected="into"),
                dict(
                    _TENSE,
                    skill_tag="subject_verb_agreement",
                    original="log into",
                    corrected="log in",
                ),
            ],
            "Grammar evidence rejected: duplicate_edit",
        ),
        (
            "I went to to school.",
            [
                dict(_TENSE, original="went to", corrected="went"),
                dict(
                    _TENSE,
                    skill_tag="subject_verb_agreement",
                    original="to school",
                    corrected="school",
                ),
            ],
            "Grammar evidence rejected: duplicate_edit",
        ),
        (
            "I go.",
            [dict(_TENSE, original="  ")],
            "Grammar provider failed: empty_original",
        ),
        ("I go.", [_TENSE, _TENSE], "Grammar provider failed: duplicate_skill_tag"),
        (
            "I go.",
            [dict(_TENSE, extra="bad")],
            "Grammar provider failed: invalid_sgec_batch",
        ),
    ],
)
async def test_invalid_grammar_stops_job_before_ledger_and_auto_retry(
    monkeypatch, text, errors, expected_message
):
    job = AnalysisJob(
        id=uuid.uuid4(),
        session_id=uuid.uuid4(),
        status=AnalysisJobStatus.running,
        attempt_count=1,
    )
    locked = MagicMock()
    locked.scalar_one_or_none.return_value = job
    db = _grammar_db([(TranscriptRole.user, text)])
    db.execute.side_effect = [locked, *db.execute.side_effect, locked]
    monkeypatch.setattr(analysis_jobs, "acquire_shared_lifecycle_barrier", AsyncMock())
    write_events = AsyncMock()
    monkeypatch.setattr("services.learning_events.write_learning_events", write_events)
    source = _grammar_source(monkeypatch, errors)

    with pytest.raises(analysis_service.AnalysisServiceError) as caught:
        await analysis_jobs.execute_claimed_job(job.id, db)

    source.assert_awaited_once()
    write_events.assert_not_awaited()
    db.add.assert_not_called()
    db.flush.assert_not_awaited()
    await analysis_jobs.record_job_failure(job.id, caught.value, db)
    assert job.status == AnalysisJobStatus.failed
    assert job.last_error_code == "analysis_failed"
    assert job.next_retry_at is None
    assert job.last_error == expected_message
    assert analysis_jobs.can_retry_job(job)
    analysis_jobs.retry_job(job)
    assert job.status == AnalysisJobStatus.pending
    assert job.last_error_code is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("code", "retryable"),
    [
        ("sgec_llm_timeout", True),
        ("sgec_llm_transport_failed", True),
        ("sgec_llm_invalid_json", False),
        ("sgec_llm_not_object", False),
        ("sgec_llm_oversize", False),
        ("sgec_llm_empty_response", False),
        ("sgec_llm_rejected_finish", False),
    ],
)
async def test_only_transient_sgec_failures_schedule_retry(
    monkeypatch, code, retryable
):
    source = _grammar_source(monkeypatch, [])
    source.side_effect = SGECLLMError(code)
    db = _grammar_db([(TranscriptRole.user, "I go.")])

    with pytest.raises(analysis_service.AnalysisServiceError) as caught:
        await analyze_session(uuid.uuid4(), db)

    source.assert_awaited_once()
    assert caught.value.code == "analysis_failed"
    assert caught.value.retryable is retryable
    db.add.assert_not_called()
    db.flush.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "expected_attempts"),
    [(400, 1), (401, 1), (403, 1), (422, 1), (429, 3), (503, 3)],
)
async def test_sgec_sdk_http_status_bounds_job_attempts(
    monkeypatch, caplog, status, expected_attempts
):
    def respond(request):
        return httpx.Response(status, json={"error": {"message": "private-canary"}})

    expected_code = (
        "sgec_llm_http_rejected"
        if expected_attempts == 1
        else "sgec_llm_transport_failed"
    )
    await _check_sdk_job_failure(
        monkeypatch, caplog, respond, expected_attempts, expected_code
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("body", "expected_code"),
    [
        (b"", "sgec_llm_empty_response"),
        (b"   ", "sgec_llm_empty_response"),
        (b"private-canary", "sgec_llm_invalid_json"),
        (b'{"private-canary":', "sgec_llm_invalid_json"),
        (b"\xffprivate-canary", "sgec_llm_invalid_json"),
        (b'{"choices":[]}', "sgec_llm_empty_response"),
        (
            b'{"choices":[{"finish_reason":"stop","message":'
            b'{"role":"assistant","content":"private-canary"}}]}',
            "sgec_llm_invalid_json",
        ),
    ],
)
async def test_received_invalid_sdk_response_is_terminal(
    monkeypatch, caplog, body, expected_code
):
    def respond(request):
        return httpx.Response(
            200, content=body, headers={"content-type": "application/json"}
        )

    await _check_sdk_job_failure(monkeypatch, caplog, respond, 1, expected_code)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("error", "expected_code"),
    [
        (httpx.ConnectError, "sgec_llm_transport_failed"),
        (httpx.RemoteProtocolError, "sgec_llm_transport_failed"),
        (httpx.ConnectTimeout, "sgec_llm_timeout"),
        (httpx.ReadTimeout, "sgec_llm_timeout"),
    ],
)
async def test_transient_sdk_errors_keep_bounded_retries(
    monkeypatch, caplog, error, expected_code
):
    def respond(request):
        raise error("private-canary", request=request)

    await _check_sdk_job_failure(monkeypatch, caplog, respond, 3, expected_code)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("error", "attempts", "code"),
    [
        (httpx.RemoteProtocolError, 1, "sgec_llm_invalid_json"),
        (httpx.DecodingError, 1, "sgec_llm_invalid_json"),
        (httpx.ReadTimeout, 3, "sgec_llm_timeout"),
    ],
)
async def test_sdk_failure_after_opening_response(
    monkeypatch, caplog, error, attempts, code
):
    class BrokenBody(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'{"choices":['
            raise error("private-canary")

    def respond(request):
        return httpx.Response(
            200, stream=BrokenBody(), headers={"content-type": "application/json"}
        )

    await _check_sdk_job_failure(monkeypatch, caplog, respond, attempts, code)


async def _check_sdk_job_failure(
    monkeypatch, caplog, respond, expected_attempts, expected_code
):
    """Count actual SDK requests, including any SDK-level retry."""
    calls = 0

    def counted(request):
        nonlocal calls
        calls += 1
        return respond(request)

    metadata = AssessmentMetadata("sgec", "sgec-llm", "test", False, None)
    tags = {"verb_tense_past"}
    monkeypatch.setattr(analysis_service.settings, "USE_MOCK_ELSA", False)
    job = AnalysisJob(
        id=uuid.uuid4(),
        session_id=uuid.uuid4(),
        status=AnalysisJobStatus.pending,
        attempt_count=0,
    )
    for _ in range(analysis_jobs.MAX_ATTEMPTS):
        analysis_jobs.transition_job(job, AnalysisJobStatus.running)
        client = httpx.AsyncClient(
            transport=httpx.MockTransport(counted), trust_env=False
        )
        source = SGECLLMPayloadSource(
            model="test",
            allowed_skill_tags=tags,
            api_key="dummy",
            base_url="https://sgec.invalid/v1",
            http_client=client,
        )
        provider = SGECGrammarProvider(metadata, tags, source)
        monkeypatch.setattr(
            analysis_service, "_select_grammar_provider", lambda: provider
        )
        db = _grammar_db([(TranscriptRole.user, "I go.")])
        with pytest.raises(analysis_service.AnalysisServiceError) as caught:
            await analyze_session(job.session_id, db)
        assert client.is_closed
        assert "private-canary" not in "".join(traceback.format_exception(caught.value))
        failure = caught.value.__cause__.__cause__
        assert isinstance(failure, SGECLLMError)
        assert failure.__cause__ is None and failure.__context__ is None
        db.add.assert_not_called()
        db.flush.assert_not_awaited()
        locked = MagicMock()
        locked.scalar_one_or_none.return_value = job
        db.execute.side_effect = [locked]
        await analysis_jobs.record_job_failure(job.id, caught.value, db)
        if job.status == AnalysisJobStatus.failed:
            break
        assert job.status == AnalysisJobStatus.pending
        assert job.next_retry_at is not None

    assert job.status == AnalysisJobStatus.failed
    assert calls == job.attempt_count == expected_attempts
    assert job.next_retry_at is None
    assert job.last_error_code == "analysis_failed"
    assert job.last_error == f"Grammar provider failed: {expected_code}"
    assert analysis_jobs.can_retry_job(job)
    analysis_jobs.retry_job(job)
    assert job.status == AnalysisJobStatus.pending
    assert job.last_error is None
    assert "private-canary" not in caplog.text


@pytest.mark.asyncio
async def test_same_sentence_keeps_both_distinct_real_edits(monkeypatch):
    text = "Yesterday I work 2.1 hours, and he go home every day."
    errors = [
        dict(_TENSE, original=text, corrected=text.replace("work", "worked")),
        dict(
            _TENSE,
            skill_tag="subject_verb_agreement",
            original=text,
            corrected=text.replace("go", "goes"),
            error_type="wrong_3p_verb",
        ),
    ]
    source = _grammar_source(monkeypatch, errors)
    db = _grammar_db([(TranscriptRole.user, text)])

    result = await analyze_session(uuid.uuid4(), db)

    source.assert_awaited_once()
    assert result.ledger_coverage["grammar"]["result_count"] == 2
    assert [(row.skill_tag, row.corrected) for row in result.grammar_errors] == [
        (error["skill_tag"], error["corrected"]) for error in errors
    ]
    assert db.add.call_count == 2
    db.flush.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("synthetic", [False, True])
async def test_grounded_real_and_legacy_synthetic_keep_provider_values(
    monkeypatch, synthetic
):
    _grammar_source(monkeypatch, [_TENSE], synthetic=synthetic)
    text = "Unrelated demo input" if synthetic else "Yesterday, i  GO!"
    db = _grammar_db([(TranscriptRole.user, text)])

    result = await analyze_session(uuid.uuid4(), db)

    (error,) = result.grammar_errors
    assert (error.original, error.corrected) == ("I go", "I went")
    assert error.confidence == 0.01
    assert error.is_synthetic is synthetic
    assert result.ledger_coverage["grammar"]["result_count"] == 1
    db.add.assert_called_once_with(error)
    db.flush.assert_awaited_once()


@pytest.mark.asyncio
async def test_empty_sgec_response_is_evaluated_zero_without_observation(monkeypatch):
    _grammar_source(monkeypatch, [])
    db = _grammar_db([(TranscriptRole.user, "I went home.")])

    result = await analyze_session(uuid.uuid4(), db)

    assert result.grammar_errors == []
    assert result.ledger_coverage["grammar"]["status"] == "evaluated"
    assert result.ledger_coverage["grammar"]["result_count"] == 0
    db.add.assert_not_called()
    db.flush.assert_not_awaited()


@pytest.mark.asyncio
async def test_existing_grammar_is_reused_without_calling_sgec(monkeypatch):
    source = _grammar_source(monkeypatch, [])
    existing = GrammarError(
        **_TENSE, is_synthetic=False, provider=None, source="legacy", model_version="v1"
    )
    db = _grammar_db([(TranscriptRole.user, "Different text")], existing=[existing])

    result = await analyze_session(uuid.uuid4(), db)

    source.assert_not_awaited()
    assert result.grammar_errors == [existing]
    assert result.ledger_coverage["grammar"]["basis"] == "persisted_rows"
    db.add.assert_not_called()
    db.flush.assert_not_awaited()
