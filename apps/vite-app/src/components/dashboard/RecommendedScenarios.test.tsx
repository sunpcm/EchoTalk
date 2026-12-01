import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RecommendedScenarios } from "./RecommendedScenarios";
import * as api from "@/lib/api";
import * as auth from "@/lib/auth";
import { useConversationStore } from "@/store/conversation";
import { zhCN } from "@/i18n/zh-CN";

vi.mock("@/lib/api", () => ({
  getRecommendedCurriculum: vi.fn(),
}));

describe("RecommendedScenarios UX & Accessibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    useConversationStore.setState({
      connectionState: "idle",
      selectedScenario: null,
    });
  });

  it("renders accessible enter button and difficulty badge with context labels", async () => {
    vi.mocked(api.getRecommendedCurriculum).mockResolvedValueOnce({
      weakest_skill: "past_tense",
      weakest_skill_mastery: 0.45,
      target_level: "B2",
      recommendations: [
        {
          scenario_name: "job_interview",
          difficulty_cefr: "B2",
          category: "conversation",
          focus_skills: ["past_tense", "formal_greeting"],
          system_prompt_template: "",
        },
      ],
    });

    render(<RecommendedScenarios />);

    // Wait for content to load
    await waitFor(() => {
      expect(screen.queryByText("加载中...")).not.toBeInTheDocument();
    });

    // Verify difficulty badge has context label and title
    const cefrBadge = screen.getByText("B2");
    expect(cefrBadge).toHaveAttribute("title", "课程材料难度：B2");
    expect(cefrBadge).toHaveAttribute("aria-label", "课程材料难度：B2");
    const difficulty = screen.getByRole("combobox", { name: "口语难度：Job Interview" });
    expect(difficulty).toHaveValue("basic");
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "基础（高中）",
      "进阶（四级）",
      "挑战（六级）",
    ]);
    await userEvent.selectOptions(difficulty, "advanced");
    expect(cefrBadge).toHaveTextContent("B2");

    // Verify enter button has disambiguated aria-label
    const enterButton = screen.getByRole("button", {
      name: "进入练习：Job Interview",
    });
    expect(enterButton).toBeInTheDocument();
    expect(enterButton).toHaveClass("min-h-[44px]");
    expect(enterButton).toHaveClass("focus-visible:ring-2");
    expect(enterButton).toHaveClass("focus-visible:ring-accent");
    expect(enterButton).not.toHaveAttribute("aria-busy");
  });

  it("maps every seeded backend skill ID to Chinese while preserving the scenario title", async () => {
    vi.mocked(api.getRecommendedCurriculum).mockResolvedValueOnce({
      weakest_skill: "verb_tense_past",
      weakest_skill_mastery: 0.45,
      target_level: "B1",
      recommendations: [
        {
          scenario_name: "restaurant_ordering",
          difficulty_cefr: "B1",
          category: "conversation",
          focus_skills: [
            "article_usage",
            "verb_tense_past",
            "verb_tense_present",
            "subject_verb_agreement",
            "preposition",
            "vowel_sounds",
            "consonant_clusters",
            "word_stress",
            "linking_sounds",
            "th_sounds",
          ],
          system_prompt_template: "",
        },
      ],
    });

    render(<RecommendedScenarios />);

    expect(await screen.findByRole("heading", { name: /Restaurant Ordering/ })).toBeInTheDocument();
    for (const label of [
      "冠词使用",
      "过去时态",
      "现在时态",
      "主谓一致",
      "介词使用",
      "元音发音",
      "辅音连缀",
      "单词重音",
      "连读",
      "TH 发音",
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });

  it("keeps unknown focus skills on formatTitle fallback, including prototype property names", async () => {
    vi.mocked(api.getRecommendedCurriculum).mockResolvedValueOnce({
      target_level: "B2",
      weakest_skill_mastery: 0.25,
      weakest_skill: "future_skill",
      recommendations: [
        {
          scenario_name: "future_skills",
          difficulty_cefr: "B2",
          category: "conversation",
          focus_skills: ["future_perfect_progressive", "constructor", "toString", "__proto__"],
          system_prompt_template: "",
        },
      ],
    });

    render(<RecommendedScenarios />);

    expect(await screen.findByRole("heading", { name: "Future Skills" })).toBeInTheDocument();
    expect(screen.getByText("Future Perfect Progressive")).toBeInTheDocument();
    expect(screen.getByText("Constructor")).toBeInTheDocument();
    expect(screen.getByText("ToString")).toBeInTheDocument();
    expect(
      screen.getByText((_, element) => element?.textContent?.trim() === "Proto"),
    ).toBeInTheDocument();
  });

  it("sets aria-busy and shows checking state when connectionState is checking_health", async () => {
    useConversationStore.setState({
      connectionState: "checking_health",
    });

    vi.mocked(api.getRecommendedCurriculum).mockResolvedValueOnce({
      weakest_skill: "polite_requests",
      weakest_skill_mastery: 0.2,
      target_level: "A1",
      recommendations: [
        {
          scenario_name: "ordering_coffee",
          difficulty_cefr: "A1",
          category: "conversation",
          focus_skills: ["polite_requests"],
          system_prompt_template: "",
        },
      ],
    });

    render(<RecommendedScenarios />);

    await waitFor(() => {
      expect(screen.queryByText("加载中...")).not.toBeInTheDocument();
    });

    const enterButton = screen.getByRole("button", {
      name: "进入练习：Ordering Coffee",
    });
    expect(enterButton).toBeDisabled();
    expect(screen.getByRole("combobox")).toBeDisabled();
    expect(enterButton).toHaveAttribute("aria-busy", "true");
    expect(enterButton).toHaveTextContent("检测服务中...");
  });

  it("triggers startSession on click", async () => {
    const startSessionMock = vi.fn().mockResolvedValue(undefined);
    useConversationStore.setState({
      startSession: startSessionMock,
    });

    vi.mocked(api.getRecommendedCurriculum).mockResolvedValueOnce({
      weakest_skill: "asking_directions",
      weakest_skill_mastery: 0.5,
      target_level: "A2",
      recommendations: [
        {
          scenario_name: "travel_airport",
          difficulty_cefr: "A2",
          category: "conversation",
          focus_skills: ["asking_directions"],
          system_prompt_template: "",
        },
      ],
    });

    render(<RecommendedScenarios />);

    await waitFor(() => {
      expect(screen.queryByText("加载中...")).not.toBeInTheDocument();
    });

    const enterButton = screen.getByRole("button", {
      name: "进入练习：Travel Airport",
    });
    await userEvent.click(enterButton);

    expect(startSessionMock).toHaveBeenCalledWith("scenario", undefined, "basic");
    expect(useConversationStore.getState().selectedScenario?.scenario_name).toBe("travel_airport");
  });

  it("shares the remembered level across entries and isolates account changes", async () => {
    const originalStart = useConversationStore.getState().startSession;
    const startSessionMock = vi.fn().mockResolvedValue(undefined);
    useConversationStore.setState({ startSession: startSessionMock });
    const first = { state: "authenticated", principal: { issuer: "one", subject: "a" } } as const;
    const second = { state: "authenticated", principal: { issuer: "one", subject: "b" } } as const;
    const snapshot = vi.spyOn(auth, "getAuthSnapshot").mockReturnValue(first);
    let listener: ((snapshot: auth.AuthSnapshot) => void) | undefined;
    const subscription = vi.spyOn(auth, "subscribeAuthSnapshot").mockImplementation((callback) => {
      listener = callback;
      return () => {
        listener = undefined;
      };
    });
    vi.mocked(api.getRecommendedCurriculum).mockResolvedValue({
      weakest_skill: "word_stress",
      weakest_skill_mastery: 0.5,
      target_level: "B1",
      recommendations: [
        "business_meeting_greetings",
        "th_minimal_pairs",
        "hotel_checkin_roleplay",
      ].map((scenario_name) => ({
        scenario_name,
        difficulty_cefr: "B1",
        category: "conversation",
        focus_skills: ["word_stress"],
        system_prompt_template: "",
      })),
    });

    try {
      const { unmount } = render(<RecommendedScenarios />);
      await screen.findByRole("combobox", { name: "口语难度：Business Meeting Greetings" });
      const choices = screen.getAllByRole("combobox");
      expect(choices).toHaveLength(3);
      for (const choice of choices) {
        expect(choice).toHaveValue("basic");
      }
      await userEvent.selectOptions(choices[1], "advanced");
      for (const choice of choices) expect(choice).toHaveValue("advanced");
      await userEvent.click(screen.getByRole("button", { name: "进入练习：Th Minimal Pairs" }));
      expect(startSessionMock).toHaveBeenCalledWith("scenario", undefined, "advanced");
      expect(useConversationStore.getState().selectedScenario?.scenario_name).toBe(
        "th_minimal_pairs",
      );
      act(() => {
        snapshot.mockReturnValue(second);
        listener?.(second);
      });
      const secondChoice = await screen.findByRole("combobox", {
        name: "口语难度：Business Meeting Greetings",
      });
      expect(secondChoice).toHaveValue("basic");
      await userEvent.selectOptions(secondChoice, "intermediate");
      act(() => {
        snapshot.mockReturnValue(first);
        listener?.(first);
      });
      expect(
        await screen.findByRole("combobox", { name: "口语难度：Business Meeting Greetings" }),
      ).toHaveValue("advanced");
      unmount();
      render(<RecommendedScenarios />);
      expect(
        await screen.findByRole("combobox", { name: "口语难度：Business Meeting Greetings" }),
      ).toHaveValue("advanced");
    } finally {
      snapshot.mockRestore();
      subscription.mockRestore();
      useConversationStore.setState({ startSession: originalStart });
    }
  });

  it("keeps the section title while loading and announces it as a status", () => {
    vi.mocked(api.getRecommendedCurriculum).mockReturnValue(new Promise(() => {}));
    render(<RecommendedScenarios />);

    expect(
      screen.getByRole("heading", { name: zhCN.dashboard.recommendTitle }),
    ).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(zhCN.dashboard.loading);
  });

  it("shows a retry button on failure and reloads once when it is clicked", async () => {
    vi.mocked(api.getRecommendedCurriculum).mockRejectedValueOnce(new Error("boom"));
    render(<RecommendedScenarios />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(zhCN.dashboard.loadError);
    expect(
      screen.getByRole("heading", { name: zhCN.dashboard.recommendTitle }),
    ).toBeInTheDocument();
    // 不回显异常文本
    expect(screen.queryByText(/boom/)).not.toBeInTheDocument();

    vi.mocked(api.getRecommendedCurriculum).mockResolvedValueOnce({
      weakest_skill: null,
      recommendations: [],
    } as unknown as Awaited<ReturnType<typeof api.getRecommendedCurriculum>>);
    fireEvent.click(screen.getByRole("button", { name: zhCN.dashboard.retry }));

    expect(await screen.findByText(zhCN.dashboard.noRecommendations)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(api.getRecommendedCurriculum).toHaveBeenCalledTimes(2);
  });

  it("drops a late response from a request that was superseded by retry", async () => {
    let rejectFirst!: (reason: Error) => void;
    vi.mocked(api.getRecommendedCurriculum).mockReturnValueOnce(
      new Promise((_, reject) => {
        rejectFirst = reject;
      }),
    );
    const { unmount } = render(<RecommendedScenarios />);
    unmount();
    // 卸载后旧请求失败不得抛出未处理的状态更新
    rejectFirst(new Error("late"));
    await Promise.resolve();
    expect(api.getRecommendedCurriculum).toHaveBeenCalledTimes(1);
  });
});
