// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "@/lib/api";
import * as auth from "@/lib/auth";
import { createDashboardProgress } from "@/data/dashboard-progress";
import { useAppStore } from "./appStore";
import type { WebLifecycleEvent } from "@/platform";
import { fingerprint } from "./conversationRetry";

const { listeners, lifecycle } = vi.hoisted(() => ({
  listeners: new Set<(snapshot: auth.AuthSnapshot) => void>(),
  lifecycle: new Set<(event: WebLifecycleEvent) => void>(),
}));

vi.mock("@/lib/auth", () => ({
  getAuthSnapshot: vi.fn(),
  getAccessToken: vi.fn(),
  getAuthRevision: vi.fn(),
  arePrincipalsEqual: (a: auth.AuthPrincipal, b: auth.AuthPrincipal) =>
    a?.subject === b?.subject && a?.issuer === b?.issuer,
  subscribeAuthSnapshot: (callback: (snapshot: auth.AuthSnapshot) => void) => {
    listeners.add(callback);
    return () => listeners.delete(callback);
  },
}));
vi.mock("@/platform", () => ({
  detectPlatform: () => "web",
  getApiBaseUrl: () => "https://synthetic.invalid",
  createLifecycleAdapter: () => ({
    subscribe: (callback: (event: WebLifecycleEvent) => void) => {
      lifecycle.add(callback);
      return () => lifecycle.delete(callback);
    },
    getSnapshot: () => ({ visibility: "visible", online: true }),
    dispose: vi.fn(),
  }),
}));
vi.mock("@/lib/api", async (load) => {
  const { ApiError } = await load<typeof api>();
  return {
    ApiError,
    getCallCapabilities: vi.fn(),
    checkHealthReady: vi.fn(),
    createSession: vi.fn(),
    getSessionToken: vi.fn(),
    cancelSessionStart: vi.fn(),
    endSession: vi.fn(),
  };
});

const current = useAppStore.getState;
const owner = { issuer: "issuer", subject: "A" };
const record = {
  id: "2fe151de-38ec-4bf1-bf65-aaf0b062d267",
  mode: "free_talk",
  status: "active",
  ended_at: null,
} as api.Session;
const keyAt = (i: number) => vi.mocked(api.createSession).mock.calls[i][2]?.idempotencyKey;

function publish(subject: string, revision: number) {
  const snapshot: auth.AuthSnapshot = { state: "authenticated", principal: { ...owner, subject } };
  vi.mocked(auth.getAuthSnapshot).mockReturnValue(snapshot);
  vi.mocked(auth.getAuthRevision).mockReturnValue(revision);
  for (const listener of [...listeners]) listener(snapshot);
}

beforeEach(() => {
  vi.resetAllMocks();
  publish("A", 1);
  current().goHome();
  vi.mocked(api.getCallCapabilities).mockResolvedValue({
    protocol_version: 1,
    call_lease_mode: "disabled",
  });
  vi.mocked(api.checkHealthReady).mockResolvedValue({ status: "ready" });
  vi.mocked(api.createSession).mockResolvedValue(record);
  vi.mocked(api.getSessionToken).mockResolvedValue({ token: "token", ws_url: "wss://test" });
});

afterEach(() => {
  publish("B", 2);
  current().goHome();
  expect(listeners.size).toBe(0);
  expect(lifecycle.size).toBe(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("startup replay", () => {
  it("uses a new key only on explicit new practice and rejects the stale notice", async () => {
    vi.mocked(api.createSession).mockRejectedValueOnce(new Error("lost"));
    await current().startSession("free_talk");
    const notice = current().startupNotice!;
    expect(api.createSession).toHaveBeenCalledTimes(1);
    expect(api.cancelSessionStart).not.toHaveBeenCalled();
    expect(await current().repeatStartup(notice, "new")).toBe(true);
    expect(keyAt(1)).not.toBe(keyAt(0));
    expect(await current().repeatStartup(notice, "retry")).toBe(false);
    expect(api.createSession).toHaveBeenCalledTimes(2);
  });

  it.each(["completed", "cancelled", "unknown", undefined])(
    "blocks token and cancellation on replay of %s",
    async (status) => {
      vi.mocked(api.createSession)
        .mockRejectedValueOnce(new Error("lost"))
        .mockResolvedValueOnce({ ...record, status } as api.Session);
      await current().startSession("free_talk");
      await current().repeatStartup(current().startupNotice!, "retry");
      expect(keyAt(0)).toBe(keyAt(1));
      expect(api.getSessionToken).not.toHaveBeenCalled();
      expect(api.endSession).not.toHaveBeenCalled();
      expect(api.cancelSessionStart).not.toHaveBeenCalled();
      expect(current().connectionState).toBe("idle");
      const notice = current().startupNotice!;
      if (status === "completed" || status === "cancelled") {
        expect(notice.outcome).toBe("closed");
        expect(await current().repeatStartup(notice, "retry")).toBe(false);
      } else expect(notice.outcome).toBe("unknown");
    },
  );

  it("does not automatically retry a parameter conflict or silently switch keys", async () => {
    vi.mocked(api.createSession).mockRejectedValueOnce(new api.ApiError(409, "conflict"));
    await current().startSession("free_talk");
    const notice = current().startupNotice!;
    expect(notice.outcome).toBe("conflict");
    expect(await current().repeatStartup(notice, "retry")).toBe(false);
    expect(api.createSession).toHaveBeenCalledTimes(1);
    expect(api.getSessionToken).not.toHaveBeenCalled();
    expect(api.cancelSessionStart).not.toHaveBeenCalled();
    expect(api.endSession).not.toHaveBeenCalled();
  });

  it.each([409, 404, 400, 0])(
    "keeps recovery available when cancellation returns %i or fails",
    async (status) => {
      vi.mocked(api.getSessionToken).mockRejectedValueOnce(new Error("lost token"));
      vi.mocked(api.cancelSessionStart).mockRejectedValueOnce(
        status ? new api.ApiError(status, "failed") : new Error("network"),
      );
      await current().startSession("free_talk");
      expect(api.cancelSessionStart).toHaveBeenCalledTimes(1);
      expect(api.cancelSessionStart).toHaveBeenCalledWith(record.id, keyAt(0), {
        signal: expect.any(AbortSignal),
      });
      expect(api.endSession).not.toHaveBeenCalled();
      expect(api.createSession).toHaveBeenCalledTimes(1);
      const notice = current().startupNotice!;
      expect(notice.outcome).toBe("unknown");
      await current().repeatStartup(notice, "retry");
      expect(keyAt(1)).toBe(keyAt(0));
      expect(current().token).toBe("token");
    },
  );

  it.each([
    ["B", 1],
    ["A", 2],
  ] as const)("discards a saved action for subject %s revision %i", async (subject, revision) => {
    vi.mocked(api.createSession).mockRejectedValueOnce(new Error("lost"));
    await current().startSession("free_talk");
    const notice = current().startupNotice!;
    publish(subject, revision);
    expect(current().startupNotice).toBeNull();
    expect(await current().repeatStartup(notice, "retry")).toBe(false);
    expect(await current().repeatStartup(notice, "new")).toBe(false);
    expect(api.createSession).toHaveBeenCalledTimes(1);
  });

  it.each(["retry", "new"] as const)(
    "keeps only the original five minutes for a key (%s)",
    async (action) => {
      vi.useFakeTimers();
      vi.mocked(api.createSession).mockRejectedValue(new Error("lost"));
      await current().startSession("free_talk");
      await vi.advanceTimersByTimeAsync(290_000);
      await current().repeatStartup(current().startupNotice!, action);
      const second = current().startupNotice!;
      expect(second).toBeTruthy();
      expect(keyAt(1) === keyAt(0)).toBe(action === "retry");
      await vi.advanceTimersByTimeAsync(11_000);
      expect(await current().repeatStartup(second, "retry")).toBe(action === "new");
      if (action === "new") expect(keyAt(2)).toBe(keyAt(1));
      else expect(current().startupNotice).toBeNull();
      expect(api.createSession).toHaveBeenCalledTimes(action === "new" ? 3 : 2);
      expect(api.getSessionToken).not.toHaveBeenCalled();
    },
  );

  it.each(["health", "connecting", "create"] as const)(
    "releases a replay that expires during %s without starting the next step",
    async (stage) => {
      vi.useFakeTimers();
      vi.mocked(api.createSession).mockRejectedValueOnce(new Error("lost"));
      await current().startSession("free_talk");
      await vi.advanceTimersByTimeAsync(299_000);
      if (stage === "health") {
        vi.mocked(api.checkHealthReady).mockImplementationOnce(async () => {
          await vi.advanceTimersByTimeAsync(2_000);
          return { status: "ready" };
        });
      }
      if (stage === "create") {
        vi.mocked(api.createSession).mockImplementationOnce(async () => {
          await vi.advanceTimersByTimeAsync(2_000);
          return record;
        });
      }
      const stop = useAppStore.subscribe((state) => {
        if (stage === "connecting" && state.connectionState === "connecting") {
          // Simulate a timer delayed in the event loop across a synchronous state notification.
          vi.setSystemTime(Date.now() + 2_000);
        }
      });
      try {
        await current().repeatStartup(current().startupNotice!, "retry");
      } finally {
        stop();
      }
      expect(api.createSession).toHaveBeenCalledTimes(stage === "create" ? 2 : 1);
      expect(api.getSessionToken).not.toHaveBeenCalled();
      expect(api.endSession).not.toHaveBeenCalled();
      expect(api.cancelSessionStart).not.toHaveBeenCalled();
      expect(current().startupNotice).toBeNull();
      expect(current().connectionState).toBe("idle");
      await current().startSession("free_talk");
      expect(api.getSessionToken).toHaveBeenCalledTimes(1);
      expect(keyAt(stage === "create" ? 2 : 1)).not.toBe(keyAt(0));
    },
  );

  describe.each(["create", "token", "cancel"] as const)("replay dispatch before %s", (stage) => {
    it.each(["on time", "timer", "wall clock"] as const)(
      "checks the intent after awaiting auth (%s)",
      async (clock) => {
        vi.useFakeTimers();
        const real = await vi.importActual<typeof api>("@/lib/api");
        vi.mocked(api.createSession).mockImplementation(real.createSession);
        vi.mocked(api.getSessionToken).mockImplementation(real.getSessionToken);
        vi.mocked(api.cancelSessionStart).mockImplementation(real.cancelSessionStart);
        const authRead = vi.mocked(auth.getAccessToken).mockResolvedValue(null);
        const send = vi
          .fn<typeof fetch>()
          .mockRejectedValueOnce(new Error("lost"))
          .mockResolvedValueOnce(Response.json(record))
          .mockResolvedValueOnce(
            stage === "cancel"
              ? Response.json({}, { status: 503 })
              : Response.json({ token: "token", ws_url: "wss://test" }),
          )
          .mockResolvedValueOnce(Response.json({ ...record, status: "cancelled" }));
        vi.stubGlobal("fetch", send);
        await current().startSession("free_talk");
        await vi.advanceTimersByTimeAsync(299_999);
        if (stage !== "create") authRead.mockResolvedValueOnce(null);
        if (stage === "cancel") authRead.mockResolvedValueOnce(null);
        authRead.mockImplementationOnce(async () => {
          if (clock === "timer") await vi.advanceTimersByTimeAsync(1);
          if (clock === "wall clock") vi.setSystemTime(Date.now() + 1);
          return null;
        });
        await current().repeatStartup(current().startupNotice!, "retry");
        const beforeStage = { create: 1, token: 2, cancel: 3 }[stage];
        const expected = clock === "on time" ? (stage === "cancel" ? 4 : 3) : beforeStage;
        expect(send).toHaveBeenCalledTimes(expected);
        expect(keyAt(1)).toBe(keyAt(0));
        for (const [, init] of send.mock.calls) expect(init).not.toHaveProperty("canSend");
        if (clock === "on time" && stage !== "cancel") {
          expect(current().token).toBe("token");
        } else {
          expect(current().connectionState).toBe("idle");
          expect(current().startupNotice?.outcome).toBe(clock === "on time" ? "closed" : undefined);
        }
        expect(api.endSession).not.toHaveBeenCalled();
      },
    );
  });

  it("expires the memory-only notice and its auth subscription", async () => {
    vi.useFakeTimers();
    vi.mocked(api.createSession).mockRejectedValueOnce(new Error("lost"));
    await current().startSession("free_talk");
    const notice = current().startupNotice!;
    expect(notice).toBeTruthy();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(current().startupNotice).toBeNull();
    expect(listeners.size).toBe(0);
    expect(await current().repeatStartup(notice, "retry")).toBe(false);
  });

  it("requires exact document reselection and keeps original content and prompt out of state and logs", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const doc = {
      content_type: "text/markdown",
      raw_text: "private doc canary",
      prompt: "prompt canary",
    };
    const original = { ...doc };
    expect(await fingerprint(doc)).toBeTruthy();
    vi.mocked(api.createSession).mockRejectedValueOnce(new Error(original.raw_text));
    const start = current().startSession("doc_chat", doc);
    doc.raw_text = "different";
    await start;
    const notice = current().startupNotice!;
    expect(notice.document).toBe(true);
    expect(JSON.stringify(current())).not.toContain("canary");
    expect(JSON.stringify(log.mock.calls)).not.toContain("canary");
    for (const candidate of [
      undefined,
      doc,
      { ...original, prompt: "other" },
      { ...original, content_type: "text/plain" },
    ]) {
      expect(await current().repeatStartup(notice, "retry", candidate)).toBe(false);
    }
    expect(api.createSession).toHaveBeenCalledTimes(1);
    expect(await current().repeatStartup(notice, "retry", original)).toBe(true);
    expect(vi.mocked(api.createSession).mock.calls[1]).toEqual([
      "doc_chat",
      original,
      { idempotencyKey: keyAt(0), signal: expect.any(AbortSignal), canSend: expect.any(Function) },
    ]);
  });

  it("aborts pending cancellation on revision change and drops its late response", async () => {
    let resolve!: (value: api.Session) => void;
    vi.mocked(api.getSessionToken).mockRejectedValueOnce(new Error("token"));
    vi.mocked(api.cancelSessionStart).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const pending = current().startSession("free_talk");
    await vi.waitFor(() => expect(api.cancelSessionStart).toHaveBeenCalledTimes(1));
    const signal = vi.mocked(api.cancelSessionStart).mock.calls[0][2]?.signal;
    expect(signal?.aborted).toBe(false);
    publish("A", 2);
    expect(signal?.aborted).toBe(true);
    await current().startSession("free_talk");
    resolve({ ...record, status: "cancelled" });
    await pending;
    expect(current().startupNotice).toBeNull();
    expect(current().token).toBe("token");
    expect(api.endSession).not.toHaveBeenCalled();
    expect(keyAt(0)).not.toBe(keyAt(1));
  });

  it.each(["create", "token", "change account"])(
    "drops late %s on suspend or auth change without compensation",
    async (stage) => {
      let reject!: (error: Error) => void;
      const pending = new Promise<never>((_, fail) => {
        reject = fail;
      });
      if (stage === "create") vi.mocked(api.createSession).mockReturnValueOnce(pending);
      else vi.mocked(api.getSessionToken).mockReturnValueOnce(pending);
      const start = current().startSession("free_talk");
      await vi.waitFor(() =>
        expect(stage === "create" ? api.createSession : api.getSessionToken).toHaveBeenCalledTimes(
          1,
        ),
      );
      if (stage === "change account") publish("B", 2);
      else
        for (const listener of [...lifecycle])
          listener({ type: "suspend", snapshot: { visibility: "hidden", online: true } });
      expect(current().connectionState).toBe("idle");
      reject(new Error("late"));
      await start;
      expect(api.cancelSessionStart).not.toHaveBeenCalled();
      expect(api.endSession).not.toHaveBeenCalled();
      if (stage === "change account") expect(current().startupNotice).toBeNull();
      else {
        const notice = current().startupNotice!;
        expect(notice.outcome).toBe("unknown");
        await current().repeatStartup(notice, "retry");
        expect(keyAt(1)).toBe(keyAt(0));
      }
    },
  );
});

describe("same-key replay versus explicit end", () => {
  const target = { principal: owner, revision: 1, sessionId: record.id };
  const done = { ...record, status: "completed" };
  const otherId = "1558c023-505f-428f-98d0-8851dc00b000";

  async function loseToken() {
    vi.mocked(api.getSessionToken).mockRejectedValueOnce(new Error("lost"));
    vi.mocked(api.cancelSessionStart).mockRejectedValueOnce(new api.ApiError(409, "issued"));
    await current().startSession("free_talk");
    return current().startupNotice!;
  }

  it("registers the owner before synchronous send, coalesces reentry and releases synchronous errors", async () => {
    const progress = createDashboardProgress();
    const notice = await loseToken();
    let attempted!: Promise<boolean>;
    const nested = vi.fn().mockResolvedValue(done);
    let joined!: ReturnType<typeof progress.endOnce>;
    const first = progress.endOnce(target, () => {
      attempted = current().repeatStartup(notice, "retry");
      joined = progress.endOnce({ ...target, sessionId: target.sessionId.toUpperCase() }, nested);
      throw new Error("sync failure");
    });
    await expect(first.request).rejects.toThrow("sync failure");
    expect(await attempted).toBe(false);
    expect(joined.request).toBe(first.request);
    expect(joined.owner).toBe(false);
    expect(nested).not.toHaveBeenCalled();
    expect(api.createSession).toHaveBeenCalledTimes(1);
    expect(progress.isEnding(target)).toBe(false);
    expect(await current().repeatStartup(notice, "retry")).toBe(true);
    expect(keyAt(1)).toBe(keyAt(0));
  });

  it.each([
    { ...target, sessionId: otherId },
    { ...target, principal: { ...owner, issuer: "other" } },
    { ...target, principal: { ...owner, subject: "B" } },
    { ...target, revision: 2 },
  ])("does not block a distinct known ID or owner %#", async (endTarget) => {
    const progress = createDashboardProgress();
    const notice = await loseToken();
    let complete!: (value: api.Session) => void;
    const pending = progress.endOnce(
      endTarget,
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    try {
      expect(await current().repeatStartup(notice, "retry")).toBe(true);
      expect(keyAt(1)).toBe(keyAt(0));
      expect(current().sessionId).toBe(record.id);
      expect(current().token).toBe("token");
    } finally {
      complete({ ...done, id: endTarget.sessionId });
      await pending.request;
    }
  });

  it("rechecks after DocTalk digest even when an overlapping end already settled", async () => {
    const doc = { content_type: "text/markdown", raw_text: "example", prompt: "question" };
    vi.mocked(api.createSession).mockRejectedValueOnce(new Error("lost"));
    await current().startSession("doc_chat", doc);
    const notice = current().startupNotice!;
    const retry = current().repeatStartup(notice, "retry", doc);
    const progress = createDashboardProgress();
    await progress.endOnce(target, async () => done).request;
    expect(await retry).toBe(false);
    expect(api.createSession).toHaveBeenCalledTimes(1);
    expect(api.getSessionToken).not.toHaveBeenCalled();
    expect(current().startupNotice).toBe(notice);
  });

  it.each([record.id, otherId])(
    "checks the actual replay ID after a concurrent end of %s",
    async (sessionId) => {
      vi.mocked(api.createSession).mockRejectedValueOnce(new Error("lost"));
      await current().startSession("free_talk");
      let deliver!: (value: api.Session) => void;
      vi.mocked(api.createSession).mockReturnValueOnce(
        new Promise((resolve) => {
          deliver = resolve;
        }),
      );
      const retry = current().repeatStartup(current().startupNotice!, "retry");
      await vi.waitFor(() => expect(api.createSession).toHaveBeenCalledTimes(2));
      const progress = createDashboardProgress();
      await progress.endOnce({ ...target, sessionId }, async () => ({ ...done, id: sessionId }))
        .request;
      deliver(record);
      await retry;
      const same = sessionId === record.id;
      expect(api.getSessionToken).toHaveBeenCalledTimes(same ? 0 : 1);
      expect(current().token).toBe(same ? null : "token");
      expect(api.cancelSessionStart).not.toHaveBeenCalled();
      if (same) expect(current().startupNotice?.outcome).toBe("unknown");
    },
  );

  it.each(["success", "failure"])(
    "ignores late token %s after an intervening end",
    async (result) => {
      const notice = await loseToken();
      let finish!: () => void;
      vi.mocked(api.getSessionToken).mockReturnValueOnce(
        new Promise((resolve, reject) => {
          finish = () =>
            result === "success"
              ? resolve({ token: "late", ws_url: "wss://late" })
              : reject(new Error("late"));
        }),
      );
      const retry = current().repeatStartup(notice, "retry");
      await vi.waitFor(() => expect(api.getSessionToken).toHaveBeenCalledTimes(2));
      await createDashboardProgress().endOnce(target, async () => done).request;
      finish();
      await retry;
      expect(current().connectionState).toBe("idle");
      expect(current().token).toBeNull();
      expect(current().startupNotice?.outcome).toBe("unknown");
      expect(api.cancelSessionStart).toHaveBeenCalledTimes(1);
      expect(api.endSession).not.toHaveBeenCalled();
    },
  );
});
