/**
 * 显式结束活动记录：确认意图绑定认证代际，单次提交，失败保留目标供显式重试。
 */

import { useContext, useEffect, useRef, useState, type RefObject } from "react";
import { DashboardProgress } from "@/data/dashboard-progress";
import { useConversationStore } from "@/store/conversation";
import { isStartingConversationSession } from "@/store/conversationState";
import { endSession } from "@/lib/api";
import type { ActiveSessionList } from "./useActiveSessionList";
import {
  captureAuthIdentity,
  isAuthIdentityCurrent,
  isLifecycleBlocked,
  isRequestCurrent,
  type ActiveSessionsRuntime,
  type ConfirmIntent,
} from "./shared";

export interface SessionEndFlow {
  confirmingSessionId: string | null;
  isEnding: boolean;
  endError: boolean;
  /** 打开结束确认；被在途操作或未认证拒绝时返回 false。 */
  beginConfirm: (sessionId: string) => boolean;
  cancelConfirm: () => void;
  confirmEnd: (sessionId: string) => void;
  /** 打开恢复确认时收起结束面板（保留既有意图与错误状态）。 */
  hidePanel: () => void;
  resetForAuthChange: () => void;
  invalidateOnUnmount: () => void;
}

export function useSessionEndFlow(
  runtimeRef: RefObject<ActiveSessionsRuntime>,
  list: ActiveSessionList,
  isStarting: boolean,
): SessionEndFlow {
  const progress = useContext(DashboardProgress);
  const [confirmingSessionId, setConfirmingSessionId] = useState<string | null>(null);
  const [isEnding, setIsEnding] = useState<boolean>(false);
  const [endError, setEndError] = useState<boolean>(false);

  const requestIdRef = useRef<number>(0);
  const intentRef = useRef<ConfirmIntent | null>(null);
  const reservation = useRef<(() => void) | null>(null);
  const release = () => {
    const stop = reservation.current;
    reservation.current = null;
    stop?.();
  };
  const ends = useConversationStore((s) => s.sessionEnds);
  const startingNow = () =>
    isStarting || isStartingConversationSession(useConversationStore.getState());

  // 刷新首屏可能撤下确认中的行，不能让不可见的面板永久占位。
  useEffect(() => {
    if (confirmingSessionId && !isEnding && !list.hasSession(confirmingSessionId)) {
      release();
      intentRef.current = null;
      setConfirmingSessionId(null);
    }
  }, [confirmingSessionId, isEnding, list]);

  const beginConfirm = (sessionId: string): boolean => {
    const runtime = runtimeRef.current;
    // 结束在途、恢复/新建启动在途时禁重复或替换在途目标
    if (!runtime.isMounted || runtime.endInFlight || runtime.resumeInFlight || startingNow()) {
      return false;
    }
    const identity = captureAuthIdentity();
    if (!identity) {
      return false;
    }
    // 绑定选择时的认证 principal 与 revision，防止旧意图被后续新认证代际误用
    const previous = reservation.current;
    intentRef.current = { sessionId, ...identity };
    reservation.current = ends.reserve(intentRef.current);
    previous?.();
    setConfirmingSessionId(sessionId);
    setEndError(false);
    return true;
  };

  const cancelConfirm = () => {
    if (runtimeRef.current.endInFlight) {
      return;
    }
    release();
    intentRef.current = null;
    setConfirmingSessionId(null);
    setEndError(false);
  };

  const confirmEnd = (targetSessionId: string) => {
    const runtime = runtimeRef.current;
    // 1. 在途禁重复提交
    if (!runtime.isMounted || runtime.endInFlight || runtime.resumeInFlight || startingNow()) {
      return;
    }

    // 2. 校验确认意图是否存在且目标匹配
    const intent = intentRef.current;
    if (!intent || intent.sessionId !== targetSessionId) {
      return;
    }

    // 3. 当前认证必须与确认意图发起时的代际严格一致
    if (!captureAuthIdentity() || !isAuthIdentityCurrent(intent)) {
      return;
    }

    // 4. 校验目标仍属于当前列表
    if (!list.hasSession(targetSessionId)) {
      return;
    }

    // 5. 前台/在线门禁
    if (isLifecycleBlocked(runtime)) {
      return;
    }

    // 6. 结束前作废当前列表请求与更多页请求
    list.cancelInFlightRequests();

    // 7. 标记结束请求在途并推进
    runtime.endInFlight = true;
    const reqId = ++requestIdRef.current;
    const isCurrent = () => isRequestCurrent(runtime, reqId, requestIdRef.current, intent);

    setIsEnding(true);
    setEndError(false);

    const send = () => {
      if (!isCurrent() || isLifecycleBlocked(runtime) || startingNow()) {
        return Promise.reject(new Error("Stale confirmation"));
      }
      return endSession(targetSessionId);
    };
    // POST 先占位，再释放面板的预约。同目标的同步重入只能复用这个请求。
    const { request, owner } = ends.endOnce(intent, send);
    if (intentRef.current === intent) release();
    request
      .then((session) => {
        if (session?.id !== targetSessionId || session.status !== "completed") {
          if (isCurrent()) setEndError(true);
          return;
        }

        // POST 的结果属于发起账号的认证代际，确认面板与列表只属于原组件。
        if (!isAuthIdentityCurrent(intent)) return;
        const ownsPanel = isCurrent();
        if (ownsPanel) {
          list.removeEndedSession(targetSessionId);
          intentRef.current = null;
          setConfirmingSessionId(null);
          setEndError(false);
        }
        if (owner) {
          progress?.refresh({ sessionId: targetSessionId, refreshActiveList: !ownsPanel });
        }
      })
      .catch(() => {
        if (!isCurrent()) return;
        // 失败保留目标和安全本地化错误，不回显服务端异常/正文
        setEndError(true);
      })
      .finally(() => {
        if (reqId === requestIdRef.current) {
          runtime.endInFlight = false;
        }
        if (isCurrent()) {
          setIsEnding(false);
        }
      });
  };

  const hidePanel = () => {
    release();
    setConfirmingSessionId(null);
  };

  const invalidateOnUnmount = () => {
    requestIdRef.current++;
    runtimeRef.current.endInFlight = false;
    release();
    intentRef.current = null;
  };

  const resetForAuthChange = () => {
    invalidateOnUnmount();
    setConfirmingSessionId(null);
    setIsEnding(false);
    setEndError(false);
  };

  return {
    confirmingSessionId,
    isEnding,
    endError,
    beginConfirm,
    cancelConfirm,
    confirmEnd,
    hidePanel,
    resetForAuthChange,
    invalidateOnUnmount,
  };
}
