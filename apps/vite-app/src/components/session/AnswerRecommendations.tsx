import React, { useState, useRef, useLayoutEffect, useEffect } from "react";
import { voiceZh } from "@/i18n/voice-zh";
import { zhCN } from "@/i18n/zh-CN";
import { useAnswerHints } from "./useAnswerHints";
import "./SessionPracticeJournal.css";

const t = zhCN.answerRecommendations;

export function AnswerRecommendations({ visible }: { visible: boolean }) {
  const hints = useAnswerHints(visible);
  return <AnswerRecommendationsView {...hints} />;
}

export interface AnswerRecommendationsViewProps {
  scopeKey: string | null;
  status: "waiting" | "loading" | "ready" | "none" | "unavailable";
  hints: string[];
  transportFailure?: boolean;
  retry?: () => void;
}

export function AnswerRecommendationsView({
  scopeKey: currentScopeKey,
  status,
  hints: recommendations,
  transportFailure,
  retry,
}: AnswerRecommendationsViewProps) {
  const isWaiting = status !== "ready";
  // 操作序列与已提交作用域追踪
  const opSeqRef = useRef<number>(0);
  const activeOpIdRef = useRef<number>(0);
  const committedScopeKeyRef = useRef<string | null>(null);
  const activeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef<boolean>(true);

  const [copiedState, setCopiedState] = useState<{
    scopeKey: string;
    opId: number;
    index: number;
  } | null>(null);

  // 资源/操作有效性严格按提交归属管理：
  // 仅在 commit 阶段（useLayoutEffect）同步 committedScopeKey 并失效旧操作，
  // 严禁在 render 阶段执行资源取消或清除定时器，以防未提交的 render（如 startTransition / Suspense）破坏已提交界面状态
  useLayoutEffect(() => {
    isMountedRef.current = true;
    if (committedScopeKeyRef.current !== currentScopeKey) {
      committedScopeKeyRef.current = currentScopeKey;
      activeOpIdRef.current = ++opSeqRef.current;
      if (activeTimerRef.current) {
        clearTimeout(activeTimerRef.current);
        activeTimerRef.current = null;
      }
      setCopiedState(null);
    }
  }, [currentScopeKey]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (activeTimerRef.current) {
        clearTimeout(activeTimerRef.current);
        activeTimerRef.current = null;
      }
    };
  }, []);

  const handleCopy = async (rec: string, index: number) => {
    if (!currentScopeKey || isWaiting) return;

    const opScopeKey = currentScopeKey;
    const opId = ++opSeqRef.current;
    activeOpIdRef.current = opId;

    if (activeTimerRef.current) {
      clearTimeout(activeTimerRef.current);
      activeTimerRef.current = null;
    }

    try {
      await navigator.clipboard.writeText(rec);

      // 异步回调检查：组件仍挂载、作用域仍属于发起时的 committed scope，且本操作仍为最新
      if (
        !isMountedRef.current ||
        committedScopeKeyRef.current !== opScopeKey ||
        activeOpIdRef.current !== opId
      ) {
        return;
      }

      setCopiedState({ scopeKey: opScopeKey, opId, index });

      const timer = setTimeout(() => {
        if (
          isMountedRef.current &&
          committedScopeKeyRef.current === opScopeKey &&
          activeOpIdRef.current === opId
        ) {
          setCopiedState(null);
        }
      }, 1500);
      activeTimerRef.current = timer;
    } catch {
      // 剪贴板异常时不中断应用，失败不显示成功，不自动重试
      if (
        isMountedRef.current &&
        committedScopeKeyRef.current === opScopeKey &&
        activeOpIdRef.current === opId
      ) {
        setCopiedState(null);
      }
    }
  };

  return (
    <section aria-label={t.title} className="practice-recommendations">
      <h3 className="practice-recommendations__heading">{t.title}</h3>

      {isWaiting ? (
        <div className="practice-recommendations__waiting">
          <p role="status">
            {status === "loading"
              ? t.loading
              : status === "none"
                ? t.none
                : status === "unavailable"
                  ? transportFailure
                    ? voiceZh.transportError
                    : t.unavailable
                  : t.waiting}
          </p>
          {status === "unavailable" && retry ? (
            <button type="button" onClick={retry} className="practice-recommendations__item">
              {t.retry}
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <p className="practice-recommendations__hint">{t.hint}</p>
          <div className="practice-recommendations__list">
            {recommendations.map((rec, i) => {
              const isCopied =
                copiedState !== null &&
                currentScopeKey !== null &&
                copiedState.scopeKey === currentScopeKey &&
                copiedState.opId === activeOpIdRef.current &&
                copiedState.index === i;

              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => void handleCopy(rec, i)}
                  aria-label={t.copyAriaLabel
                    .replace("{index}", String(i + 1))
                    .replace("{text}", rec)}
                  className="practice-recommendations__item"
                >
                  <div className="flex w-full items-start gap-2">
                    <span className="practice-recommendations__number mt-0.5">{i + 1}</span>
                    <span className="practice-recommendations__text text-sm leading-snug [overflow-wrap:anywhere] break-words whitespace-normal">
                      {rec}
                    </span>
                  </div>
                  <div className="mt-1 flex w-full items-center justify-end">
                    {isCopied ? (
                      <span className="bg-success/15 text-success rounded-md px-2 py-0.5 text-xs font-medium">
                        {t.copied}
                      </span>
                    ) : (
                      <span className="text-text-faint hover:text-success text-xs transition-colors">
                        {t.clickToCopy}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
