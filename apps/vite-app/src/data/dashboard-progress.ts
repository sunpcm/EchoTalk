import { createContext } from "react";
import type { Session } from "@/lib/api";
import type { ActiveSessionsIdentity } from "./use-active-sessions-query";

type EndTarget = ActiveSessionsIdentity & { sessionId: string };

function endKey({ principal, revision, sessionId }: EndTarget) {
  return JSON.stringify([principal.issuer, principal.subject, revision, sessionId]);
}

interface SessionCompleted {
  sessionId: string;
  refreshActiveList: boolean;
}

// App 实例内同步通知当前已挂载的查询，不缓存结果或向后来挂载的页面重放。
export function createDashboardProgress() {
  const listeners = new Set<(event: SessionCompleted) => void>();
  const pendingEnds = new Map<string, Promise<Session>>();
  const pendingListeners = new Set<() => void>();
  const notifyPending = () => {
    for (const listener of pendingListeners) listener();
  };

  return {
    isEnding(target: EndTarget) {
      return pendingEnds.has(endKey(target));
    },
    subscribePending(listener: () => void) {
      pendingListeners.add(listener);
      return () => pendingListeners.delete(listener);
    },
    // 返回首页后再次确认同一目标，共用原 POST。失败释放后仍允许显式重试。
    endOnce(target: EndTarget, send: () => Promise<Session>) {
      const key = endKey(target);
      const pending = pendingEnds.get(key);
      if (pending) return { request: pending, owner: false };
      const request = send().finally(() => {
        pendingEnds.delete(key);
        notifyPending();
      });
      pendingEnds.set(key, request);
      notifyPending();
      return { request, owner: true };
    },
    subscribe(refresh: (event: SessionCompleted) => void) {
      listeners.add(refresh);
      return () => listeners.delete(refresh);
    },
    refresh(event: SessionCompleted) {
      for (const listener of listeners) listener(event);
    },
  };
}

export const DashboardProgress = createContext<ReturnType<typeof createDashboardProgress> | null>(
  null,
);
