import type { Session } from "@/lib/api";
import type { StartupOrigin } from "./conversationStartupLifecycle";

type Target = StartupOrigin & { sessionId: string };
type Listener = (target?: Target) => void;

function ownerKey({ principal, revision }: StartupOrigin) {
  return JSON.stringify([principal.issuer, principal.subject, revision]);
}

function targetKey(target: Target) {
  return ownerKey(target) + ":" + target.sessionId.toLowerCase();
}

/** 与会话切片同寿命。确认预约随面板释放，已提交请求跨首页卸载继续占位。 */
export function createSessionEnds() {
  const pending = new Map<string, Promise<Session>>();
  const reservations = new Set<Target>();
  const listeners = new Set<Listener>();
  function subscribe(listener: Listener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }
  function notify(target?: Target) {
    for (const listener of [...listeners]) listener(target);
  }
  function isEnding(target: Target) {
    return pending.has(targetKey(target));
  }
  function blocked(origin: StartupOrigin, sessionId?: string) {
    // 创建回包丢失时不能从列表顺序猜测 ID。只有未知目标的旧键需要保守等待。
    const prefix = ownerKey(origin) + ":";
    const matches = (key: string) =>
      sessionId ? key === prefix + sessionId.toLowerCase() : key.startsWith(prefix);
    for (const key of pending.keys()) if (matches(key)) return true;
    for (const target of reservations) if (matches(targetKey(target))) return true;
    return false;
  }
  function reserve(target: Target) {
    const reservation = { ...target };
    reservations.add(reservation);
    notify(target);
    return () => {
      if (reservations.delete(reservation)) notify();
    };
  }
  function endOnce(target: Target, send: () => Promise<Session>) {
    const key = targetKey(target);
    const existing = pending.get(key);
    if (existing) return { request: existing, owner: false };

    // send 及其依赖可同步重入。先登记同一 Promise，再通知和调用发送端。
    let resolve!: (value: Promise<Session>) => void;
    let reject!: (reason: unknown) => void;
    const result = new Promise<Session>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    const request = result.finally(() => {
      if (pending.get(key) !== request) return;
      pending.delete(key);
      notify();
    });
    pending.set(key, request);
    try {
      notify(target);
      resolve(send());
    } catch (error) {
      reject(error);
    }
    return { request, owner: true };
  }
  function watchReplay(origin: StartupOrigin) {
    // 即使结束请求已先返回，重试也不能消费与之交叉的旧 active 或令牌。
    const seen = new Set<string>();
    const stop = subscribe((target) => {
      if (target && ownerKey(target) === ownerKey(origin)) seen.add(target.sessionId.toLowerCase());
    });
    return {
      stop,
      blocked: (id?: string) =>
        blocked(origin, id) || (id ? seen.has(id.toLowerCase()) : seen.size > 0),
    };
  }
  return { reserve, isEnding, endOnce, blocked, subscribe, watchReplay };
}
