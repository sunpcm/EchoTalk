import { createContext } from "react";
import { useConversationStore } from "@/store/conversation";

interface SessionCompleted {
  sessionId: string;
  refreshActiveList: boolean;
}

// App 实例内同步通知当前已挂载的查询，不缓存结果或向后来挂载的页面重放。
export function createDashboardProgress() {
  const listeners = new Set<(event: SessionCompleted) => void>();
  const activeRefreshListeners = new Set<() => void>();
  const ends = useConversationStore.getState().sessionEnds;

  return {
    isEnding: ends.isEnding,
    subscribePending: ends.subscribe,
    endOnce: ends.endOnce,
    subscribeActiveRefresh(listener: () => void) {
      activeRefreshListeners.add(listener);
      return () => activeRefreshListeners.delete(listener);
    },
    refreshActiveSessions() {
      for (const listener of activeRefreshListeners) listener();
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
