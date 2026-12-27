import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  BarVisualizer,
  useConnectionState,
  useDataChannel,
  useRoomContext,
  useVoiceAssistant,
  VoiceAssistantControlBar,
} from "@livekit/components-react";
import { ConnectionState } from "livekit-client";
import { AnswerRecommendations } from "./AnswerRecommendations";
import { SpeechLimitNotice } from "./SpeechLimitNotice";
import { voiceZh } from "@/i18n/voice-zh";
import { ChatSubtitles } from "./ChatSubtitles";
import { zhCN } from "@/i18n/zh-CN";
import { getScenarioLabels, resolveModeLabel } from "@/i18n/sessionLabels";
import { arePrincipalsEqual, getAuthRevision, getAuthSnapshot } from "@/lib/auth";
import type { AuthPrincipal } from "@/lib/auth";
import { logDiagnostic } from "@/lib/diagnostics";
import { useConversationStore } from "@/store/conversation";
import { hasRoomConnection } from "@/store/conversationState";
import type { SessionPresentation } from "@/store/conversationSlice";
import { parseAgentErrorMessage } from "./agentErrorMessage";
import { ConnectingView } from "./ConversationStatusViews";
import { stopRoomLocalTracks } from "./roomAudio";
import "./SessionPracticeJournal.css";

const tConv = zhCN.conversation;
const TEACHER_WAIT_MS = 20_000;

interface ActiveConversationProps {
  sessionId: string;
  sessionGen: number;
  boundPrincipal: AuthPrincipal | null;
  authorizedRevision: number | null;
}

/** 对话中视图：LiveKit hooks、数据通道错误与显式结束。 */
export function ActiveConversation({
  sessionId,
  sessionGen,
  boundPrincipal,
  authorizedRevision,
}: ActiveConversationProps) {
  const connectionState = useConnectionState();
  const voiceAssistant = useVoiceAssistant();
  const room = useRoomContext();
  const { agent, state } = voiceAssistant;
  const teacherState =
    agent && (state === "listening" || state === "thinking" || state === "speaking")
      ? state
      : "waitingForTeacher";
  const { setActive, endSession, setAgentError } = useConversationStore();
  const endError = useConversationStore((state) => state.error);
  const sessionPresentation = useConversationStore((state) => state.sessionPresentation);
  const isMountedRef = useRef(true);
  const hasConnectedRef = useRef(false);

  const hasCurrentAuth = useCallback(() => {
    const auth = getAuthSnapshot();
    return (
      authorizedRevision !== null &&
      auth.state === "authenticated" &&
      !!auth.principal &&
      !!boundPrincipal &&
      arePrincipalsEqual(auth.principal, boundPrincipal) &&
      getAuthRevision() === authorizedRevision
    );
  }, [authorizedRevision, boundPrincipal]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // 同步停止当前 Room 拥有的本地音轨，不等待网络 disconnect 延迟
  const handleEnd = useCallback(() => {
    stopRoomLocalTracks(room);
    void endSession();
  }, [room, endSession]);

  // 组件卸载时（如由于代际变化或状态切出），主动同步停止该 Room 拥有的本地音轨
  useEffect(() => {
    return () => {
      stopRoomLocalTracks(room);
    };
  }, [room]);

  const handleAgentError = useCallback(
    (msg: { payload: Uint8Array }) => {
      const parsed = parseAgentErrorMessage(msg.payload);
      if (!parsed || !isMountedRef.current || !hasCurrentAuth()) return;

      const accepted = setAgentError(parsed, { sessionId, sessionGen });
      if (accepted) {
        logDiagnostic("agent_error_received", { agent_code: parsed.code });
      }
    },
    [hasCurrentAuth, sessionGen, sessionId, setAgentError],
  );

  useDataChannel("agent_error", handleAgentError);

  // LiveKit 连接成功后，核对认证一致性后将 store 状态切换到 active
  useEffect(() => {
    if (connectionState === ConnectionState.Connected && hasCurrentAuth()) {
      hasConnectedRef.current = true;
      setActive(sessionId, sessionGen);
    }
  }, [connectionState, setActive, sessionId, sessionGen, hasCurrentAuth]);

  const onTeacherTimeout = useCallback(() => {
    const current = useConversationStore.getState();
    if (
      !hasCurrentAuth() ||
      current.sessionId !== sessionId ||
      current.sessionGen !== sessionGen ||
      !hasRoomConnection(current)
    ) {
      return;
    }
    stopRoomLocalTracks(room);
    current.failConnection(sessionId, sessionGen, "teacher_timeout");
  }, [hasCurrentAuth, room, sessionGen, sessionId]);

  if (connectionState !== ConnectionState.Connected) {
    // LiveKit 首次挂载可能先暴露 Disconnected，随后才进入 Connecting；
    // 只有本会话曾成功连接时，Disconnected 才代表真实失联。
    const visibleConnectionState =
      connectionState === ConnectionState.Disconnected && !hasConnectedRef.current
        ? ConnectionState.Connecting
        : connectionState;
    return <ConnectingView connectionState={visibleConnectionState} />;
  }

  const currentPresentation =
    sessionPresentation?.sessionId === sessionId && sessionPresentation.sessionGen === sessionGen
      ? sessionPresentation
      : null;

  return (
    <div className="session-layout practice-session w-full min-w-0 flex-1 p-4 sm:p-6">
      <section className="session-layout__status practice-session__status border-border-default bg-surface min-w-0 rounded-[20px] border shadow-[0_6px_22px_-14px_var(--card-shadow)]">
        <div className="practice-session__meta">
          <p
            data-testid="session-scenario"
            className="practice-session__scene text-text-muted min-w-0 [overflow-wrap:anywhere]"
          >
            {resolveScenarioLabel(currentPresentation)}
          </p>
          <SessionTimer startedAt={currentPresentation?.startedAt ?? null} />
        </div>

        <div
          className="practice-session__state"
          data-state={teacherState}
          role="status"
          aria-live="polite"
        >
          <h1 className="practice-session__state-title">{tConv[teacherState]}</h1>
          {teacherState === "waitingForTeacher" && (
            <TeacherDeadline
              key={JSON.stringify([sessionId, sessionGen])}
              onTimeout={onTeacherTimeout}
            />
          )}
          {voiceAssistant.audioTrack ? (
            <div className="practice-session__visualizer">
              <BarVisualizer
                state={voiceAssistant.state}
                trackRef={voiceAssistant.audioTrack}
                barCount={7}
                className="h-full w-full"
              />
            </div>
          ) : null}
        </div>

        {voiceAssistant.agent && (
          <SpeechLimitNotice
            key={JSON.stringify([
              sessionId,
              sessionGen,
              authorizedRevision,
              voiceAssistant.agent.identity,
              voiceAssistant.agent.sid,
            ])}
            agent={voiceAssistant.agent}
            sessionId={sessionId}
            sessionGen={sessionGen}
            boundPrincipal={boundPrincipal}
            authorizedRevision={authorizedRevision}
          />
        )}

        <div className="practice-session__controls">
          <div className="practice-session__audio-controls min-w-0">
            <VoiceAssistantControlBar controls={{ leave: false }} />
          </div>

          <button
            type="button"
            onClick={handleEnd}
            className="practice-session__end focus-visible:outline-accent"
          >
            {tConv.endButton}
          </button>
          {endError ? <p className="text-danger practice-session__error">{endError}</p> : null}
        </div>
      </section>

      <div className="session-layout__subtitles min-w-0">
        <ChatSubtitles />
      </div>

      <AnswerPanel key={JSON.stringify([sessionId, sessionGen])} />
    </div>
  );
}

// Keep the same caption observer and turn cache when disabled. Only an explicit
// click changes consent. The viewport controls layout through CSS alone.
function AnswerPanel() {
  const [enabled, setEnabled] = useState(false);
  return (
    <div className="session-layout__recommendations min-w-0">
      <button
        type="button"
        data-testid="answer-recs-toggle"
        aria-expanded={enabled}
        aria-controls="answer-recommendations-panel"
        aria-describedby={enabled ? undefined : "answer-recommendations-cost"}
        onClick={() => setEnabled((open) => !open)}
        className="practice-session__recommendations-toggle border-border-default bg-surface text-text-default hover:bg-surface-alt flex min-h-[44px] w-full items-center justify-between gap-3 rounded-[14px] border px-4 py-2 text-left text-sm font-semibold transition-colors"
      >
        <span>{enabled ? voiceZh.disableHints : voiceZh.enableHints}</span>
        <span aria-hidden="true" className="text-text-muted text-lg leading-none">
          {enabled ? "−" : "+"}
        </span>
      </button>
      {!enabled && (
        <p id="answer-recommendations-cost" className="text-text-muted mt-2 text-sm">
          {voiceZh.hintCost}
        </p>
      )}
      <div id="answer-recommendations-panel" className="mt-2 min-w-0" hidden={!enabled}>
        <AnswerRecommendations visible={enabled} />
      </div>
    </div>
  );
}

function resolveScenarioLabel(presentation: SessionPresentation | null): string {
  const scenarioName = presentation?.scenarioName?.trim();
  if (!scenarioName) return resolveModeLabel(presentation?.mode);
  const { displayTitle, hasLocalizedTitle } = getScenarioLabels(scenarioName);
  return hasLocalizedTitle ? displayTitle : scenarioName;
}

function SessionTimer({ startedAt }: { startedAt: string | null }) {
  const elapsed = useSessionElapsed(startedAt);
  return (
    <time
      data-testid="session-timer"
      dateTime={startedAt ?? undefined}
      className="practice-session__timer text-text-muted shrink-0 tabular-nums"
    >
      {elapsed}
    </time>
  );
}

function useSessionElapsed(startedAt: string | null): string {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt]);

  return formatElapsed(startedAt, now);
}

function formatElapsed(startedAt: string | null, now: number): string {
  if (!startedAt) return tConv.elapsedUnavailable;

  const startedAtMs = Date.parse(startedAt);
  if (!Number.isFinite(startedAtMs) || now < startedAtMs) {
    return tConv.elapsedUnavailable;
  }

  const totalSeconds = Math.floor((now - startedAtMs) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
  }
  return [minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
}

// One deadline per uninterrupted wait. Auth refresh replaces the callback
// without extending the wait. A ready teacher unmounts this timer at commit.
function TeacherDeadline({ onTimeout }: { onTimeout: () => void }) {
  const deadline = useRef<number | null>(null);
  useLayoutEffect(() => {
    const now = Date.now();
    deadline.current ??= now + TEACHER_WAIT_MS;
    let active = true;
    const timer = setTimeout(
      () => {
        if (active) onTimeout();
      },
      Math.max(0, deadline.current - now),
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [onTimeout]);
  return null;
}
