import { useEffect, useMemo } from "react";
import { createDashboardProgress, DashboardProgress } from "@/data/dashboard-progress";
import { useConversationStore } from "@/store/conversation";
import { isStartingConversationSession } from "@/store/conversationState";
import { useAppStore } from "@/store/appStore";
import { subscribeAuthSnapshot } from "@/lib/auth";
import { captureAuthIdentity, isAuthIdentityCurrent } from "./activeSessions/shared";
import { useAssessmentStore } from "@/store/assessment";
import { RecommendedScenarios } from "./RecommendedScenarios";
import { HistoryJournals } from "@/components/review/HistoryJournals";
import { DailyProgress } from "./DailyProgress";
import { WeeklyProgress } from "./WeeklyProgress";
import { WeeklyGrammar } from "./WeeklyGrammar";
import { SkillTree } from "@/components/shared/SkillTree";
import { StartupRetry } from "./StartupRetry";
import { ActiveSessions } from "./ActiveSessions";
import { zhCN } from "@/i18n/zh-CN";

const tConv = zhCN.conversation;
const tAssess = zhCN.assessment;
const tDocChat = zhCN.docChat;
const tDashboard = zhCN.dashboard;

/** Dashboard 视图：推荐场景 + 每日进度 + 技能树 */
export function Dashboard({
  onOpenSettings,
  progress,
}: {
  onOpenSettings: () => void;
  progress?: ReturnType<typeof createDashboardProgress>;
}) {
  const scope = useMemo(() => progress ?? createDashboardProgress(), [progress]);
  return (
    <DashboardProgress.Provider value={scope}>
      <DashboardContent onOpenSettings={onOpenSettings} />
    </DashboardProgress.Provider>
  );
}

function DashboardContent({ onOpenSettings }: { onOpenSettings: () => void }) {
  const knowledgeStates = useAssessmentStore((s) => s.knowledgeStates);
  const fetchKnowledgeStates = useAssessmentStore((s) => s.fetchKnowledgeStates);
  const refreshPracticeSkills = useAssessmentStore((s) => s.refreshPracticeSkills);
  const starting = useConversationStore(isStartingConversationSession);
  const sessionGen = useConversationStore((s) => s.sessionGen);
  const error = useConversationStore((s) => s.error);
  const readinessIssue = useConversationStore((s) => s.readinessIssue);
  const readinessNotice = useConversationStore((s) => s.readinessNotice);
  const recheckingReadiness = useConversationStore((s) => s.recheckingReadiness);
  const recheckReadiness = useConversationStore((s) => s.recheckReadiness);

  useEffect(() => {
    if (starting) return;
    let controller: AbortController | undefined;
    let identity = captureAuthIdentity();
    const read = () => {
      const origin = identity;
      if (!origin) return;
      const current = () => {
        const state = useAppStore.getState();
        return (
          state.appView === "dashboard" &&
          state.sessionGen === sessionGen &&
          !isStartingConversationSession(state) &&
          isAuthIdentityCurrent(origin)
        );
      };
      controller = new AbortController();
      void fetchKnowledgeStates(current, controller.signal);
    };
    const unsubscribe = subscribeAuthSnapshot(() => {
      if (identity && isAuthIdentityCurrent(identity)) return;
      controller?.abort();
      identity = captureAuthIdentity();
      useAssessmentStore.setState({ knowledgeStates: [] });
      read();
    });
    read();
    return () => {
      unsubscribe();
      controller?.abort();
    };
  }, [fetchKnowledgeStates, sessionGen, starting]);

  return (
    <div className="journal-home">
      <header className="journal-home__masthead">
        <div>
          <p className="journal-home__brand">{tDashboard.brand}</p>
          <h1 className="journal-home__legacy-title text-text-muted">{tConv.title}</h1>
        </div>
        <button
          type="button"
          onClick={onOpenSettings}
          disabled={starting}
          className="journal-home__settings disabled:cursor-not-allowed disabled:opacity-50"
          title={zhCN.settings.title}
          aria-label={zhCN.settings.title}
        >
          <svg className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
            <path
              fillRule="evenodd"
              d="M7.84 1.804A1 1 0 018.82 1h2.36a1 1 0 01.98.804l.331 1.652a6.993 6.993 0 011.929 1.115l1.598-.54a1 1 0 011.186.447l1.18 2.044a1 1 0 01-.205 1.251l-1.267 1.113a7.047 7.047 0 010 2.228l1.267 1.113a1 1 0 01.206 1.25l-1.18 2.045a1 1 0 01-1.187.447l-1.598-.54a6.993 6.993 0 01-1.929 1.115l-.33 1.652a1 1 0 01-.98.804H8.82a1 1 0 01-.98-.804l-.331-1.652a6.993 6.993 0 01-1.929-1.115l-1.598.54a1 1 0 01-1.186-.447l-1.18-2.044a1 1 0 01.205-1.251l1.267-1.114a7.05 7.05 0 010-2.227L1.821 7.773a1 1 0 01-.206-1.25l1.18-2.045a1 1 0 011.187-.447l1.598.54A6.992 6.992 0 017.51 3.456l.33-1.652zM10 13a3 3 0 100-6 3 3 0 000 6z"
              clipRule="evenodd"
            />
          </svg>
        </button>
      </header>

      {starting && (
        <button
          type="button"
          data-testid="cancel-dashboard-startup"
          className="bg-surface text-text-default border-border-soft fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 z-20 min-h-[44px] -translate-x-1/2 rounded-full border px-5 shadow-lg"
          onClick={() => {
            const state = useAppStore.getState();
            if (
              state.appView === "dashboard" &&
              state.sessionGen === sessionGen &&
              isStartingConversationSession(state)
            ) {
              state.goHome();
            }
          }}
        >
          {zhCN.activeSessions.cancelResume}
          {recheckingReadiness ? zhCN.practiceReadiness.retry : tConv.startButton}
        </button>
      )}

      {/* Connection error feedback */}
      {error && !readinessIssue && (
        <div className="bg-danger-bg text-danger-text rounded-lg p-4 text-center text-sm">
          <p className="font-medium">{tConv.errorTitle}</p>
          <p>{error}</p>
        </div>
      )}

      {(readinessIssue || recheckingReadiness) && (
        <div
          role="alert"
          data-testid="practice-readiness-error"
          className="bg-danger-bg text-danger-text space-y-3 rounded-lg p-4 text-center text-sm"
        >
          <p className="font-medium">{zhCN.practiceReadiness.title}</p>
          <p>{recheckingReadiness ? zhCN.practiceReadiness.checking : readinessIssue?.message}</p>
          <div className="flex flex-wrap justify-center gap-3">
            {readinessIssue?.canOpenSettings && (
              <button
                type="button"
                onClick={onOpenSettings}
                disabled={starting}
                className="border-border-soft min-h-[44px] rounded-lg border px-4 py-2"
              >
                {zhCN.practiceReadiness.openSettings}
              </button>
            )}
            <button
              type="button"
              onClick={() => void recheckReadiness()}
              disabled={recheckingReadiness}
              className="border-border-soft min-h-[44px] rounded-lg border px-4 py-2 disabled:opacity-50"
            >
              {recheckingReadiness ? zhCN.practiceReadiness.checking : zhCN.practiceReadiness.retry}
            </button>
          </div>
        </div>
      )}
      {readinessNotice && (
        <p role="status" className="journal-home__notice">
          {zhCN.practiceReadiness.ready}
        </p>
      )}

      <StartupRetry />
      {/* Recommended Scenarios */}
      <RecommendedScenarios />

      {/* Active Sessions */}
      <ActiveSessions />

      {/* DocTalk Entry Card */}
      <section className="journal-home__doc-chat">
        <button
          onClick={() => {
            useAppStore.getState().openDocChatSetup();
          }}
          style={{ background: "var(--panel-gradient)" }}
          className="border-accent-soft-border focus-visible:outline-accent flex w-full items-center gap-4 rounded-[20px] border p-5 text-left shadow-[0_8px_26px_-14px_var(--accent-shadow)] transition-colors transition-shadow hover:shadow-[0_12px_30px_-12px_var(--accent-shadow)] focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          <div className="bg-surface flex h-12 w-12 shrink-0 items-center justify-center rounded-[16px] shadow-[0_4px_10px_-4px_var(--accent-shadow)]">
            <svg
              className="text-accent h-6 w-6"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.5}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
              />
            </svg>
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-accent-soft-text font-semibold">{tDocChat.dashboardEntry}</h3>
            <p className="text-text-muted text-sm">{tDocChat.dashboardDesc}</p>
          </div>
          <svg className="text-text-faint h-5 w-5 shrink-0" viewBox="0 0 20 20" fill="currentColor">
            <path
              fillRule="evenodd"
              d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z"
              clipRule="evenodd"
            />
          </svg>
        </button>
      </section>

      <HistoryJournals refreshPracticeSkills={refreshPracticeSkills}>
        <DailyProgress />
        <WeeklyProgress />
      </HistoryJournals>

      <WeeklyGrammar />

      {/* Skill Tree */}
      {knowledgeStates.length > 0 && (
        <section>
          <h2 className="text-text-default mb-4 text-lg font-bold">{tAssess.skillTreeTitle}</h2>
          <SkillTree states={knowledgeStates} />
        </section>
      )}
    </div>
  );
}
