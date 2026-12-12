import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "@/App";
import { useSettingsStore } from "@/store/settings";
import { Dashboard } from "./Dashboard";
import { ActiveSessions } from "./ActiveSessions";
import { createDashboardProgress, DashboardProgress } from "@/data/dashboard-progress";
import * as auth from "@/lib/auth";
import * as api from "@/lib/api";
import type { SessionListItem } from "@/lib/api";
import { getLocalDayWindow, getLocalWeekContext, getZonedWeekWindows } from "@/lib/localDayWindow";
import { useAppStore } from "@/store/appStore";
import { zhCN } from "@/i18n/zh-CN";

interface NativeAppListener {
  (state: { isActive: boolean }): void;
}

const nativeAppMock = vi.hoisted(() => ({
  listeners: new Set<NativeAppListener>(),
  addListener: vi.fn(),
  getState: vi.fn(),
}));

vi.mock("@capacitor/app", () => ({
  App: {
    addListener: (...args: unknown[]) => nativeAppMock.addListener(...args),
    getState: (...args: unknown[]) => nativeAppMock.getState(...args),
  },
}));

const PRINCIPAL: auth.AuthPrincipal = {
  issuer: "https://auth.example.test",
  subject: "dashboard-lifecycle-user",
};

const ACTIVE_SESSION_ID = "11111111-1111-4111-8111-111111111111";
const DAILY_SESSION_ID = "22222222-2222-4222-8222-222222222222";
const NEW_DAILY_SESSION_ID = "33333333-3333-4333-8333-333333333333";
const WEEKLY_SESSION_ID = "44444444-4444-4444-8444-444444444444";
const SELECTED_WEEKLY_SESSION_ID = "55555555-5555-4555-8555-555555555555";
const RECENT_WEEKLY_SESSION_ID = "66666666-6666-4666-8666-666666666666";

const tDashboard = zhCN.dashboard;
const tWeeklyProgress = zhCN.weeklyProgress;

type RouteKind =
  | "knowledge"
  | "recommendation"
  | "active"
  | "dailyProgress"
  | "dailySessions"
  | "weekly"
  | "grammar"
  | "weeklyHistory";

interface FetchRecord {
  kind: RouteKind;
  index: number;
  method: string;
  url: URL;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: Error) => void;
  readonly settled: () => boolean;
}

type Responder = (index: number, url: URL) => Response | Promise<Response>;
type ResponderMap = Partial<Record<RouteKind, Responder>>;

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  let isSettled = false;
  const promise = new Promise<T>((res, fail) => {
    reject = (error) => {
      isSettled = true;
      fail(error);
    };
    resolve = (value) => {
      isSettled = true;
      res(value);
    };
  });
  return {
    promise,
    resolve,
    reject,
    settled: () => isSettled,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function readRequestUrl(input: RequestInfo | URL): URL {
  const raw =
    typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
  return new URL(raw, window.location.origin);
}

function findApiPath(url: URL): string {
  const apiIndex = url.pathname.indexOf("/api");
  if (apiIndex < 0) {
    throw new Error(`Unexpected non-API fetch: ${url.href}`);
  }
  return url.pathname.slice(apiIndex);
}

function classifyRoute(url: URL): RouteKind {
  const path = findApiPath(url);
  if (path === "/api/assessments/knowledge/states") return "knowledge";
  if (path === "/api/curriculum/next") return "recommendation";
  if (path === "/api/sessions/active") return "active";
  if (path === "/api/sessions/daily-progress") return "dailyProgress";
  if (path === "/api/sessions/weekly-progress") return "weekly";
  if (path === "/api/assessments/weekly-grammar") return "grammar";
  if (path === "/api/sessions" && url.searchParams.get("status") === "completed") {
    return url.searchParams.get("limit") === "50" ? "weeklyHistory" : "dailySessions";
  }
  throw new Error(`Unexpected fetch route: ${url.href}`);
}

function requiredSearchParam(url: URL, name: string): string {
  const value = url.searchParams.get(name);
  if (!value) throw new Error(`Missing ${name} in ${url.href}`);
  return value;
}

function completedSession(id: string, windowStart: string, mode = "free_talk"): SessionListItem {
  const startedAt = new Date(Date.parse(windowStart) + 60 * 60 * 1000).toISOString();
  const endedAt = new Date(Date.parse(startedAt) + 5 * 60 * 1000).toISOString();
  return {
    id,
    mode,
    status: "completed",
    started_at: startedAt,
    ended_at: endedAt,
  };
}

function activeSession(id = ACTIVE_SESSION_ID): SessionListItem {
  return {
    id,
    mode: "scenario",
    status: "active",
    started_at: "2026-11-15T10:00:00Z",
    ended_at: null,
  };
}

function weeklyProgressBody(url: URL) {
  const endDate = requiredSearchParam(url, "end_date");
  const timezone = requiredSearchParam(url, "timezone");
  const days = getZonedWeekWindows(endDate, timezone);
  return {
    days: days.map((day, index) => ({
      ...day,
      completed_sessions: index === days.length - 1 ? 1 : 0,
    })),
  };
}

function weeklyGrammarBody(url: URL) {
  const endDate = requiredSearchParam(url, "end_date");
  const timezone = requiredSearchParam(url, "timezone");
  const days = getZonedWeekWindows(endDate, timezone);
  return {
    start: days[0].start,
    end: days[days.length - 1].end,
    total_errors: 6,
    items: [
      { skill_tag: "article_usage", count: 4 },
      { skill_tag: "preposition", count: 2 },
    ],
  };
}

function defaultResponder(kind: RouteKind, url: URL): Response {
  if (kind === "knowledge") return jsonResponse([]);
  if (kind === "recommendation") {
    return jsonResponse({
      recommendations: [],
      target_level: "B1",
      weakest_skill: "grammar",
      weakest_skill_mastery: 0.4,
    });
  }
  if (kind === "active") {
    return jsonResponse({ items: [activeSession()], next_cursor: null });
  }
  if (kind === "dailyProgress") {
    return jsonResponse({ completed_sessions: 1, total_turns: 8 });
  }
  if (kind === "dailySessions") {
    return jsonResponse({
      items: [completedSession(DAILY_SESSION_ID, requiredSearchParam(url, "start"), "scenario")],
      next_cursor: null,
    });
  }
  if (kind === "weekly") return jsonResponse(weeklyProgressBody(url));
  if (kind === "grammar") return jsonResponse(weeklyGrammarBody(url));
  return jsonResponse({
    items: [completedSession(WEEKLY_SESSION_ID, requiredSearchParam(url, "start"))],
    next_cursor: null,
  });
}

function installFetchRouter(responders: ResponderMap = {}) {
  const records: FetchRecord[] = [];
  const kindIndexes = new Map<RouteKind, number>();
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const url = readRequestUrl(input);
    const kind = classifyRoute(url);
    const index = kindIndexes.get(kind) ?? 0;
    kindIndexes.set(kind, index + 1);
    records.push({ kind, index, method, url });

    if (method !== "GET") {
      throw new Error(`Unexpected ${method} request: ${url.href}`);
    }

    const responder = responders[kind] ?? ((_index, routeUrl) => defaultResponder(kind, routeUrl));
    return responder(index, url);
  });

  globalThis.fetch = fetchMock as unknown as typeof fetch;

  return {
    fetchMock,
    records,
    count(kind: RouteKind): number {
      return records.filter((record) => record.kind === kind).length;
    },
    managedCount(): number {
      return records.filter((record) =>
        ["active", "dailyProgress", "dailySessions", "weekly", "grammar"].includes(record.kind),
      ).length;
    },
    urls(kind: RouteKind): URL[] {
      return records.filter((record) => record.kind === kind).map((record) => record.url);
    },
  };
}

function setDocumentVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, "visibilityState", {
    value: state,
    configurable: true,
    writable: true,
  });
}

function setNavigatorOnline(online: boolean): void {
  Object.defineProperty(navigator, "onLine", {
    value: online,
    configurable: true,
    writable: true,
  });
}

function restoreOwnProperty(
  target: object,
  property: PropertyKey,
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor) {
    Object.defineProperty(target, property, descriptor);
  } else {
    Reflect.deleteProperty(target, property);
  }
}

function installIosEnvironment(): void {
  (window as unknown as { Capacitor?: unknown }).Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => "ios",
  };
}

function releaseAll(pending: readonly Deferred<Response>[], fallback: () => Response): void {
  for (const deferred of pending) {
    if (!deferred.settled()) deferred.resolve(fallback());
  }
}

describe("Dashboard lifecycle integration", () => {
  let originalFetch: typeof globalThis.fetch;
  let originalVisibilityDescriptor: PropertyDescriptor | undefined;
  let originalOnlineDescriptor: PropertyDescriptor | undefined;
  let originalCapacitorDescriptor: PropertyDescriptor | undefined;
  let restoreTokenProvider: () => void;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubEnv("DEV", false);
    vi.stubEnv("VITE_API_BASE_URL", "https://api.echotalk.test/api");
    auth._resetAuthForTesting();
    restoreTokenProvider = auth.setAccessTokenProvider(() => "synthetic-access-token");

    vi.spyOn(auth, "getAuthSnapshot").mockReturnValue({
      state: "authenticated",
      principal: PRINCIPAL,
    });
    vi.spyOn(auth, "getAuthRevision").mockReturnValue(1);
    vi.spyOn(auth, "subscribeAuthSnapshot").mockImplementation(() => () => {});
    vi.spyOn(auth, "arePrincipalsEqual").mockImplementation((a, b) => {
      if (a === b) return true;
      if (!a || !b) return false;
      return a.issuer === b.issuer && a.subject === b.subject;
    });

    useAppStore.getState().goHome();
    originalFetch = globalThis.fetch;
    originalVisibilityDescriptor = Object.getOwnPropertyDescriptor(document, "visibilityState");
    originalOnlineDescriptor = Object.getOwnPropertyDescriptor(navigator, "onLine");
    originalCapacitorDescriptor = Object.getOwnPropertyDescriptor(window, "Capacitor");

    nativeAppMock.listeners.clear();
    nativeAppMock.addListener.mockReset();
    nativeAppMock.getState.mockReset();
    nativeAppMock.addListener.mockImplementation(
      (_eventName: string, listener: NativeAppListener) => {
        nativeAppMock.listeners.add(listener);
        return Promise.resolve({
          remove: vi.fn(async () => {
            nativeAppMock.listeners.delete(listener);
          }),
        });
      },
    );
    nativeAppMock.getState.mockResolvedValue({ isActive: true });

    setDocumentVisibility("visible");
    setNavigatorOnline(true);
  });

  afterEach(() => {
    cleanup();
    useAppStore.setState({ resumeSession: useAppStore.getInitialState().resumeSession });
    nativeAppMock.listeners.clear();
    globalThis.fetch = originalFetch;
    restoreOwnProperty(document, "visibilityState", originalVisibilityDescriptor);
    restoreOwnProperty(navigator, "onLine", originalOnlineDescriptor);
    restoreOwnProperty(window, "Capacitor", originalCapacitorDescriptor);
    useAppStore.getState().goHome();
    restoreTokenProvider();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    auth._resetAuthForTesting();
  });

  it("iOS pending→active 后由四类真实消费者共同发出初始 5 条 GET，并渲染各自结果", async () => {
    installIosEnvironment();

    const getStateDeferred = createDeferred<{ isActive: boolean }>();
    nativeAppMock.getState.mockImplementation(() => getStateDeferred.promise);

    const activeDeferred = createDeferred<Response>();
    const dailyProgressDeferred = createDeferred<Response>();
    const dailySessionsDeferred = createDeferred<Response>();
    const weeklyDeferred = createDeferred<Response>();
    const grammarDeferred = createDeferred<Response>();
    const weeklyHistoryDeferred = createDeferred<Response>();
    const router = installFetchRouter({
      active: () => activeDeferred.promise,
      dailyProgress: () => dailyProgressDeferred.promise,
      dailySessions: () => dailySessionsDeferred.promise,
      weekly: () => weeklyDeferred.promise,
      grammar: () => grammarDeferred.promise,
      weeklyHistory: () => weeklyHistoryDeferred.promise,
    });
    const pending = [
      activeDeferred,
      dailyProgressDeferred,
      dailySessionsDeferred,
      weeklyDeferred,
      grammarDeferred,
      weeklyHistoryDeferred,
    ];

    let rendered: ReturnType<typeof render> | null = null;
    try {
      rendered = render(<Dashboard onOpenSettings={() => {}} />);

      await waitFor(() => {
        expect(nativeAppMock.addListener).toHaveBeenCalledTimes(4);
        expect(nativeAppMock.getState).toHaveBeenCalledTimes(4);
        expect(router.count("knowledge")).toBe(1);
        expect(router.count("recommendation")).toBe(1);
      });

      expect(nativeAppMock.listeners.size).toBe(4);
      expect(router.managedCount()).toBe(0);

      await act(async () => {
        getStateDeferred.resolve({ isActive: false });
        await Promise.resolve();
      });
      expect(router.managedCount()).toBe(0);

      const listeners = Array.from(nativeAppMock.listeners);
      await act(async () => {
        for (const listener of listeners) listener({ isActive: true });
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(router.count("active")).toBe(1);
        expect(router.count("dailyProgress")).toBe(1);
        expect(router.count("dailySessions")).toBe(1);
        expect(router.count("weekly")).toBe(1);
        expect(router.count("grammar")).toBe(1);
      });
      // 首波受管读取共 5 条；周概览 settle 后才另发默认选日 history。
      expect(router.managedCount()).toBe(5);
      expect(router.count("weeklyHistory")).toBe(0);

      const weeklyUrl = router.urls("weekly")[0];
      await act(async () => {
        weeklyDeferred.resolve(jsonResponse(weeklyProgressBody(weeklyUrl)));
        await Promise.resolve();
      });
      await waitFor(() => expect(router.count("weeklyHistory")).toBe(1));

      const dailyStart = requiredSearchParam(router.urls("dailySessions")[0], "start");
      const historyStart = requiredSearchParam(router.urls("weeklyHistory")[0], "start");
      const grammarUrl = router.urls("grammar")[0];
      await act(async () => {
        activeDeferred.resolve(jsonResponse({ items: [activeSession()], next_cursor: null }));
        dailyProgressDeferred.resolve(jsonResponse({ completed_sessions: 2, total_turns: 14 }));
        dailySessionsDeferred.resolve(
          jsonResponse({
            items: [completedSession(DAILY_SESSION_ID, dailyStart, "scenario")],
            next_cursor: null,
          }),
        );
        grammarDeferred.resolve(jsonResponse(weeklyGrammarBody(grammarUrl)));
        weeklyHistoryDeferred.resolve(
          jsonResponse({
            items: [completedSession(WEEKLY_SESSION_ID, historyStart)],
            next_cursor: null,
          }),
        );
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(screen.getByTestId(`active-session-item-${ACTIVE_SESSION_ID}`)).toBeInTheDocument();
        expect(screen.getByRole("progressbar", { name: tDashboard.turnsGoal })).toHaveAttribute(
          "aria-valuetext",
          "14 / 20",
        );
        expect(screen.getByTestId(`daily-session-item-${DAILY_SESSION_ID}`)).toBeInTheDocument();
        expect(screen.getByTestId(`weekly-session-${WEEKLY_SESSION_ID}`)).toBeInTheDocument();
        expect(screen.getByTestId("weekly-grammar-article_usage")).toBeInTheDocument();
      });
    } finally {
      rendered?.unmount();
      getStateDeferred.resolve({ isActive: false });
      releaseAll(pending, () =>
        jsonResponse({ items: [], next_cursor: null, days: [], total_errors: 0 }),
      );
    }
  });

  it("Web 连续 online→pageshow 时 ignore 类合并、DP override 保留新结果，并验证 WP 选日 history", async () => {
    setNavigatorOnline(false);

    const activeDeferred = createDeferred<Response>();
    const dailyProgressFirst = createDeferred<Response>();
    const dailyProgressSecond = createDeferred<Response>();
    const dailySessionsFirst = createDeferred<Response>();
    const dailySessionsSecond = createDeferred<Response>();
    const weeklyDeferred = createDeferred<Response>();
    const grammarDeferred = createDeferred<Response>();
    const firstHistoryDeferred = createDeferred<Response>();
    const selectedHistoryDeferred = createDeferred<Response>();

    const router = installFetchRouter({
      active: () => activeDeferred.promise,
      dailyProgress: (index) =>
        index === 0 ? dailyProgressFirst.promise : dailyProgressSecond.promise,
      dailySessions: (index) =>
        index === 0 ? dailySessionsFirst.promise : dailySessionsSecond.promise,
      weekly: () => weeklyDeferred.promise,
      grammar: () => grammarDeferred.promise,
      weeklyHistory: (index) =>
        index === 0 ? firstHistoryDeferred.promise : selectedHistoryDeferred.promise,
    });
    const pending = [
      activeDeferred,
      dailyProgressFirst,
      dailyProgressSecond,
      dailySessionsFirst,
      dailySessionsSecond,
      weeklyDeferred,
      grammarDeferred,
      firstHistoryDeferred,
      selectedHistoryDeferred,
    ];

    let rendered: ReturnType<typeof render> | null = null;
    try {
      rendered = render(<Dashboard onOpenSettings={() => {}} />);
      await waitFor(() => {
        expect(router.count("knowledge")).toBe(1);
        expect(router.count("recommendation")).toBe(1);
      });
      expect(router.managedCount()).toBe(0);

      await act(async () => {
        setNavigatorOnline(true);
        window.dispatchEvent(new Event("online"));
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(router.count("active")).toBe(1);
        expect(router.count("dailyProgress")).toBe(1);
        expect(router.count("dailySessions")).toBe(1);
        expect(router.count("weekly")).toBe(1);
        expect(router.count("grammar")).toBe(1);
      });
      expect(router.managedCount()).toBe(5);

      await act(async () => {
        window.dispatchEvent(new Event("pageshow"));
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(router.count("dailyProgress")).toBe(2);
        expect(router.count("dailySessions")).toBe(2);
      });
      expect(router.count("active")).toBe(1);
      expect(router.count("weekly")).toBe(1);
      expect(router.count("grammar")).toBe(1);
      expect(router.managedCount()).toBe(7);

      const secondDailyStart = requiredSearchParam(router.urls("dailySessions")[1], "start");
      await act(async () => {
        dailyProgressSecond.resolve(jsonResponse({ completed_sessions: 3, total_turns: 19 }));
        dailySessionsSecond.resolve(
          jsonResponse({
            items: [completedSession(NEW_DAILY_SESSION_ID, secondDailyStart, "pronunciation")],
            next_cursor: null,
          }),
        );
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(screen.getByRole("progressbar", { name: tDashboard.turnsGoal })).toHaveAttribute(
          "aria-valuetext",
          "19 / 20",
        );
        expect(
          screen.getByTestId(`daily-session-item-${NEW_DAILY_SESSION_ID}`),
        ).toBeInTheDocument();
      });

      const firstDailyStart = requiredSearchParam(router.urls("dailySessions")[0], "start");
      await act(async () => {
        dailyProgressFirst.resolve(jsonResponse({ completed_sessions: 1, total_turns: 3 }));
        dailySessionsFirst.resolve(
          jsonResponse({
            items: [completedSession(DAILY_SESSION_ID, firstDailyStart, "scenario")],
            next_cursor: null,
          }),
        );
        await Promise.resolve();
      });
      expect(screen.getByRole("progressbar", { name: tDashboard.turnsGoal })).toHaveAttribute(
        "aria-valuetext",
        "19 / 20",
      );
      expect(screen.getByTestId(`daily-session-item-${NEW_DAILY_SESSION_ID}`)).toBeInTheDocument();
      expect(
        screen.queryByTestId(`daily-session-item-${DAILY_SESSION_ID}`),
      ).not.toBeInTheDocument();

      const weeklyUrl = router.urls("weekly")[0];
      const weekly = weeklyProgressBody(weeklyUrl);
      const grammarUrl = router.urls("grammar")[0];
      await act(async () => {
        activeDeferred.resolve(jsonResponse({ items: [activeSession()], next_cursor: null }));
        grammarDeferred.resolve(jsonResponse(weeklyGrammarBody(grammarUrl)));
        weeklyDeferred.resolve(jsonResponse(weekly));
        await Promise.resolve();
      });
      // 周概览 settle 自动选日产生第 1 条 history；下方手动改日再产生第 2 条。
      await waitFor(() => expect(router.count("weeklyHistory")).toBe(1));

      const firstHistoryUrl = router.urls("weeklyHistory")[0];
      await act(async () => {
        firstHistoryDeferred.resolve(
          jsonResponse({
            items: [
              completedSession(
                RECENT_WEEKLY_SESSION_ID,
                requiredSearchParam(firstHistoryUrl, "start"),
              ),
            ],
            next_cursor: null,
          }),
        );
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(
          screen.getByTestId(`weekly-session-${RECENT_WEEKLY_SESSION_ID}`),
        ).toBeInTheDocument();
      });

      const firstDay = weekly.days[0];
      const dayList = screen.getByRole("list", { name: tWeeklyProgress.dayList });
      const targetDayButton = within(dayList).getByRole("button", {
        name: new RegExp(`^${firstDay.date}，`),
      });
      await act(async () => {
        fireEvent.click(targetDayButton);
        await Promise.resolve();
      });
      await waitFor(() => expect(router.count("weeklyHistory")).toBe(2));

      const selectedHistoryUrl = router.urls("weeklyHistory")[1];
      expect(selectedHistoryUrl.searchParams.get("start")).toBe(firstDay.start);
      expect(selectedHistoryUrl.searchParams.get("end")).toBe(firstDay.end);
      expect(selectedHistoryUrl.searchParams.get("limit")).toBe("50");

      await act(async () => {
        selectedHistoryDeferred.resolve(
          jsonResponse({
            items: [completedSession(SELECTED_WEEKLY_SESSION_ID, firstDay.start)],
            next_cursor: null,
          }),
        );
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(screen.getByTestId(`active-session-item-${ACTIVE_SESSION_ID}`)).toBeInTheDocument();
        expect(
          screen.getByTestId(`weekly-session-${SELECTED_WEEKLY_SESSION_ID}`),
        ).toBeInTheDocument();
        expect(
          screen.queryByTestId(`weekly-session-${RECENT_WEEKLY_SESSION_ID}`),
        ).not.toBeInTheDocument();
        expect(screen.getByTestId("weekly-grammar-article_usage")).toBeInTheDocument();
      });
    } finally {
      rendered?.unmount();
      releaseAll(pending, () =>
        jsonResponse({ items: [], next_cursor: null, days: [], total_errors: 0 }),
      );
    }
  });

  function endResult(): api.Session {
    return {
      ...completedSession(ACTIVE_SESSION_ID, getLocalDayWindow().start, "scenario"),
      user_id: "synthetic",
      transcripts: [],
    };
  }

  async function confirmEnd() {
    fireEvent.click(await screen.findByTestId(`end-session-button-${ACTIVE_SESSION_ID}`));
    fireEvent.click(screen.getByTestId(`confirm-end-button-${ACTIVE_SESSION_ID}`));
  }

  it("结束成功覆盖在途日、周请求，迟到的旧读不能覆盖新统计或触发旧历史", async () => {
    const oldDaily = createDeferred<Response>();
    const oldWeek = createDeferred<Response>();
    const router = installFetchRouter({
      dailyProgress: (index) =>
        index === 0 ? oldDaily.promise : jsonResponse({ completed_sessions: 1, total_turns: 17 }),
      dailySessions: (index) =>
        jsonResponse({ items: index === 0 ? [] : [endResult()], next_cursor: null }),
      weekly: (index, url) =>
        index === 0 ? oldWeek.promise : jsonResponse(weeklyProgressBody(url)),
      weeklyHistory: () => jsonResponse({ items: [endResult()], next_cursor: null }),
    });
    const end = vi.spyOn(api, "endSession").mockResolvedValue(endResult());
    render(<Dashboard onOpenSettings={() => {}} />);
    await confirmEnd();
    expect(end).toHaveBeenCalledExactlyOnceWith(ACTIVE_SESSION_ID);
    await screen.findByTestId(`weekly-session-${ACTIVE_SESSION_ID}`);
    await screen.findByTestId(`daily-session-item-${ACTIVE_SESSION_ID}`);
    const stale = weeklyProgressBody(router.urls("weekly")[0]);
    stale.days[6].completed_sessions = 0;
    await act(async () => {
      oldWeek.resolve(jsonResponse(stale));
      oldDaily.resolve(jsonResponse({ completed_sessions: 0, total_turns: 0 }));
    });
    expect(router.count("dailyProgress")).toBe(2);
    expect(router.count("dailySessions")).toBe(2);
    expect(router.count("weekly")).toBe(2);
    expect(router.count("weeklyHistory")).toBe(1);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "17");
    expect(screen.getByTestId(`daily-session-item-${ACTIVE_SESSION_ID}`)).toBeInTheDocument();
    expect(screen.getByTestId(`weekly-session-${ACTIVE_SESSION_ID}`)).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: tWeeklyProgress.dayLabel
          .replace("{date}", stale.days[6].date)
          .replace("{count}", "1"),
      }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.queryByTestId(`active-session-item-${ACTIVE_SESSION_ID}`),
    ).not.toBeInTheDocument();
  });

  it("结束刷新保留已选日，已选日旧请求迟到不复活旧明细", async () => {
    const oldHistory = createDeferred<Response>();
    const router = installFetchRouter({
      weeklyHistory: (index, url) =>
        index === 1 ? oldHistory.promise : defaultResponder("weeklyHistory", url),
    });
    vi.spyOn(api, "endSession").mockResolvedValue(endResult());
    render(<Dashboard onOpenSettings={() => {}} />);
    await screen.findByTestId(`weekly-session-${WEEKLY_SESSION_ID}`);
    const day = within(screen.getByRole("list", { name: tWeeklyProgress.dayList })).getAllByRole(
      "button",
    )[1];
    fireEvent.click(day);
    await waitFor(() => expect(router.count("weeklyHistory")).toBe(2));
    await confirmEnd();
    await screen.findByTestId(`weekly-session-${WEEKLY_SESSION_ID}`);
    expect(router.count("weeklyHistory")).toBe(3);
    const [, previous, refreshed] = router.urls("weeklyHistory");
    expect(refreshed.search).toBe(previous.search);
    await act(async () => {
      oldHistory.resolve(
        jsonResponse({
          items: [
            completedSession(SELECTED_WEEKLY_SESSION_ID, requiredSearchParam(previous, "start")),
          ],
          next_cursor: null,
        }),
      );
    });
    expect(day).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.queryByTestId(`weekly-session-${SELECTED_WEEKLY_SESSION_ID}`),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId(`weekly-session-${WEEKLY_SESSION_ID}`)).toBeInTheDocument();
  });

  it("结束失败、错 ID、未完成均不刷新，只有同一目标成功重试后才刷新", async () => {
    const router = installFetchRouter();
    vi.spyOn(api, "endSession")
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValueOnce({ ...endResult(), id: DAILY_SESSION_ID })
      .mockResolvedValueOnce({ ...endResult(), status: "active" })
      .mockResolvedValueOnce(endResult());
    render(<Dashboard onOpenSettings={() => {}} />);
    await screen.findByTestId(`weekly-session-${WEEKLY_SESSION_ID}`);
    await confirmEnd();
    for (let attempt = 0; attempt < 3; attempt++) {
      const retry = await screen.findByTestId(`retry-end-button-${ACTIVE_SESSION_ID}`);
      expect(router.count("weekly")).toBe(1);
      expect(router.count("weeklyHistory")).toBe(1);
      expect(router.count("dailyProgress")).toBe(1);
      expect(router.count("dailySessions")).toBe(1);
      fireEvent.click(retry);
    }
    await waitFor(() => expect(router.count("weeklyHistory")).toBe(2));
    expect(router.count("dailyProgress")).toBe(2);
    expect(router.count("dailySessions")).toBe(2);
    expect(router.count("weekly")).toBe(2);
  });

  it.each(["principal", "revision"])(
    "结束回包迟于 %s 变化，不影响新身份或触发额外查询",
    async (change) => {
      const listeners = new Set<(snapshot: auth.AuthSnapshot) => void>();
      vi.mocked(auth.subscribeAuthSnapshot).mockImplementation((listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      });
      const pending = createDeferred<api.Session>();
      vi.spyOn(api, "endSession").mockReturnValue(pending.promise);
      const router = installFetchRouter();
      render(<Dashboard onOpenSettings={() => {}} />);
      await screen.findByTestId(`weekly-session-${WEEKLY_SESSION_ID}`);
      await confirmEnd();
      const snapshot: auth.AuthSnapshot = {
        state: "authenticated",
        principal: change === "principal" ? { ...PRINCIPAL, subject: "user-b" } : PRINCIPAL,
      };
      await act(async () => {
        vi.mocked(auth.getAuthSnapshot).mockReturnValue(snapshot);
        if (change === "revision") vi.mocked(auth.getAuthRevision).mockReturnValue(2);
        for (const listener of listeners) listener(snapshot);
      });
      await waitFor(() => expect(router.count("weeklyHistory")).toBe(2));
      await act(async () => pending.resolve(endResult()));
      expect(router.count("weeklyHistory")).toBe(2);
      expect(router.count("weekly")).toBe(2);
      expect(router.count("dailyProgress")).toBe(2);
      expect(router.count("dailySessions")).toBe(2);
      expect(screen.getByTestId(`active-session-item-${ACTIVE_SESSION_ID}`)).toBeInTheDocument();
    },
  );

  it("结束跨午夜且定时器尚未触发时，按新自然日和周窗口重查", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 11, 10, 23, 59, 30));
      const pending = createDeferred<api.Session>();
      vi.spyOn(api, "endSession").mockReturnValue(pending.promise);
      const router = installFetchRouter();
      const rendered = render(<Dashboard onOpenSettings={() => {}} />);
      await screen.findByTestId(`weekly-session-${WEEKLY_SESSION_ID}`);
      await confirmEnd();
      const session = endResult();
      vi.setSystemTime(new Date(2026, 11, 11, 0, 0, 1));
      await act(async () => pending.resolve({ ...session, ended_at: new Date().toISOString() }));
      await waitFor(() => expect(router.count("weeklyHistory")).toBe(2));
      for (const kind of ["dailyProgress", "dailySessions", "weeklyHistory"] as const) {
        const [before, after] = router.urls(kind);
        expect(after.searchParams.get("start")).not.toBe(before.searchParams.get("start"));
        expect(after.searchParams.get("start")).toBe(getLocalDayWindow().start);
        expect(after.searchParams.get("end")).toBe(getLocalDayWindow().end);
      }
      expect(router.urls("weekly")[1].searchParams.get("end_date")).toBe(
        getLocalWeekContext().endDate,
      );
      rendered.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  async function leaveWithPendingEnd(responders: ResponderMap = {}) {
    vi.spyOn(useSettingsStore.getState(), "fetchSettings").mockResolvedValue(undefined);
    const pending = createDeferred<api.Session>();
    const end = vi.spyOn(api, "endSession").mockReturnValue(pending.promise);
    const router = installFetchRouter(responders);
    render(<App />);
    await screen.findByTestId(`weekly-session-${WEEKLY_SESSION_ID}`);
    await confirmEnd();
    expect(end).toHaveBeenCalledExactlyOnceWith(ACTIVE_SESSION_ID);
    fireEvent.click(screen.getByRole("heading", { name: zhCN.docChat.dashboardEntry }));
    expect(screen.getByTestId("doc-chat-back-button")).toBeInTheDocument();
    expect(screen.queryByTestId("weekly-progress")).not.toBeInTheDocument();
    return { pending, end, router };
  }

  async function returnToDashboard() {
    fireEvent.click(screen.getByTestId("doc-chat-back-button"));
    await screen.findByTestId(`weekly-session-${WEEKLY_SESSION_ID}`);
    await screen.findByTestId(`daily-session-item-${DAILY_SESSION_ID}`);
  }

  const dashboardReads = [
    "active",
    "dailyProgress",
    "dailySessions",
    "weekly",
    "weeklyHistory",
  ] as const;

  it("同一 App 快速往返首页后旧结束成功，当前活动、日、周和明细各补读一次", async () => {
    const result = endResult();
    const completedList = (index: number, url: URL) => {
      const oldId = url.searchParams.has("limit") ? WEEKLY_SESSION_ID : DAILY_SESSION_ID;
      const previous = completedSession(oldId, requiredSearchParam(url, "start"));
      return jsonResponse({
        items: index < 2 ? [previous] : [result, previous],
        next_cursor: null,
      });
    };
    const { pending, end, router } = await leaveWithPendingEnd({
      active: (index) =>
        jsonResponse({
          items: index < 2 ? [activeSession()] : [activeSession(NEW_DAILY_SESSION_ID)],
          next_cursor: null,
        }),
      dailyProgress: (index) =>
        jsonResponse({ completed_sessions: index < 2 ? 1 : 2, total_turns: index < 2 ? 0 : 8 }),
      dailySessions: completedList,
      weekly: (index, url) => {
        const weekly = weeklyProgressBody(url);
        weekly.days[6].completed_sessions = index < 2 ? 1 : 2;
        return jsonResponse(weekly);
      },
      weeklyHistory: completedList,
    });
    await returnToDashboard();
    expect(screen.getByTestId(`active-session-item-${ACTIVE_SESSION_ID}`)).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
    for (const kind of dashboardReads) expect(router.count(kind), kind).toBe(2);
    await act(async () => pending.resolve(result));
    for (const kind of dashboardReads) expect(router.count(kind), kind).toBe(3);
    expect(
      screen.queryByTestId(`active-session-item-${ACTIVE_SESSION_ID}`),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId(`active-session-item-${NEW_DAILY_SESSION_ID}`)).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "8");
    expect(screen.getByTestId(`daily-session-item-${ACTIVE_SESSION_ID}`)).toBeInTheDocument();
    expect(screen.getByTestId(`weekly-session-${ACTIVE_SESSION_ID}`)).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: tWeeklyProgress.dayLabel
          .replace("{date}", getLocalWeekContext().endDate)
          .replace("{count}", "2"),
      }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(end).toHaveBeenCalledTimes(1);
  });

  it("往返后改选其他日期，旧结束成功只重查当前所选窗口的历史", async () => {
    const { pending, end, router } = await leaveWithPendingEnd();
    await returnToDashboard();
    const days = within(screen.getByRole("list", { name: tWeeklyProgress.dayList }));
    const previousDay = days.getAllByRole("button")[5];
    fireEvent.click(previousDay);
    await waitFor(() => expect(router.count("weeklyHistory")).toBe(3));
    const [, today, selected] = router.urls("weeklyHistory");
    expect(selected.search).not.toBe(today.search);
    await act(async () => pending.resolve(endResult()));
    expect(router.count("weeklyHistory")).toBe(4);
    expect(router.urls("weeklyHistory")[3].search).toBe(selected.search);
    expect(previousDay).toHaveAttribute("aria-pressed", "true");
    expect(end).toHaveBeenCalledTimes(1);
  });

  it("返回首页的活动列表仍在途时，旧结束成功抢先刷新且迟到列表不复活记录", async () => {
    const stale = createDeferred<Response>();
    const { pending, end, router } = await leaveWithPendingEnd({
      active: (index, url) =>
        index === 1
          ? stale.promise
          : index === 0
            ? defaultResponder("active", url)
            : jsonResponse({ items: [activeSession(NEW_DAILY_SESSION_ID)], next_cursor: null }),
    });
    await returnToDashboard();
    await act(async () => pending.resolve(endResult()));
    expect(router.count("active")).toBe(3);
    await act(async () =>
      stale.resolve(jsonResponse({ items: [activeSession()], next_cursor: null })),
    );
    expect(
      screen.queryByTestId(`active-session-item-${ACTIVE_SESSION_ID}`),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId(`active-session-item-${NEW_DAILY_SESSION_ID}`)).toBeInTheDocument();
    expect(end).toHaveBeenCalledTimes(1);
  });

  it.each(["principal", "revision", "wrong id", "still active"])(
    "首页往返后忽略旧结束结果（%s）",
    async (reason) => {
      const { pending, end, router } = await leaveWithPendingEnd();
      if (reason === "principal")
        vi.mocked(auth.getAuthSnapshot).mockReturnValue({
          state: "authenticated",
          principal: { ...PRINCIPAL, subject: "other" },
        });
      if (reason === "revision") vi.mocked(auth.getAuthRevision).mockReturnValue(2);
      await returnToDashboard();
      const response = endResult();
      if (reason === "wrong id") response.id = DAILY_SESSION_ID;
      if (reason === "still active") response.status = "active";
      await act(async () => pending.resolve(response));
      for (const kind of dashboardReads) expect(router.count(kind), kind).toBe(2);
      expect(screen.getByTestId(`active-session-item-${ACTIVE_SESSION_ID}`)).toBeInTheDocument();
      expect(end).toHaveBeenCalledTimes(1);
    },
  );

  it("快速返回后再次确认同一目标不会重复提交或重复刷新进度", async () => {
    const { pending, end, router } = await leaveWithPendingEnd();
    await returnToDashboard();
    await confirmEnd();
    expect(end).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(endResult()));
    expect(
      screen.queryByTestId(`active-session-item-${ACTIVE_SESSION_ID}`),
    ).not.toBeInTheDocument();
    for (const kind of ["dailyProgress", "dailySessions", "weekly", "weeklyHistory"] as const) {
      expect(router.count(kind), kind).toBe(3);
    }
  });

  it("返回后新认证代际能立即提交，旧请求的结算不能释放新操作", async () => {
    const { pending, end, router } = await leaveWithPendingEnd();
    vi.mocked(auth.getAuthRevision).mockReturnValue(2);
    await returnToDashboard();
    const next = createDeferred<api.Session>();
    end.mockReturnValueOnce(next.promise);
    await confirmEnd();
    expect(end).toHaveBeenCalledTimes(2);
    await act(async () => pending.resolve(endResult()));
    for (const kind of dashboardReads) expect(router.count(kind), kind).toBe(2);
    expect(screen.getByTestId(`confirm-end-button-${ACTIVE_SESSION_ID}`)).toBeDisabled();
    await act(async () => next.resolve(endResult()));
    expect(router.count("dailyProgress")).toBe(3);
    expect(
      screen.queryByTestId(`active-session-item-${ACTIVE_SESSION_ID}`),
    ).not.toBeInTheDocument();
  });

  it("首页往返后离线收到成功，仅移除目标，重新在线时只读刷新", async () => {
    const { pending, end, router } = await leaveWithPendingEnd();
    await returnToDashboard();
    act(() => {
      setNavigatorOnline(false);
      window.dispatchEvent(new Event("offline"));
    });
    await act(async () => pending.resolve(endResult()));
    for (const kind of dashboardReads) expect(router.count(kind), kind).toBe(2);
    expect(
      screen.queryByTestId(`active-session-item-${ACTIVE_SESSION_ID}`),
    ).not.toBeInTheDocument();
    await act(async () => {
      setNavigatorOnline(true);
      window.dispatchEvent(new Event("online"));
    });
    for (const kind of dashboardReads) expect(router.count(kind), kind).toBe(3);
    expect(
      screen.queryByTestId(`active-session-item-${ACTIVE_SESSION_ID}`),
    ).not.toBeInTheDocument();
    expect(end).toHaveBeenCalledTimes(1);
  });

  it("留在文档页时旧结束成功不触发后台补读，返回只发首屏请求", async () => {
    const { pending, end, router } = await leaveWithPendingEnd();
    await act(async () => pending.resolve(endResult()));
    for (const kind of dashboardReads) expect(router.count(kind), kind).toBe(1);
    await returnToDashboard();
    for (const kind of dashboardReads) expect(router.count(kind), kind).toBe(2);
    expect(end).toHaveBeenCalledTimes(1);
  });

  function mockResumeSession() {
    const resume = vi
      .fn<ReturnType<typeof useAppStore.getState>["resumeSession"]>()
      .mockResolvedValue(false);
    useAppStore.setState({ resumeSession: resume });
    return resume;
  }

  const otherId = "77777777-7777-4777-8777-777777777777";
  const activePair = () =>
    jsonResponse({ items: [activeSession(), activeSession(otherId)], next_cursor: null });

  it("往返后结束中的会话不能恢复，不阻断其他会话的恢复流程", async () => {
    const { pending, end } = await leaveWithPendingEnd({ active: activePair });
    const capabilities = vi
      .spyOn(api, "getCallCapabilities")
      .mockResolvedValue({ call_lease_mode: "disabled", protocol_version: 1 });
    const detail = vi
      .spyOn(api, "getSessionDetail")
      .mockResolvedValue({ ...endResult(), ...activeSession(otherId) });
    const ready = createDeferred<api.HealthReadyResponse>();
    const check = vi.spyOn(api, "checkHealthReady").mockReturnValue(ready.promise);
    const token = vi.spyOn(api, "getSessionToken");
    await returnToDashboard();
    const blocked = screen.getByTestId(`resume-session-button-${ACTIVE_SESSION_ID}`);
    fireEvent.click(blocked);
    expect(
      screen.queryByTestId(`resume-confirm-panel-${ACTIVE_SESSION_ID}`),
    ).not.toBeInTheDocument();
    expect(blocked).toBeDisabled();
    expect(capabilities).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId(`resume-session-button-${otherId}`));
    fireEvent.click(screen.getByTestId(`confirm-resume-button-${otherId}`));
    await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    expect(detail).toHaveBeenCalledExactlyOnceWith(otherId);
    await act(async () => pending.resolve(endResult()));
    expect(
      screen.queryByTestId(`active-session-item-${ACTIVE_SESSION_ID}`),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId(`active-session-item-${otherId}`)).toBeInTheDocument();
    expect(useAppStore.getState().connectionState).toBe("checking_health");
    fireEvent.click(screen.getByTestId("cancel-dashboard-startup"));
    await act(async () => ready.resolve({ status: "ready" }));
    expect(token).not.toHaveBeenCalled();
    expect(end).toHaveBeenCalledTimes(1);
  });

  it.each(["rejected", "wrong status"])(
    "往返后结束失败释放恢复入口，仍需重新选择和确认（%s）",
    async (failure) => {
      const { pending, end } = await leaveWithPendingEnd();
      const resume = mockResumeSession();
      await returnToDashboard();
      const button = screen.getByTestId(`resume-session-button-${ACTIVE_SESSION_ID}`);
      expect(button).toBeDisabled();
      await act(async () => {
        if (failure === "rejected") pending.reject(new Error("offline"));
        else pending.resolve({ ...endResult(), status: "active" });
      });
      expect(button).toBeEnabled();
      expect(resume).not.toHaveBeenCalled();
      fireEvent.click(button);
      expect(resume).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.click(screen.getByTestId(`confirm-resume-button-${ACTIVE_SESSION_ID}`));
      });
      expect(resume).toHaveBeenCalledExactlyOnceWith(ACTIVE_SESSION_ID, {
        principal: PRINCIPAL,
        revision: 1,
      });
      expect(end).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["issuer", "subject", "revision"])(
    "旧结束请求不阻断新身份的恢复（%s）",
    async (change) => {
      const { pending } = await leaveWithPendingEnd();
      const principal = change === "revision" ? PRINCIPAL : { ...PRINCIPAL, [change]: "other" };
      const revision = change === "revision" ? 2 : 1;
      vi.mocked(auth.getAuthSnapshot).mockReturnValue({ state: "authenticated", principal });
      vi.mocked(auth.getAuthRevision).mockReturnValue(revision);
      const resume = mockResumeSession();
      await returnToDashboard();
      fireEvent.click(screen.getByTestId(`resume-session-button-${ACTIVE_SESSION_ID}`));
      await act(async () => {
        fireEvent.click(screen.getByTestId(`confirm-resume-button-${ACTIVE_SESSION_ID}`));
      });
      expect(resume).toHaveBeenCalledExactlyOnceWith(ACTIVE_SESSION_ID, { principal, revision });
      await act(async () => pending.resolve(endResult()));
      expect(screen.getByTestId(`retry-resume-button-${ACTIVE_SESSION_ID}`)).toBeEnabled();
    },
  );

  it("已打开的恢复确认在提交时也要复核同一代际的结束请求", async () => {
    installFetchRouter();
    const progress = createDashboardProgress();
    const pending = createDeferred<api.Session>();
    const resume = mockResumeSession();
    render(
      <DashboardProgress.Provider value={progress}>
        <ActiveSessions />
      </DashboardProgress.Provider>,
    );
    fireEvent.click(await screen.findByTestId(`resume-session-button-${ACTIVE_SESSION_ID}`));
    const confirm = screen.getByTestId(`confirm-resume-button-${ACTIVE_SESSION_ID}`);
    act(() => {
      progress.endOnce(
        { principal: PRINCIPAL, revision: 1, sessionId: ACTIVE_SESSION_ID },
        () => pending.promise,
      );
    });
    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(resume).not.toHaveBeenCalled();
    await act(async () => pending.resolve({ ...endResult(), status: "active" }));
    expect(resume).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it.each(["before cancel", "after cancel", "next page"])(
    "新练习启动拦下补读时，返回首页的旧活动列表仍能保留其他行（%s）",
    async (order) => {
      const activeRead = createDeferred<Response>();
      const paginate = order === "next page";
      const expectedReads = paginate ? 3 : 2;
      const { pending, end, router } = await leaveWithPendingEnd({
        active: (index) => {
          if (paginate && index === 1) {
            return jsonResponse({ items: [activeSession()], next_cursor: "next-active-page" });
          }
          return index === expectedReads - 1 ? activeRead.promise : activePair();
        },
        recommendation: () =>
          jsonResponse({
            recommendations: [
              {
                scenario_name: "job_interview",
                difficulty_cefr: "B1",
                category: "conversation",
                focus_skills: [],
                system_prompt_template: "",
              },
            ],
            target_level: "B1",
            weakest_skill: "grammar",
            weakest_skill_mastery: 0.4,
          }),
      });
      const ready = createDeferred<api.HealthReadyResponse>();
      vi.spyOn(api, "getCallCapabilities").mockResolvedValue({
        call_lease_mode: "disabled",
        protocol_version: 1,
      });
      const check = vi.spyOn(api, "checkHealthReady").mockReturnValue(ready.promise);
      const create = vi.spyOn(api, "createSession");
      await returnToDashboard();
      if (paginate) {
        fireEvent.click(screen.getByTestId("load-more-active-button"));
        await waitFor(() => expect(router.count("active")).toBe(expectedReads));
        expect(router.urls("active")[2].searchParams.get("cursor")).toBe("next-active-page");
      }
      fireEvent.click(
        screen.getByRole("button", { name: `${tDashboard.enterPractice}：Job Interview` }),
      );
      await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
      await act(async () => pending.resolve(endResult()));
      expect(router.count("active")).toBe(expectedReads);
      expect(router.count("weeklyHistory")).toBe(3);
      if (order === "before cancel") await act(async () => activeRead.resolve(activePair()));
      fireEvent.click(screen.getByTestId("cancel-dashboard-startup"));
      if (order !== "before cancel") await act(async () => activeRead.resolve(activePair()));
      await act(async () => ready.resolve({ status: "ready" }));
      expect(
        screen.queryByTestId(`active-session-item-${ACTIVE_SESSION_ID}`),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId(`resume-session-button-${otherId}`)).toBeEnabled();
      expect(screen.queryByText(zhCN.activeSessions.unqueried)).not.toBeInTheDocument();
      expect(router.count("active")).toBe(expectedReads);
      expect(end).toHaveBeenCalledTimes(1);
      expect(create).not.toHaveBeenCalled();
    },
  );

  it("整页卸载后原生与 Web 迟到事件均零请求、零写与零采音", async () => {
    installIosEnvironment();
    const originalMediaDevicesDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      "mediaDevices",
    );
    const getUserMedia = vi.fn();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });

    const router = installFetchRouter();
    let rendered: ReturnType<typeof render> | null = null;
    try {
      rendered = render(<Dashboard onOpenSettings={() => {}} />);
      await waitFor(() => {
        expect(router.count("active")).toBe(1);
        expect(router.count("dailyProgress")).toBe(1);
        expect(router.count("dailySessions")).toBe(1);
        expect(router.count("weekly")).toBe(1);
        expect(router.count("grammar")).toBe(1);
        expect(router.count("weeklyHistory")).toBe(1);
        expect(screen.getByTestId(`active-session-item-${ACTIVE_SESSION_ID}`)).toBeInTheDocument();
        expect(screen.getByTestId(`weekly-grammar-article_usage`)).toBeInTheDocument();
      });

      const listeners = Array.from(nativeAppMock.listeners);
      expect(listeners).toHaveLength(4);
      const requestCountBeforeUnmount = router.fetchMock.mock.calls.length;
      rendered.unmount();
      rendered = null;

      await waitFor(() => expect(nativeAppMock.listeners.size).toBe(0));
      await act(async () => {
        for (const listener of listeners) listener({ isActive: true });
        setNavigatorOnline(false);
        window.dispatchEvent(new Event("offline"));
        setNavigatorOnline(true);
        window.dispatchEvent(new Event("online"));
        window.dispatchEvent(new Event("pageshow"));
        await Promise.resolve();
      });

      expect(router.fetchMock).toHaveBeenCalledTimes(requestCountBeforeUnmount);
      expect(router.records.every((record) => record.method === "GET")).toBe(true);
      expect(getUserMedia).not.toHaveBeenCalled();
    } finally {
      rendered?.unmount();
      restoreOwnProperty(navigator, "mediaDevices", originalMediaDevicesDescriptor);
    }
  });
});
