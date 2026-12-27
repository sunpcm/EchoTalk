/**
 * 对话状态管理 (zustand store)。
 * 管理 "未连接 -> 连接中 -> 对话中 -> 已结束" 的状态流转，
 */

import {
  cancelSessionStart,
  createSession,
  getSessionDetail,
  getSessionToken,
  ApiError,
  endSession as apiEndSession,
  checkHealthReady,
  getCallCapabilities,
  isValidUuid,
} from "@/lib/api";
import type { CurriculumRecommendation, DocContext } from "@/lib/api";
import type { SpeakingDifficulty } from "@/lib/speakingDifficulty";
import {
  getAuthSnapshot,
  getAuthRevision,
  arePrincipalsEqual,
  subscribeAuthSnapshot,
  type AuthPrincipal,
} from "@/lib/auth";
import { createLifecycleAdapter, detectPlatform } from "@/platform";
import { zhCN } from "@/i18n/zh-CN";
import {
  canStartConversationSession,
  conversationSessionStateFromProjection,
  createIdleConversationSessionState,
  hasRoomConnection,
  isConnectingOrActiveConversationSession,
  isStartingConversationSession,
  projectConversationSessionState,
  reduceConversationSession,
  type ConnectionFailureReason,
  type ConnectionState,
  type ConversationSessionEvent,
  type ConversationSessionProjection,
  type ConversationSessionState,
} from "./conversationState";

import { classifyPracticeReadiness, type PracticeReadinessIssue } from "@/lib/practiceReadiness";
import {
  createConversationStartup,
  type ActiveStartupTracker,
  type StartupPorts,
} from "./conversationStartup";

import { beginStartupLifecycle, matchesOrigin } from "./conversationStartupLifecycle";
import { createSessionEnds } from "./conversationEnds";
import { createStartupHistory, fingerprint, type StartupNotice } from "./conversationRetry";

export type { ConnectionState } from "./conversationState";

function isNativeIos(): boolean {
  return detectPlatform() === "ios";
}

function isValidOrigin(origin: unknown): origin is { principal: AuthPrincipal; revision: number } {
  if (
    !origin ||
    typeof origin !== "object" ||
    !("principal" in origin) ||
    !("revision" in origin)
  ) {
    return false;
  }
  const o = origin as { principal?: unknown; revision?: unknown };
  if (
    !o.principal ||
    typeof o.principal !== "object" ||
    !("issuer" in o.principal) ||
    !("subject" in o.principal)
  ) {
    return false;
  }
  const p = o.principal as { issuer?: unknown; subject?: unknown };
  if (
    typeof p.issuer !== "string" ||
    p.issuer.trim() === "" ||
    typeof p.subject !== "string" ||
    p.subject.trim() === ""
  ) {
    return false;
  }
  if (typeof o.revision !== "number" || !Number.isSafeInteger(o.revision) || o.revision <= 0) {
    return false;
  }
  return true;
}

/** 本次活动会话的只读展示元信息；仅驻留内存，不引入 API/DB/持久化契约。 */
export interface SessionPresentation {
  readonly sessionId: string;
  readonly sessionGen: number;
  readonly startedAt: string | null;
  readonly mode: string | null;
  readonly scenarioName: string | null;
}

/** 会话切片状态与动作；其他切片的状态归属由组合层协调。 */
export interface ConversationSlice {
  /** 内部判别联合真值；扁平连接字段是它的兼容投影 */
  _sessionState: ConversationSessionState;
  /** 会话代际标识（用于防迟到响应污染） */
  sessionGen: number;
  /** 当前连接状态 */
  connectionState: ConnectionState;
  /** 会话 ID */
  sessionId: string | null;
  /** 当前会话页头所需的本次内存快照 */
  sessionPresentation: SessionPresentation | null;
  /** LiveKit 房间令牌 */
  token: string | null;
  /** LiveKit WebSocket 地址 */
  wsUrl: string | null;
  /** 错误信息 */
  error: string | null;
  readinessIssue: PracticeReadinessIssue | null;
  readinessNotice: boolean;
  recheckingReadiness: boolean;
  recheckReadiness: () => Promise<void>;
  /** 用户选中的推荐场景 */
  selectedScenario: CurriculumRecommendation | null;
  /** Agent DataChannel 错误（自定义轨 fail-fast） */
  agentError: { code: string; message: string } | null;
  /** 已调度的会话 ID 与代际（用于 LiveKit dispatchAgent 单次去重） */
  dispatchedGen: number | null;
  dispatchedSessionId: string | null;
  /** 检查并标记本次会话代际已发起调度，成功返回 true，已调度过返回 false */
  markDispatched: (sessionId: string, forGen: number) => boolean;
  /** 标记 Agent 调度失败：立即清除 Token/URL，状态进入 dispatch_failed */
  failDispatch: (forSessionId?: string, forGen?: number) => void;
  /** 标记语音连接失败或中断：立即清除 Token/URL，状态进入 connection_failed */
  failConnection: (
    forSessionId?: string,
    forGen?: number,
    reason?: ConnectionFailureReason,
  ) => void;

  /** 开始新会话：能力检查 -> 创建 session -> 获取 token -> 进入连接编排 */
  startSession: (
    mode: string,
    docContext?: DocContext,
    speakingDifficulty?: SpeakingDifficulty,
  ) => Promise<void>;
  readonly sessionEnds: ReturnType<typeof createSessionEnds>;
  startupNotice: StartupNotice | null;
  isRetryBlocked: (notice: StartupNotice) => boolean;
  canInspectStartup: (notice: StartupNotice) => boolean;
  repeatStartup: (
    notice: StartupNotice,
    action: "retry" | "new",
    doc?: DocContext,
  ) => Promise<boolean>;
  /** 恢复已有会话：独立校验 -> 能力检查 -> 会话详情 -> 健康检查 -> 获取令牌 */
  resumeSession: (
    sessionId: string,
    origin: { principal: AuthPrincipal; revision: number },
  ) => Promise<boolean>;
  /** 结束当前会话 */
  endSession: () => Promise<void>;
  /** LiveKit 房间连接成功后调用，切换到 active 状态 */
  setActive: (forSessionId?: string, forGen?: number) => void;
  /** 设置选中的推荐场景 */
  setSelectedScenario: (scenario: CurriculumRecommendation | null) => void;
  /** 记录 Agent DataChannel 错误；仅在 ownership 匹配的可用 Room 中接收 */
  setAgentError: (
    error: { code: string; message: string },
    ownership: { readonly sessionId: string; readonly sessionGen: number },
  ) => boolean;
  /** 仅重置会话切片，不清空场景选择 */
  reset: () => void;
  /** 供应用外壳在同一原子更新中附加其他切片补丁；本切片不解释该补丁 */
  resetWithShellCoordination: (patch: object) => void;
}

type SessionStatePatch = Pick<
  ConversationSlice,
  "_sessionState" | "connectionState" | "sessionId" | "token" | "wsUrl"
>;

const SESSION_PATCH_KEYS = ["connectionState", "sessionId", "token", "wsUrl"] as const;

function projectSessionState(state: ConversationSessionState): SessionStatePatch {
  return {
    _sessionState: state,
    ...projectConversationSessionState(state),
  };
}

function reduceStoreSession(
  state: ConversationSessionState,
  event: ConversationSessionEvent,
): SessionStatePatch {
  return projectSessionState(reduceConversationSession(state, event));
}

function clearsSessionPresentation(event: ConversationSessionEvent): boolean {
  switch (event.type) {
    case "begin_checking":
    case "begin_connecting":
    case "fail_dispatch":
    case "fail_connection":
    case "begin_end":
    case "finish_end":
    case "fail_end":
    case "agent_error":
    case "reset":
      return true;
    case "session_created":
    case "credentials_ready":
    case "activate":
      return false;
  }
}

const hasOwn = (value: object, key: PropertyKey): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

function isSameProjection(
  left: ConversationSessionProjection,
  right: ConversationSessionProjection,
): boolean {
  return (
    left.connectionState === right.connectionState &&
    left.sessionId === right.sessionId &&
    left.token === right.token &&
    left.wsUrl === right.wsUrl
  );
}

export function normalizeConversationSessionPatch<TState extends ConversationSlice>(
  state: TState,
  patch: Partial<TState>,
): Partial<TState> {
  if (patch === state) return state;

  const hasFlatSessionPatch = SESSION_PATCH_KEYS.some((key) => hasOwn(patch, key));
  const current = projectConversationSessionState(state._sessionState);
  const projectedPatch: ConversationSessionProjection = {
    connectionState: patch.connectionState ?? current.connectionState,
    sessionId: hasOwn(patch, "sessionId") ? (patch.sessionId ?? null) : current.sessionId,
    token: hasOwn(patch, "token") ? (patch.token ?? null) : current.token,
    wsUrl: hasOwn(patch, "wsUrl") ? (patch.wsUrl ?? null) : current.wsUrl,
  };
  const hasFlatSessionChange = hasFlatSessionPatch && !isSameProjection(projectedPatch, current);
  const patchedSessionState = patch._sessionState;

  // A different internal model reference is an explicit model transition. An
  // unchanged reference carried by {...state, ...flatChanges} yields to those
  // explicit flat changes, which are then normalized back into one model.
  if (patchedSessionState && patchedSessionState !== state._sessionState) {
    return {
      ...patch,
      ...projectSessionState(patchedSessionState),
    };
  }

  if (hasFlatSessionChange) {
    return {
      ...patch,
      ...projectSessionState(conversationSessionStateFromProjection(projectedPatch)),
    };
  }

  return patchedSessionState
    ? {
        ...patch,
        ...projectSessionState(patchedSessionState),
      }
    : patch;
}

export interface ConversationSliceCoordinator<
  TState extends ConversationSlice = ConversationSlice,
> {
  /** 连接编排开始时由组合层提供的同步补丁；含义由组合层解释 */
  beginConnectingPatch: () => object;
  /** 凭据就绪时由组合层提供的同步补丁；含义由组合层解释 */
  credentialsReadyPatch: () => object;
  /** 启动/恢复关闭时由组合层提供的同步补丁；含义由组合层解释 */
  startupClosedPatch: () => object;
  /** Room 消息所有权的组合层校验，防止非当前会话上下文的消息扩大接受范围 */
  isRoomOwningState: (state: TState) => boolean;
}

type ConversationSliceSet = (partial: object | ((state: ConversationSlice) => object)) => void;

/**
 * 启动阶段错误文案。400/403 是后端面向用户的业务门禁说明（密钥未验证、套餐限制、文档超限），
 * 原样展示；其余状态码、网络错误与未知异常统一用通用文案，状态码已由 api 层写入诊断记录。
 */
function resolveStartErrorMessage(err: unknown): string {
  if (err instanceof ApiError && (err.status === 400 || err.status === 403) && err.message) {
    return err.message;
  }
  return zhCN.conversation.startFailed;
}

export function createConversationSlice<TState extends ConversationSlice = ConversationSlice>(
  set: ConversationSliceSet,
  get: () => TState,
  coordinator: ConversationSliceCoordinator<TState>,
): ConversationSlice {
  let currentStartupTracker: ActiveStartupTracker | null = null;

  const auth: StartupPorts["auth"] = {
    getAuthSnapshot: () => getAuthSnapshot(),
    getAuthRevision: () => getAuthRevision(),
    arePrincipalsEqual: (left, right) => arePrincipalsEqual(left, right),
    subscribeAuthSnapshot: (listener) => subscribeAuthSnapshot(listener),
  };
  const sessionEnds = createSessionEnds();
  const history = createStartupHistory(auth, () => {
    if (get().startupNotice) set({ startupNotice: null });
  });

  const setSession = (
    event: ConversationSessionEvent,
    extra: (state: ConversationSlice) => object = () => ({}),
  ): void => {
    if (event.type === "credentials_ready") history.clear();
    set((state) => ({
      ...(event.type === "reset" ? { startupNotice: history.notice() } : {}),
      ...(event.type === "credentials_ready" ? { startupNotice: null } : {}),
      ...reduceStoreSession(state._sessionState, event),
      ...(clearsSessionPresentation(event) ? { sessionPresentation: null } : {}),
      ...extra(state),
    }));
  };

  let unsubscribeReadinessAuth: (() => void) | null = null;
  const clearReadinessWatch = (): void => {
    unsubscribeReadinessAuth?.();
    unsubscribeReadinessAuth = null;
  };
  const watchReadinessAuth = (principal: AuthPrincipal, revision: number, gen: number): void => {
    if (get().sessionGen !== gen) return;
    clearReadinessWatch();
    const stillCurrent = () => matchesOrigin(auth, { principal, revision });
    if (!stillCurrent()) {
      get().reset();
      return;
    }
    const unsubscribe = subscribeAuthSnapshot(() => {
      if (get().sessionGen === gen && !stillCurrent()) get().reset();
    });
    if (get().sessionGen === gen && stillCurrent()) unsubscribeReadinessAuth = unsubscribe;
    else unsubscribe();
  };

  const ports: StartupPorts = {
    history,
    get,
    readStartSelection: (mode) => {
      const selectedScenario = get().selectedScenario;
      return {
        scenarioName:
          mode === "scenario" && selectedScenario
            ? selectedScenario.scenario_name.trim() || null
            : null,
        goalBinding:
          mode === "scenario" && selectedScenario?.goal_binding
            ? {
                material_id: selectedScenario.goal_binding.material_id,
                material_version: selectedScenario.goal_binding.material_version,
              }
            : null,
      };
    },
    emit: (event, extra) => setSession(event, extra),
    readTracker: () => currentStartupTracker,
    writeTracker: (value) => {
      currentStartupTracker = value;
    },
    clearReadinessWatch: () => clearReadinessWatch(),
    watchReadinessAuth: (principal, revision, gen) => watchReadinessAuth(principal, revision, gen),
    auth,
    getLifecycleOptions: () => null,
    createLifecycleAdapter: (options) => createLifecycleAdapter(options),
    isNativeIos: () => isNativeIos(),
    api: {
      getCallCapabilities: () => getCallCapabilities(),
      checkHealthReady: () => checkHealthReady(),
      createSession: (mode, docContext, options) => createSession(mode, docContext, options),
      getSessionToken: (...args) => getSessionToken(...args),
      cancelSessionStart: (id, key, options) => cancelSessionStart(id, key, options),
    },
    beginConnectingPatch: () => coordinator.beginConnectingPatch(),
    startupClosedPatch: () => coordinator.startupClosedPatch(),
    classifyPracticeReadiness: (error) => classifyPracticeReadiness(error),
    resolveStartErrorMessage: (error) => resolveStartErrorMessage(error),
    messages: () => zhCN.conversation,
  };
  const runStartup = createConversationStartup(ports);

  return {
    sessionGen: 0,
    sessionEnds,
    startupNotice: null,
    isRetryBlocked: (notice) => {
      const intent = history.lookup(notice);
      return !!intent && sessionEnds.blocked(intent.origin, intent.sessionId);
    },
    canInspectStartup: (notice) =>
      get().startupNotice === notice &&
      !!history.lookup(notice) &&
      canStartConversationSession(get()._sessionState),
    _sessionState: createIdleConversationSessionState(),
    connectionState: "idle",
    sessionId: null,
    sessionPresentation: null,
    token: null,
    wsUrl: null,
    error: null,
    readinessIssue: null,
    readinessNotice: false,
    recheckingReadiness: false,
    selectedScenario: null,
    agentError: null,
    dispatchedGen: null,
    dispatchedSessionId: null,

    markDispatched: (sessionId: string, forGen: number) => {
      const state = get();
      if (state.dispatchedSessionId === sessionId && state.dispatchedGen === forGen) {
        return false;
      }
      set({ dispatchedSessionId: sessionId, dispatchedGen: forGen });
      return true;
    },

    failDispatch: (forSessionId?: string, forGen?: number) => {
      const state = get();
      if (forSessionId && state.sessionId !== forSessionId) {
        return;
      }
      if (forGen !== undefined && state.sessionGen !== forGen) {
        return;
      }
      if (!isConnectingOrActiveConversationSession(state._sessionState)) {
        return;
      }
      setSession({ type: "fail_dispatch" }, () => ({
        error: null,
      }));
    },

    failConnection: (forSessionId, forGen, reason) => {
      const state = get();
      if (forSessionId && state.sessionId !== forSessionId) {
        return;
      }
      if (forGen !== undefined && state.sessionGen !== forGen) {
        return;
      }
      if (!isConnectingOrActiveConversationSession(state._sessionState)) {
        return;
      }
      currentStartupTracker?.cleanup();
      setSession({ type: "fail_connection", reason }, () => ({
        error: null,
      }));
    },

    startSession: async (mode, docContext, speakingDifficulty) => {
      if (get().recheckingReadiness) get().reset();
      await runStartup(mode, docContext, false, speakingDifficulty);
    },
    repeatStartup: async (notice, action, doc) => {
      const intent = history.lookup(notice);
      if (
        !intent ||
        get().startupNotice !== notice ||
        !canStartConversationSession(get()._sessionState)
      )
        return false;
      if (
        action === "retry" &&
        (notice.outcome !== "unknown" || sessionEnds.blocked(intent.origin, intent.sessionId))
      )
        return false;
      const document = doc ? { ...doc } : undefined;
      if (!!document !== !!intent.documentHash) return false;
      const replay = action === "retry" ? sessionEnds.watchReplay(intent.origin) : null;
      try {
        if (document && intent.documentHash) {
          const gen = get().sessionGen;
          const [expected, actual] = await Promise.all([
            intent.documentHash,
            fingerprint(document),
          ]);
          if (
            !expected ||
            expected !== actual ||
            get().sessionGen !== gen ||
            history.lookup(notice) !== intent ||
            get().startupNotice !== notice ||
            replay?.blocked(intent.sessionId)
          )
            return false;
        }
        await runStartup(intent.mode, document, false, intent.difficulty, intent, replay?.blocked);
        return true;
      } finally {
        replay?.stop();
      }
    },
    recheckReadiness: async () => {
      if (!get().readinessIssue || get().recheckingReadiness) return;
      try {
        await runStartup("", undefined, true);
      } finally {
        if (!isStartingConversationSession(get()._sessionState)) {
          set({ recheckingReadiness: false });
        }
      }
    },

    resumeSession: async (
      sessionId: string,
      origin: { principal: AuthPrincipal; revision: number },
    ): Promise<boolean> => {
      // 新的显式恢复可取代纯重新检查；其他启动仍共享去重槽位。
      if (!get().recheckingReadiness && !canStartConversationSession(get()._sessionState)) {
        return false;
      }

      // 2. 独立校验 sessionId UUID 格式
      if (!isValidUuid(sessionId)) return false;

      // 3. 独立校验 origin 结构
      if (!isValidOrigin(origin)) return false;

      // 4. 独立校验 origin 与当前认证快照及 revision 严格一致
      if (!matchesOrigin(auth, origin) || sessionEnds.isEnding({ ...origin, sessionId }))
        return false;
      if (get().recheckingReadiness) get().reset();

      const startRevision = origin.revision;
      const startPrincipal = { ...origin.principal };
      const lifecycle = beginStartupLifecycle(ports, {
        principal: startPrincipal,
        revision: startRevision,
      });
      if (!lifecycle) return false;
      const { targetGen, checkOrRelease, finish, nativeReady } = lifecycle;
      if (nativeReady) await nativeReady;
      const releaseResume = (error: string) => {
        if (!finish()) return;
        setSession({ type: "reset" }, () => ({ ...coordinator.startupClosedPatch(), error }));
      };

      // Step 1: getCallCapabilities
      if (!checkOrRelease()) return false;
      let capabilities;
      try {
        capabilities = await getCallCapabilities();
      } catch {
        if (!checkOrRelease()) return false;
        console.error("Call capabilities check failed:");
        releaseResume(zhCN.conversation.capabilitiesFailed);
        return false;
      }

      if (!checkOrRelease()) return false;

      if (capabilities.call_lease_mode !== "disabled") {
        releaseResume(zhCN.conversation.capabilitiesUnsupported);
        return false;
      }

      // Step 2: getSessionDetail(sessionId)
      if (!checkOrRelease()) return false;
      let sessionDetail;
      try {
        sessionDetail = await getSessionDetail(sessionId);
      } catch {
        if (!checkOrRelease()) return false;
        console.error("Get session detail failed:");
        releaseResume(zhCN.activeSessions.resumeError);
        return false;
      }

      if (!checkOrRelease()) return false;

      // 详情校验：只接受对象、id 与目标 UUID 大小写等价、status 严格 active 且 ended_at 严格 null
      const isValidDetail =
        sessionDetail &&
        typeof sessionDetail === "object" &&
        !Array.isArray(sessionDetail) &&
        typeof sessionDetail.id === "string" &&
        sessionDetail.id.toLowerCase() === sessionId.toLowerCase() &&
        sessionDetail.status === "active" &&
        sessionDetail.ended_at === null;

      if (!isValidDetail) {
        releaseResume(zhCN.activeSessions.resumeError);
        return false;
      }

      // Step 3: checkHealthReady
      if (!checkOrRelease()) return false;
      try {
        await checkHealthReady();
      } catch (err) {
        if (!checkOrRelease()) return false;
        if (finish()) {
          const issue = classifyPracticeReadiness(err);
          setSession({ type: "reset" }, () => ({
            ...coordinator.startupClosedPatch(),
            error: issue.message,
            readinessIssue: issue,
            selectedScenario: null,
          }));
          watchReadinessAuth(startPrincipal, startRevision, targetGen);
        }
        return false;
      }

      if (!checkOrRelease()) return false;

      // Step 4: getSessionToken(sessionId, 不传 owner)
      let tokenRes;
      try {
        tokenRes = await getSessionToken(sessionId);
      } catch {
        if (!checkOrRelease()) return false;
        console.error("Get session token failed:");
        releaseResume(zhCN.activeSessions.resumeError);
        return false;
      }

      if (!checkOrRelease()) return false;

      // Token 结果校验：必须为非空字符串 token 和 ws_url
      const isValidToken =
        tokenRes &&
        typeof tokenRes === "object" &&
        typeof tokenRes.token === "string" &&
        tokenRes.token.trim() !== "" &&
        typeof tokenRes.ws_url === "string" &&
        tokenRes.ws_url.trim() !== "";

      if (!isValidToken) {
        releaseResume(zhCN.activeSessions.resumeError);
        return false;
      }

      if (!checkOrRelease()) return false;

      // Step 5: 有效 Token 完成后与外壳补丁一次提交全部凭据与连接状态
      if (!finish()) return false;
      const resumedStartedAt =
        typeof sessionDetail.started_at === "string" ? sessionDetail.started_at : null;
      const resumedMode = typeof sessionDetail.mode === "string" ? sessionDetail.mode : null;
      setSession(
        {
          type: "credentials_ready",
          sessionId,
          token: tokenRes.token,
          wsUrl: tokenRes.ws_url,
        },
        () => ({
          ...coordinator.credentialsReadyPatch(),
          error: null,
          sessionPresentation: {
            sessionId,
            sessionGen: targetGen,
            startedAt: resumedStartedAt,
            mode: resumedMode,
            scenarioName: null,
          },
        }),
      );
      return true;
    },

    endSession: async () => {
      const state = get();
      currentStartupTracker?.cleanup();
      if (state.sessionGen !== get().sessionGen) return;
      // 已知 ID 仍不代表入会。显式取消也不能在取令牌或取消请求在途时写入完成记录。
      if (state._sessionState.phase === "fetching_token") {
        state.resetWithShellCoordination(coordinator.startupClosedPatch());
        return;
      }
      // 1. 同一在途结束去重
      if (state._sessionState.phase === "ending") {
        return;
      }

      // 已经处于 idle 或 ended 状态，无需结束
      if (state._sessionState.phase === "idle" || state._sessionState.phase === "ended") {
        return;
      }

      const { sessionId } = state;
      const newGen = state.sessionGen + 1;

      // 2. 无论是否已有 sessionId，结束都必须取消本地启动代际，使在途的 health/create/token 结果失效
      if (!sessionId) {
        // 在 health/create 尚未返回、无 ID 时结束：取消本地启动代际，不伪称已关闭未知服务端记录
        setSession({ type: "begin_end" }, () => ({
          sessionGen: newGen,
          error: null,
          recheckingReadiness: false,
          readinessIssue: null,
          readinessNotice: false,
        }));
        return;
      }

      const targetGen = newGen;
      const targetSessionId = sessionId;

      // 3. 结束发起前立即清除内存 Token/URL 并进入独立 ending 状态，使 LiveKitRoom 卸载/音轨释放
      setSession({ type: "begin_end" }, () => ({
        sessionGen: targetGen,
        error: null,
      }));

      try {
        await apiEndSession(targetSessionId);
        // 代际或会话已改变（如离开返回主页或进入新会话），静默丢弃
        if (get().sessionGen !== targetGen || get().sessionId !== targetSessionId) {
          return;
        }
        setSession({ type: "finish_end" }, () => ({
          error: null,
        }));
      } catch (err) {
        if (get().sessionGen !== targetGen || get().sessionId !== targetSessionId) {
          return;
        }
        // 失败 end_failed 显示本地音频停止、服务端待重试，只能显式重试同一 session
        setSession({ type: "fail_end" }, () => ({
          error: err instanceof Error ? err.message : zhCN.errors.endSession,
        }));
      }
    },

    setActive: (forSessionId?: string, forGen?: number) => {
      const state = get();
      if (forSessionId && state.sessionId !== forSessionId) {
        return;
      }
      if (forGen !== undefined && state.sessionGen !== forGen) {
        return;
      }
      // 只有凭据完整且仍处于连接就绪的内部阶段才能切换为 active。
      if (state._sessionState.phase !== "credentials_ready") {
        return;
      }
      setSession({ type: "activate" });
    },

    setSelectedScenario: (scenario) => {
      set({ selectedScenario: scenario });
    },

    setAgentError: (error, ownership) => {
      const matchesOwnership = (state: TState): boolean =>
        state.sessionId === ownership.sessionId &&
        state.sessionGen === ownership.sessionGen &&
        coordinator.isRoomOwningState(state) &&
        hasRoomConnection(state._sessionState);

      if (!matchesOwnership(get())) {
        return false;
      }

      currentStartupTracker?.cleanup();

      let accepted = false;
      set((state) => {
        const owningState = state as TState;
        if (!matchesOwnership(owningState)) {
          return state;
        }
        accepted = true;
        return {
          ...reduceStoreSession(state._sessionState, { type: "agent_error" }),
          sessionGen: state.sessionGen + 1,
          sessionPresentation: null,
          agentError: error,
        };
      });
      return accepted;
    },

    reset: () => {
      clearReadinessWatch();
      currentStartupTracker?.cleanup();
      setSession({ type: "reset" }, (state) => ({
        sessionGen: state.sessionGen + 1,
        error: null,
        readinessIssue: null,
        readinessNotice: false,
        recheckingReadiness: false,
        agentError: null,
        dispatchedGen: null,
        dispatchedSessionId: null,
      }));
    },

    resetWithShellCoordination: (patch) => {
      clearReadinessWatch();
      currentStartupTracker?.cleanup();
      setSession({ type: "reset" }, (state) => ({
        sessionGen: state.sessionGen + 1,
        ...patch,
        error: null,
        readinessIssue: null,
        readinessNotice: false,
        recheckingReadiness: false,
        agentError: null,
        dispatchedGen: null,
        dispatchedSessionId: null,
      }));
    },
  };
}
