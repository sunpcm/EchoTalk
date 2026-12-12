import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  captureAuthIdentity,
  isAuthIdentityCurrent,
  type AuthIdentity,
} from "@/components/dashboard/activeSessions/shared";
import { historyZh as t } from "@/i18n/history-zh";
import { zhCN } from "@/i18n/zh-CN";
import { formatStartedAt, resolveModeLabel } from "@/i18n/sessionLabels";
import type { GrammarErrorResponse, SessionListItem } from "@/lib/api";
import { getPrincipalKey, subscribeAuthSnapshot } from "@/lib/auth";
import { readSpeakingDifficulty } from "@/lib/speakingDifficulty";
import { getWebLifecycleSnapshot } from "@/platform";
import type { RefreshPracticeSkills } from "@/store/assessment";
import { useAppStore } from "@/store/appStore";
import { canStartConversationSession } from "@/store/conversationState";
import { GoalResultsView, isPracticeAchieved } from "./GoalResults";
import { AnalyzingView, AssessmentErrorView, JournalShell, JournalSkills } from "./JournalViews";
import { PronunciationFeedback } from "./PronunciationFeedback";
import {
  readFeedback,
  readGoals,
  useHistorySkills,
  useHistoryRead,
  type HistoryOwner,
} from "./useHistoryRead";

interface Selection {
  session: SessionListItem;
  identity: AuthIdentity;
  trigger: HTMLButtonElement;
}

interface Journal extends HistoryOwner, Selection {
  refreshPracticeSkills?: RefreshPracticeSkills;
  opening: number;
  close: () => void;
}

const HistoryContext = createContext<null | ((selection: Selection) => void)>(null);

function describeSession(session: SessionListItem) {
  return [resolveModeLabel(session.mode), formatStartedAt(session.started_at)].join(" · ");
}

export function HistoryButton({ session }: { session: SessionListItem }) {
  const open = useContext(HistoryContext);
  const identity = captureAuthIdentity();
  if (session.status !== "completed" || !identity) return null;
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      disabled={!open}
      className="border-border-soft text-accent focus-visible:ring-accent min-h-[44px] shrink-0 rounded-lg border px-3 text-sm font-semibold focus-visible:ring-2 disabled:opacity-50"
      onClick={(event) => open?.({ session, identity, trigger: event.currentTarget })}
    >
      {t.open}
      <span className="sr-only"> · {describeSession(session)}</span>
    </button>
  );
}

export function HistoryJournals({
  children,
  refreshPracticeSkills,
}: {
  children: ReactNode;
  refreshPracticeSkills?: RefreshPracticeSkills;
}) {
  const idle = useAppStore(canStartConversationSession);
  const generation = useAppStore((state) => state.sessionGen);
  const [journal, setJournal] = useState<Journal | null>(null);
  const current = useRef<Journal | null>(null);
  const opening = useRef(0);

  function open(selection: Selection) {
    const { identity, session } = selection;
    function eligible() {
      const state = useAppStore.getState();
      return (
        state.appView === "dashboard" &&
        canStartConversationSession(state) &&
        state.sessionGen === generation &&
        isAuthIdentityCurrent(identity)
      );
    }
    if (current.current || session.status !== "completed" || !eligible()) return;
    const owner: Journal = {
      ...selection,
      refreshPracticeSkills,
      opening: ++opening.current,
      sessionId: session.id.toLowerCase(),
      isCurrent: () => current.current === owner && eligible(),
      close: () => {
        if (current.current !== owner) return;
        current.current = null;
        setJournal(null);
      },
    };
    current.current = owner;
    setJournal(owner);
  }

  useLayoutEffect(() => {
    if (!journal) return;
    function invalidate() {
      if (journal && !journal.isCurrent()) journal.close();
    }
    const unsubscribeAuth = subscribeAuthSnapshot(invalidate);
    const unsubscribeStore = useAppStore.subscribe(invalidate);
    invalidate();
    return () => {
      unsubscribeAuth();
      unsubscribeStore();
    };
  }, [journal]);

  return (
    <HistoryContext.Provider value={idle ? open : null}>
      {children}
      {journal && <HistoryDialog key={journal.opening} journal={journal} />}
    </HistoryContext.Provider>
  );
}

function HistoryDialog({ journal }: { journal: Journal }) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const feedback = useHistoryRead(journal, readFeedback);
  const goals = useHistoryRead(journal, readGoals);
  const report = feedback.item;
  const goalData = goals.item?.data;
  const paused = feedback.state.paused || goals.state.paused;
  const achieved = isPracticeAchieved(goalData ?? null, journal.sessionId);

  useLayoutEffect(() => {
    const dialog = ref.current!;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    closeButton.current?.focus();
    return () => {
      document.body.style.overflow = overflow;
      dialog.close?.();
      if (journal.trigger.isConnected) journal.trigger.focus({ preventScroll: true });
    };
  }, [journal]);

  function practice(error: GrammarErrorResponse) {
    // 生命周期事件与点击可能在同一次渲染提交前到达。
    const lifecycle = getWebLifecycleSnapshot();
    if (
      lifecycle.visibility === "hidden" ||
      lifecycle.online === false ||
      !ref.current?.open ||
      !journal.isCurrent() ||
      paused ||
      feedback.state.phase !== "ready" ||
      report?.status !== "succeeded" ||
      !report.grammarErrors.includes(error) ||
      error.session_id !== journal.sessionId ||
      !error.practice?.goal_binding ||
      error.source !== "sgec" ||
      error.is_synthetic !== false
    )
      return;
    const difficulty = readSpeakingDifficulty(getPrincipalKey(journal.identity.principal));
    useAppStore.getState().setSelectedScenario(error.practice);
    if (!journal.isCurrent()) return;
    journal.close();
    void useAppStore.getState().startSession("scenario", undefined, difficulty);
  }

  return (
    <dialog
      ref={ref}
      aria-modal="true"
      aria-label={zhCN.assessment.journalTitle}
      className="history-dialog"
      onCancel={(event) => {
        event.preventDefault();
        journal.close();
      }}
      onClose={(event) => {
        if (!event.currentTarget.open) journal.close();
      }}
    >
      <div className="history-dialog__bar">
        <button
          ref={closeButton}
          type="button"
          className="text-accent min-h-[44px] px-3 font-semibold"
          onClick={journal.close}
        >
          {t.close}
        </button>
      </div>
      <JournalShell
        status={describeSession(journal.session)}
        onGoHome={journal.close}
        returnLabel={t.back}
      >
        {paused ? (
          <p role="status">{t.paused}</p>
        ) : (
          <>
            {feedback.state.errorKind || report?.status === "failed" ? (
              <AssessmentErrorView
                readOnly
                failed={report?.status === "failed"}
                errorCode={report?.status === "failed" ? report.errorCode : null}
                onRetry={feedback.retry}
              />
            ) : report?.status === "succeeded" ? (
              <PronunciationFeedback
                assessment={report.assessment}
                grammarErrors={report.grammarErrors}
                practiceSessionId={journal.sessionId}
                onPractice={practice}
              />
            ) : (
              <AnalyzingView state={report?.status ?? "idle"} />
            )}
            <GoalResultsView
              query={{
                data: goalData ?? null,
                errorKind: goals.state.errorKind ?? (goals.item && !goalData ? "http" : null),
                errorStatus: goals.item && !goalData ? 404 : null,
                retry: goals.retry,
              }}
            />
            {(achieved || report?.status === "succeeded") && (
              <HistorySkills journal={journal} key={String(achieved)} achieved={achieved} />
            )}
          </>
        )}
      </JournalShell>
    </dialog>
  );
}

function HistorySkills({ journal, achieved }: { journal: Journal; achieved: boolean }) {
  // 目标和分析可先后到达。仅达成后重读一次，并与首页共享这一次技能响应。
  const { state, item, retry } = useHistorySkills(
    journal,
    achieved ? journal.refreshPracticeSkills : undefined,
  );
  if (state.errorKind)
    return (
      <div role="alert">
        <p>{t.knowledgeError}</p>
        <button type="button" className="practice-journal__retry btn-primary" onClick={retry}>
          {zhCN.sessionGoals.retry}
        </button>
      </div>
    );
  return item ? <JournalSkills states={item.states} /> : null;
}
