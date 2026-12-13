import type { Page } from "@playwright/test";

export async function showEndedSession(page: Page, sessionId: string) {
  const serializedSessionId = JSON.stringify(sessionId);
  const resultKey = `__echotalkEnded_${crypto.randomUUID()}`;
  let firstPageError: Error | undefined;
  const onPageError = (error: Error) => {
    firstPageError ??= error;
  };

  page.on("pageerror", onPageError);
  try {
    await page.addScriptTag({
      type: "module",
      content: `
        import { useAppStore } from "/src/store/appStore.ts";
        const key = ${JSON.stringify(resultKey)};
        try {
          useAppStore.setState({
            appView: "session",
            connectionState: "ended",
            sessionId: ${serializedSessionId},
            token: null,
            wsUrl: null,
            error: null,
            agentError: null,
          });
          globalThis[key] = true;
        } catch (error) {
          globalThis[key] = error instanceof Error ? error.message : String(error);
          throw error;
        }
      `,
    });

    // Loading the tag can finish before the module runs. The pageerror event can
    // also arrive later. Wait for this invocation's result, never an import promise.
    try {
      const ready = await page.waitForFunction((key) => Object.hasOwn(globalThis, key), resultKey, {
        timeout: 5_000,
      });
      await ready.dispose();
    } catch (error) {
      throw firstPageError ?? error;
    }
    const result = await page.evaluate((key) => {
      const state: Record<string, unknown> = globalThis;
      const value = state[key];
      delete state[key];
      return value;
    }, resultKey);

    if (firstPageError) {
      throw firstPageError;
    }
    if (result !== true) {
      throw new Error(typeof result === "string" ? result : "Ended session module did not run");
    }
  } finally {
    page.off("pageerror", onPageError);
  }
}
