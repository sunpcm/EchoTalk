import { expect, test, type Page } from "@playwright/test";

// 主路径：进入练习 → 就绪检查 → 创建会话 → 取 Token → 挂载 Room。
// 信令 WebSocket 由 Playwright 接管，不连接任何真实 LiveKit；只验证客户端视图与请求顺序。

function trackSessionRequests(page: Page) {
  const calls: string[] = [];
  let sessionId: string | null = null;
  let sessionJson: Promise<void> = Promise.resolve();
  page.on("response", (res) => {
    const req = res.request();
    const pathname = new URL(req.url()).pathname;
    if (!pathname.startsWith("/api/sessions") && pathname !== "/api/health/ready") return;
    if (req.method() === "GET" && !pathname.endsWith("/token")) {
      if (pathname !== "/api/health/ready") return;
    }
    calls.push(`${req.method()} ${pathname.replace(/[0-9a-f-]{36}/, ":id")}`);
    if (req.method() === "POST" && pathname === "/api/sessions" && res.status() === 200) {
      sessionJson = res.json().then((body) => {
        sessionId = (body as { id: string }).id;
      });
    }
  });
  return {
    calls,
    getSessionId: async () => {
      await sessionJson;
      return sessionId;
    },
  };
}

async function endSessionForCleanup(page: Page, sessionId: string | null) {
  if (!sessionId) return;
  await page.request.post(`/api/sessions/${sessionId}/end`, {
    headers: { Authorization: "Bearer e2e-dev-token" },
  });
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "AI 英语口语练习" })).toBeVisible();
});

test("starting practice creates one session, fetches a token and shows the connecting view", async ({
  page,
}) => {
  // 信令保持挂起：Room 停留在连接中，不会进入失败态
  await page.routeWebSocket(/.*/, () => {});
  const tracker = trackSessionRequests(page);

  try {
    // 先等待真实“创建会话”成功响应，确认前置健康门禁（call-capabilities / health-ready）
    // 与创建完成后再断言 connecting，避免 5s UI 断言与前置 HTTP 耗时形成结构性竞态。
    const sessionCreated = page.waitForResponse(
      (res) =>
        res.request().method() === "POST" &&
        new URL(res.url()).pathname === "/api/sessions" &&
        res.status() === 200,
    );

    await page
      .getByRole("button", { name: /进入练习/ })
      .first()
      .click();

    await sessionCreated;

    await expect(page.getByText("正在连接...")).toBeVisible();
    await expect(page.getByRole("heading", { name: "AI 英语口语练习" })).toHaveCount(0);

    await expect
      .poll(() => tracker.calls.filter((c) => c === "GET /api/sessions/:id/token").length)
      .toBe(1);
    expect(tracker.calls.filter((c) => c === "POST /api/sessions")).toHaveLength(1);
    // 未连接成功前不得调度 Agent 或结束会话
    expect(tracker.calls.some((c) => c.endsWith("/dispatch"))).toBe(false);
    expect(tracker.calls.some((c) => c.endsWith("/end"))).toBe(false);
    // 顺序：就绪检查先于创建，创建先于取 Token
    const order = [
      "GET /api/health/ready",
      "POST /api/sessions",
      "GET /api/sessions/:id/token",
    ].map((c) => tracker.calls.indexOf(c));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  } finally {
    await endSessionForCleanup(page, await tracker.getSessionId());
  }
});

test("a refused signaling connection stops at the connection-failed view and returns home without retrying", async ({
  page,
}) => {
  await page.routeWebSocket(/.*/, (ws) => {
    void ws.close({ code: 1011, reason: "e2e refused" });
  });
  const tracker = trackSessionRequests(page);

  try {
    await page
      .getByRole("button", { name: /进入练习/ })
      .first()
      .click();

    await expect(page.getByRole("heading", { name: "语音连接已中断，音频已停止" })).toBeVisible({
      timeout: 30_000,
    });
    // 失败后不自动重建会话、不重取 Token、不调度、不结束
    expect(tracker.calls.filter((c) => c === "POST /api/sessions")).toHaveLength(1);
    expect(tracker.calls.filter((c) => c === "GET /api/sessions/:id/token")).toHaveLength(1);
    expect(tracker.calls.some((c) => c.endsWith("/dispatch"))).toBe(false);
    expect(tracker.calls.some((c) => c.endsWith("/end"))).toBe(false);

    await page.getByRole("button", { name: "返回主页" }).click();
    await expect(page.getByRole("heading", { name: "AI 英语口语练习" })).toBeVisible();
    // 既有契约：记录保留在活动会话中，由用户显式恢复或结束；活动行可见 ID 仅展示前 8 位
    const sessionId = (await tracker.getSessionId()) ?? "missing-session-id";
    const sessionRow = page.getByTestId(`active-session-item-${sessionId}`);
    await expect(sessionRow).toBeVisible();
    await expect(sessionRow.getByTestId(`session-mode-${sessionId}`)).toBeVisible();
    await expect(sessionRow.getByTestId(`session-started-at-${sessionId}`)).toBeVisible();
    await expect(page.getByTestId(`session-id-${sessionId}`)).toHaveText(sessionId.slice(0, 8));
    await expect(sessionRow).not.toContainText(sessionId);
    expect(tracker.calls.filter((c) => c === "POST /api/sessions")).toHaveLength(1);
  } finally {
    await endSessionForCleanup(page, await tracker.getSessionId());
  }
});

test("a refused token cancels the same startup without completing a practice", async ({ page }) => {
  await page.route("**/api/sessions/*/token", (route) =>
    route.fulfill({ status: 502, json: { detail: "upstream-detail-canary" } }),
  );
  const tracker = trackSessionRequests(page);

  const created = page.waitForRequest(
    (req) => req.method() === "POST" && new URL(req.url()).pathname === "/api/sessions",
  );
  const cancellation = page.waitForResponse(
    (res) =>
      res.request().method() === "POST" &&
      /^\/api\/sessions\/[0-9a-f-]{36}\/cancel-start$/.test(new URL(res.url()).pathname),
  );

  await page
    .getByRole("button", { name: /进入练习/ })
    .first()
    .click();

  const key = (await created).headers()["idempotency-key"];
  expect(key).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
  const cancelled = await cancellation;
  expect(cancelled.status()).toBe(200);
  expect(cancelled.request().headers()["idempotency-key"]).toBe(key);
  expect(cancelled.request().postData()).toBeNull();
  expect(await cancelled.json()).toMatchObject({
    id: await tracker.getSessionId(),
    status: "cancelled",
  });

  await expect(page.getByText("暂时无法开始练习，请稍后重试。")).toBeVisible();
  await expect(page.getByRole("heading", { name: "AI 英语口语练习" })).toBeVisible();
  // 后端原始 detail 不展示给用户
  await expect(page.getByText("upstream-detail-canary")).toHaveCount(0);

  expect(tracker.calls.filter((c) => c === "POST /api/sessions")).toHaveLength(1);
  expect(tracker.calls.filter((c) => c === "GET /api/sessions/:id/token")).toHaveLength(1);
  expect(tracker.calls.filter((c) => c === "POST /api/sessions/:id/cancel-start")).toHaveLength(1);
  expect(tracker.calls.some((c) => c.endsWith("/end"))).toBe(false);
  expect(tracker.calls.some((c) => c.endsWith("/dispatch"))).toBe(false);

  // 服务端记录已取消，活动会话中不再出现这条记录
  const sessionId = await tracker.getSessionId();
  expect(sessionId).not.toBeNull();
  const detail = await page.request.get(`/api/sessions/${sessionId}`, {
    headers: { Authorization: "Bearer e2e-dev-token" },
  });
  expect(await detail.json()).toMatchObject({ id: sessionId, status: "cancelled" });
  await expect(page.getByTestId(`active-session-item-${sessionId}`)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "重试上次开始" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "新练一次" })).toBeVisible();
});

for (const action of ["重试上次开始", "新练一次"] as const) {
  test(`creation response lost after commit: ${action}`, async ({ page }) => {
    await page.routeWebSocket(/.*/, () => {});
    const ids = new Set<string>();
    const keys: string[] = [];
    const bodies: (string | null)[] = [];
    const tracker = trackSessionRequests(page);
    await page.route("**/api/sessions", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      keys.push(route.request().headers()["idempotency-key"]);
      bodies.push(route.request().postData());
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      ids.add((await response.json()).id);
      if (keys.length === 1) return route.abort();
      await route.fulfill({ response });
    });
    try {
      await page
        .getByRole("button", { name: /进入练习/ })
        .first()
        .click();
      const choice = page.getByRole("button", { name: action, exact: true });
      await expect(choice).toBeVisible({ timeout: 20_000 });
      await expect(page.getByRole("link", { name: "查看活动记录" })).toHaveAttribute(
        "href",
        "#active-sessions-title",
      );
      await expect(page.getByTestId(`active-session-item-${[...ids][0]}`)).toBeVisible();
      expect(keys).toHaveLength(1);
      expect(tracker.calls.some((c) => /token|cancel-start|end/.test(c))).toBe(false);
      await choice.click();
      await expect.poll(() => tracker.calls.filter((c) => c.endsWith("/token")).length).toBe(1);
      expect(keys).toHaveLength(2);
      expect(keys.every((key) => /^[0-9a-f-]{36}$/i.test(key))).toBe(true);
      expect(bodies[1]).toEqual(bodies[0]);
      const expected = action === "新练一次" ? 2 : 1;
      expect(new Set(keys).size).toBe(expected);
      expect(ids.size).toBe(expected);
      expect(tracker.calls.some((c) => /cancel-start|end/.test(c))).toBe(false);
    } finally {
      for (const id of ids) await endSessionForCleanup(page, id);
    }
  });
}

test("lost issued token leaves the active session available after cancel-start conflict", async ({
  page,
}) => {
  const tracker = trackSessionRequests(page);
  await page.route("**/api/sessions/*/token", async (route) => {
    expect((await route.fetch()).status()).toBe(200);
    await route.abort();
  });
  try {
    const conflict = page.waitForResponse("**/api/sessions/*/cancel-start");
    await page
      .getByRole("button", { name: /进入练习/ })
      .first()
      .click();
    expect((await conflict).status()).toBe(409);
    await expect(page.getByRole("link", { name: "查看活动记录" })).toBeVisible();
    await expect(
      page.getByTestId(`active-session-item-${await tracker.getSessionId()}`),
    ).toBeVisible();
    expect(tracker.calls.filter((c) => c.endsWith("/cancel-start"))).toHaveLength(1);
    expect(tracker.calls.filter((c) => c === "POST /api/sessions")).toHaveLength(1);
    expect(tracker.calls.some((c) => c.endsWith("/end"))).toBe(false);
  } finally {
    await endSessionForCleanup(page, await tracker.getSessionId());
  }
});
