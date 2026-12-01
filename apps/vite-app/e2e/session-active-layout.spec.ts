import { expect, test, type Page } from "@playwright/test";
import { zhCN } from "../src/i18n/zh-CN";

const viewports = [
  { width: 390, height: 844, name: "mobile-390" },
  { width: 1280, height: 800, name: "desktop-1280" },
] as const;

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
  const turn = JSON.parse(params.payload);
  if (turn.turn_id === "delayed") return await new Promise((resolve) => { window.__resolveHint = resolve; });
  if (turn.turn_id === "invitation") return JSON.stringify({ turn_id: turn.turn_id, status: "ready", hints: ["I enjoy reading short stories."] });
  return JSON.stringify({ turn_id: turn.turn_id, status: "ready", hints: ["My name is ... and I'm learning English.", "I'm ... Nice to meet you!", "You can call me ..."] });
}};
const room = { localParticipant };
const agent = { sid: "agent-sid", identity: "fixture-agent" };
const timestamp = Date.now();
export function useIsSpeaking() { return window.__fixtureSpeaking ?? false; }

export function useVoiceAssistant() {
  return {
    agent,
    state: "listening",
    audioTrack: null,
    agentTranscriptions: window.__fixtureTeacher ?? [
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
  return { segments: [] };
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

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const measure = (name: string, element: Element) => ({
      name,
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    });
    const room = document.querySelector('[data-testid="livekit-room-container"]');
    const dialogs = Array.from(document.querySelectorAll("dialog, [role='dialog']"));

    return {
      document: measure("document", document.documentElement),
      body: measure("body", document.body),
      room: room ? measure("room", room) : null,
      dialogs: dialogs.map((dialog, index) => measure(`dialog-${index}`, dialog)),
    };
  });

  expect(overflow.document.scrollWidth).toBeLessThanOrEqual(overflow.document.clientWidth + 1);
  expect(overflow.body.scrollWidth).toBeLessThanOrEqual(overflow.body.clientWidth + 1);
  expect(overflow.room).not.toBeNull();
  expect(overflow.room!.scrollWidth).toBeLessThanOrEqual(overflow.room!.clientWidth + 1);
  for (const dialog of overflow.dialogs) {
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth + 1);
  }
}

test.describe("R2-11 会话中界面模块桩布局", () => {
  for (const viewport of viewports) {
    test(`${viewport.name}：主题背景、场景/计时页头、字幕顺序与单实例回答推荐`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await stubLiveKitModule(page);
      const apiWrites = trackApiWrites(page);

      await page.goto("/e2e/fixtures/session-active-stubbed.html");

      await expect(page.getByText(zhCN.conversation.listening, { exact: true })).toBeVisible();
      await expect(page.getByTestId("session-scenario")).toHaveText("Travel Planning");
      await expect(page.getByTestId("session-timer")).toHaveText(/^\d{2}:\d{2}$/);

      const roomContainer = page.getByTestId("livekit-room-container");
      let backgrounds = { room: "", page: "" };
      await expect
        .poll(async () => {
          backgrounds = await roomContainer.evaluate((element) => ({
            room: window.getComputedStyle(element).backgroundColor,
            page: window.getComputedStyle(document.body).backgroundColor,
          }));
          return backgrounds.room === backgrounds.page;
        })
        .toBe(true);
      expect(backgrounds.room).not.toBe("");

      const recommendations = page.getByRole("region", {
        name: zhCN.answerRecommendations.title,
        includeHidden: true,
      });
      await expect(recommendations).toHaveCount(1);
      const status = page.getByText(zhCN.conversation.listening, { exact: true });
      const subtitles = page.getByRole("log", { name: zhCN.chat.title });

      if (viewport.width < 1024) {
        const toggle = page.getByTestId("answer-recs-toggle");
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        await expect(recommendations).toBeHidden();
        expect(
          await page.evaluate(
            () => (window as Window & { __answerHintRpcs?: unknown[] }).__answerHintRpcs ?? [],
          ),
        ).toEqual([]);
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        await expect(recommendations).toBeVisible();

        const statusBox = await status.boundingBox();
        const subtitlesBox = await subtitles.boundingBox();
        const recommendationsBox = await recommendations.boundingBox();

        expect(statusBox).not.toBeNull();
        expect(subtitlesBox).not.toBeNull();
        expect(recommendationsBox).not.toBeNull();
        expect(statusBox!.y).toBeLessThan(subtitlesBox!.y);
        expect(subtitlesBox!.y).toBeLessThan(recommendationsBox!.y);
      } else {
        await expect(recommendations).toBeVisible();

        const statusBox = await status.boundingBox();
        const subtitlesBox = await subtitles.boundingBox();
        const recommendationsBox = await recommendations.boundingBox();

        expect(statusBox).not.toBeNull();
        expect(subtitlesBox).not.toBeNull();
        expect(recommendationsBox).not.toBeNull();
        expect(statusBox!.x + statusBox!.width).toBeLessThanOrEqual(subtitlesBox!.x + 1);
        expect(recommendationsBox!.x + recommendationsBox!.width).toBeLessThanOrEqual(
          subtitlesBox!.x + 1,
        );
      }

      await expect(recommendations.getByRole("button")).toHaveCount(3);
      expect(
        await page.evaluate(
          () => (window as Window & { __answerHintRpcs?: unknown[] }).__answerHintRpcs,
        ),
      ).toEqual([
        {
          destinationIdentity: "fixture-agent",
          method: "echotalk.answer_hints.v1",
          payload: JSON.stringify({ turn_id: "fixture-question", text: "What is your name?" }),
          responseTimeout: 30000,
        },
      ]);
      await expectNoHorizontalOverflow(page);
      expect(apiWrites).toEqual([]);
    });
  }
});

test("实际房间 RPC 桩：隐藏、断点、最新字幕、旧结果及用户开口隔离", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubLiveKitModule(page);
  const apiWrites = trackApiWrites(page);
  await page.goto("/e2e/fixtures/session-active-stubbed.html");
  const toggle = page.getByTestId("answer-recs-toggle");
  const panel = page.getByRole("region", {
    name: zhCN.answerRecommendations.title,
    includeHidden: true,
  });
  const rpcCount = () =>
    page.evaluate(
      () => ((window as Window & { __answerHintRpcs?: unknown[] }).__answerHintRpcs ?? []).length,
    );
  const updateTeacher = (id: string, text: string, final: boolean) =>
    page.evaluate(
      ({ id, text, final }) => {
        const w = window as Window & { __fixtureTeacher?: unknown[] };
        w.__fixtureTeacher = [{ id, text, final, firstReceivedTime: Date.now() }];
        window.dispatchEvent(new Event("fixture-livekit-update"));
      },
      { id, text, final },
    );
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toBeHidden();
  expect(await rpcCount()).toBe(0);

  await updateTeacher("delayed", "Tell me about your hobbies", true);
  expect(await rpcCount()).toBe(0);
  // Without a mobile click, resizing to the desktop reveals the panel and requests the latest caption.
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(panel.getByText(zhCN.answerRecommendations.loading)).toBeVisible();
  await expect.poll(rpcCount).toBe(1);

  await updateTeacher("invitation", "Tell me another", false);
  await expect(panel.getByText(zhCN.answerRecommendations.waiting)).toBeVisible();
  await page.evaluate(() => {
    const w = window as Window & { __resolveHint?: (value: string) => void };
    if (!w.__resolveHint) throw new Error("Expected an outstanding RPC");
    w.__resolveHint(
      JSON.stringify({ turn_id: "delayed", status: "ready", hints: ["Stale answer"] }),
    );
  });
  await expect(panel.getByText("Stale answer")).toHaveCount(0);
  await updateTeacher("invitation", "Tell me another story", true);
  await expect(panel.getByText("I enjoy reading short stories.")).toBeVisible();
  expect(await rpcCount()).toBe(2);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel).toBeHidden();
  await toggle.click();
  await expect(panel.getByText("I enjoy reading short stories.")).toBeVisible();
  expect(await rpcCount()).toBe(2);
  await page.evaluate(() => {
    (window as Window & { __fixtureSpeaking?: boolean }).__fixtureSpeaking = true;
    window.dispatchEvent(new Event("fixture-livekit-update"));
  });
  await expect(panel.getByText(zhCN.answerRecommendations.waiting)).toBeVisible();
  await page.evaluate(() => {
    (window as Window & { __fixtureSpeaking?: boolean }).__fixtureSpeaking = false;
    window.dispatchEvent(new Event("fixture-livekit-update"));
  });
  await expect(panel.getByText(zhCN.answerRecommendations.waiting)).toBeVisible();
  expect(await rpcCount()).toBe(2);
  expect(apiWrites).toEqual([]);
});
