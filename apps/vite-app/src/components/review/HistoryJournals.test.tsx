import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "@/lib/api";
import * as auth from "@/lib/auth";
import { historyZh as t } from "@/i18n/history-zh";
import { zhCN } from "@/i18n/zh-CN";
import { useAppStore } from "@/store/appStore";
import { useAssessmentStore } from "@/store/assessment";
import { Dashboard } from "@/components/dashboard/Dashboard";
import { DailyProgress } from "@/components/dashboard/DailyProgress";
import { HistoryJournals } from "./HistoryJournals";

const a = "79400000-0000-4000-8000-000000000001";
const b = "79400000-0000-4000-8000-000000000002";
const date = "2026-12-12T04:00:00Z";
const row = { id: a, mode: "scenario", status: "completed", started_at: date, ended_at: date };
const job: api.AnalysisStatusResponse = {
  session_id: a,
  status: "succeeded",
  attempt_count: 1,
  retryable: false,
  error_code: null,
  started_at: date,
  finished_at: date,
  updated_at: date,
};
const correction: api.GrammarErrorResponse = {
  session_id: a,
  id: "first",
  original: "I go yesterday.",
  corrected: "I went yesterday.",
  error_type: "tense",
  skill_tag: "verb_tense_past",
  source: "sgec",
  is_synthetic: false,
  confidence: null,
  provider: null,
  model_version: null,
  created_at: date,
  practice: {
    scenario_name: "yesterdays_trip",
    category: "conversation",
    difficulty_cefr: "A2",
    focus_skills: ["verb_tense_past"],
    system_prompt_template: "test",
    goal_binding: {
      material_id: "mat_practice_verb_tense_past",
      material_version: 1,
      goals: [
        {
          goal_id: "mat_practice_verb_tense_past:use_target_form",
          goal_version: 1,
          description_zh: "说出过去的行程",
          description_en: "Past",
          criteria: ["went"],
          evidence_types: ["transcript"],
        },
      ],
    },
  },
};
const noGoals: api.SessionGoalsResponse = {
  session_id: a,
  configured: false,
  material_id: null,
  material_version: null,
  goals: [],
  execution: null,
  summary: null,
};
const listeners = new Set<(snapshot: auth.AuthSnapshot) => void>();
const startSession = vi.fn().mockResolvedValue(undefined);
let snapshot: auth.AuthSnapshot;
let revision: number;
const flush = () =>
  act(async () => {
    await Promise.resolve();
  });
const open = async (id = a) => {
  const trigger = within(screen.getByTestId("daily-session-item-" + id)).getByRole("button", {
    name: /查看手记/,
  });
  fireEvent.click(trigger);
  await flush();
  return trigger;
};
async function mount() {
  render(
    <HistoryJournals>
      <DailyProgress />
    </HistoryJournals>,
  );
  await flush();
}

function pendingThenAchieved() {
  const binding = correction.practice!.goal_binding!;
  const progress = {
    session_id: a,
    configured: true,
    ...binding,
    goals: binding.goals.map((goal) => ({ ...goal, result: null })),
    execution: { status: "pending" as const, revision: 1, evaluator_version: "rules" },
    summary: null,
  };
  const achieved: api.SessionGoalsResponse = {
    ...progress,
    goals: binding.goals.map((goal) => ({ ...goal, result: "achieved" as const })),
    execution: { ...progress.execution, status: "succeeded" },
    summary: {
      total: 1,
      achieved: 1,
      assessed: 1,
      unknown: 0,
      not_achieved: 0,
      not_assessed: 0,
    },
  };
  vi.mocked(api.getSessionGoals).mockResolvedValueOnce(progress).mockResolvedValue(achieved);
}

async function mountHome() {
  vi.spyOn(api, "getRecommendedCurriculum").mockResolvedValue({
    recommendations: [{ ...correction.practice!, goal_binding: null }],
    target_level: "A2",
    weakest_skill: "verb_tense_past",
    weakest_skill_mastery: 0,
  });
  vi.spyOn(api, "listActiveSessions").mockResolvedValue({ items: [], next_cursor: null });
  vi.spyOn(api, "getWeeklyProgress").mockRejectedValue(new Error("unavailable"));
  vi.spyOn(api, "getWeeklyGrammar").mockRejectedValue(new Error("unavailable"));
  render(<Dashboard onOpenSettings={vi.fn()} />);
  await flush();
  return within(screen.getByRole("region", { name: "自选专项" }));
}

describe("按已完成会话只读回看", () => {
  beforeEach(() => {
    revision = 1;
    snapshot = { state: "authenticated", principal: { issuer: "urn:test", subject: "student" } };
    vi.spyOn(auth, "getAuthSnapshot").mockImplementation(() => snapshot);
    vi.spyOn(auth, "getAuthRevision").mockImplementation(() => revision);
    vi.spyOn(auth, "subscribeAuthSnapshot").mockImplementation((listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    });
    vi.spyOn(api, "listSessions").mockResolvedValue({
      items: [
        row,
        { ...row, id: b, mode: "__proto__" },
        { ...row, id: "active", status: "active" },
      ],
      next_cursor: null,
    });
    vi.spyOn(api, "getDailyProgress").mockResolvedValue({ completed_sessions: 2, total_turns: 21 });
    vi.spyOn(api, "getAnalysisStatus").mockImplementation(async (id) => ({
      ...job,
      session_id: id,
    }));
    vi.spyOn(api, "getSessionGoals").mockImplementation(async (id) => ({
      ...noGoals,
      session_id: id,
    }));
    vi.spyOn(api, "getAssessment").mockRejectedValue({ status: 404 });
    vi.spyOn(api, "getGrammarErrors").mockImplementation(async (id) => [
      { ...correction, session_id: id },
    ]);
    vi.spyOn(api, "getKnowledgeStates").mockResolvedValue([
      {
        skill_id: "verb_tense_past",
        skill_name: "Past",
        skill_category: "grammar",
        correction_count: 2,
        practice_successes: 1,
      },
    ]);
    vi.spyOn(api, "retryAnalysis").mockRejectedValue(new Error("unexpected write"));
    useAppStore.setState({
      appView: "dashboard",
      _sessionState: { phase: "idle" },
      startSession,
      selectedScenario: null,
    });
  });
  afterEach(() => {
    cleanup();
    useAssessmentStore.getState().reset();
    listeners.clear();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.useRealTimers();
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("进入前无预读，非完成行无入口，关闭恢复焦点，明确复练才启动一次", async () => {
    await mount();
    expect(
      within(screen.getByTestId("daily-session-item-" + a)).getByText("场景练习"),
    ).toBeVisible();
    expect(
      within(screen.getByTestId("daily-session-item-active")).queryByRole("button"),
    ).toBeNull();
    expect(screen.getByText("其他模式")).toBeVisible();
    expect(screen.getAllByRole("button", { name: /查看手记/ })).toHaveLength(2);
    expect(api.getAnalysisStatus).not.toHaveBeenCalled();
    expect(api.getSessionGoals).not.toHaveBeenCalled();
    const before = useAssessmentStore.getState();
    const trigger = await open();
    expect(screen.getByRole("dialog", { name: "练习手记" })).toBeVisible();
    expect(screen.getByText(t.close)).toHaveFocus();
    expect(screen.getByText(correction.corrected)).toBeVisible();
    expect(screen.getByText("已在 1 次复练中用对")).toBeVisible();
    expect(screen.getByText(zhCN.sessionGoals.notConfigured)).toBeVisible();
    expect(startSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText(t.close));
    expect(trigger).toHaveFocus();
    expect(useAssessmentStore.getState()).toBe(before);
    await open();
    const practice = screen.getByText(zhCN.assessment.practiceButton);
    act(() => {
      practice.click();
      practice.click();
    });
    expect(startSession).toHaveBeenCalledTimes(1);
    expect(startSession).toHaveBeenCalledWith("scenario", undefined, "basic");
    expect(useAppStore.getState().selectedScenario).toEqual(correction.practice);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each(["切换账号", "同账号认证版本变化"])("%s 后不拿新身份读取旧手记", async (change) => {
    let finish!: (value: api.AnalysisStatusResponse) => void;
    vi.mocked(api.getAnalysisStatus).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await mount();
    await open();
    act(() => {
      if (change === "切换账号")
        snapshot = { state: "authenticated", principal: { issuer: "urn:test", subject: "other" } };
      else revision++;
      listeners.forEach((listener) => listener(snapshot));
    });
    await act(async () => finish(job));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.getSessionGoals).toHaveBeenCalledTimes(1);
    expect(api.getAnalysisStatus).toHaveBeenCalledTimes(1);
    expect(api.getAssessment).not.toHaveBeenCalled();
    expect(api.getGrammarErrors).not.toHaveBeenCalled();
    expect(startSession).not.toHaveBeenCalled();
  });

  it("关闭 A 后打开 B，A 的迟到响应不能续读或覆盖 B", async () => {
    let finish!: (value: api.AnalysisStatusResponse) => void;
    vi.mocked(api.getAnalysisStatus).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await mount();
    await open();
    fireEvent.click(screen.getByText(t.back));
    expect(vi.mocked(api.getAnalysisStatus).mock.calls[0][1]?.signal?.aborted).toBe(true);
    await open(b);
    await act(async () => finish(job));
    expect(api.getGrammarErrors).toHaveBeenCalledTimes(1);
    expect(api.getGrammarErrors).toHaveBeenCalledWith(b, expect.anything());
    expect(screen.getByText(correction.corrected)).toBeVisible();
    expect(screen.getByRole("dialog")).toHaveTextContent("其他模式");
  });

  it("新课启动立即关闭，取消回首页也不恢复旧手记", async () => {
    await mount();
    await open();
    const practice = screen.getByText(zhCN.assessment.practiceButton);
    act(() => {
      useAppStore.setState({ _sessionState: { phase: "checking_health" }, sessionGen: 42 });
      practice.click();
    });
    expect(startSession).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => useAppStore.setState({ _sessionState: { phase: "idle" } }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.getAnalysisStatus).toHaveBeenCalledTimes(1);
  });

  it("离线作废在途响应，恢复只读重取，排队轮询在关闭后停止", async () => {
    vi.useFakeTimers();
    let finish!: (value: api.AnalysisStatusResponse) => void;
    vi.mocked(api.getAnalysisStatus)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValueOnce({ ...job, status: "pending" })
      .mockResolvedValueOnce({ ...job, status: "running" });
    const online = vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(true);
    await mount();
    await open();
    online.mockReturnValue(false);
    fireEvent(window, new Event("offline"));
    await act(async () => finish(job));
    expect(screen.getByText(t.paused)).toBeVisible();
    expect(api.getAssessment).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    fireEvent(window, new Event("online"));
    await flush();
    expect(screen.getByText(zhCN.assessment.pendingHint)).toHaveTextContent(t.open);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(screen.getByText(zhCN.assessment.analyzing)).toBeVisible();
    fireEvent.click(screen.getByText(t.close));
    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(api.getAnalysisStatus).toHaveBeenCalledTimes(3);
  });

  it("后台切换丢弃迟到的目标与技能，前台重新读取", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    let finish!: (value: api.SessionGoalsResponse) => void;
    vi.mocked(api.getSessionGoals).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await mount();
    await open();
    expect(screen.getByText(correction.corrected)).toBeVisible();
    visibility.mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    await act(async () => finish(noGoals));
    expect(screen.getByText(t.paused)).toBeVisible();
    expect(screen.queryByText(correction.corrected)).toBeNull();
    expect(screen.queryByText(zhCN.sessionGoals.notConfigured)).toBeNull();
    expect(api.getSessionGoals).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    await flush();
    expect(api.getSessionGoals).toHaveBeenCalledTimes(2);
    expect(screen.getByText(zhCN.sessionGoals.notConfigured)).toBeVisible();
    expect(screen.getByText(correction.corrected)).toBeVisible();
  });

  it("专项目标晚于纠错达成，只刷新复练记录", async () => {
    vi.useFakeTimers();
    pendingThenAchieved();
    vi.mocked(api.getKnowledgeStates).mockResolvedValueOnce([]);
    await mount();
    await open();
    expect(screen.getByText(zhCN.sessionGoals.evaluating)).toBeVisible();
    expect(screen.queryByText("已在 1 次复练中用对")).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(screen.getByText("已在 1 次复练中用对")).toBeVisible();
    expect(api.getKnowledgeStates).toHaveBeenCalledTimes(2);
    expect(api.getAnalysisStatus).toHaveBeenCalledTimes(1);
  });

  it("切后台或认证版本刚变化时，旧复练按钮无效", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    await mount();
    await open();
    const practice = screen.getByText(zhCN.assessment.practiceButton);
    visibility.mockReturnValue("hidden");
    fireEvent.click(practice);
    visibility.mockReturnValue("visible");
    revision++;
    fireEvent.click(practice);
    expect(startSession).not.toHaveBeenCalled();
    expect(useAppStore.getState().selectedScenario).toBeNull();
  });

  it("目标与分析独立失败，各自重新读取，失败任务不出现重新分析", async () => {
    vi.mocked(api.getAnalysisStatus).mockResolvedValueOnce({
      ...job,
      status: "failed",
      retryable: true,
    });
    vi.mocked(api.getSessionGoals).mockRejectedValueOnce(new Error("private"));
    vi.mocked(api.getGrammarErrors).mockResolvedValueOnce([]);
    await mount();
    await open();
    expect(screen.queryByText(zhCN.assessment.retry)).toBeNull();
    expect(screen.getByText(t.failed)).toBeVisible();
    const goals = screen.getByTestId("goal-results");
    fireEvent.click(within(goals).getByText(zhCN.sessionGoals.retry));
    await flush();
    expect(goals).toHaveTextContent(zhCN.sessionGoals.notConfigured);
    expect(api.getAnalysisStatus).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText(zhCN.sessionGoals.retry));
    await flush();
    expect(screen.getByText(zhCN.assessment.noFeedbackNote)).toBeVisible();
    expect(api.retryAnalysis).not.toHaveBeenCalled();
    expect(startSession).not.toHaveBeenCalled();
  });

  it("旧手记隐藏模拟纠错和关联复练，不会丢弃整份手记", async () => {
    vi.mocked(api.getGrammarErrors).mockResolvedValueOnce([
      { ...correction, source: "demo_rule", is_synthetic: true },
    ]);
    await mount();
    await open();
    expect(screen.getByText(t.noPersonalFeedback)).toBeVisible();
    expect(screen.getByText(zhCN.assessment.noFeedbackNote)).toBeVisible();
    expect(screen.queryByText(correction.original)).toBeNull();
    expect(screen.queryByText(correction.corrected)).toBeNull();
    expect(screen.queryByText(zhCN.assessment.practiceButton)).toBeNull();
    expect(screen.getByTestId("goal-results")).toHaveTextContent(zhCN.sessionGoals.notConfigured);
  });

  it("拒绝串号任务与纠错，原始错误不外露，可显式重读", async () => {
    vi.mocked(api.getAnalysisStatus).mockResolvedValueOnce({ ...job, session_id: b });
    vi.mocked(api.getGrammarErrors).mockResolvedValueOnce([
      { ...correction, session_id: b, original: "private" },
    ]);
    await mount();
    await open();
    expect(api.getAssessment).not.toHaveBeenCalled();
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(screen.getByText(zhCN.assessment.loadError)).toBeVisible();
      expect(screen.queryByText("private")).toBeNull();
      expect(screen.queryByText(zhCN.assessment.practiceButton)).toBeNull();
      fireEvent.click(screen.getByText(zhCN.sessionGoals.retry));
      await flush();
    }
    expect(screen.getByText(correction.corrected)).toBeVisible();
  });
  it("首次达成后关窗首页出现下一练，初始旧读取迟到也不能清除，且没有重复请求", async () => {
    vi.useFakeTimers();
    pendingThenAchieved();
    let late!: (value: api.KnowledgeStateResponse[]) => void;
    vi.mocked(api.getKnowledgeStates)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          late = resolve;
        }),
      )
      .mockResolvedValueOnce([]);
    const picker = await mountHome();
    await open();
    expect(screen.getByText(zhCN.sessionGoals.evaluating)).toBeVisible();
    expect(picker.queryByRole("button", { name: /下一练/ })).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(within(screen.getByRole("dialog")).getByText("已在 1 次复练中用对")).toBeVisible();
    fireEvent.click(screen.getByText(t.close));
    await act(async () => late([]));
    await act(async () => vi.advanceTimersByTimeAsync(6000));
    expect(picker.getByRole("button", { name: /下一练.*过去时态/ })).toBeEnabled();
    expect(picker.getByText("过去时态已练对 1 次")).toBeVisible();
    expect(api.getKnowledgeStates).toHaveBeenCalledTimes(3);
    expect(useAssessmentStore.getState()).toMatchObject({
      loadState: "idle",
      job: null,
      assessment: null,
      grammarErrors: [],
    });
    expect(startSession).not.toHaveBeenCalled();
  });

  it.each(["切换账号", "同账号认证版本变化", "启动另一课", "关闭"])(
    "%s 后不发布旧技能，旧请求取消",
    async (change) => {
      vi.useFakeTimers();
      pendingThenAchieved();
      let finish!: (states: api.KnowledgeStateResponse[]) => void;
      const reads = vi
        .mocked(api.getKnowledgeStates)
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockReturnValueOnce(
          new Promise((resolve) => {
            finish = resolve;
          }),
        )
        .mockResolvedValue([]);
      const picker = await mountHome();
      await open();
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      const signal = reads.mock.calls[2][0]?.signal;
      expect(signal?.aborted).toBe(false);
      if (change === "关闭") fireEvent.click(screen.getByText(t.close));
      else if (change === "启动另一课")
        act(() =>
          useAppStore.setState({ _sessionState: { phase: "checking_health" }, sessionGen: 51 }),
        );
      else
        act(() => {
          if (change === "切换账号")
            snapshot = {
              state: "authenticated",
              principal: { issuer: "urn:test", subject: "other" },
            };
          else revision++;
          listeners.forEach((listener) => listener(snapshot));
        });
      expect(signal?.aborted).toBe(true);
      await act(async () =>
        finish([
          {
            skill_id: "verb_tense_past",
            skill_category: "grammar",
            skill_name: "Past",
            practice_successes: 77,
            correction_count: 1,
          },
        ]),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(picker.queryByRole("button", { name: /下一练/ })).toBeNull();
      expect(useAssessmentStore.getState().knowledgeStates).toEqual([]);
      expect(api.getSessionGoals).toHaveBeenCalledTimes(2);
      expect(reads).toHaveBeenCalledTimes(
        change === "切换账号" || change === "同账号认证版本变化" ? 4 : 3,
      );
    },
  );

  it("已成功的专项在后台取消技能读取，恢复后更新次数，弹窗复用且无重复写入", async () => {
    vi.useFakeTimers();
    pendingThenAchieved();
    const old: api.KnowledgeStateResponse = {
      skill_id: "verb_tense_past",
      skill_category: "grammar",
      skill_name: "Past",
      practice_successes: 1,
      correction_count: 1,
    };
    let finish!: (states: api.KnowledgeStateResponse[]) => void;
    const reads = vi
      .mocked(api.getKnowledgeStates)
      .mockResolvedValueOnce([old])
      .mockResolvedValueOnce([old])
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValue([{ ...old, practice_successes: 2 }]);
    const picker = await mountHome();
    await open();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    fireEvent(window, new Event("pagehide"));
    expect(reads.mock.calls[2][0]?.signal?.aborted).toBe(true);
    await act(async () => finish([{ ...old, practice_successes: 88 }]));
    expect(picker.getByText("过去时态已练对 1 次")).toBeVisible();
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(reads).toHaveBeenCalledTimes(3);
    fireEvent(window, new Event("pageshow"));
    await flush();
    expect(within(screen.getByRole("dialog")).getByText("已在 2 次复练中用对")).toBeVisible();
    fireEvent.click(screen.getByText(t.close));
    expect(picker.getByText("过去时态已练对 2 次")).toBeVisible();
    expect(reads).toHaveBeenCalledTimes(4);
  });

  it("分析仍在排队时已确认专项成功，技能失败可重试，分析完成不会重复刷新", async () => {
    vi.useFakeTimers();
    pendingThenAchieved();
    vi.mocked(api.getAnalysisStatus)
      .mockResolvedValueOnce({ ...job, status: "pending" })
      .mockResolvedValueOnce({ ...job, status: "running" });
    const reads = vi
      .mocked(api.getKnowledgeStates)
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error("private"));
    const picker = await mountHome();
    await open();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(screen.getByText(t.knowledgeError)).toBeVisible();
    const retry = within(screen.getByRole("dialog")).getByText(zhCN.sessionGoals.retry);
    act(() => {
      retry.click();
      retry.click();
    });
    await flush();
    expect(within(screen.getByRole("dialog")).getByText("已在 1 次复练中用对")).toBeVisible();
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(screen.getByText(correction.corrected)).toBeVisible();
    expect(reads).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByText(t.close));
    expect(picker.getByRole("button", { name: /下一练.*过去时态/ })).toBeEnabled();
  });

  it.each(["发音", "语法"])("%s 先失败立即中止另一路，两次重试后关闭也取消整组", async (first) => {
    const signals: AbortSignal[] = [];
    const pending = (_: string, options?: api.ApiRequestOptions) => {
      signals.push(options!.signal!);
      return new Promise<never>(() => {});
    };
    const failing = vi
      .fn()
      .mockRejectedValueOnce({ status: 503 })
      .mockRejectedValueOnce({ status: 503 })
      .mockImplementation(() => new Promise<never>(() => {}));
    vi.mocked(api.getAssessment).mockImplementation(first === "发音" ? failing : pending);
    vi.mocked(api.getGrammarErrors).mockImplementation(first === "语法" ? failing : pending);
    await mount();
    await open();
    for (let i = 0; i < 2; i++) {
      expect(screen.getByText(zhCN.assessment.loadError)).toBeVisible();
      expect(signals[i].aborted).toBe(true);
      fireEvent.click(screen.getByText(zhCN.sessionGoals.retry));
      await flush();
    }
    expect(signals[2].aborted).toBe(false);
    fireEvent.click(screen.getByText(t.close));
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true, true]);
    expect(failing.mock.calls[2][1].signal.aborted).toBe(true);
  });

  it("发音 404 继续等待语法并允许展示", async () => {
    let deliver!: (items: api.GrammarErrorResponse[]) => void;
    vi.mocked(api.getGrammarErrors).mockReturnValueOnce(
      new Promise((resolve) => {
        deliver = resolve;
      }),
    );
    await mount();
    await open();
    expect(vi.mocked(api.getGrammarErrors).mock.calls[0][1]?.signal?.aborted).toBe(false);
    await act(async () => deliver([correction]));
    expect(screen.getByText(correction.corrected)).toBeVisible();
    expect(screen.getByText(zhCN.assessment.pronunciationUnavailable)).toBeVisible();
  });
});
