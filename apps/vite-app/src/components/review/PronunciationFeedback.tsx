import type { AssessmentResponse, GrammarErrorResponse } from "@/lib/api";
import { PhonemeVisualizer } from "./PhonemeVisualizer";
import { historyZh } from "@/i18n/history-zh";
import { zhCN } from "@/i18n/zh-CN";
import { resolveSkillLabel } from "@/i18n/skillLabels";

const t = zhCN.assessment;

interface PronunciationFeedbackProps {
  assessment: AssessmentResponse | null;
  grammarErrors: GrammarErrorResponse[];
  practiceSessionId?: string;
  onPractice?: (error: GrammarErrorResponse) => void;
}

/** 根据分数返回颜色类 */
function getScoreColor(score: number): string {
  if (score >= 80) return "text-success";
  if (score >= 60) return "text-warning";
  return "text-danger";
}

// 历史和当次手记共用此边界。标记缺失或与演示来源冲突时，不把结果归给学员。
function isPersonalFeedback(item: AssessmentResponse | GrammarErrorResponse) {
  const source = typeof item.source === "string" ? item.source.trim().toLowerCase() : "";
  return (
    item.is_synthetic === false &&
    source !== "" &&
    ![
      "demo_rule",
      "demo_mock",
      "offline_synthetic",
      "legacy_unknown",
      "legacy_mock",
      "legacy_rule",
    ].includes(source)
  );
}

export function PronunciationFeedback({
  assessment: score,
  grammarErrors: findings,
  practiceSessionId,
  onPractice,
}: PronunciationFeedbackProps) {
  const assessment = score && isPersonalFeedback(score) ? score : null;
  const grammarErrors = findings.filter(isPersonalFeedback);
  // 空数组不能证明执行过真实语法评估，也不能断言学员没有错误。
  if (!assessment && !grammarErrors.length) {
    return (
      <div
        data-testid="assessment-no-feedback"
        className="practice-journal__state practice-journal__state--muted"
      >
        <p className="practice-journal__state-title">{t.noFeedbackTitle}</p>
        <p className="practice-journal__state-copy">
          {score || findings.length ? historyZh.noPersonalFeedback : t.noFeedbackBody}
        </p>
        <p className="practice-journal__fine-print">{t.noFeedbackNote}</p>
      </div>
    );
  }

  return (
    <div className="practice-journal__feedback">
      {grammarErrors.length > 0 && (
        <section className="practice-journal__section" aria-label={t.grammarTitle}>
          <div className="practice-journal__section-heading">
            <h2 className="practice-journal__section-title">
              <span>{t.grammarTitle}</span>{" "}
              <span className="practice-journal__count">({grammarErrors.length})</span>
            </h2>
          </div>

          <ol className="practice-journal__corrections">
            {grammarErrors.map((err) => {
              const hasCorrection = err.corrected.length > 0;
              const goal =
                err.session_id === practiceSessionId &&
                err.source === "sgec" &&
                err.is_synthetic === false &&
                err.practice?.focus_skills?.includes(err.skill_tag)
                  ? err.practice.goal_binding?.goals?.[0]
                  : undefined;

              return (
                <li key={err.id} className="practice-journal__correction">
                  <div className="practice-journal__correction-meta">
                    <span className="practice-journal__tag">
                      {resolveSkillLabel(err.skill_tag, (skillTag) => skillTag)}
                    </span>
                    {err.source === "sgec" && (
                      <span className="practice-journal__tag">{historyZh.correctionSource}</span>
                    )}
                  </div>

                  <dl className="practice-journal__comparison">
                    <div className="practice-journal__comparison-row">
                      <dt>{t.originalCaption}</dt>
                      <dd
                        lang="en"
                        className="practice-journal__sentence practice-journal__sentence--original"
                      >
                        <del
                          aria-label={t.grammarOriginalLabel.replace("{text}", err.original)}
                          className="practice-journal__original-sentence"
                        >
                          {err.original}
                        </del>
                      </dd>
                    </div>

                    {hasCorrection ? (
                      <div className="practice-journal__comparison-row">
                        <dt>{t.correctedCaption}</dt>
                        <dd
                          lang="en"
                          className="practice-journal__sentence practice-journal__sentence--corrected"
                        >
                          <ins
                            aria-label={t.grammarCorrectedLabel.replace("{text}", err.corrected)}
                            className="practice-journal__corrected-sentence"
                          >
                            {err.corrected}
                          </ins>
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                  {goal && onPractice ? (
                    <div className="practice-journal__practice">
                      <p>{goal.description_zh}</p>
                      <button type="button" className="btn-primary" onClick={() => onPractice(err)}>
                        {t.practiceButton}
                      </button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {assessment ? (
        <section className="practice-journal__section" aria-label={t.scoreLabel}>
          <h2 className="practice-journal__section-title">{t.scoreLabel}</h2>
          <div
            role="group"
            className="practice-journal__score"
            aria-label={`${t.scoreLabel}: ${Math.round(assessment.overall_score)}/100`}
          >
            <span
              className={`practice-journal__score-value ${getScoreColor(assessment.overall_score)}`}
            >
              {Math.round(assessment.overall_score)}
            </span>
            <span className="practice-journal__score-scale">/100</span>
          </div>

          {assessment.phoneme_alignment.length > 0 ? (
            <div className="practice-journal__subsection">
              <h3 className="practice-journal__subsection-title">{t.phonemeTitle}</h3>
              <PhonemeVisualizer alignment={assessment.phoneme_alignment} />
            </div>
          ) : null}
        </section>
      ) : (
        <p className="practice-journal__notice">
          {score ? historyZh.noRecordedScore : t.pronunciationUnavailable}
        </p>
      )}
      {grammarErrors.length === 0 && <p className="practice-journal__notice">{t.noFeedbackNote}</p>}
    </div>
  );
}
