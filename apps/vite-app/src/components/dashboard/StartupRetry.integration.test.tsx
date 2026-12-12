import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createDashboardProgress, DashboardProgress } from "@/data/dashboard-progress";
import { startupZh } from "@/i18n/startup-zh";
import { zhCN } from "@/i18n/zh-CN";
import * as api from "@/lib/api";
import * as auth from "@/lib/auth";
import { useAppStore } from "@/store/appStore";
import { ActiveSessions } from "./ActiveSessions";
import { StartupRetry } from "./StartupRetry";

const id = "143c05ce-c5ab-4188-8001-f17fabf9f038";
const otherId = "68710e04-d41b-4373-93b2-6b298e5a0ae7";
const origin = { principal: { issuer: "test", subject: "learner" }, revision: 7 };
const session: api.Session = {
  id,
  status: "active",
  mode: "free_talk",
  user_id: otherId,
  started_at: "2026-12-12T12:31:00Z",
  ended_at: null,
  transcripts: [],
};
const completed = { ...session, status: "completed" };
const page = (...items: api.Session[]) => ({ items, next_cursor: null });
const state = useAppStore.getState;
const retry = () => screen.getByRole("button", { name: startupZh.retry });
const inspect = () => screen.getByRole("link", { name: startupZh.check });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function Home() {
  const home = useAppStore((s) => s.appView === "dashboard");
  return home ? (
    <>
      <StartupRetry />
      <ActiveSessions />
    </>
  ) : null;
}

function mount(progress = createDashboardProgress()) {
  return render(
    <DashboardProgress.Provider value={progress}>
      <Home />
    </DashboardProgress.Provider>,
  );
}

async function lostCreate() {
  vi.mocked(api.createSession).mockRejectedValueOnce(new Error("lost"));
  await state().startSession("free_talk");
  expect(state().startupNotice?.outcome).toBe("unknown");
  return state().startupNotice!;
}

beforeEach(() => {
  vi.spyOn(auth, "getAuthSnapshot").mockReturnValue({
    state: "authenticated",
    principal: origin.principal,
  });
  vi.spyOn(auth, "getAuthRevision").mockReturnValue(origin.revision);
  vi.spyOn(auth, "subscribeAuthSnapshot").mockReturnValue(() => {});
  vi.spyOn(api, "getCallCapabilities").mockResolvedValue({
    protocol_version: 1,
    call_lease_mode: "disabled",
  });
  vi.spyOn(api, "checkHealthReady").mockResolvedValue({ status: "ready" });
  vi.spyOn(api, "createSession").mockResolvedValue(session);
  vi.spyOn(api, "getSessionToken").mockResolvedValue({
    token: "room",
    ws_url: "wss://room.invalid",
  });
  vi.spyOn(api, "cancelSessionStart").mockRejectedValue(new Error("unknown"));
  vi.spyOn(api, "endSession").mockResolvedValue(completed);
  vi.spyOn(api, "listActiveSessions").mockResolvedValue(page(session));
  state().goHome();
});

afterEach(() => {
  cleanup();
  state().goHome();
  vi.restoreAllMocks();
});

describe("startup retry and the active list", () => {
  it("a confirmed pending end prevents both the same-key button and direct action", async () => {
    const notice = await lostCreate();
    const pending = deferred<api.Session>();
    vi.mocked(api.endSession).mockReturnValueOnce(pending.promise);
    mount();
    fireEvent.click(await screen.findByTestId(`end-session-button-${id}`));
    fireEvent.click(screen.getByTestId(`confirm-end-button-${id}`));
    expect(api.endSession).toHaveBeenCalledExactlyOnceWith(id);
    try {
      await act(async () => {
        fireEvent.click(retry());
      });
      expect(api.getSessionToken).not.toHaveBeenCalled();
      expect(retry()).toBeDisabled();
      expect(screen.getByRole("button", { name: startupZh.fresh })).toBeEnabled();
      expect(await state().repeatStartup(notice, "retry")).toBe(false);
      expect(api.createSession).toHaveBeenCalledTimes(1);
      expect(state().startupNotice).toBe(notice);
      expect(state().connectionState).toBe("idle");
    } finally {
      await act(async () => pending.resolve(completed));
    }
    vi.mocked(api.createSession).mockResolvedValueOnce(completed);
    expect(retry()).toBeEnabled();
    await act(async () => {
      fireEvent.click(retry());
    });
    expect(api.createSession).toHaveBeenCalledTimes(2);
    expect(api.getSessionToken).not.toHaveBeenCalled();
    expect(state().startupNotice?.outcome).toBe("closed");
  });

  it("refreshes an empty first page after a suspended create commits late, using just a GET", async () => {
    const delayed = deferred<api.Session>();
    vi.mocked(api.createSession).mockReturnValueOnce(delayed.promise);
    vi.mocked(api.listActiveSessions).mockResolvedValueOnce(page());
    const starting = state().startSession("free_talk");
    await waitFor(() => expect(api.createSession).toHaveBeenCalledTimes(1));
    window.dispatchEvent(new Event("pagehide"));
    expect(state().appView).toBe("dashboard");
    mount();
    await screen.findByText(zhCN.activeSessions.empty);
    await act(async () => {
      delayed.resolve(session);
      await starting;
    });
    expect(api.listActiveSessions).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(inspect());
    });
    expect(api.listActiveSessions).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId(`active-session-item-${id}`)).toBeVisible();
    expect(api.createSession).toHaveBeenCalledTimes(1);
    expect(api.getSessionToken).not.toHaveBeenCalled();
    expect(api.cancelSessionStart).not.toHaveBeenCalled();
    expect(api.endSession).not.toHaveBeenCalled();
  });

  it("reserves an end on confirmation, frees it on cancel or failure, never auto-retries", async () => {
    const notice = await lostCreate();
    vi.mocked(api.endSession).mockRejectedValueOnce(new Error("failed"));
    mount();
    fireEvent.click(await screen.findByTestId(`end-session-button-${id}`));
    expect(retry()).toBeDisabled();
    expect(await state().repeatStartup(notice, "retry")).toBe(false);
    fireEvent.click(screen.getByTestId(`cancel-end-button-${id}`));
    expect(retry()).toBeEnabled();
    expect(api.endSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId(`end-session-button-${id}`));
    fireEvent.click(screen.getByTestId(`confirm-end-button-${id}`));
    await screen.findByTestId(`retry-end-button-${id}`);
    expect(retry()).toBeEnabled();
    expect(api.createSession).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(retry());
    });
    expect(api.createSession).toHaveBeenCalledTimes(2);
    expect(api.getSessionToken).toHaveBeenCalledExactlyOnceWith(id, undefined, {
      canSend: expect.any(Function),
      signal: expect.any(AbortSignal),
    });
    const completed = vi.mocked(api.getSessionToken).mock.calls[0][2];
    expect(completed?.signal?.aborted).toBe(true);
    expect(completed?.canSend?.()).toBe(false);
    expect(api.endSession).toHaveBeenCalledTimes(1);
  });

  it("keeps unrelated rows and a fresh practice available while a known ID is reserved", async () => {
    vi.mocked(api.getSessionToken).mockRejectedValueOnce(new Error("lost token"));
    vi.mocked(api.listActiveSessions).mockResolvedValue(page(session, { ...session, id: otherId }));
    await state().startSession("free_talk");
    const notice = state().startupNotice!;
    const firstKey = vi.mocked(api.createSession).mock.calls[0][2]?.idempotencyKey;
    mount();
    fireEvent.click(await screen.findByTestId(`end-session-button-${otherId}`));
    expect(retry()).toBeEnabled();
    fireEvent.click(screen.getByTestId(`end-session-button-${id}`));
    expect(retry()).toBeDisabled();
    expect(screen.getByTestId(`resume-session-button-${otherId}`)).toBeEnabled();
    expect(await state().repeatStartup(notice, "retry")).toBe(false);
    vi.mocked(api.createSession).mockResolvedValueOnce({ ...session, id: otherId });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: startupZh.fresh }));
    });
    expect(vi.mocked(api.createSession).mock.calls[1][2]?.idempotencyKey).not.toBe(firstKey);
    expect(state().sessionId).toBe(otherId);
    expect(api.endSession).not.toHaveBeenCalled();
    expect(state().sessionEnds.blocked(origin)).toBe(false);
  });

  it("replaces a stale GET, coalesces repeated inspection and never accepts old success", async () => {
    await lostCreate();
    const stale = deferred<api.SessionListResponse>();
    const latest = deferred<api.SessionListResponse>();
    vi.mocked(api.listActiveSessions)
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(latest.promise);
    mount();
    fireEvent.click(inspect());
    fireEvent.click(inspect());
    expect(api.listActiveSessions).toHaveBeenCalledTimes(2);
    await act(async () => latest.resolve(page(session)));
    await act(async () => stale.resolve(page({ ...session, id: otherId })));
    expect(screen.getByTestId(`active-session-item-${id}`)).toBeVisible();
    expect(screen.queryByTestId(`active-session-item-${otherId}`)).toBeNull();
    expect(api.createSession).toHaveBeenCalledTimes(1);
    expect(api.endSession).not.toHaveBeenCalled();
    expect(api.cancelSessionStart).not.toHaveBeenCalled();
    expect(api.getSessionToken).not.toHaveBeenCalled();
  });

  it("checks live identity, visibility and write ownership before inspecting", async () => {
    await lostCreate();
    const pending = deferred<api.Session>();
    vi.mocked(api.endSession).mockReturnValueOnce(pending.promise);
    mount();
    await screen.findByTestId(`active-session-item-${id}`);
    const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    fireEvent.click(inspect());
    expect(api.listActiveSessions).toHaveBeenCalledTimes(1);
    visible.mockReturnValue("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(api.listActiveSessions).toHaveBeenCalledTimes(2);
    vi.mocked(auth.getAuthRevision).mockReturnValue(origin.revision + 1);
    fireEvent.click(inspect());
    expect(api.listActiveSessions).toHaveBeenCalledTimes(2);
    vi.mocked(auth.getAuthRevision).mockReturnValue(origin.revision);
    fireEvent.click(screen.getByTestId(`end-session-button-${id}`));
    fireEvent.click(screen.getByTestId(`confirm-end-button-${id}`));
    fireEvent.click(inspect());
    await act(async () => pending.reject(new Error("failed")));
    expect(api.listActiveSessions).toHaveBeenCalledTimes(2);
    expect(api.endSession).toHaveBeenCalledTimes(1);
  });
});
