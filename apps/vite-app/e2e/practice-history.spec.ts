import { expect, test } from "@playwright/test";
import { stubLiveKitModule } from "./helpers/stub-livekit-module";

test("自选专项结束后离开，重开本次手记并主动发起下一次复练", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubLiveKitModule(page);
  await page.routeWebSocket(/^wss?:\/\/127\.0\.0\.1:9\//, () => {
    throw new Error("Unexpected room connection");
  });
  const writes: string[] = [];
  const tokens: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (!path.startsWith("/api/")) return;
    if (request.method() !== "GET") writes.push(path);
    if (path.endsWith("/token")) tokens.push(path);
  });
  await page.goto("/");
  const picker = page.getByRole("region", { name: "自选专项" });
  const catalog = page.waitForResponse("**/api/curriculum/practice");
  await picker.getByRole("button", { name: "自选专项" }).click();
  const { recommendations } = await (await catalog).json();
  const practice = recommendations.find(
    (item: { scenario_name: string }) => item.scenario_name === "yesterdays_trip",
  );
  await picker.getByRole("combobox", { name: "专项技能" }).selectOption("verb_tense_past");
  await picker.getByRole("combobox", { name: /^口语难度：/ }).selectOption("intermediate");
  await expect(picker.getByRole("heading", { name: /Yesterday’s Trip/ })).toBeVisible();
  await picker.screenshot({ path: info.outputPath("practice-picker.png"), animations: "disabled" });
  const created = () =>
    page.waitForResponse(
      (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/sessions",
    );
  const first = created();
  const dispatch = page.waitForResponse("**/api/sessions/*/dispatch");
  await picker.getByRole("button", { name: /^进入练习：/ }).click();
  const response = await first;
  expect(response.status()).toBe(200);
  const { id } = await response.json();
  expect((await dispatch).status()).toBe(200);
  const session = "/api/sessions/" + id;
  const ending = page.waitForResponse("**" + session + "/end");
  await page.getByRole("button", { name: "结束对话" }).click();
  expect((await (await ending).json()).status).toBe("completed");
  await expect(page.getByText("分析任务排队中...")).toBeVisible();
  await page.getByRole("button", { name: "返回主页" }).click();

  // Only the delayed analysis result is injected. The history row, ID and course
  // binding all come from the session just created through the rendered UI.
  await page.route("**" + session + "/analysis-status", (route) =>
    route.fulfill({
      json: { session_id: id, status: "succeeded", retryable: false, error_code: null },
    }),
  );
  await page.route("**/api/assessments/" + id, (route) =>
    route.fulfill({ status: 404, json: { detail: "No pronunciation assessment" } }),
  );
  await page.route("**/api/assessments/" + id + "/grammar", (route) =>
    route.fulfill({
      json: [
        {
          id: "synthetic-correction",
          session_id: id,
          original: "I go yesterday.",
          corrected: "I went yesterday.",
          error_type: "tense",
          skill_tag: "verb_tense_past",
          source: "sgec",
          is_synthetic: false,
          practice,
        },
      ],
    }),
  );
  const review = page
    .getByTestId("daily-session-item-" + id)
    .getByRole("button", { name: /查看手记/ });
  await review.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("I went yesterday.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "开始专项复练" })).toBeVisible();
  await expect(page.getByRole("button", { name: "重新分析" })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("journal-history.png"), animations: "disabled" });
  expect(writes).toEqual(["/api/sessions", session + "/dispatch", session + "/end"]);
  expect(tokens).toEqual([session + "/token"]);
  const second = created();
  await dialog.getByRole("button", { name: "开始专项复练" }).click();
  const next = await second;
  expect(next.status()).toBe(200);
  const again = await next.json();
  try {
    expect(again.id).not.toBe(id);
    expect(next.request().postDataJSON()).toEqual(response.request().postDataJSON());
    expect(next.request().headers()["idempotency-key"]).not.toBe(
      response.request().headers()["idempotency-key"],
    );
    expect(next.request().postDataJSON()).toMatchObject({
      speaking_difficulty: "intermediate",
      goal_binding: { material_id: "mat_practice_verb_tense_past", material_version: 1 },
    });
  } finally {
    await page.evaluate(async (sessionId) => {
      const api = await import("/src/lib/api/index.ts");
      await api.endSession(sessionId);
    }, again.id);
  }
});
