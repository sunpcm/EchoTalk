import type { AuthPrincipal, AuthSnapshot } from "@/lib/auth";
import type { LifecycleAdapter, LifecycleOptions } from "@/platform";
import { canStartConversationSession, isStartingConversationSession } from "./conversationState";
import type { ConversationSessionEvent, ConversationSessionState } from "./conversationState";

type Auth = typeof import("@/lib/auth");

export interface ActiveStartupTracker {
  readonly gen: number;
  readonly principal: AuthPrincipal;
  readonly revision: number;
  readonly adapter: LifecycleAdapter;
  isDisposed: boolean;
  cleanup: () => void;
}

export interface LifecyclePorts {
  get(): { readonly sessionGen: number; readonly _sessionState: ConversationSessionState };
  emit(event: ConversationSessionEvent, extra?: () => object): void;
  readTracker(): ActiveStartupTracker | null;
  writeTracker(value: ActiveStartupTracker | null): void;
  clearReadinessWatch(): void;
  auth: Pick<
    Auth,
    "getAuthSnapshot" | "getAuthRevision" | "arePrincipalsEqual" | "subscribeAuthSnapshot"
  >;
  getLifecycleOptions(): LifecycleOptions | null;
  createLifecycleAdapter(options?: LifecycleOptions): LifecycleAdapter;
  isNativeIos(): boolean;
  startupClosedPatch(): object;
  messages(): { readonly lifecycleUnavailable: string };
}

export interface StartupOrigin {
  readonly principal: AuthPrincipal;
  readonly revision: number;
}

export function matchesOrigin(
  auth: LifecyclePorts["auth"],
  origin: StartupOrigin,
  snapshot: AuthSnapshot = auth.getAuthSnapshot(),
): boolean {
  return (
    snapshot.state === "authenticated" &&
    !!snapshot.principal &&
    auth.arePrincipalsEqual(snapshot.principal, origin.principal) &&
    auth.getAuthRevision() === origin.revision
  );
}

/** 新建和恢复共用当前切片的槽位。Web 同步返回，只有 iOS 提供待等待的就绪信号。 */
export function beginStartupLifecycle(
  ports: LifecyclePorts,
  origin: StartupOrigin,
  readinessOnly = false,
) {
  if (!canStartConversationSession(ports.get()._sessionState)) return null;
  ports.clearReadinessWatch();
  const targetGen = ports.get().sessionGen + 1;
  const ownsSlot = () =>
    ports.get().sessionGen === targetGen &&
    isStartingConversationSession(ports.get()._sessionState);
  const reset = (error: string | null) => {
    if (!ownsSlot()) return;
    ports.emit({ type: "reset" }, () => ({
      ...ports.startupClosedPatch(),
      sessionGen: targetGen + 1,
      error,
      recheckingReadiness: false,
    }));
  };
  const validOwner = () => {
    if (!ownsSlot()) return false;
    if (matchesOrigin(ports.auth, origin)) return true;
    reset(null);
    return false;
  };

  ports.emit({ type: "begin_checking" }, () => ({
    sessionGen: targetGen,
    error: null,
    readinessIssue: null,
    readinessNotice: false,
    recheckingReadiness: readinessOnly,
  }));
  if (!validOwner()) return null;
  ports.readTracker()?.cleanup();
  if (!validOwner()) return null;

  let adapter: LifecycleAdapter;
  try {
    adapter = ports.createLifecycleAdapter(ports.getLifecycleOptions() ?? undefined);
  } catch {
    reset(ports.messages().lifecycleUnavailable);
    return null;
  }
  const dispose = () => {
    try {
      adapter.dispose();
    } catch {
      // 适配器释放失败不应阻塞本地回收。
    }
  };
  if (!ownsSlot() || !matchesOrigin(ports.auth, origin)) {
    dispose();
    reset(null);
    return null;
  }

  let ready = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let releaseWait: (() => void) | undefined;
  let offAuth: (() => void) | undefined;
  let offLifecycle: (() => void) | undefined;
  const controller = new AbortController();
  const tracker: ActiveStartupTracker = {
    ...origin,
    gen: targetGen,
    adapter,
    isDisposed: false,
    cleanup() {
      if (tracker.isDisposed) return;
      tracker.isDisposed = true;
      if (ports.readTracker() === tracker) ports.writeTracker(null);
      clearTimeout(timeout);
      releaseWait?.();
      offAuth?.();
      offLifecycle?.();
      controller.abort();
      dispose();
    },
  };
  const current = () => !tracker.isDisposed && ownsSlot() && ports.readTracker() === tracker;
  const cancel = (error: string | null) => {
    const owned = current();
    tracker.cleanup();
    if (owned) reset(error);
    return false;
  };
  const checkOrRelease = (): boolean => {
    if (!current() || !matchesOrigin(ports.auth, origin)) return cancel(null);
    try {
      const snap = adapter.getSnapshot();
      if (snap.visibility !== "hidden" && snap.online !== false) return current();
    } catch {
      // 快照不可用和明确离线均关闭启动。
    }
    return cancel(ports.messages().lifecycleUnavailable);
  };
  // dispose 或退订也可能同步触发换号、重置或者另一轮启动。
  const finish = () => {
    tracker.cleanup();
    return validOwner();
  };
  ports.writeTracker(tracker);
  try {
    offAuth = ports.auth.subscribeAuthSnapshot((snapshot) => {
      if (!current() || !matchesOrigin(ports.auth, origin, snapshot)) cancel(null);
    });
    if (tracker.isDisposed) {
      offAuth();
      return null;
    }
    offLifecycle = adapter.subscribe((event) => {
      if (
        !current() ||
        event.type === "suspend" ||
        event.snapshot.online === false ||
        (ready && event.snapshot.visibility === "hidden")
      )
        cancel(null);
    });
    if (tracker.isDisposed) {
      offLifecycle();
      return null;
    }
  } catch {
    cancel(ports.messages().lifecycleUnavailable);
    return null;
  }
  if (!current() || !matchesOrigin(ports.auth, origin)) {
    cancel(null);
    return null;
  }

  const waitForNative = async () => {
    const deadline = new Promise<void>((resolve, reject) => {
      releaseWait = resolve;
      timeout = setTimeout(() => reject(new Error("LIFECYCLE_TIMEOUT")), 10_000);
    });
    try {
      await Promise.race([adapter.whenReady(), deadline]);
      ready = true;
    } catch {
      cancel(matchesOrigin(ports.auth, origin) ? ports.messages().lifecycleUnavailable : null);
    } finally {
      clearTimeout(timeout);
    }
  };
  ready = !ports.isNativeIos();
  return {
    targetGen,
    checkOrRelease,
    finish,
    signal: controller.signal,
    nativeReady: ready ? null : waitForNative(),
  };
}
