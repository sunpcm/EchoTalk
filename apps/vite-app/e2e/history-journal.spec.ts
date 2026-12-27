import { expect, test, type Page } from "@playwright/test";
import { historyZh as t } from "../src/i18n/history-zh";
import { zhCN } from "../src/i18n/zh-CN";
import { getZonedWeekWindows } from "../src/lib/localDayWindow";

test.use({ timezoneId: "Asia/Singapore", viewport: { width: 390, height: 844 } });

const id = "75410000-0000-4000-8000-000000000001";
const path = "/api/sessions/" + id;
const session = {
  id,
  mode: "scenario",
  started_at: "2026-12-10T04:00:00Z",
  status: "active",
  ended_at: null,
};
const completed = { ...session, status: "completed", ended_at: "2026-12-10T04:05:00Z" };
const material = { material_id: "mat_practice_verb_tense_past", material_version: 1 };
const goal = {
  goal_id: material.material_id + ":use_target_form",
  goal_version: 1,
  description_zh: "用过去式描述行程",
  description_en: "Describe a trip",
  criteria: ["Use went"],
  evidence_types: ["transcript"],
};

async function dashboard(page: Page, done = true) {
  const days = getZonedWeekWindows("2026-12-10", "Asia/Singapore");
  const mutations: string[] = [];
  const results: string[] = [];
  await page.clock.setFixedTime(new Date("2026-12-10T04:10:00Z"));
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      // WebRTC 适配器会在应用挂载前包装该方法，保留写权限和意外调用检测。
      writable: true,
      value: async () => {
        document.documentElement.dataset.unexpectedMedia = "true";
        throw new Error("Unexpected media request");
      },
    });
  });
  page.on("request", (request) => {
    const url = new URL(request.url()).pathname;
    if (!url.startsWith("/api/")) return;
    if (request.method() !== "GET" || url.endsWith("/token") || url === path) mutations.push(url);
    if (url.startsWith("/api/assessments/" + id)) results.push(url);
  });
  await page.route("**/api/sessions/active", (route) =>
    route.fulfill({ json: { items: done ? [] : [session], next_cursor: null } }),
  );
  await page.route("**" + path + "/end", (route) => {
    done = true;
    return route.fulfill({ json: { ...completed, user_id: "synthetic", transcripts: [] } });
  });
  await page.route("**/api/sessions/daily-progress?*", (route) =>
    route.fulfill({ json: { completed_sessions: done ? 1 : 0, total_turns: done ? 20 : 0 } }),
  );
  await page.route("**/api/sessions/weekly-progress?*", (route) =>
    route.fulfill({
      json: {
        days: days.map((day, i) => ({ ...day, completed_sessions: done && i === 6 ? 1 : 0 })),
      },
    }),
  );
  await page.route("**/api/sessions?*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    const today = query.get("start") === days[6].start && query.get("end") === days[6].end;
    return route.fulfill({ json: { items: done && today ? [completed] : [], next_cursor: null } });
  });
  await page.route("**" + path + "/goals", (route) =>
    route.fulfill({
      json: {
        session_id: id,
        configured: true,
        ...material,
        goals: [{ ...goal, result: "unknown" }],
        execution: { status: "succeeded", revision: 1, evaluator_version: "deterministic-goal-v3" },
        summary: {
          total: 1,
          achieved: 0,
          not_achieved: 0,
          assessed: 0,
          unknown: 1,
          not_assessed: 0,
        },
      },
    }),
  );
  await page.route("**/api/assessments/" + id, (route) =>
    route.fulfill({
      json: {
        id: "score",
        session_id: id,
        overall_score: 82,
        phoneme_alignment: [],
        source: "demo_mock",
        is_synthetic: true,
      },
    }),
  );
  await page.route("**/api/assessments/" + id + "/grammar", (route) =>
    route.fulfill({
      json: [
        {
          id: "grammar",
          session_id: id,
          original: "I go yesterday.",
          corrected: "I went yesterday.",
          error_type: "tense",
          skill_tag: "verb_tense_past",
          source: "sgec",
          is_synthetic: false,
          practice: {
            category: "conversation",
            difficulty_cefr: "A2",
            scenario_name: "yesterdays_trip",
            focus_skills: ["verb_tense_past"],
            system_prompt_template: "test",
            goal_binding: { ...material, goals: [goal] },
          },
        },
      ],
    }),
  );
  await page.route("**/api/assessments/knowledge/states?include_practice=true", (route) =>
    route.fulfill({
      json: [
        {
          skill_id: "verb_tense_past",
          skill_name: "Past",
          skill_category: "grammar",
          correction_count: 1,
          practice_successes: 2,
        },
      ],
    }),
  );
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: zhCN.conversation.title })).toBeVisible();
  const dialog = page.getByRole("dialog", { name: zhCN.assessment.journalTitle });
  const daily = page
    .getByTestId("daily-session-item-" + id)
    .getByRole("button", { name: /查看手记/ });
  const weekly = page.getByTestId("weekly-session-" + id).getByRole("button", { name: /查看手记/ });
  return { daily, weekly, dialog, mutations, results };
}

test("从活动列表结束，今日查看排队，离开后从周记录重开并只读重试", async ({ page }) => {
  let phase = "pending";
  let reads = 0;
  await page.route("**" + path + "/analysis-status", (route) => {
    reads++;
    if (phase === "error") return route.fulfill({ status: 503, json: { detail: "private" } });
    return route.fulfill({
      json: { session_id: id, status: phase, retryable: false, error_code: null },
    });
  });
  const { daily, weekly, dialog, mutations, results } = await dashboard(page, false);
  await page.getByTestId("end-session-button-" + id).click();
  await page.getByTestId("confirm-end-button-" + id).click();
  await expect(daily).toBeVisible();
  await expect(weekly).toBeVisible();
  await expect(
    page.getByTestId("daily-session-item-" + id).getByText("场景练习", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByTestId("weekly-session-" + id).getByText("场景练习", { exact: true }),
  ).toBeVisible();
  expect(reads).toBe(0);
  await daily.focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByText(t.close)).toBeFocused();
  await expect(dialog.getByText(zhCN.assessment.pendingHint)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(daily).toBeFocused();
  expect(results).toEqual([]);
  await page.getByRole("heading", { name: zhCN.docChat.dashboardEntry }).click();
  await expect(weekly).toHaveCount(0);
  phase = "error";
  await page.getByTestId("doc-chat-back-button").click();
  await weekly.click();
  await expect(dialog.getByText(zhCN.assessment.loadError)).toBeVisible();
  await expect(dialog.getByText(t.limited)).toBeVisible();
  phase = "succeeded";
  await dialog.getByRole("button", { name: zhCN.sessionGoals.retry }).click();
  await expect(dialog.getByText("I went yesterday.")).toBeVisible();
  await expect(dialog.getByText(t.correctionSource)).toBeVisible();
  await expect(dialog.getByText(t.noRecordedScore)).toBeVisible();
  await expect(dialog.getByText(zhCN.assessment.scoreLabel, { exact: true })).toHaveCount(0);
  await expect(dialog.getByText("82", { exact: true })).toHaveCount(0);
  await expect(dialog.getByText("已在 2 次复练中用对")).toBeVisible();
  await expect(dialog.getByRole("button", { name: zhCN.assessment.practiceButton })).toBeEnabled();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole("button", { name: t.back }).click();
  await expect(weekly).toBeFocused();
  await daily.click();
  await expect(dialog.getByText("I went yesterday.")).toBeVisible();
  await dialog.getByRole("button", { name: t.close }).click();
  await expect(dialog).toHaveCount(0);
  expect(mutations).toEqual([path + "/end"]);
  await expect(page.locator("html")).not.toHaveAttribute("data-unexpected-media", "true");
});

test("关闭手记后开始 B，迟到的 A 不再发起下游读取或影响 B 的启动", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  let returned = 0;
  await page.route("**" + path + "/analysis-status", async (route) => {
    reads++;
    await gate;
    try {
      await route.fulfill({ json: { session_id: id, status: "succeeded" } });
    } finally {
      returned++;
    }
  });
  const { daily, weekly, dialog, mutations, results } = await dashboard(page);
  let checks = 0;
  let resume!: () => void;
  const ready = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.route("**/api/health/ready", async (route) => {
    checks++;
    await ready;
    await route.fulfill({ json: { status: "ready" } });
  });
  try {
    await daily.click();
    await expect.poll(() => reads).toBeGreaterThan(0);
    await dialog.getByText(t.close).click();
    await page
      .getByRole("button", { name: new RegExp(zhCN.dashboard.enterPractice) })
      .first()
      .click();
    await expect.poll(() => checks).toBe(1);
    await expect(weekly).toBeDisabled();
    release();
    await expect.poll(() => returned).toBe(reads);
    await expect(dialog).toHaveCount(0);
    await page.getByTestId("cancel-dashboard-startup").click();
    resume();
    await expect(daily).toBeEnabled();
    expect(results).toEqual([]);
    expect(mutations).toEqual([]);
    await expect(page.locator("html")).not.toHaveAttribute("data-unexpected-media", "true");
  } finally {
    release();
    resume();
  }
});
