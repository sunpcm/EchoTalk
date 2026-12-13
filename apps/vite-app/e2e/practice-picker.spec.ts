import { expect, test } from "@playwright/test";

test("空账号在窄屏首页换到同技能另一课并提交版本引用", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await page.routeWebSocket(/.*/, () => {});
  await page.route("**/api/assessments/knowledge/states?*", (route) => route.fulfill({ json: [] }));
  let loads = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/curriculum/practice") loads++;
  });
  await page.goto("/");
  const picker = page.getByRole("region", { name: "自选专项" });
  await expect(page.getByRole("button", { name: /^进入练习：/ })).toHaveCount(3);
  await page
    .getByRole("combobox", { name: /^口语难度：/ })
    .first()
    .selectOption("advanced");
  expect(loads).toBe(0);
  await picker.getByRole("button", { name: "自选专项" }).press("Enter");
  const skill = picker.getByRole("combobox", { name: "专项技能" });
  await expect(skill.locator("option")).toHaveCount(5);
  await skill.selectOption("verb_tense_past");
  await expect(picker.getByRole("heading", { name: /Yesterday’s Trip/ })).toBeVisible();
  await picker.getByRole("button", { name: /同技能换一题/ }).press("Space");
  await expect(picker.getByRole("heading", { name: /Lost City Pass/ })).toBeVisible();
  await expect(picker.getByRole("combobox", { name: /^口语难度：/ })).toHaveValue("advanced");
  expect(await picker.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(loads).toBe(1);

  const created = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/sessions",
  );
  await picker.getByRole("button", { name: "进入练习：Lost City Pass" }).click();
  const response = await created;
  expect(response.status()).toBe(200);
  const session = await response.json();
  try {
    expect(response.request().postDataJSON()).toEqual({
      mode: "scenario",
      scenario_name: "lost_city_pass",
      speaking_difficulty: "advanced",
      goal_binding: { material_id: "mat_practice_verb_tense_past_b2", material_version: 1 },
    });
  } finally {
    await page.evaluate(async (id) => {
      const api = await import("/src/lib/api/index.ts");
      await api.endSession(id);
    }, session.id);
  }
});
