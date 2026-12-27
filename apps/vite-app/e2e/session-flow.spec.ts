import { expect, test } from "@playwright/test";
import { historyZh } from "../src/i18n/history-zh";
import { zhCN } from "../src/i18n/zh-CN";
import { showEndedSession } from "./helpers/show-ended-session";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "AI 英语口语练习" })).toBeVisible();
});

test("real web proxies health, create-session, and end-session requests to the fake API", async ({
  request,
}) => {
  const headers = { Authorization: "Bearer e2e-dev-token" };
  const health = await request.get("/api/health/ready", { headers });
  expect(health.ok()).toBeTruthy();
  await expect(health.json()).resolves.toMatchObject({ status: "ok" });

  const created = await request.post("/api/sessions", {
    headers,
    data: { mode: "scenario" },
  });
  expect(created.status()).toBe(200);
  const session = await created.json();
  expect(session).toMatchObject({ mode: "scenario", status: "active" });

  const ended = await request.post(`/api/sessions/${session.id}/end`, { headers });
  expect(ended.ok()).toBeTruthy();
  await expect(ended.json()).resolves.toMatchObject({
    id: session.id,
    status: "completed",
  });

  const analysis = await request.get(`/api/sessions/${session.id}/analysis-status`, { headers });
  expect(analysis.ok()).toBeTruthy();
  await expect(analysis.json()).resolves.toMatchObject({
    session_id: session.id,
    status: "pending",
  });
});

test("个人手记保存成功后隐藏模拟分和模拟音素", async ({ page }) => {
  await showEndedSession(page, "analysis-success");

  await expect(page.getByText(historyZh.noPersonalFeedback)).toBeVisible();
  await expect(page.getByText(zhCN.assessment.noFeedbackNote)).toBeVisible();
  await expect(page.getByText("发音评分", { exact: true })).toHaveCount(0);
  await expect(page.getByText("88", { exact: true })).toHaveCount(0);
  await expect(page.getByText("HH", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "返回主页" })).toBeEnabled();
});

for (const state of ["pending", "running"] as const) {
  test(`lets the user leave while analysis is ${state}`, async ({ page }) => {
    await showEndedSession(page, `analysis-${state}`);

    const goHome = page.getByRole("button", { name: "返回主页" });
    await expect(goHome).toBeEnabled();
    await goHome.click();
    await expect(page.getByRole("heading", { name: "AI 英语口语练习" })).toBeVisible();
  });
}

test("shows an analysis failure and lets the user exit to the dashboard", async ({
  page,
}, testInfo) => {
  const failureId = `analysis-failure-${testInfo.project.name}`;
  await showEndedSession(page, failureId);

  await expect(page.getByText("分析失败，请重试或返回主页")).toBeVisible();
  await page.getByRole("button", { name: "重新分析" }).click();
  await expect(page.getByText(historyZh.noPersonalFeedback)).toBeVisible();
  await expect(page.getByText("88", { exact: true })).toHaveCount(0);
  const goHome = page.getByRole("button", { name: "返回主页" });
  await expect(goHome).toBeEnabled();
  await goHome.click();
  await expect(page.getByRole("heading", { name: "AI 英语口语练习" })).toBeVisible();
});

test("shows unsupported without offering a futile retry", async ({ page }) => {
  await showEndedSession(page, "analysis-unsupported");

  await expect(page.getByText("当前未配置真实评估服务，无法生成正式学习结果")).toBeVisible();
  await expect(page.getByRole("button", { name: "重新分析" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "返回主页" })).toBeEnabled();
});

test("只有演示语法提示时不展示纠错或暗示没有错误", async ({ page }) => {
  await showEndedSession(page, "grammar-only");

  await expect(page.getByText(historyZh.noPersonalFeedback)).toBeVisible();
  await expect(page.getByText(zhCN.assessment.noFeedbackNote)).toBeVisible();
  await expect(page.getByText("语法提示 (1)")).toHaveCount(0);
  await expect(page.getByText("I go")).toHaveCount(0);
  await expect(page.getByText("I went")).toHaveCount(0);
  await expect(page.getByText("发音评分", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "返回主页" })).toBeEnabled();
});

test("shows a neutral saved notice when neither pronunciation nor grammar feedback exists", async ({
  page,
}) => {
  await showEndedSession(page, "grammar-only-empty");

  await expect(page.getByText("本次练习已保存")).toBeVisible();
  await expect(page.getByText("暂时没有可展示的发音评估和语法提示。")).toBeVisible();
  await expect(page.getByText("当前语法检测覆盖有限，未检出不代表没有问题。")).toBeVisible();
  await expect(page.getByText("本次未生成发音评估，仅展示语法提示")).toHaveCount(0);
  await expect(page.getByText("发音评分")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "返回主页" })).toBeEnabled();
});
