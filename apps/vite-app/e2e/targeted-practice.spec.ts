import { expect, test } from "@playwright/test";
import { zhCN } from "../src/i18n/zh-CN";

const sessionId = "78100000-0000-4000-8000-000004223711";
const material = { material_id: "mat_practice_verb_tense_past", material_version: 1 };
const target = {
  goal_id: `${material.material_id}:use_target_form`,
  goal_version: 1,
  description_en: "Say where you went yesterday.",
  description_zh: "用 go 的过去式说出自己去了哪里。",
  criteria: ["Use I went to followed by a destination."],
  evidence_types: ["transcript"],
};
const activity = {
  scenario_name: "yesterdays_trip",
  difficulty_cefr: "A2",
  category: "conversation",
  focus_skills: ["verb_tense_past"],
  system_prompt_template: "Server-only context",
  goal_binding: { ...material, goals: [target] },
};

for (const width of [390, 1280]) {
  test(`专项复练保留口语档位，只传版本引用并刷新迟到的目标结果 · ${width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await page.route(`**/api/sessions/${sessionId}/analysis-status`, (route) =>
      route.fulfill({
        json: {
          session_id: sessionId,
          status: "succeeded",
          attempt_count: 1,
          error_code: null,
          retryable: false,
          started_at: null,
          finished_at: null,
          updated_at: "2026-12-12T00:00:00Z",
        },
      }),
    );
    await page.route(`**/api/assessments/${sessionId}`, (route) =>
      route.fulfill({ status: 404, json: {} }),
    );
    const correction = {
      id: "e1",
      session_id: sessionId,
      skill_tag: "verb_tense_past",
      original: "I go yesterday.",
      corrected: "I went yesterday.",
      error_type: "wrong_tense",
      source: "sgec",
      is_synthetic: false,
      practice: activity,
    };
    await page.route(`**/api/assessments/${sessionId}/grammar`, (route) =>
      route.fulfill({ json: [correction] }),
    );
    let achieved = false;
    let knowledgeReads = 0;
    let goalRequests = 0;
    await page.route("**/api/assessments/knowledge/states?include_practice=true", async (route) => {
      await route.fulfill({
        json: [
          {
            id: "ks",
            user_id: "student",
            skill_category: "grammar",
            skill_name: "Simple past",
            skill_id: "verb_tense_past",
            p_mastery: 0.001733,
            correction_count: 2,
            practice_successes: achieved ? 1 : 0,
          },
        ],
      });
      knowledgeReads++;
    });
    let deliver!: () => void;
    const release = new Promise<void>((resolve) => {
      deliver = resolve;
    });
    await page.route(`**/api/sessions/${sessionId}/goals`, async (route) => {
      goalRequests++;
      await release;
      achieved = true;
      await route.fulfill({
        json: {
          session_id: sessionId,
          configured: true,
          ...material,
          goals: [{ ...target, result: "achieved" }],
          execution: {
            status: "succeeded",
            revision: 1,
            evaluator_version: "deterministic-goal-v3",
          },
          summary: {
            total: 1,
            achieved: 1,
            not_achieved: 0,
            assessed: 1,
            unknown: 0,
            not_assessed: 0,
          },
        },
      });
    });
    const bodies: unknown[] = [];
    await page.route("**/api/sessions", (route) => {
      bodies.push(route.request().postDataJSON());
      return route.fulfill({
        status: 409,
        json: { detail: "Synthetic stop after create request" },
      });
    });
    await page.goto("/");
    await page
      .getByRole("combobox", { name: /口语难度/ })
      .first()
      .selectOption("advanced");
    await expect.poll(() => knowledgeReads).toBeGreaterThan(0);
    const initialReads = knowledgeReads;
    await page.evaluate(async (id) => {
      const store = performance
        .getEntriesByType("resource")
        .map(({ name }) => new URL(name))
        .filter(
          (url) => url.origin === location.origin && url.pathname === "/src/store/appStore.ts",
        )
        .at(-1);
      if (!store) throw new Error("Missing app store module");
      const { useAppStore } = await import(/* @vite-ignore */ store.href);
      useAppStore.setState({
        appView: "session",
        connectionState: "ended",
        sessionId: id,
        token: null,
        wsUrl: null,
        error: null,
        agentError: null,
      });
    }, sessionId);
    const journal = page.getByRole("article", { name: "练习手记" });
    await expect(journal.getByRole("heading", { name: "练习手记", level: 1 })).toBeVisible();
    await expect.poll(() => goalRequests).toBeGreaterThan(0);
    await expect.poll(() => knowledgeReads).toBeGreaterThan(initialReads);
    await expect(journal.getByText("建议复练")).toBeVisible();
    deliver();
    await expect(journal.getByText("已在 1 次复练中用对")).toBeVisible();
    await expect(journal.getByText("累计 2 条纠错")).toBeVisible();
    await expect(page.getByRole("progressbar")).toHaveCount(0);
    await expect(page.getByText(target.description_zh)).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: testInfo.outputPath("targeted-practice.png"), fullPage: true });
    const practice = page.getByRole("button", { name: zhCN.assessment.practiceButton });
    await practice.evaluate((btn: HTMLButtonElement) => {
      btn.click();
      btn.click();
    });
    await expect
      .poll(() => bodies)
      .toEqual([
        {
          mode: "scenario",
          speaking_difficulty: "advanced",
          scenario_name: activity.scenario_name,
          goal_binding: material,
        },
      ]);
  });
}
