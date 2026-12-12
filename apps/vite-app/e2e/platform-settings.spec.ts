import { expect, test, type Page } from "@playwright/test";

const platformNames = { siliconflow: "硅基流动", openrouter: "OpenRouter" } as const;

// 只注入隔离账号和模拟验证结果；GET、PUT 都由真实 Fake API 处理。
async function openSettings(
  page: Page,
  initial: "free" | "pro" | "managed" = "pro",
  fixture: string = crypto.randomUUID(),
) {
  let revision = initial === "managed" ? 1 : 0;
  let verified = true;
  const writes: unknown[] = [];
  await page.route("**/api/user/settings", async (route, request) => {
    if (request.method() === "PUT") writes.push(request.postDataJSON());
    await route.continue({
      headers: {
        ...request.headers(),
        "x-e2e-settings-fixture": fixture,
        "x-e2e-settings-tier": initial === "free" ? "free" : "pro",
        "x-e2e-settings-initial": initial,
        "x-e2e-provider-validation": verified ? "verified" : "failed",
      },
    });
  });
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "设置", exact: true });
  const dialog = page.getByRole("dialog", { name: "设置", exact: true });
  const toggle = dialog.getByRole("switch");
  const saveButton = dialog.getByRole("button", { name: "保存设置" });
  const platformKey = dialog.locator("#platform-key-input");
  const choose = (name: string) => dialog.getByRole("radio", { name, exact: true }).click();
  async function save(expected: Record<string, unknown>, status = 200) {
    const count = writes.length;
    const response = page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === "/api/user/settings" && res.request().method() === "PUT",
    );
    await saveButton.click();
    const result = await response;
    expect(result.status()).toBe(status);
    expect(writes.slice(count)).toEqual([{ ...expected, voice_revision: revision }]);
    const body = await result.json();
    expect(JSON.stringify(body)).not.toMatch(/canary|"(stt|llm|tts|platform)_key"|encrypted_/);
    if (status === 200) {
      expect(body.voice_revision).toBe(++revision);
      await expect(dialog.getByText("设置已保存")).toBeVisible();
    } else await expect(dialog.getByRole("alert")).toBeVisible();
    return body;
  }
  async function reopen() {
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    const get = page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === "/api/user/settings" && res.request().method() === "GET",
    );
    await trigger.click();
    const body = await (await get).json();
    expect(JSON.stringify(body)).not.toMatch(/canary|"(stt|llm|tts|platform)_key"|encrypted_/);
    await expect(toggle).toBeVisible();
    expect(body.voice_revision).toBe(revision);
    return body;
  }
  await trigger.click();
  if (initial === "managed") {
    await expect(toggle).not.toBeChecked();
    await toggle.click();
  }
  await expect(toggle).toBeChecked();
  const defaultPlan = initial === "free" ? platformNames.siliconflow : "高级组合";
  await expect(dialog.getByRole("radio", { name: defaultPlan })).toBeChecked();
  expect(writes).toEqual([]);
  return {
    dialog,
    toggle,
    saveButton,
    platformKey,
    choose,
    save,
    reopen,
    writes,
    setVerified: (value: boolean) => {
      verified = value;
    },
  };
}

for (const [first, second] of [
  ["siliconflow", "openrouter"],
  ["openrouter", "siliconflow"],
] as const) {
  test(`单平台 ${first} → ${second}，拒绝空密钥、失败回滚、成功和关闭后清空`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 568 });
    const { dialog, toggle, saveButton, platformKey, choose, save, reopen, writes, setVerified } =
      await openSettings(page);
    await dialog.locator("#llm-key-input").fill("role-canary");
    await choose(platformNames[first]);
    await expect(dialog.locator('input[type="password"]')).toHaveCount(1);
    await expect(platformKey).toHaveValue("");
    await expect(platformKey).toHaveAttribute("required", "");
    await expect(platformKey).toHaveAccessibleDescription(/未实测/);
    await expect(dialog.getByText(/语音按句识别/)).toBeVisible();
    await expect(
      dialog.getByText(first === "siliconflow" ? /硅基流动中国站/ : /转给模型服务商/),
    ).toBeVisible();
    await expect(dialog.getByText(/按用量/)).toBeVisible();
    await expect(platformKey).toHaveValue("");
    await dialog.screenshot({ path: testInfo.outputPath(`plan-${first}.png`) });
    expect(
      await dialog
        .locator(".overflow-y-auto")
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    await saveButton.click();
    await expect(dialog.getByRole("alert")).toContainText("请填写");
    expect(writes).toEqual([]);
    await platformKey.fill("  first-canary  ");
    const initial = { is_custom_mode: true, voice_preset: first };
    expect(await save({ ...initial, platform_key: "first-canary" })).toMatchObject({
      ...initial,
      has_platform_key: true,
      platform_status: "verified",
      has_llm_key: false,
    });
    await expect(platformKey).toHaveValue("");
    await expect(platformKey).not.toHaveAttribute("required", "");
    await save(initial);
    await platformKey.fill("abandoned-canary");
    await choose(platformNames[second]);
    await expect(platformKey).toHaveValue("");
    await expect(dialog.getByText("账号已验证")).toHaveCount(0);
    await expect(dialog.getByText("设置已保存")).toHaveCount(0);
    await saveButton.click();
    await expect(dialog.getByRole("alert")).toContainText("请填写");
    expect(writes).toHaveLength(2);
    setVerified(false);
    const changed = { is_custom_mode: true, voice_preset: second };
    await platformKey.fill("rejected-canary");
    await save({ ...changed, platform_key: "rejected-canary" }, 422);
    await expect(platformKey).toHaveValue("");
    await expect(dialog).not.toContainText("canary");
    await choose(platformNames[first]);
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    expect(await reopen()).toMatchObject(initial);
    await expect(dialog.getByRole("radio", { name: platformNames[first] })).toBeChecked();
    setVerified(true);
    await choose(platformNames[second]);
    await platformKey.fill("retry-canary");
    await save({ ...changed, platform_key: "retry-canary" });
    await platformKey.fill("close-canary");
    expect(await reopen()).toMatchObject(changed);
    await expect(platformKey).toHaveValue("");
    await toggle.click();
    expect(await save({ is_custom_mode: false })).toMatchObject({
      voice_preset: second,
      has_platform_key: true,
    });
    await toggle.click();
    await save(changed);
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
      "canary",
    );
  });

  test(`高级组合 ${first} → ${second} 不沿用旧型号或密钥，单平台切回恢复组合`, async ({ page }) => {
    const { dialog, saveButton, platformKey, choose, save, reopen, writes, setVerified } =
      await openSettings(page);
    const provider = dialog.locator("#llm-provider-select");
    const key = dialog.locator("#llm-key-input");
    const model = dialog.locator("#llm-model-input");
    const base = {
      is_custom_mode: true,
      voice_preset: "custom",
      stt_provider: "deepgram",
      tts_provider: "cartesia",
    };
    await provider.selectOption(first);
    await model.fill("first/model");
    await key.fill("llm-canary");
    await dialog.locator("#stt-key-input").fill("stt-canary");
    await dialog.locator("#tts-key-input").fill("tts-canary");
    await save({
      ...base,
      llm_provider: first,
      llm_model: "first/model",
      llm_key: "llm-canary",
      stt_key: "stt-canary",
      tts_key: "tts-canary",
    });
    await key.fill("abandoned-canary");
    await provider.selectOption(second);
    await expect(key).toHaveValue("");
    await expect(model).toHaveValue("");
    await expect(key).toHaveAttribute("required", "");
    await expect(dialog.locator("#llm-key-input-status")).toHaveText("未配置");
    await saveButton.click();
    await expect(dialog.getByRole("alert")).toContainText("新服务商");
    expect(writes).toHaveLength(1);
    setVerified(false);
    await key.fill("failed-canary");
    await save({ ...base, llm_provider: second, llm_key: "failed-canary" }, 422);
    await expect(key).toHaveValue("");
    await provider.selectOption(first);
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await expect(model).toHaveValue("first/model");
    await save({ ...base, llm_provider: first, llm_model: "first/model" });
    setVerified(true);
    await provider.selectOption(second);
    await key.fill("second-canary");
    const updated = { ...base, llm_provider: second };
    expect(await save({ ...updated, llm_key: "second-canary" })).toMatchObject({ llm_model: null });
    await choose(platformNames[second]);
    await platformKey.fill("separate-canary");
    await save({ is_custom_mode: true, voice_preset: second, platform_key: "separate-canary" });
    await choose("高级组合");
    await expect(provider).toHaveValue(second);
    await expect(key).toHaveValue("");
    await save(updated);
    expect(await reopen()).toMatchObject({
      ...updated,
      has_platform_key: false,
      platform_status: "unconfigured",
      has_llm_key: true,
    });
  });
}

test("通话方案支持方向键切换、Tab 进入唯一密钥框和反向返回", async ({ page }) => {
  const { dialog, toggle, platformKey, writes } = await openSettings(page);
  await toggle.focus();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("radio", { name: "高级组合" })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  const choice = dialog.getByRole("radio", { name: "OpenRouter" });
  await expect(choice).toBeChecked();
  await page.keyboard.press("Tab");
  await expect(platformKey).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(choice).toBeFocused();
  expect(writes).toEqual([]);
});

for (const initial of ["free", "pro", "managed"] as const) {
  test(`${initial} 账号首次进入方案选择，只有显式保存才发请求`, async ({ page }) => {
    const { dialog, platformKey, choose, save, writes } = await openSettings(page, initial);
    if (initial !== "free") await choose(platformNames.siliconflow);
    await expect(dialog.locator('input[type="password"]')).toHaveCount(1);
    await expect(platformKey).toHaveValue("");
    await platformKey.fill("first-use-canary");
    expect(writes).toEqual([]);
    expect(
      await save({
        is_custom_mode: true,
        voice_preset: "siliconflow",
        platform_key: "first-use-canary",
      }),
    ).toMatchObject({
      is_custom_mode: true,
      voice_preset: "siliconflow",
      has_platform_key: true,
      subscription_tier: initial === "free" ? "free" : "pro",
    });
    await expect(platformKey).toHaveValue("");
  });
}

test("两页竞争时拒绝过期方案，重读前禁止保存，主动选择高级组合才移除平台密钥", async ({
  page,
  context,
}) => {
  const fixture = crypto.randomUUID();
  const first = await openSettings(page, "pro", fixture);
  const roles = {
    is_custom_mode: true,
    voice_preset: "custom",
    stt_provider: "deepgram",
    llm_provider: "siliconflow",
    tts_provider: "cartesia",
  };
  for (const role of ["stt", "llm", "tts"])
    await first.dialog.locator("#" + role + "-key-input").fill(role + "-canary");
  await first.save({
    ...roles,
    stt_key: "stt-canary",
    llm_key: "llm-canary",
    tts_key: "tts-canary",
  });
  const otherPage = await context.newPage();
  const other = await openSettings(otherPage, "pro", fixture);
  await other.choose(platformNames.openrouter);
  await other.platformKey.fill("other-canary");
  const written = otherPage.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === "/api/user/settings" && res.request().method() === "PUT",
  );
  await other.saveButton.click();
  expect(await (await written).json()).toMatchObject({
    voice_revision: 2,
    voice_preset: "openrouter",
  });
  expect(other.writes).toEqual([
    {
      is_custom_mode: true,
      voice_preset: "openrouter",
      platform_key: "other-canary",
      voice_revision: 1,
    },
  ]);
  await otherPage.close();
  await first.dialog.locator("#llm-model-input").fill("stale/model");
  expect(await first.save({ ...roles, llm_model: "stale/model" }, 409)).toEqual({
    detail: { code: "voice_settings_conflict" },
  });
  await expect(first.dialog.getByRole("alert")).toContainText("已在别处更新");
  await expect(first.saveButton).toHaveCount(0);
  await first.dialog.getByRole("button", { name: "重新加载通话方案" }).click();
  await expect(first.dialog.getByRole("radio", { name: platformNames.openrouter })).toBeChecked();
  await expect(first.platformKey).toHaveValue("");
  expect(first.writes).toHaveLength(2);
  await first.choose("高级组合");
  await expect(first.dialog.getByText("保存后会移除单平台密钥。")).toBeVisible();
  const restored = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === "/api/user/settings" && res.request().method() === "PUT",
  );
  await first.saveButton.click();
  expect(await (await restored).json()).toMatchObject({
    voice_revision: 3,
    voice_preset: "custom",
    has_platform_key: false,
  });
  expect(first.writes[2]).toEqual({ ...roles, voice_revision: 2 });
});

test("保存请求已落库但响应丢失，重读失败时仍不可提交", async ({ page }) => {
  const fixture = crypto.randomUUID();
  const { dialog, saveButton, choose, platformKey, writes } = await openSettings(
    page,
    "pro",
    fixture,
  );
  await choose(platformNames.openrouter);
  await platformKey.fill("lost-canary");
  // 让真实 Fake API 完成保存，只丢弃发给页面的回复。
  await page.route(
    "**/api/user/settings",
    async (route, request) => {
      if (request.method() !== "PUT") return route.fallback();
      writes.push(request.postDataJSON());
      const result = await route.fetch({
        headers: {
          ...request.headers(),
          "x-e2e-settings-fixture": fixture,
          "x-e2e-settings-tier": "pro",
          "x-e2e-provider-validation": "verified",
        },
      });
      expect(result.status()).toBe(200);
      await route.abort("failed");
    },
    { times: 1 },
  );
  await saveButton.click();
  await expect(dialog.getByRole("alert")).toContainText("无法确认");
  await expect(saveButton).toHaveCount(0);
  const reload = dialog.getByRole("button", { name: "重新加载通话方案" });
  await page.route("**/api/user/settings", (route) => route.abort("failed"), { times: 1 });
  await reload.click();
  await expect(dialog.getByRole("alert")).toContainText("没能读取");
  await expect(saveButton).toHaveCount(0);
  await reload.click();
  await expect(dialog.getByRole("radio", { name: platformNames.openrouter })).toBeChecked();
  await expect(platformKey).toHaveValue("");
  await expect(saveButton).toBeEnabled();
  expect(writes).toEqual([
    {
      voice_revision: 0,
      is_custom_mode: true,
      voice_preset: "openrouter",
      platform_key: "lost-canary",
    },
  ]);
});
