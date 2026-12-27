import { expect, test, type Page } from "@playwright/test";
import { zhCN } from "../src/i18n/zh-CN";

const SESSION_FIXTURE = "/e2e/fixtures/session-active-stubbed.html";
const RECOMMENDATION_TEXT = "My name is ... and I'm learning English.";

async function stubLiveKitModule(page: Page): Promise<void> {
  await page.route("**/@livekit_components-react.js*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: `
export function useConnectionState() {
  return "connected";
}

const localParticipant = { sid: "local-sid", identity: "fixture-user", performRpc: async (params) => {
  (window.__answerHintRpcs ??= []).push(params);
  return JSON.stringify({ turn_id: JSON.parse(params.payload).turn_id, status: "ready", hints: ["My name is ... and I'm learning English.", "I'm ... Nice to meet you!", "You can call me ..."] });
}};
const room = { localParticipant };
const agent = { sid: "agent-sid", identity: "fixture-agent" };
const timestamp = Date.now();
export function useIsSpeaking() { return false; }

export function useVoiceAssistant() {
  return {
    agent,
    state: "listening",
    audioTrack: null,
    agentTranscriptions: [
      {
        id: "fixture-question",
        text: "What is your name?",
        final: true,
        firstReceivedTime: timestamp,
      },
    ],
  };
}

export function useRoomContext() {
  return room;
}

export function useDataChannel() {}

export function useLocalParticipant() {
  return { localParticipant, microphoneTrack: null };
}

export function useTrackTranscription() {
  return {
    segments: window.__fixtureTranscript ?? [
      {
        id: "fixture-transcript",
        text: "I want to practice English.",
        final: true,
        firstReceivedTime: timestamp - 1000,
      },
    ],
  };
}

export function BarVisualizer() {
  return null;
}

export function VoiceAssistantControlBar() {
  return null;
}
`,
    });
  });
}

function trackApiWrites(page: Page): string[] {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/api/") &&
      ["POST", "PUT", "PATCH", "DELETE"].includes(request.method())
    ) {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });
  return writes;
}

async function stubClipboard(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const copied: string[] = [];
    const testWindow = window as Window & { __copiedRecommendations?: string[] };
    testWindow.__copiedRecommendations = copied;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copied.push(text);
        },
      },
    });
  });
}

async function openSession(page: Page, width = 1280, height = 800): Promise<void> {
  await page.setViewportSize({ width, height });
  await stubLiveKitModule(page);
  await stubClipboard(page);
  await page.goto(SESSION_FIXTURE);
  await expect(page.getByText(zhCN.conversation.listening, { exact: true })).toBeVisible();
  await expect(page.getByTestId("session-scenario")).toHaveText("Travel Planning");
}

function recommendationRegion(page: Page) {
  return page.getByRole("region", {
    name: zhCN.answerRecommendations.title,
    includeHidden: true,
  });
}

function recommendationToggle(page: Page) {
  return page.getByTestId("answer-recs-toggle");
}

function transcriptFoldToggle(page: Page) {
  return page.locator(".practice-transcript__fold");
}

async function expectTranscriptFolded(page: Page, folded: boolean): Promise<void> {
  const log = page.getByRole("log", { name: zhCN.chat.title });
  const turns = log.locator("article");

  await expect(turns).toHaveCount(2);
  await expect(transcriptFoldToggle(page)).toHaveAttribute(
    "aria-expanded",
    folded ? "false" : "true",
  );
  if (folded) {
    await expect(turns.first()).toBeHidden();
  } else {
    await expect(turns.first()).toBeVisible();
  }
  await expect(turns.last()).toBeVisible();
  await expect(turns.last()).toHaveAttribute("aria-current", "true");
}

async function expectNarrowOrder(page: Page): Promise<void> {
  const statusBox = await page
    .getByText(zhCN.conversation.listening, { exact: true })
    .boundingBox();
  const subtitlesBox = await page.getByRole("log", { name: zhCN.chat.title }).boundingBox();
  const recommendationsBox = await recommendationRegion(page).boundingBox();

  expect(statusBox).not.toBeNull();
  expect(subtitlesBox).not.toBeNull();
  expect(recommendationsBox).not.toBeNull();
  expect(statusBox!.y).toBeLessThan(subtitlesBox!.y);
  expect(subtitlesBox!.y).toBeLessThan(recommendationsBox!.y);
}

async function expectWideTwoColumnLayout(page: Page): Promise<void> {
  const statusBox = await page
    .getByText(zhCN.conversation.listening, { exact: true })
    .boundingBox();
  const subtitlesBox = await page.getByRole("log", { name: zhCN.chat.title }).boundingBox();
  const recommendationsBox = await recommendationRegion(page).boundingBox();

  expect(statusBox).not.toBeNull();
  expect(subtitlesBox).not.toBeNull();
  expect(recommendationsBox).not.toBeNull();
  expect(statusBox!.x + statusBox!.width).toBeLessThanOrEqual(subtitlesBox!.x + 1);
  expect(recommendationsBox!.x + recommendationsBox!.width).toBeLessThanOrEqual(
    subtitlesBox!.x + 1,
  );
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const measure = (name: string, element: Element) => ({
      name,
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    });
    const room = document.querySelector('[data-testid="livekit-room-container"]');
    const layout = document.querySelector(".session-layout");

    return {
      document: measure("document", document.documentElement),
      body: measure("body", document.body),
      room: room ? measure("room", room) : null,
      layout: layout ? measure("layout", layout) : null,
    };
  });

  expect(overflow.room).not.toBeNull();
  expect(overflow.layout).not.toBeNull();
  for (const measurement of [overflow.document, overflow.body, overflow.room!, overflow.layout!]) {
    expect(measurement.scrollWidth, `${measurement.name} horizontal overflow`).toBeLessThanOrEqual(
      measurement.clientWidth + 1,
    );
  }
}

async function expectVisibleControlsAreReachable(page: Page): Promise<void> {
  const controls = await page.locator(".session-layout button").evaluateAll((buttons) => {
    const viewportWidth = document.documentElement.clientWidth;
    return buttons.flatMap((button) => {
      const rect = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      if (
        rect.width === 0 ||
        rect.height === 0 ||
        style.visibility === "hidden" ||
        style.display === "none"
      ) {
        return [];
      }
      return [
        {
          name: (button.getAttribute("aria-label") || button.textContent || "").trim(),
          left: rect.left,
          right: rect.right,
          width: rect.width,
          height: rect.height,
          viewportWidth,
        },
      ];
    });
  });

  expect(controls.length).toBeGreaterThan(0);
  for (const control of controls) {
    expect(control.left, `${control.name} left edge`).toBeGreaterThanOrEqual(-1);
    expect(control.right, `${control.name} right edge`).toBeLessThanOrEqual(
      control.viewportWidth + 1,
    );
    expect(control.width, `${control.name} width`).toBeGreaterThanOrEqual(43.5);
    expect(control.height, `${control.name} height`).toBeGreaterThanOrEqual(43.5);
  }
}

test.describe("CP-05 会话界面动态桌面与键盘", () => {
  test("宽屏、紧邻断点与窄屏往返时保持布局模式和推荐展开状态", async ({ page }) => {
    const apiWrites = trackApiWrites(page);
    await openSession(page);

    const recommendations = recommendationRegion(page);
    const toggle = recommendationToggle(page);
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(recommendations).toBeHidden();
    await toggle.click();
    await expect(recommendations).toBeVisible();
    await expectWideTwoColumnLayout(page);
    await toggle.click();

    await page.setViewportSize({ width: 1023, height: 800 });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(recommendations).toBeHidden();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(recommendations).toBeVisible();
    await expectNarrowOrder(page);

    await page.setViewportSize({ width: 1024, height: 800 });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(recommendations).toBeVisible();
    await expectWideTwoColumnLayout(page);

    await page.setViewportSize({ width: 1280, height: 800 });
    await expectWideTwoColumnLayout(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expectNarrowOrder(page);
    await expectNoHorizontalOverflow(page);
    expect(apiWrites).toEqual([]);
  });

  test("根字号 200% 后再缩放仍无水平溢出且关键按钮保持在视口内", async ({ page }) => {
    const apiWrites = trackApiWrites(page);
    await openSession(page);

    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize))
      .toBe("32px");
    await expectNoHorizontalOverflow(page);
    await expectVisibleControlsAreReachable(page);
    await recommendationToggle(page).click();
    await expectWideTwoColumnLayout(page);
    await expectNoHorizontalOverflow(page);
    await expectVisibleControlsAreReachable(page);
    await recommendationToggle(page).click();

    await page.setViewportSize({ width: 800, height: 800 });
    const toggle = recommendationToggle(page);
    await expect(toggle).toBeVisible();
    await toggle.click();
    await expect(recommendationRegion(page)).toBeVisible();
    await expectNarrowOrder(page);
    await expectNoHorizontalOverflow(page);
    await expectVisibleControlsAreReachable(page);

    await page.setViewportSize({ width: 390, height: 844 });
    await expectNarrowOrder(page);
    await expectNoHorizontalOverflow(page);
    await expectVisibleControlsAreReachable(page);
    expect(apiWrites).toEqual([]);
  });

  test("键盘可到达并激活推荐开关与推荐按钮", async ({ page, browserName }) => {
    const apiWrites = trackApiWrites(page);
    await openSession(page, 390, 844);

    const tabKey = browserName === "webkit" ? "Alt+Tab" : "Tab";
    const endButton = page.getByRole("button", { name: zhCN.conversation.endButton });
    const foldToggle = transcriptFoldToggle(page);
    const toggle = recommendationToggle(page);

    await page.locator("body").click({ position: { x: 1, y: 1 } });
    await page.keyboard.press(tabKey);
    await expect(endButton).toBeFocused();
    await page.keyboard.press(tabKey);
    await expect(foldToggle).toBeFocused();
    await page.keyboard.press("Enter");
    await expectTranscriptFolded(page, true);
    await page.keyboard.press(tabKey);
    await expect(toggle).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(recommendationRegion(page)).toBeVisible();

    const firstRecommendation = page.getByRole("button", {
      name: `复制推荐回答 1: ${RECOMMENDATION_TEXT}`,
    });
    await expect(firstRecommendation).toBeVisible();
    await page.keyboard.press(tabKey);
    await expect(firstRecommendation).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(firstRecommendation.getByText(zhCN.answerRecommendations.copied)).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as Window & { __copiedRecommendations?: string[] }).__copiedRecommendations ??
            [],
        ),
      )
      .toEqual([RECOMMENDATION_TEXT]);
    expect(apiWrites).toEqual([]);
  });

  test("缩放时当前仍可见控件的键盘焦点和推荐展开状态保持", async ({ page, browserName }) => {
    const apiWrites = trackApiWrites(page);
    await openSession(page, 390, 844);

    const tabKey = browserName === "webkit" ? "Alt+Tab" : "Tab";
    const foldToggle = transcriptFoldToggle(page);
    const toggle = recommendationToggle(page);
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    await page.keyboard.press(tabKey);
    await page.keyboard.press(tabKey);
    await expect(foldToggle).toBeFocused();
    await page.keyboard.press("Space");
    await expectTranscriptFolded(page, true);
    await page.keyboard.press(tabKey);
    await expect(toggle).toBeFocused();
    await page.keyboard.press("Enter");

    const firstRecommendation = page.getByRole("button", {
      name: `复制推荐回答 1: ${RECOMMENDATION_TEXT}`,
    });
    await expect(firstRecommendation).toBeVisible();
    await page.keyboard.press(tabKey);
    await expect(firstRecommendation).toBeFocused();

    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(firstRecommendation).toBeVisible();
    await expect(firstRecommendation).toBeFocused();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expectWideTwoColumnLayout(page);

    await page.setViewportSize({ width: 1023, height: 800 });
    await expect(firstRecommendation).toBeVisible();
    await expect(firstRecommendation).toBeFocused();
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expectNarrowOrder(page);
    await expectNoHorizontalOverflow(page);
    expect(apiWrites).toEqual([]);
  });

  test("动态缩放、字号与推荐交互不产生隐式 API 写请求", async ({ page }) => {
    const apiWrites = trackApiWrites(page);
    await openSession(page);

    for (const viewport of [
      { width: 1024, height: 800 },
      { width: 1023, height: 800 },
      { width: 1280, height: 800 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await expectNoHorizontalOverflow(page);
    }

    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    const toggle = recommendationToggle(page);
    await expect(toggle).toBeVisible();
    await toggle.click();
    await expect(recommendationRegion(page)).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(recommendationRegion(page)).toBeVisible();
    expect(
      await page.evaluate(
        () => (window as Window & { __answerHintRpcs?: unknown[] }).__answerHintRpcs?.length,
      ),
    ).toBe(1);
    expect(apiWrites).toEqual([]);
  });
});

async function setTranscript(page: Page, count: number) {
  await page.evaluate((count) => {
    const w = window as Window & { __fixtureTranscript?: unknown[] };
    w.__fixtureTranscript = Array.from({ length: count }, (_, i) => ({
      id: `turn-${i}`,
      text: `Transcript ${i}: ${"We practice speaking English every day. ".repeat(3)}`,
      final: true,
      firstReceivedTime: i,
    }));
    window.dispatchEvent(new Event("fixture-livekit-update"));
  }, count);
  // The fixture supplies the same stream to both track subscriptions.
  await expect(page.getByRole("log").locator("article")).toHaveCount(count * 2);
}

test("手机上展开转录时，五轮和长对话的回答提示入口与结束按钮都在首屏", async ({ page }) => {
  await openSession(page, 390, 844);
  // Match App's inline padding and reserve the real control bar height in the offline fixture.
  await page.addStyleTag({
    content: `
      [data-testid="fixture-surface"] { padding-inline: 1rem; }
      .practice-session__audio-controls { min-height: var(--control-bar-height, 69px); }
    `,
  });
  const toggle = recommendationToggle(page);
  const cost = page.locator("#answer-recommendations-cost");
  const end = page.getByRole("button", { name: zhCN.conversation.endButton });
  const log = page.getByRole("log", { name: zhCN.chat.title });
  for (const count of [2, 5, 45]) {
    await setTranscript(page, count);
    await expect(transcriptFoldToggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toBeInViewport({ ratio: 1 });
    await expect(end).toBeInViewport({ ratio: 1 });
    await expect(cost).toBeVisible();
    // Exclude the fixture disclaimer. Allow 59px and 34px for top and bottom safe areas.
    const contentHeight = await cost.evaluate((notice) => {
      const room = notice.closest(".lk-room-container")!;
      return notice.getBoundingClientRect().bottom - room.getBoundingClientRect().top;
    });
    expect(contentHeight).toBeLessThanOrEqual(844 - 59 - 34);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await expect
      .poll(() => log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
      .toBeLessThanOrEqual(2);
  }
  await toggle.click();
  await expect(recommendationRegion(page).getByRole("button")).toHaveCount(3);
});

test("长转录独立滚动：布局稳定、跟随、历史及折叠", async ({ page }) => {
  const apiWrites = trackApiWrites(page);
  await openSession(page);
  await expect(recommendationToggle(page)).toHaveAttribute("aria-expanded", "false");
  await recommendationToggle(page).click();
  await expect(recommendationRegion(page).getByRole("button")).toHaveCount(3);

  const log = page.getByRole("log", { name: zhCN.chat.title });
  const endButton = page.getByRole("button", { name: zhCN.conversation.endButton });
  const append = (count: number) => setTranscript(page, count);
  const geometry = () =>
    page.evaluate(() => {
      const measure = (selector: string) => {
        const rect = document.querySelector(selector)!.getBoundingClientRect();
        return [rect.x + window.scrollX, rect.y + window.scrollY, rect.width, rect.height];
      };
      return [
        ...measure(".practice-session__status"),
        ...measure(".practice-session__controls"),
        ...measure(".practice-session__end"),
        ...measure(".session-layout__recommendations"),
        ...measure(".practice-transcript__header"),
        ...measure(".practice-transcript__log"),
        document.documentElement.scrollHeight,
      ];
    });
  const expectDesktopPanelHeight = async () => {
    // Fixture has its own disclaimer, so measure the product card itself, not its viewport position.
    // At normal desktop font size and zero safe-area insets: App 3rem + session p-6 = 6rem.
    const { height, expected } = await page.locator(".practice-transcript").evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      expected:
        window.innerHeight - 6 * parseFloat(getComputedStyle(document.documentElement).fontSize),
    }));
    expect(Math.abs(height - expected)).toBeLessThanOrEqual(1);
  };
  await expectDesktopPanelHeight();
  const baseline = await geometry();
  const expectStableLayout = async () => {
    const current = await geometry();
    for (const [index, value] of current.entries()) {
      expect(Math.abs(value - baseline[index]!), `geometry dimension ${index}`).toBeLessThanOrEqual(
        1,
      );
    }
  };
  const scrollMetrics = () =>
    log.evaluate((element) => ({
      top: element.scrollTop,
      remaining: element.scrollHeight - element.clientHeight - element.scrollTop,
      overflow: element.scrollHeight - element.clientHeight,
    }));
  const expectFollowing = async () => {
    await expect.poll(async () => (await scrollMetrics()).remaining).toBeLessThanOrEqual(2);
    await expect
      .poll(() =>
        log.evaluate((element) => {
          const latest = element.querySelector('[aria-current="true"]')!.getBoundingClientRect();
          const bounds = element.getBoundingClientRect();
          return latest.top < bounds.bottom && latest.bottom <= bounds.bottom + 1;
        }),
      )
      .toBe(true);
  };

  await append(40);
  await expect.poll(async () => (await scrollMetrics()).overflow).toBeGreaterThan(500);
  await expectFollowing();
  await expectStableLayout();
  await append(80);
  await expectFollowing();
  await expectStableLayout();

  await log.focus();
  await expect(log).toBeFocused();
  await log.evaluate((element) => (element.scrollTop = 0));
  await expect.poll(async () => (await scrollMetrics()).top).toBeLessThanOrEqual(2);
  // Wait for the actual scroll event to update the component's follow state.
  await log.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const historyTop = (await scrollMetrics()).top;
  await append(100);
  expect(Math.abs((await scrollMetrics()).top - historyTop)).toBeLessThanOrEqual(2);
  await expectStableLayout();
  await log.evaluate((element) => (element.scrollTop = element.scrollHeight));
  await expectFollowing();
  await log.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await append(120);
  await expectFollowing();

  await log.evaluate((element) => (element.scrollTop = 0));
  await expect.poll(async () => (await scrollMetrics()).top).toBeLessThanOrEqual(2);
  await transcriptFoldToggle(page).click();
  await expect(log.locator("article:visible")).toHaveCount(1);
  await expectFollowing();
  await append(121);
  await expect(log.locator("article:visible")).toHaveCount(1);
  await expectFollowing();
  await transcriptFoldToggle(page).click();
  await expect(log.locator("article:visible")).toHaveCount(242);
  await expectFollowing();
  await expectStableLayout();

  for (const viewport of [
    { width: 1104, height: 800 },
    { width: 1104, height: 400 },
    { width: 390, height: 844 },
    { width: 320, height: 400 },
  ]) {
    await page.setViewportSize(viewport);
    if (viewport.width < 1024) {
      const toggle = recommendationToggle(page);
      if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
      await expectNarrowOrder(page);
    } else {
      await expectWideTwoColumnLayout(page);
      if (viewport.height === 800) await expectDesktopPanelHeight();
    }
    await expectNoHorizontalOverflow(page);
    await expectVisibleControlsAreReachable(page);
    await endButton.scrollIntoViewIfNeeded();
    await expect(endButton).toBeInViewport({ ratio: 1 });
  }

  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  await page.setViewportSize({ width: 390, height: 400 });
  await expectNoHorizontalOverflow(page);
  await expectNarrowOrder(page);
  await expectVisibleControlsAreReachable(page);
  await endButton.scrollIntoViewIfNeeded();
  await expect(endButton).toBeInViewport({ ratio: 1 });
  expect(apiWrites).toEqual([]);
});
