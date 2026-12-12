/**
 * 发音反馈组件。
 * 展示 overall_score、音素可视化、语法错误列表；两者皆无时展示中性空态。
 */

import React from "react";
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

function isDemo(item: AssessmentResponse | GrammarErrorResponse) {
  return item.is_synthetic || item.source === "demo_rule" || item.source === "demo_mock";
}

function DemoNote({ score, id }: { score?: boolean; id?: string }) {
  return (
    <div role="note" id={id} className="practice-journal__synthetic">
      <span className="font-semibold">{t.syntheticBadge}</span>
      {score && <span>{historyZh.scoreHint}</span>}
      <span>{t.syntheticHint}</span>
    </div>
  );
}

export function PronunciationFeedback({
  assessment,
  grammarErrors,
  practiceSessionId,
  onPractice,
}: PronunciationFeedbackProps) {
  const scoreColor = assessment ? getScoreColor(assessment.overall_score) : "";
  const scoreNoteId = React.useId();
  const demoScore = assessment && isDemo(assessment);
  const mixedGrammar = grammarErrors.some(isDemo) && grammarErrors.some((item) => !isDemo(item));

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

          {grammarErrors.every(isDemo) && <DemoNote />}
          <ol className="practice-journal__corrections">
            {grammarErrors.map((err) => {
              const demo = isDemo(err);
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
                    {demo ? (
                      <span className="practice-journal__tag practice-journal__tag--warning">
                        {t.syntheticBadge}
                      </span>
                    ) : err.source === "sgec" && err.is_synthetic === false ? (
                      <span className="practice-journal__tag">{historyZh.correctionSource}</span>
                    ) : null}
                  </div>

                  {demo && mixedGrammar && (
                    <p className="practice-journal__fine-print">{t.syntheticHint}</p>
                  )}
                  <dl className="practice-journal__comparison">
                    <div className="practice-journal__comparison-row">
                      <dt>{demo ? historyZh.demoOriginal : t.originalCaption}</dt>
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
            aria-describedby={demoScore ? scoreNoteId : undefined}
            className="practice-journal__score"
            aria-label={`${t.scoreLabel}: ${Math.round(assessment.overall_score)}/100`}
          >
            <span className={`practice-journal__score-value ${scoreColor}`}>
              {Math.round(assessment.overall_score)}
            </span>
            <span className="practice-journal__score-scale">/100</span>
          </div>

          {demoScore && <DemoNote score id={scoreNoteId} />}
          {assessment.phoneme_alignment.length > 0 ? (
            <div className="practice-journal__subsection">
              <h3 className="practice-journal__subsection-title">{t.phonemeTitle}</h3>
              <PhonemeVisualizer alignment={assessment.phoneme_alignment} />
            </div>
          ) : null}
        </section>
      ) : grammarErrors.length > 0 ? (
        <p className="practice-journal__notice">{t.pronunciationUnavailable}</p>
      ) : (
        // 无发音评估且无语法提示：不暗示“零错误”，语法检测覆盖有限
        <div
          data-testid="assessment-no-feedback"
          className="practice-journal__state practice-journal__state--muted"
        >
          <p className="practice-journal__state-title">{t.noFeedbackTitle}</p>
          <p className="practice-journal__state-copy">{t.noFeedbackBody}</p>
          <p className="practice-journal__fine-print">{t.noFeedbackNote}</p>
        </div>
      )}
    </div>
  );
}
