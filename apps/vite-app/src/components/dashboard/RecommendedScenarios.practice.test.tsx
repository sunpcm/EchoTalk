import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RecommendedScenarios } from "./RecommendedScenarios";
import { getRecommendedCurriculum, type CurriculumRecommendation } from "@/lib/api";
import * as client from "@/lib/api/client";
import * as auth from "@/lib/auth";
import { useConversationStore } from "@/store/conversation";
import { useAssessmentStore } from "@/store/assessment";

vi.mock("@/lib/api", () => ({ getRecommendedCurriculum: vi.fn() }));

function lesson(name: string, level: string, skill: string, version: number) {
  return {
    scenario_name: name,
    difficulty_cefr: level,
    category: "grammar",
    focus_skills: [skill],
    system_prompt_template: "server prompt",
    goal_binding: {
      material_id: "server_" + name,
      material_version: version,
      goals: [
        {
          goal_id: "server_" + name + ":target",
          goal_version: 1,
          description_zh: "目标 " + name,
          description_en: "Target " + name,
          criteria: ["criterion"],
          evidence_types: ["transcript"],
        },
      ],
    },
  };
}

const past = lesson("trip", "A2", "verb_tense_past", 3);
const advanced = lesson("ticket", "B2", "verb_tense_past", 7);
const article = lesson("snack", "A2", "article_usage", 2);
const catalog = { recommendations: [article, past, advanced] };
const original = { ...lesson("welcome", "B1", "word_stress", 1), goal_binding: null };
const startSession = vi.fn().mockResolvedValue(undefined);
const originalStart = useConversationStore.getState().startSession;
const first = { state: "authenticated", principal: { issuer: "test", subject: "a" } } as const;

function recommend(card: CurriculumRecommendation) {
  vi.mocked(getRecommendedCurriculum).mockResolvedValue({
    target_level: "A2",
    weakest_skill: "verb_tense_past",
    weakest_skill_mastery: 0.1,
    recommendations: [card],
  });
}

async function openPicker() {
  const toggle = await screen.findByRole("button", { name: "自选专项" });
  toggle.focus();
  await userEvent.keyboard("{Enter}");
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  return within(screen.getByRole("region", { name: "自选专项" }));
}

describe("首页自选专项", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    vi.spyOn(auth, "getAuthSnapshot").mockReturnValue(first);
    useConversationStore.setState({
      startSession,
      selectedScenario: null,
      connectionState: "idle",
    });
    recommend(original);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useConversationStore.setState({ startSession: originalStart, selectedScenario: null });
    useAssessmentStore.getState().reset();
  });

  it("loads only on demand, uses server references and keeps the speaking level across variants", async () => {
    const request = vi.spyOn(client, "request").mockResolvedValue(catalog);
    render(<RecommendedScenarios />);
    await userEvent.selectOptions(
      await screen.findByRole("combobox", { name: "口语难度：Welcome" }),
      "advanced",
    );
    expect(request).not.toHaveBeenCalled();
    const panel = await openPicker();
    expect(request).toHaveBeenCalledWith(
      "/curriculum/practice",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    const skill = await panel.findByRole("combobox", { name: "专项技能" });
    expect(panel.queryByRole("button", { name: /同技能换/ })).not.toBeInTheDocument();
    await userEvent.selectOptions(skill, "verb_tense_past");
    const level = panel.getByRole("combobox", { name: "材料难度" });
    expect(level).toHaveValue("server_trip");
    await userEvent.selectOptions(level, "server_ticket");
    expect(panel.getByText("目标 ticket")).toBeVisible();
    await userEvent.click(panel.getByRole("button", { name: /同技能换一题/ }));
    expect(level).toHaveValue("server_trip");
    await userEvent.click(panel.getByRole("button", { name: /同技能换一题/ }));
    expect(panel.getByRole("combobox", { name: "口语难度：Ticket" })).toHaveValue("advanced");
    expect(startSession).not.toHaveBeenCalled();
    await userEvent.click(panel.getByRole("button", { name: "进入练习：Ticket" }));
    expect(startSession).toHaveBeenCalledWith("scenario", undefined, "advanced");
    expect(useConversationStore.getState().selectedScenario).toEqual(advanced);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each(["loading", "empty", "failure", "missing list"])(
    "keeps practice independent while recommendations are %s",
    async (state) => {
      const recommended = vi.mocked(getRecommendedCurriculum);
      if (state === "loading") recommended.mockReturnValueOnce(new Promise(() => {}));
      if (state === "empty")
        recommended.mockResolvedValueOnce({
          target_level: "A2",
          weakest_skill: "verb_tense_past",
          weakest_skill_mastery: 0.1,
          recommendations: [],
        });
      if (state === "failure") recommended.mockRejectedValueOnce(new Error("offline"));
      if (state === "missing list")
        recommended.mockResolvedValueOnce(
          {} as Awaited<ReturnType<typeof getRecommendedCurriculum>>,
        );
      const request = vi.spyOn(client, "request").mockResolvedValue(catalog);
      useAssessmentStore.setState({
        knowledgeStates: [
          {
            skill_category: "grammar",
            skill_id: "verb_tense_past",
            skill_name: "Past",
            correction_count: 0,
            practice_successes: 1,
          },
        ],
      });
      render(<RecommendedScenarios />);
      if (state === "failure" || state === "missing list") {
        expect(await screen.findByRole("alert")).toBeVisible();
      }
      const panel = within(screen.getByRole("region", { name: "自选专项" }));
      expect(panel.getByRole("button", { name: "自选专项" })).toBeEnabled();
      expect(request).not.toHaveBeenCalled();
      await userEvent.click(panel.getByRole("button", { name: /下一练.*过去时态/ }));
      expect(await panel.findByText("目标 trip")).toBeVisible();
      await userEvent.selectOptions(
        panel.getByRole("combobox", { name: "材料难度" }),
        "server_ticket",
      );
      await userEvent.selectOptions(
        panel.getByRole("combobox", { name: "口语难度：Ticket" }),
        "advanced",
      );
      if (state === "failure") {
        await userEvent.click(screen.getByRole("button", { name: "重试" }));
        expect(await screen.findByRole("heading", { name: "Welcome" })).toBeVisible();
      }
      expect(panel.getByRole("combobox", { name: "口语难度：Ticket" })).toHaveValue("advanced");
      expect(request).toHaveBeenCalledTimes(1);
      await userEvent.click(panel.getByRole("button", { name: "进入练习：Ticket" }));
      expect(startSession).toHaveBeenCalledWith("scenario", undefined, "advanced");
      expect(useConversationStore.getState().selectedScenario).toEqual(advanced);
    },
  );

  it("starts from the actual recommended variant and offers the other lesson after a success", async () => {
    recommend(advanced);
    vi.spyOn(client, "request").mockResolvedValue(catalog);
    render(<RecommendedScenarios />);
    const panel = await openPicker();
    expect(await panel.findByText("目标 ticket")).toBeVisible();
    expect(panel.queryByText(/下一练/)).not.toBeInTheDocument();
    act(() =>
      useAssessmentStore.setState({
        knowledgeStates: [
          {
            skill_category: "grammar",
            skill_id: "verb_tense_past",
            skill_name: "Past tense",
            correction_count: 0,
            practice_successes: 1,
          },
        ],
      }),
    );
    const next = panel.getByRole("button", { name: /下一练.*过去时态/ });
    await userEvent.click(next);
    expect(panel.getByText("目标 trip")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Ticket" })).toBeVisible();
    const material = panel.getByRole("combobox", { name: "材料难度" });
    await userEvent.selectOptions(material, "server_ticket");
    await userEvent.selectOptions(material, "server_trip");
    await userEvent.click(next);
    expect(panel.getByText("目标 ticket")).toBeVisible();
    await userEvent.selectOptions(
      panel.getByRole("combobox", { name: "专项技能" }),
      "article_usage",
    );
    await userEvent.click(next);
    expect(panel.getByText("目标 trip")).toBeVisible();
    expect(startSession).not.toHaveBeenCalled();
  });

  it("never makes up a course when the catalog is empty", async () => {
    vi.spyOn(client, "request").mockResolvedValue({ recommendations: [] });
    render(<RecommendedScenarios />);
    const panel = await openPicker();
    expect(await panel.findByText("暂时没有可选专项。")).toBeVisible();
    expect(panel.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "进入练习：Welcome" })).toBeEnabled();
  });

  it("keeps the active selection fixed during session creation", async () => {
    vi.spyOn(client, "request").mockResolvedValue(catalog);
    render(<RecommendedScenarios />);
    const panel = await openPicker();
    await panel.findByText("目标 snack");
    act(() => useConversationStore.setState({ connectionState: "connecting" }));
    for (const control of [...panel.getAllByRole("combobox"), ...panel.getAllByRole("button")]) {
      expect(control).toBeDisabled();
    }
    expect(screen.getByRole("button", { name: "进入练习：Welcome" })).toBeDisabled();
  });

  it("keeps legacy entry usable after 404 and retries without accepting broken bindings", async () => {
    vi.spyOn(client, "request")
      .mockRejectedValueOnce(new client.ApiError(404, "old server"))
      .mockResolvedValueOnce({ recommendations: [original] })
      .mockResolvedValueOnce({
        recommendations: [{ ...past, goal_binding: { ...past.goal_binding, material_version: 0 } }],
      })
      .mockResolvedValueOnce(catalog);
    render(<RecommendedScenarios />);
    const panel = await openPicker();
    for (let i = 0; i < 3; i++) {
      expect(await panel.findByRole("alert")).not.toHaveTextContent("old server");
      expect(panel.queryByRole("button", { name: /进入练习/ })).not.toBeInTheDocument();
      await userEvent.click(panel.getByRole("button", { name: "重试" }));
    }
    expect(await panel.findByText("目标 snack")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "进入练习：Welcome" }));
    expect(useConversationStore.getState().selectedScenario).toEqual(original);
    expect(getRecommendedCurriculum).toHaveBeenCalledTimes(1);
  });

  it("aborts the previous account request and discards even a late successful response", async () => {
    let resolveFirst!: (value: typeof catalog) => void;
    const request = vi
      .spyOn(client, "request")
      .mockReturnValueOnce(
        new Promise<typeof catalog>((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockResolvedValueOnce({ recommendations: [advanced] });
    let notify!: (snapshot: auth.AuthSnapshot) => void;
    vi.spyOn(auth, "subscribeAuthSnapshot").mockImplementation((listener) => {
      notify = listener;
      return () => {};
    });
    render(<RecommendedScenarios />);
    await openPicker();
    const second = { state: "authenticated", principal: { issuer: "test", subject: "b" } } as const;
    act(() => {
      vi.mocked(auth.getAuthSnapshot).mockReturnValue(second);
      notify(second);
    });
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
    const panel = await openPicker();
    expect(await panel.findByText("目标 ticket")).toBeVisible();
    await act(async () => resolveFirst(catalog));
    expect(panel.queryByText("目标 snack")).not.toBeInTheDocument();
    expect(panel.queryByRole("button", { name: /同技能换/ })).not.toBeInTheDocument();
    expect(request).toHaveBeenCalledTimes(2);
  });
});
