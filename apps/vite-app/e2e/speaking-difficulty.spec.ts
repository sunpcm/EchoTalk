import { expect, test } from "@playwright/test";

const levels = ["basic", "intermediate", "advanced"] as const;

for (const [index, difficulty] of levels.entries()) {
  test(`starts recommendation ${index + 1} with speaking level ${difficulty}`, async ({ page }) => {
    // No live signaling or provider is contacted.
    await page.routeWebSocket(/.*/, () => {});
    await page.goto("/");
    const selectors = page.getByRole("combobox", { name: /^口语难度：/ });
    await expect(selectors).toHaveCount(3);
    for (const selector of await selectors.all()) {
      await expect(selector).toHaveValue("basic");
      await expect(selector.locator("option")).toHaveText([
        "基础（高中）",
        "进阶（四级）",
        "挑战（六级）",
      ]);
    }
    await selectors.nth(index).selectOption(difficulty);
    for (const selector of await selectors.all()) await expect(selector).toHaveValue(difficulty);
    await page.reload();
    await expect(selectors).toHaveCount(3);
    for (const selector of await selectors.all()) await expect(selector).toHaveValue(difficulty);

    const scenario = ["business_meeting_greetings", "th_minimal_pairs", "hotel_checkin_roleplay"][
      index
    ];
    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/sessions",
    );
    await page
      .getByRole("button", { name: /^进入练习：/ })
      .nth(index)
      .click();
    const response = await responsePromise;
    expect(response.status()).toBe(200);
    const session = (await response.json()) as { id: string };
    try {
      expect(response.request().postDataJSON()).toEqual({
        mode: "scenario",
        speaking_difficulty: difficulty,
        scenario_name: scenario,
        ...(index === 0
          ? { goal_binding: { material_id: "mat_biz_greet_b1", material_version: 1 } }
          : index === 2
            ? { goal_binding: { material_id: "mat_hotel_checkin_b1", material_version: 1 } }
            : {}),
      });
    } finally {
      await page.request.post(`/api/sessions/${session.id}/end`, {
        headers: { Authorization: "Bearer e2e-dev-token" },
      });
    }
  });
}
