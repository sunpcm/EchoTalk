/** Startup orchestration with live ports; construction performs no runtime reads. */
import type { AuthPrincipal } from "@/lib/auth";
import type { DocContext, Session } from "@/lib/api";
import type { SpeakingDifficulty } from "@/lib/speakingDifficulty";
import {
  canStartConversationSession,
  createCredentialsReadyConversationSessionState,
} from "./conversationState";

import {
  beginStartupLifecycle,
  matchesOrigin,
  type LifecyclePorts,
} from "./conversationStartupLifecycle";
import {
  fingerprint,
  type StartupIntent,
  type StartupSelection,
  type createStartupHistory,
} from "./conversationRetry";

type Api = typeof import("@/lib/api");
export type { ActiveStartupTracker } from "./conversationStartupLifecycle";
export type { StartupSelection } from "./conversationRetry";
type Messages = (typeof import("@/i18n/zh-CN"))["zhCN"]["conversation"];

export interface StartupPorts extends LifecyclePorts {
  history?: ReturnType<typeof createStartupHistory>;
  readStartSelection?(mode: string): StartupSelection;
  watchReadinessAuth(principal: AuthPrincipal, revision: number, gen: number): void;
  api: Pick<
    Api,
    | "getCallCapabilities"
    | "checkHealthReady"
    | "createSession"
    | "getSessionToken"
    | "cancelSessionStart"
  >;
  beginConnectingPatch(): object;
  classifyPracticeReadiness: typeof import("@/lib/practiceReadiness").classifyPracticeReadiness;
  resolveStartErrorMessage(error: unknown): string;
  messages(): Messages;
}

/** 兼容没有 randomUUID 的 WebView，始终使用系统随机源。 */
function createStartupKey() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return Array.from(
    bytes,
    (byte, i) => ([4, 6, 8, 10].includes(i) ? "-" : "") + byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** Returns the original async startup sequence, without introducing an await boundary. */
export function createConversationStartup(ports: StartupPorts) {
  const runStartup = async (
    mode: string,
    docContext?: DocContext,
    readinessOnly = false,
    speakingDifficulty?: SpeakingDifficulty,
    previous?: StartupIntent,
    replayBlocked?: (sessionId?: string) => boolean,
  ) => {
    // 防止重复调用（如双击或 StrictMode 双渲染），在途能力查询和启动去重
    if (!canStartConversationSession(ports.get()._sessionState)) return;

    // 在任何 await 前冻结本次选择；后续 Dashboard 选择变化不得串入本会话。
    const document = docContext ? { ...docContext } : undefined;
    const startSelection = previous?.selection ??
      ports.readStartSelection?.(mode) ?? {
        scenarioName: null,
        goalBinding: null,
      };

    // 必须具备有效认证快照，否则不发起开始
    const authSnapshot = ports.auth.getAuthSnapshot();
    if (authSnapshot.state !== "authenticated" || !authSnapshot.principal) {
      ports.clearReadinessWatch();
      ports.emit({ type: "reset" }, () => ({
        ...ports.startupClosedPatch(),
        error: ports.messages().notAuthenticated,
        readinessIssue: null,
        readinessNotice: false,
        recheckingReadiness: false,
      }));
      return;
    }
    const startRevision = ports.auth.getAuthRevision();
    const startPrincipal = { ...authSnapshot.principal };

    if (previous && !matchesOrigin(ports.auth, previous.origin)) return;
    const origin = { principal: startPrincipal, revision: startRevision };
    const lifecycle = beginStartupLifecycle(ports, origin, readinessOnly);
    if (!lifecycle) return;
    const { targetGen, nativeReady } = lifecycle;
    const replay = replayBlocked ? previous : undefined;
    let targetId = replay?.sessionId;
    // Recheck after asynchronous gates and synchronous store notifications. A delayed
    // timer cannot extend the replay window or turn an expired key into a new start.
    const blocked = () =>
      replayBlocked?.(targetId) || (replay && !ports.history?.isCurrent(replay));
    const replayOptions = replay
      ? { signal: lifecycle.signal, canSend: () => !blocked() }
      : undefined;
    const finish = () => {
      if (!lifecycle.finish()) return false;
      if (!blocked()) return true;
      ports.emit({ type: "reset" }, () => ({ ...ports.startupClosedPatch(), error: null }));
      return false;
    };
    const checkOrRelease = () => {
      if (!lifecycle.checkOrRelease()) return false;
      if (!blocked()) return true;
      finish();
      return false;
    };
    if (nativeReady) await nativeReady;

    // 通话能力发现与门禁 (CP-02 §8)
    if (!checkOrRelease()) return;
    let capabilities;
    try {
      capabilities = await ports.api.getCallCapabilities();
    } catch {
      if (!checkOrRelease()) return;
      console.error("Call capabilities check failed:");
      if (finish()) {
        ports.emit({ type: "reset" }, () => ({
          ...ports.startupClosedPatch(),
          error: ports.messages().capabilitiesFailed,
        }));
      }
      return;
    }

    if (!checkOrRelease()) return;

    if (capabilities.call_lease_mode !== "disabled") {
      if (finish()) {
        ports.emit({ type: "reset" }, () => ({
          ...ports.startupClosedPatch(),
          error: ports.messages().capabilitiesUnsupported,
        }));
      }
      return;
    }

    // 健康检查
    if (!checkOrRelease()) return;
    try {
      await ports.api.checkHealthReady();
    } catch (err) {
      if (!checkOrRelease()) return;
      if (finish()) {
        const issue = ports.classifyPracticeReadiness(err);
        ports.emit({ type: "reset" }, () => ({
          ...ports.startupClosedPatch(),
          error: issue.message,
          readinessIssue: issue,
          selectedScenario: null,
          recheckingReadiness: false,
        }));
      }
      ports.watchReadinessAuth(startPrincipal, startRevision, targetGen);
      return;
    }

    if (!checkOrRelease()) return;
    if (readinessOnly) {
      if (!finish()) return;
      ports.emit({ type: "reset" }, () => ({
        ...ports.startupClosedPatch(),
        error: null,
        readinessNotice: true,
        recheckingReadiness: false,
        selectedScenario: null,
      }));
      ports.watchReadinessAuth(startPrincipal, startRevision, targetGen);
      return;
    }

    // 进入连接编排并创建实际会话；组合层补丁与状态事件同次提交
    ports.emit({ type: "begin_connecting" }, () => ({
      ...ports.beginConnectingPatch(),
      error: null,
    }));
    if (!checkOrRelease()) return;

    const fail = (error: string) => {
      if (!finish()) return;
      ports.emit({ type: "reset" }, () => ({ ...ports.startupClosedPatch(), error }));
    };

    let session: Session;
    let intent: StartupIntent;
    try {
      intent = replay ?? {
        mode,
        selection: startSelection,
        difficulty: speakingDifficulty,
        origin,
        key: createStartupKey(),
        documentHash: document ? fingerprint(document) : undefined,
      };
      ports.history?.remember(intent, targetGen);
      if (!checkOrRelease()) return;
      session = await ports.api.createSession(mode, document, {
        ...replayOptions,
        idempotencyKey: intent.key,
        ...(startSelection.goalBinding ? { goalBinding: startSelection.goalBinding } : {}),
        ...(mode === "scenario" && speakingDifficulty
          ? {
              speakingDifficulty,
              ...(startSelection.scenarioName ? { scenarioName: startSelection.scenarioName } : {}),
            }
          : {}),
      });
    } catch (err) {
      if (!checkOrRelease()) return;
      if (err && typeof err === "object" && "status" in err && err.status === 409) {
        ports.history?.mark("conflict");
      }
      fail(ports.resolveStartErrorMessage(err));
      return;
    }
    if (!lifecycle.checkOrRelease()) return;
    if (
      typeof session?.id !== "string" ||
      !session.id.trim() ||
      (targetId && targetId.toLowerCase() !== session.id.toLowerCase()) ||
      session.status !== "active" ||
      session.ended_at != null
    ) {
      if (session?.status === "completed" || session?.status === "cancelled") {
        ports.history?.mark("closed");
      }
      fail(ports.messages().startFailed);
      return;
    }
    intent.sessionId = targetId = session.id;
    if (!checkOrRelease()) return;
    ports.emit({ type: "session_created", sessionId: session.id });
    if (!checkOrRelease()) return;

    let credentials;
    try {
      const result = replayOptions
        ? await ports.api.getSessionToken(session.id, undefined, replayOptions)
        : await ports.api.getSessionToken(session.id);
      if (!checkOrRelease()) return;
      credentials = createCredentialsReadyConversationSessionState({
        sessionId: session.id,
        token: result?.token,
        wsUrl: result?.ws_url,
      });
      if (!credentials) throw new Error(ports.messages().startFailed);
    } catch (err) {
      if (!checkOrRelease()) return;
      // 只由服务端判断是否已签发。响应丢失、409 等情况保留核对入口，不写 /end。
      try {
        const cancelled = await ports.api.cancelSessionStart(session.id, intent.key, {
          ...replayOptions,
          signal: lifecycle.signal,
        });
        if (!checkOrRelease()) return;
        if (cancelled?.id === session.id && cancelled.status === "cancelled") {
          ports.history?.mark("closed");
        }
      } catch {
        if (!checkOrRelease()) return;
      }
      fail(ports.resolveStartErrorMessage(err));
      return;
    }

    if (!finish()) return;
    const sessionMode = typeof session.mode === "string" ? session.mode : null;
    ports.emit(
      {
        type: "credentials_ready",
        sessionId: session.id,
        token: credentials.token,
        wsUrl: credentials.wsUrl,
      },
      () => ({
        sessionPresentation: {
          sessionId: session.id,
          sessionGen: targetGen,
          startedAt: typeof session.started_at === "string" ? session.started_at : null,
          mode: sessionMode,
          scenarioName:
            sessionMode === "scenario" && mode === "scenario" ? startSelection.scenarioName : null,
        },
      }),
    );
  };
  return runStartup;
}
