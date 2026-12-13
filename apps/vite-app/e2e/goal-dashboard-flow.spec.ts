import { expect, test, type Page } from "@playwright/test";
import { zhCN } from "../src/i18n/zh-CN";
import { getZonedWeekWindows } from "../src/lib/localDayWindow";

const session = {
  id: "82451801-3149-4444-8111-113444443333",
  mode: "scenario",
  started_at: "2026-12-10T04:00:00Z",
  ended_at: null,
  status: "active",
};
const sessionPath = `/api/sessions/${session.id}`;

test.use({ timezoneId: "Asia/Singapore" });

async function prepareStartup(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      writable: true,
      value: async () => {
        throw new Error("Media disabled for dashboard tests");
      },
    });
  });
  // 保留真实的启动、凭据发布及 RoomSession，只在 LiveKit 边界记录连接意图。
  await page.route("**/@livekit_components-react.js*", async (route) => {
    await route.fulfill({
      contentType: "application/javascript",
      body: `
        export function LiveKitRoom({ connect, audio }) {
          return JSON.stringify({ connect, audio, dialog: !!document.querySelector("dialog[open]") });
        }
        export function RoomAudioRenderer() {}
        export function useRoomContext() {}
        export function useConnectionState() {}
        export function useDataChannel() {}
        export function useLocalParticipant() {}
        export function useTrackTranscription() {}
        export function useVoiceAssistant() {}
        export function useIsSpeaking() {}
        export function BarVisualizer() {}
        export function VoiceAssistantControlBar() {}
      `,
    });
  });
  const downstream: string[] = [];
  const detail = { ...session, user_id: "synthetic", transcripts: [] };
  await page.route("**/api/sessions/active", (route) =>
    route.fulfill({ json: { items: [session], next_cursor: null } }),
  );
  await page.route(`**${sessionPath}`, (route) => route.fulfill({ json: detail }));
  await page.route("**/api/sessions", (route) => {
    downstream.push(route.request().method());
    return route.fulfill({ json: detail });
  });
  await page.route(`**${sessionPath}/token`, (route) => {
    downstream.push("token");
    return route.fulfill({ json: { token: "synthetic", ws_url: "wss://room.invalid" } });
  });

  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let checks = 0;
  await page.route("**/api/health/ready", async (route) => {
    if (++checks === 1) await gate;
    await route.fulfill({ json: { status: "ready" } });
  });
  await page.goto("/");
  const settings = page.getByRole("button", { name: zhCN.settings.title, exact: true });
  const start = page
    .getByRole("button", { name: new RegExp(zhCN.dashboard.enterPractice) })
    .first();
  return { settings, start, downstream, release, checks: () => checks };
}

for (const mode of ["start", "resume"]) {
  test(`${mode} 就绪检查延迟时设置不可打开，放行后仅在无对话框时连接`, async ({ page }) => {
    const flow = await prepareStartup(page);
    if (mode === "resume") {
      await page.getByTestId(`resume-session-button-${session.id}`).click();
      await page.getByTestId(`confirm-resume-button-${session.id}`).click();
    } else {
      await flow.start.click();
    }
    await expect.poll(flow.checks).toBe(1);
    await expect(flow.settings).toBeDisabled();
    await flow.settings.evaluate((button: HTMLButtonElement) => button.click());
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByTestId("cancel-dashboard-startup")).toBeVisible();
    expect(flow.downstream).toEqual([]);
    flow.release();
    await expect(
      page.getByText(JSON.stringify({ connect: true, audio: true, dialog: false }), {
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(flow.downstream).toEqual(mode === "resume" ? ["token"] : ["POST", "token"]);
  });
}

test("取消启动后可进设置，旧就绪成功不能续跑，需显式重试", async ({ page }) => {
  const flow = await prepareStartup(page);
  await flow.start.click();
  await expect.poll(flow.checks).toBe(1);
  await page.getByTestId("cancel-dashboard-startup").click();
  await flow.settings.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  const response = page.waitForResponse("**/api/health/ready");
  flow.release();
  await (await response).finished();
  await page.getByRole("button", { name: zhCN.settings.closeAriaLabel }).click();
  await expect(flow.start).toBeEnabled();
  expect(flow.downstream).toEqual([]);
  expect(flow.checks()).toBe(1);
  await flow.start.click();
  await expect(
    page.getByText(JSON.stringify({ connect: true, audio: true, dialog: false }), { exact: true }),
  ).toBeVisible();
  expect(flow.checks()).toBe(2);
  expect(flow.downstream).toEqual(["POST", "token"]);
});

async function prepareProgress(page: Page, delayedEnd?: Promise<void>) {
  await page.clock.setFixedTime(new Date("2026-12-10T04:10:00Z"));
  const days = getZonedWeekWindows("2026-12-10", "Asia/Singapore");
  const completed = { ...session, ended_at: "2026-12-10T04:05:00Z", status: "completed" };
  let ends = 0;
  let done = false;
  let activeReadsAfterEnd = 0;
  await page.route("**/api/sessions/active", (route) => {
    if (done) activeReadsAfterEnd++;
    return route.fulfill({ json: { items: done ? [] : [session], next_cursor: null } });
  });
  await page.route(`**${sessionPath}/end`, async (route) => {
    expect(route.request().method()).toBe("POST");
    ends++;
    if (delayedEnd) await delayedEnd;
    else if (ends === 1) return route.fulfill({ status: 503, json: { detail: "synthetic" } });
    done = true;
    return route.fulfill({ json: { ...completed, user_id: "synthetic", transcripts: [] } });
  });
  await page.route("**/api/sessions/weekly-progress?*", (route) =>
    route.fulfill({
      json: {
        days: days.map((day, i) => ({ ...day, completed_sessions: done && i === 6 ? 1 : 0 })),
      },
    }),
  );
  await page.route("**/api/sessions/daily-progress?*", (route) =>
    route.fulfill({ json: { completed_sessions: done ? 1 : 0, total_turns: done ? 4 : 0 } }),
  );
  await page.route("**/api/sessions?*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    const today = query.get("start") === days[6].start && query.get("end") === days[6].end;
    return route.fulfill({ json: { items: done && today ? [completed] : [], next_cursor: null } });
  });
  await page.goto("/");
  const week = page.getByTestId("weekly-progress");
  const buttons = week.getByRole("list", { name: zhCN.weeklyProgress.dayList }).getByRole("button");
  const today = buttons.nth(6);
  const progress = page.getByRole("progressbar", { name: zhCN.dashboard.turnsGoal });
  const dailyRow = page.getByTestId(`daily-session-item-${session.id}`);
  const historyRow = page.getByTestId(`weekly-session-${session.id}`);
  await expect(week.getByText(zhCN.weeklyProgress.empty)).toBeVisible();
  await expect(progress).toHaveAttribute("aria-valuenow", "0");
  await page.getByTestId(`end-session-button-${session.id}`).click();
  await page.getByTestId(`confirm-end-button-${session.id}`).click();
  return {
    week,
    buttons,
    today,
    progress,
    dailyRow,
    historyRow,
    ends: () => ends,
    activeReadsAfterEnd: () => activeReadsAfterEnd,
  };
}

test("结束失败不加数，成功后周、日、历史立即一致，切日返回仍一致", async ({ page }) => {
  const { week, buttons, today, progress, dailyRow, historyRow, ends } =
    await prepareProgress(page);
  await expect(page.getByTestId(`end-error-${session.id}`)).toBeVisible();
  await expect(today).toHaveAccessibleName("2026-12-10，已完成会话 0 次");
  await expect(progress).toHaveAttribute("aria-valuenow", "0");
  await expect(dailyRow).toHaveCount(0);
  await expect(historyRow).toHaveCount(0);
  await page.getByTestId(`retry-end-button-${session.id}`).click();
  await expect(page.getByTestId(`active-session-item-${session.id}`)).toHaveCount(0);
  await expect(today).toHaveAccessibleName("2026-12-10，已完成会话 1 次");
  await expect(progress).toHaveAttribute("aria-valuenow", "4");
  await expect(dailyRow).toBeVisible();
  await expect(historyRow).toBeVisible();
  await buttons.nth(5).click();
  await expect(week.getByText(zhCN.weeklyProgress.empty)).toBeVisible();
  await expect(historyRow).toHaveCount(0);
  await today.click();
  await expect(today).toHaveAccessibleName("2026-12-10，已完成会话 1 次");
  await expect(historyRow).toBeVisible();
  await expect(dailyRow).toBeVisible();
  expect(ends()).toBe(2);
});

function holdResponse() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
}

test("结束响应迟于文档页往返，当前首页同步活动、日、周和明细且只提交一次", async ({ page }) => {
  const { gate, release } = holdResponse();
  const flow = await prepareProgress(page, gate);
  const resumeRequests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if ([sessionPath, "/api/health/ready", `${sessionPath}/token`].includes(path))
      resumeRequests.push(path);
  });
  const activeRow = page.getByTestId(`active-session-item-${session.id}`);
  try {
    await expect.poll(flow.ends).toBe(1);
    await page.getByRole("heading", { name: zhCN.docChat.dashboardEntry }).click();
    await expect(flow.week).toHaveCount(0);
    await page.getByTestId("doc-chat-back-button").click();
    await expect(activeRow).toBeVisible();
    const resume = page.getByTestId(`resume-session-button-${session.id}`);
    await expect(resume).toBeDisabled();
    await resume.evaluate((button: HTMLButtonElement) => button.click());
    await expect(page.getByTestId(`resume-confirm-panel-${session.id}`)).toHaveCount(0);
    await expect(flow.progress).toHaveAttribute("aria-valuenow", "0");
    await expect(flow.today).toHaveAccessibleName("2026-12-10，已完成会话 0 次");
    await expect(flow.week.getByText(zhCN.weeklyProgress.empty)).toBeVisible();
  } finally {
    release();
  }

  await expect(activeRow).toHaveCount(0);
  await expect.poll(flow.activeReadsAfterEnd).toBe(1);
  await expect(flow.progress).toHaveAttribute("aria-valuenow", "4");
  await expect(flow.today).toHaveAccessibleName("2026-12-10，已完成会话 1 次");
  await expect(flow.dailyRow).toBeVisible();
  await expect(flow.historyRow).toBeVisible();
  expect(flow.ends()).toBe(1);
  expect(resumeRequests).toEqual([]);
});

test("结束成功遇到新练习启动，取消后迟到的活动列表只显示其他会话", async ({ page }) => {
  const end = holdResponse();
  const active = holdResponse();
  const ready = holdResponse();
  const other = { ...session, id: "78901234-3149-4444-8111-113444443333" };
  const flow = await prepareProgress(page, end.gate);
  let reads = 0;
  let checks = 0;
  let creates = 0;
  try {
    await expect.poll(flow.ends).toBe(1);
    await page.getByRole("heading", { name: zhCN.docChat.dashboardEntry }).click();
    await expect(flow.week).toHaveCount(0);
    await page.route("**/api/sessions/active", async (route) => {
      reads++;
      await active.gate;
      await route.fulfill({ json: { items: [session, other], next_cursor: null } });
    });
    await page.route("**/api/health/ready", async (route) => {
      checks++;
      await ready.gate;
      await route.fulfill({ json: { status: "ready" } });
    });
    await page.route("**/api/sessions", (route) => {
      creates++;
      return route.abort();
    });
    await page.getByTestId("doc-chat-back-button").click();
    await expect.poll(() => reads).toBe(1);
    await expect(flow.week.getByText(zhCN.weeklyProgress.empty)).toBeVisible();
    await page
      .getByRole("button", { name: new RegExp(zhCN.dashboard.enterPractice) })
      .first()
      .click();
    await expect.poll(() => checks).toBe(1);
    end.release();
    await expect(flow.dailyRow).toBeVisible();
    await expect(flow.historyRow).toBeVisible();
    await page.getByTestId("cancel-dashboard-startup").click();
    const response = page.waitForResponse("**/api/health/ready");
    ready.release();
    await (await response).finished();
    active.release();
    await expect(page.getByTestId(`resume-session-button-${other.id}`)).toBeEnabled();
    await expect(page.getByTestId(`active-session-item-${session.id}`)).toHaveCount(0);
    expect(reads).toBe(1);
    expect(checks).toBe(1);
    expect(creates).toBe(0);
    expect(flow.ends()).toBe(1);
  } finally {
    end.release();
    active.release();
    ready.release();
  }
});
