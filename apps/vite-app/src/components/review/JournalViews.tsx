import { useId, type ReactNode } from "react";
import { SkillTree } from "@/components/shared/SkillTree";
import { ANALYSIS_UNSUPPORTED } from "@/lib/agentAnalysisContract";
import type { KnowledgeStateResponse } from "@/lib/api";
import { zhCN } from "@/i18n/zh-CN";
import { historyZh } from "@/i18n/history-zh";
import "./PracticeJournal.css";

const tAssess = zhCN.assessment;
const tDash = zhCN.dashboard;
const tGoals = zhCN.sessionGoals;

export function JournalSkills({ states }: { states: KnowledgeStateResponse[] }) {
  if (!states.length) return null;
  return (
    <section className="practice-journal__section" aria-label={tAssess.skillTreeTitle}>
      <h2 className="practice-journal__section-title">{tAssess.skillTreeTitle}</h2>
      <SkillTree states={states} />
    </section>
  );
}

export function JournalShell({
  status,
  hint,
  onGoHome,
  returnLabel = tDash.goHome,
  children,
}: {
  status?: string;
  hint?: string;
  onGoHome: () => void;
  returnLabel?: string;
  children: ReactNode;
}) {
  const titleId = useId();

  return (
    <article className="practice-journal" aria-labelledby={titleId}>
      <header className="practice-journal__intro">
        {status ? <p className="practice-journal__eyebrow">{status}</p> : null}
        <h1 id={titleId} className="practice-journal__title">
          {tAssess.journalTitle}
        </h1>
        {hint ? <p className="practice-journal__hint">{hint}</p> : null}
      </header>
      <div className="practice-journal__content">{children}</div>
      <button type="button" onClick={onGoHome} className="practice-journal__return btn-primary">
        {returnLabel}
      </button>
    </article>
  );
}

export function AnalyzingView({ state }: { state: "idle" | "pending" | "running" }) {
  if (state === "idle") return <p role="status">{historyZh.loading}</p>;
  return (
    <div className="practice-journal__state" role="status" aria-live="polite" aria-atomic="true">
      <span className="practice-journal__spinner" aria-hidden="true" />
      <p className="practice-journal__state-title">
        {state === "pending" ? tAssess.pending : tAssess.analyzing}
      </p>
      <p className="practice-journal__state-copy">
        {state === "pending" ? tAssess.pendingHint : tAssess.analyzingHint}
      </p>
    </div>
  );
}

export function AssessmentErrorView({
  failed,
  errorCode,
  retryable,
  readOnly = false,
  onRetry,
}: {
  failed: boolean;
  errorCode: string | null;
  retryable?: boolean;
  readOnly?: boolean;
  onRetry: () => void;
}) {
  const showRetry = !failed || ((readOnly || retryable) && errorCode !== ANALYSIS_UNSUPPORTED);

  return (
    <div className="practice-journal__error-card" role="alert">
      <p className="practice-journal__error-copy">
        {failed
          ? errorCode === ANALYSIS_UNSUPPORTED
            ? tAssess.unsupported
            : readOnly
              ? historyZh.failed
              : tAssess.failed
          : tAssess.loadError}
      </p>
      {showRetry ? (
        <button type="button" onClick={onRetry} className="practice-journal__retry btn-primary">
          {failed && !readOnly ? tAssess.retry : tGoals.retry}
        </button>
      ) : null}
    </div>
  );
}
