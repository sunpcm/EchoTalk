import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { RefreshPracticeSkills } from "@/store/assessment";
import { useReadOnlyQuery } from "@/data/use-readonly-query";
import type { Fetcher } from "@/data/readonly-query";
import {
  getAnalysisStatus,
  getAssessment,
  getGrammarErrors,
  getKnowledgeStates,
  getSessionGoals,
  type AnalysisStatusResponse,
  type AssessmentResponse,
  type GrammarErrorResponse,
  type KnowledgeStateResponse,
  type SessionGoalsResponse,
} from "@/lib/api";

// 一次打开只绑定一次选择。通用查询收到认证通知时也不能用新账号续读旧 ID。
export interface HistoryOwner {
  sessionId: string;
  isCurrent: () => boolean;
}

type Feedback =
  | { status: "pending" | "running" }
  | { status: "failed"; errorCode: AnalysisStatusResponse["error_code"] }
  | {
      status: "succeeded";
      assessment: AssessmentResponse | null;
      grammarErrors: GrammarErrorResponse[];
    };

function notFound(error: unknown) {
  return typeof error === "object" && error !== null && "status" in error && error.status === 404;
}

export const readFeedback: Fetcher<HistoryOwner, Feedback> = async (owner, { signal }) => {
  const { sessionId } = owner;
  const job = await getAnalysisStatus(sessionId, { signal });
  if (signal?.aborted || !owner.isCurrent() || job.session_id !== sessionId) {
    throw new Error("Invalid journal origin");
  }
  if (job.status === "pending" || job.status === "running") {
    return { items: [{ status: job.status }], nextCursor: null };
  }
  if (job.status === "failed") {
    return { items: [{ status: job.status, errorCode: job.error_code }], nextCursor: null };
  }
  if (job.status !== "succeeded") throw new Error("Invalid analysis status");

  // 控制器在组合请求失败后会释放父信号。先取消同组的另一条 GET，再向外传递错误。
  const group = new AbortController();
  const cancel = () => group.abort();
  signal?.addEventListener("abort", cancel, { once: true });
  const options = { signal: group.signal };
  try {
    const [assessment, grammarErrors] = await Promise.all([
      getAssessment(sessionId, options).then(
        (value) => {
          if (
            value.session_id !== sessionId ||
            !Number.isFinite(value.overall_score) ||
            !Array.isArray(value.phoneme_alignment)
          )
            throw new Error("Invalid journal assessment");
          return value;
        },
        (error: unknown) => {
          if (notFound(error)) return null;
          throw error;
        },
      ),
      getGrammarErrors(sessionId, options).then((items) => {
        if (
          !Array.isArray(items) ||
          items.some(
            (item) =>
              item.session_id !== sessionId ||
              typeof item.original !== "string" ||
              typeof item.corrected !== "string",
          )
        )
          throw new Error("Invalid journal corrections");
        return items;
      }),
    ]);
    return { items: [{ status: job.status, assessment, grammarErrors }], nextCursor: null };
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
};

type Goals = { data: SessionGoalsResponse | null; status?: string };
export const readGoals: Fetcher<HistoryOwner, Goals> = async ({ sessionId }, { signal }) => {
  try {
    const data = await getSessionGoals(sessionId, { signal });
    if (data.session_id !== sessionId) throw new Error("Invalid goals origin");
    return { items: [{ data, status: data.execution?.status }], nextCursor: null };
  } catch (error) {
    if (!notFound(error)) throw error;
    return { items: [{ data: null }], nextCursor: null };
  }
};

type SkillSnapshot = { states: KnowledgeStateResponse[]; status: "succeeded" };

export function useHistorySkills(owner: HistoryOwner, refresh?: RefreshPracticeSkills) {
  const read = useMemo<Fetcher<HistoryOwner, SkillSnapshot>>(
    () =>
      async ({ isCurrent }, { signal }) => {
        const states = refresh
          ? await refresh(isCurrent, signal)
          : await getKnowledgeStates({ signal });
        return { items: [{ status: "succeeded", states }], nextCursor: null };
      },
    [refresh],
  );
  return useHistoryRead(owner, read);
}

// 分开读取，目标计算与分析互不阻塞。卸载、挂起会 abort，恢复时重新核对所有权。
export function useHistoryRead<T extends { status?: string }>(
  owner: HistoryOwner,
  fetcher: Fetcher<HistoryOwner, T>,
) {
  const profile = useMemo(
    () => ({
      resolveContext: () =>
        owner.isCurrent()
          ? { eligible: true as const, context: owner }
          : { eligible: false as const },
      abortTransport: true,
      clearPrimaryErrorOnSuspend: true,
    }),
    [owner],
  );
  const { state, retry } = useReadOnlyQuery({ profile, fetcher });
  const item = state.phase === "error" ? undefined : state.items[0];
  const delay = useRef(1000);
  const refresh = useRef(retry);
  useLayoutEffect(() => {
    refresh.current = retry;
  }, [retry]);
  useEffect(() => {
    if (state.phase === "loading") return;
    if (
      state.paused ||
      state.phase !== "ready" ||
      (item?.status !== "pending" && item?.status !== "running")
    ) {
      delay.current = 1000;
      return;
    }
    const timer = setTimeout(() => {
      delay.current = Math.min(5000, delay.current * 2);
      refresh.current();
    }, delay.current);
    return () => clearTimeout(timer);
  }, [state, item]);
  return { item, state, retry };
}
