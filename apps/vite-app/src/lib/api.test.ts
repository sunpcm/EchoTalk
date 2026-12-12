import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  checkHealthReady,
  getCallCapabilities,
  parseCallCapabilities,
  claimCallLease,
  heartbeatCallLease,
  releaseCallLease,
  parseCallLeaseResponse,
  parseCallReleaseResponse,
  isValidUuid,
  isPositiveSafeInteger,
  isValidIsoCalendarTimestamp,
  validateCallLeaseOwner,
  type CallLeaseOwner,
  createSession,
  cancelSessionStart,
  getSessionToken,
  endSession,
  dispatchAgent,
  listSessions,
  listActiveSessions,
  getDailyProgress,
  getWeeklyProgress,
  parseWeeklyProgressResponse,
  getWeeklyGrammar,
  parseWeeklyGrammarSummary,
  parseSessionListResponse,
  parseDailyProgressResponse,
  getSessionDetail,
  getAnalysisStatus,
  retryAnalysis,
  getAssessment,
  getGrammarErrors,
  getKnowledgeStates,
  getSkills,
  getRecommendedCurriculum,
  getUserSettings,
  updateUserSettings,
  ApiError,
  getBaseUrl,
  type ApiRequestOptions,
  type DailyProgressResponse,
  type SessionListItem,
  type SessionListResponse,
  type CallCapabilitiesResponse,
  type CallLeaseResponse,
  type CallReleaseResponse,
  type WeeklyGrammarItem,
  type WeeklyGrammarSummary,
} from "./api";
import {
  setAccessTokenProvider,
  getAuthRevision,
  invalidateAuthSession,
  _resetAuthForTesting,
} from "./auth";
import * as apiErrorMessageModule from "./apiErrorMessage";
import * as apiRequestHeadersModule from "./apiRequestHeaders";
import * as apiRequestTimeoutModule from "./apiRequestTimeout";
import {
  ApiRequestAbortedError,
  ApiRequestTimeoutError,
  DEFAULT_API_REQUEST_TIMEOUT_MS,
  UPDATE_USER_SETTINGS_REQUEST_TIMEOUT_MS,
} from "./apiRequestTimeout";
import { zhCN } from "@/i18n/zh-CN";
import { getZonedWeekWindows } from "./localDayWindow";

type Assert<T extends true> = T;
type IsRequired<T, K extends keyof T> = Pick<T, K> extends Required<Pick<T, K>> ? true : false;
export type GeneratedContractAssertions = [
  Assert<IsRequired<DailyProgressResponse, "completed_sessions">>,
  Assert<IsRequired<DailyProgressResponse, "total_turns">>,
  Assert<IsRequired<SessionListItem, "ended_at">>,
  Assert<null extends SessionListItem["ended_at"] ? true : false>,
  Assert<IsRequired<SessionListResponse, "items">>,
  Assert<IsRequired<SessionListResponse, "next_cursor">>,
  Assert<null extends SessionListResponse["next_cursor"] ? true : false>,
  Assert<IsRequired<CallCapabilitiesResponse, "protocol_version">>,
  Assert<IsRequired<CallCapabilitiesResponse, "call_lease_mode">>,
  Assert<CallCapabilitiesResponse["protocol_version"] extends 1 ? true : false>,
  Assert<
    CallCapabilitiesResponse["call_lease_mode"] extends "disabled" | "livekit_cloud" ? true : false
  >,
  Assert<CallLeaseResponse["state"] extends "held" ? true : false>,
  Assert<CallReleaseResponse["released"] extends true ? true : false>,
  Assert<IsRequired<WeeklyGrammarSummary, "total_errors">>,
  Assert<IsRequired<WeeklyGrammarSummary, "items">>,
  Assert<IsRequired<WeeklyGrammarItem, "skill_tag">>,
  Assert<IsRequired<WeeklyGrammarItem, "count">>,
];

describe("API client", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    _resetAuthForTesting();
    globalThis.fetch = vi.fn();
    setAccessTokenProvider(() => "test-access-token");
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  const fetchMock = () => vi.mocked(globalThis.fetch);

  describe("七天聚合严格契约", () => {
    const response = (endDate = "2026-11-03", timezone = "Asia/Singapore") => ({
      days: getZonedWeekWindows(endDate, timezone).map((day) => ({
        ...day,
        completed_sessions: 0,
      })),
    });
    it("单次认证 GET、精确参数、no-store 与原有 signal", async () => {
      const body = response();
      fetchMock().mockResolvedValue({ ok: true, json: async () => body } as Response);
      const controller = new AbortController();
      expect(
        await getWeeklyProgress("2026-11-03", "Asia/Singapore", { signal: controller.signal }),
      ).toEqual(body);
      expect(fetchMock()).toHaveBeenCalledTimes(1);
      const [url, options] = fetchMock().mock.calls[0];
      expect(url).toBe(
        `${getBaseUrl()}/sessions/weekly-progress?end_date=2026-11-03&timezone=Asia%2FSingapore&include_recorded_duration=true`,
      );
      expect(options?.method ?? "GET").toBe("GET");
      expect(options?.cache).toBe("no-store");
      expect(new Headers(options?.headers).get("Authorization")).toBe("Bearer test-access-token");
      expect(options?.signal).toBeInstanceOf(AbortSignal);
    });

    it.each(["2026-03-08", "2026-11-01"])(
      "校验真实 NY DST 日界 %s，接受 UTC 的 +00:00 表达",
      (date) => {
        const body = response(date, "America/New_York");
        body.days.forEach((day) => {
          day.start = day.start.replace("Z", "+00:00");
          day.end = day.end.replace("Z", "+00:00");
        });
        expect(parseWeeklyProgressResponse(body, date, "America/New_York")).toEqual(body);
      },
    );

    it.each([
      [
        "六桶",
        (body: ReturnType<typeof response>) => {
          body.days.pop();
        },
      ],
      [
        "八桶",
        (body: ReturnType<typeof response>) => {
          body.days.push(body.days[6]);
        },
      ],
      [
        "乱序",
        (body: ReturnType<typeof response>) => {
          body.days.reverse();
        },
      ],
      [
        "重复日期",
        (body: ReturnType<typeof response>) => {
          body.days[1] = body.days[0];
        },
      ],
      [
        "错日界",
        (body: ReturnType<typeof response>) => {
          body.days[0].start = "2026-10-27T00:00:00Z";
        },
      ],
      [
        "无时区",
        (body: ReturnType<typeof response>) => {
          body.days[0].end = body.days[0].end.slice(0, -1);
        },
      ],
      [
        "负数",
        (body: ReturnType<typeof response>) => {
          body.days[0].completed_sessions = -1;
        },
      ],
      [
        "小数",
        (body: ReturnType<typeof response>) => {
          body.days[0].completed_sessions = 1.5;
        },
      ],
      [
        "不安全整数",
        (body: ReturnType<typeof response>) => {
          body.days[0].completed_sessions = Number.MAX_SAFE_INTEGER + 1;
        },
      ],
    ] as const)("拒绝 %s", (_label, mutate) => {
      const body = response();
      mutate(body);
      expect(() => parseWeeklyProgressResponse(body, "2026-11-03", "Asia/Singapore")).toThrow();
    });

    it("拒绝不完整/额外字段与非数值计数，严格绑定请求日期/时区", () => {
      const body = response();
      for (const invalid of [
        null,
        [],
        {},
        { ...body, raw: true },
        { days: body.days.map((day) => ({ ...day, raw: "private" })) },
        { days: body.days.map((day) => ({ ...day, completed_sessions: true })) },
        { days: body.days.map(({ date, start, end }) => ({ date, start, end })) },
      ]) {
        expect(() =>
          parseWeeklyProgressResponse(invalid, "2026-11-03", "Asia/Singapore"),
        ).toThrow();
      }
      expect(() => parseWeeklyProgressResponse(body, "2026-11-02", "Asia/Singapore")).toThrow();
      expect(() => parseWeeklyProgressResponse(body, "2026-11-03", "UTC")).toThrow();
    });

    it("跳日的零桶必须为零，不能伪造该日会话数", () => {
      const body = response("2011-12-31", "Pacific/Apia");
      expect(parseWeeklyProgressResponse(body, "2011-12-31", "Pacific/Apia")).toEqual(body);
      body.days[5].completed_sessions = 1;
      expect(() => parseWeeklyProgressResponse(body, "2011-12-31", "Pacific/Apia")).toThrow();
    });

    it("无效参数在联网之前失败", async () => {
      await expect(getWeeklyProgress("2026-02-29", "UTC")).rejects.toThrow();
      await expect(getWeeklyProgress("2026-11-03", "Invalid/Zone")).rejects.toThrow();
      expect(fetchMock()).not.toHaveBeenCalled();
    });

    it("401 沿用认证失效并只发送一次请求", async () => {
      const invalidate = vi.spyOn(await import("./auth"), "invalidateAuthSession");
      fetchMock().mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({ detail: "private" }),
      } as Response);
      await expect(getWeeklyProgress("2026-11-03", "UTC")).rejects.toBeInstanceOf(ApiError);
      expect(invalidate).toHaveBeenCalledTimes(1);
      expect(fetchMock()).toHaveBeenCalledTimes(1);
    });
  });

  describe("七天语法聚合严格契约", () => {
    const summary = (endDate = "2026-11-03", timezone = "Asia/Singapore") => {
      const windows = getZonedWeekWindows(endDate, timezone);
      const firstDay = windows[0];
      const lastDay = windows[windows.length - 1];
      return {
        start: firstDay.start,
        end: lastDay.end,
        total_errors: 7,
        items: [
          { skill_tag: "article_usage" as const, count: 4 },
          { skill_tag: "other" as const, count: 2 },
          { skill_tag: "preposition" as const, count: 1 },
        ],
      };
    };

    type WeeklyGrammarMutation = (body: WeeklyGrammarSummary) => void;
    const rejectedWeeklyGrammarCases: ReadonlyArray<
      readonly [label: string, mutate: WeeklyGrammarMutation]
    > = [
      ["额外字段", (body) => Object.assign(body, { raw: true })],
      ["错误start", (body) => void (body.start = "2026-10-27T15:00:00.000Z")],
      ["错误end", (body) => void (body.end = "2026-11-03T15:00:00.000Z")],
      ["负总数", (body) => void (body.total_errors = -1)],
      ["小数总数", (body) => void (body.total_errors = 1.5)],
      ["第四项", (body) => void body.items.push({ skill_tag: "preposition", count: 1 })],
      ["零计数", (body) => void (body.items[2].count = 0)],
      [
        "未知枚举",
        (body) => {
          body.items[0] = {
            ...body.items[0],
            skill_tag: "pronunciation" as unknown as WeeklyGrammarItem["skill_tag"],
          };
        },
      ],
      [
        "乱序count",
        (body) => {
          [body.items[0], body.items[1]] = [body.items[1], body.items[0]];
        },
      ],
      [
        "同分非字典序",
        (body) => {
          body.items = [
            { skill_tag: "article_usage", count: 4 },
            { skill_tag: "preposition", count: 2 },
            { skill_tag: "other", count: 2 },
          ];
        },
      ],
      [
        "非相邻重复tag",
        (body) => {
          body.items = [
            { skill_tag: "article_usage", count: 4 },
            { skill_tag: "other", count: 3 },
            { skill_tag: "article_usage", count: 2 },
          ];
        },
      ],
      [
        "零总数带items",
        (body) => {
          body.total_errors = 0;
          body.items = [{ skill_tag: "other", count: 1 }];
        },
      ],
      ["正总数空items", (body) => void (body.items = [])],
      ["总数小于Top3计数和", (body) => void (body.total_errors = 6)],
    ];

    it("单次认证GET、精确路径参数、no-store与signal", async () => {
      const body = summary();
      fetchMock().mockResolvedValue({ ok: true, json: async () => body } as Response);
      const controller = new AbortController();
      expect(
        await getWeeklyGrammar("2026-11-03", "Asia/Singapore", { signal: controller.signal }),
      ).toEqual(body);
      expect(fetchMock()).toHaveBeenCalledTimes(1);
      const [url, options] = fetchMock().mock.calls[0];
      expect(url).toBe(
        `${getBaseUrl()}/assessments/weekly-grammar?end_date=2026-11-03&timezone=Asia%2FSingapore`,
      );
      expect(options?.method ?? "GET").toBe("GET");
      expect(options?.cache).toBe("no-store");
      expect(new Headers(options?.headers).get("Authorization")).toBe("Bearer test-access-token");
      expect(options?.signal).toBeInstanceOf(AbortSignal);
    });

    for (const [label, mutate] of rejectedWeeklyGrammarCases) {
      it(`拒绝${label}`, () => {
        const body = summary();
        mutate(body);
        expect(() => parseWeeklyGrammarSummary(body, "2026-11-03", "Asia/Singapore")).toThrow();
      });
    }

    it("真实七日UTC边界、空态和请求归属严格绑定", () => {
      const body = summary();
      expect(body.start).toBe("2026-10-27T16:00:00.000Z");
      expect(body.end).toBe("2026-11-03T16:00:00.000Z");
      expect(parseWeeklyGrammarSummary(body, "2026-11-03", "Asia/Singapore")).toEqual(body);
      expect(() => parseWeeklyGrammarSummary(body, "2026-11-02", "Asia/Singapore")).toThrow();
      expect(() => parseWeeklyGrammarSummary(body, "2026-11-03", "UTC")).toThrow();
      const empty: WeeklyGrammarSummary = {
        start: body.start,
        end: body.end,
        total_errors: 0,
        items: [],
      };
      expect(parseWeeklyGrammarSummary(empty, "2026-11-03", "Asia/Singapore")).toEqual(empty);
    });

    it("DST与跳日窗口使用独立固定首末边界", () => {
      const newYork: WeeklyGrammarSummary = {
        start: "2026-10-26T04:00:00.000Z",
        end: "2026-11-02T05:00:00.000Z",
        total_errors: 1,
        items: [{ skill_tag: "other", count: 1 }],
      };
      const apia: WeeklyGrammarSummary = {
        start: "2011-12-25T10:00:00.000Z",
        end: "2011-12-31T10:00:00.000Z",
        total_errors: 1,
        items: [{ skill_tag: "other", count: 1 }],
      };
      expect(parseWeeklyGrammarSummary(newYork, "2026-11-01", "America/New_York")).toEqual(newYork);
      expect(parseWeeklyGrammarSummary(apia, "2011-12-31", "Pacific/Apia")).toEqual(apia);
    });

    it("接受同一UTC瞬间的Z无毫秒与.000Z表达，拒绝错误窗口", () => {
      const body = summary();
      const equivalent = {
        ...body,
        start: body.start.replace(".000Z", "Z"),
        end: body.end.replace(".000Z", "Z"),
      };
      expect(parseWeeklyGrammarSummary(equivalent, "2026-11-03", "Asia/Singapore")).toEqual(
        equivalent,
      );
      equivalent.start = "2026-10-27T15:00:00Z";
      expect(() => parseWeeklyGrammarSummary(equivalent, "2026-11-03", "Asia/Singapore")).toThrow();
    });

    it("无效参数在联网之前失败", async () => {
      await expect(getWeeklyGrammar("2026-02-29", "UTC")).rejects.toThrow();
      await expect(getWeeklyGrammar("2026-11-03", "Invalid/Zone")).rejects.toThrow();
      expect(fetchMock()).not.toHaveBeenCalled();
    });

    it("401沿用认证失效并只发送一次请求", async () => {
      const invalidate = vi.spyOn(await import("./auth"), "invalidateAuthSession");
      fetchMock().mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({ detail: "private" }),
      } as Response);
      await expect(getWeeklyGrammar("2026-11-03", "UTC")).rejects.toBeInstanceOf(ApiError);
      expect(invalidate).toHaveBeenCalledTimes(1);
      expect(fetchMock()).toHaveBeenCalledTimes(1);
    });
  });

  describe("Error handling", () => {
    it("parses health check errors correctly", async () => {
      const mockResponse = {
        ok: false,
        status: 503,
        json: () =>
          Promise.resolve({
            detail: {
              status: "not_ready",
              errors: {
                config: "自定义模式未验证通过。",
              },
            },
          }),
      };
      fetchMock().mockResolvedValue(mockResponse as unknown as Response);

      try {
        await checkHealthReady();
        expect.fail("Should have thrown");
      } catch (e: unknown) {
        expect(e).toBeInstanceOf(ApiError);
        if (e instanceof ApiError) {
          expect(e.status).toBe(503);
          expect(e.message).toBe("自定义模式未验证通过。");
        }
      }
    });

    it("parses validation errors correctly", async () => {
      const mockResponse = {
        ok: false,
        status: 422,
        json: () =>
          Promise.resolve({
            detail: [
              {
                loc: ["body", "mode"],
                msg: "field required",
                type: "value_error.missing",
              },
            ],
          }),
      };
      fetchMock().mockResolvedValue(mockResponse as unknown as Response);

      try {
        await checkHealthReady();
        expect.fail("Should have thrown");
      } catch (e: unknown) {
        expect(e).toBeInstanceOf(ApiError);
        if (e instanceof ApiError) {
          expect(e.status).toBe(422);
          expect(e.message).toBe("数据验证失败 (body.mode): field required");
        }
      }
    });

    it("parses string detail correctly", async () => {
      const mockResponse = {
        ok: false,
        status: 404,
        json: () =>
          Promise.resolve({
            detail: "会话不存在",
          }),
      };
      fetchMock().mockResolvedValue(mockResponse as unknown as Response);

      try {
        await checkHealthReady();
        expect.fail("Should have thrown");
      } catch (e: unknown) {
        expect(e).toBeInstanceOf(ApiError);
        if (e instanceof ApiError) {
          expect(e.status).toBe(404);
          expect(e.message).toBe("会话不存在");
        }
      }
    });

    it("parses object detail without message or errors correctly", async () => {
      const mockResponse = {
        ok: false,
        status: 500,
        json: () =>
          Promise.resolve({
            detail: {
              someField: "someValue",
            },
          }),
      };
      fetchMock().mockResolvedValue(mockResponse as unknown as Response);

      try {
        await checkHealthReady();
        expect.fail("Should have thrown");
      } catch (e: unknown) {
        expect(e).toBeInstanceOf(ApiError);
        if (e instanceof ApiError) {
          expect(e.status).toBe(500);
          expect(e.message).toBe('{"someField":"someValue"}');
        }
      }
    });

    describe("Robust error body guards (RF-11)", () => {
      interface ErrorBodyTestCase {
        name: string;
        status: number;
        body: unknown;
        expectedMessage: string;
        expectedData?: unknown;
      }

      const testCases: ErrorBodyTestCase[] = [
        // 422 验证异常异常结构回归
        {
          name: "detail as array with null (detail: [null])",
          status: 422,
          body: { detail: [null] },
          expectedMessage: "请求失败: 422",
          expectedData: { detail: [null] },
        },
        {
          name: "detail as empty array",
          status: 422,
          body: { detail: [] },
          expectedMessage: "请求失败: 422",
        },
        {
          name: "detail with non-object element",
          status: 422,
          body: { detail: [123] },
          expectedMessage: "请求失败: 422",
        },
        {
          name: "detail with invalid string loc (loc: string)",
          status: 422,
          body: { detail: [{ loc: "invalid_loc_string", msg: "field error" }] },
          expectedMessage: "数据验证失败 (Unknown): field error",
        },
        {
          name: "detail with invalid object loc (loc: {})",
          status: 422,
          body: { detail: [{ loc: {}, msg: "field error" }] },
          expectedMessage: "数据验证失败 (Unknown): field error",
        },
        {
          name: "detail with invalid loc element (loc: [null])",
          status: 422,
          body: { detail: [{ loc: [null], msg: "field error" }] },
          expectedMessage: "数据验证失败 (Unknown): field error",
        },
        {
          name: "detail with omitted loc (missing loc key)",
          status: 422,
          body: { detail: [{ msg: "missing loc field" }] },
          expectedMessage: "数据验证失败 (Unknown): missing loc field",
        },
        {
          name: "detail with numeric loc index",
          status: 422,
          body: { detail: [{ loc: ["items", 0, "name"], msg: "must be string" }] },
          expectedMessage: "数据验证失败 (items.0.name): must be string",
        },
        {
          name: "detail with non-string msg (msg: null)",
          status: 422,
          body: { detail: [{ loc: ["body"], msg: null }] },
          expectedMessage: "请求失败: 422",
        },
        {
          name: "detail with non-string msg (msg: number)",
          status: 422,
          body: { detail: [{ loc: ["body"], msg: 400 }] },
          expectedMessage: "请求失败: 422",
        },
        {
          name: "detail with non-string msg (msg: object)",
          status: 422,
          body: { detail: [{ loc: ["body"], msg: { nested: true } }] },
          expectedMessage: "请求失败: 422",
        },
        {
          name: "detail with missing msg",
          status: 422,
          body: { detail: [{ loc: ["body"] }] },
          expectedMessage: "请求失败: 422",
        },
        // r1 回归：已知有效空字符串/空loc数组分支保持
        {
          name: "detail validation error with empty string msg",
          status: 422,
          body: { detail: [{ loc: ["body"], msg: "" }] },
          expectedMessage: "数据验证失败 (body): ",
          expectedData: { detail: [{ loc: ["body"], msg: "" }] },
        },
        {
          name: "detail validation error with empty loc array",
          status: 422,
          body: { detail: [{ loc: [], msg: "root error" }] },
          expectedMessage: "数据验证失败 (): root error",
          expectedData: { detail: [{ loc: [], msg: "root error" }] },
        },
        {
          name: "empty detail string takes precedence over fallback message",
          status: 400,
          body: { detail: "", message: "fallback" },
          expectedMessage: "",
          expectedData: { detail: "", message: "fallback" },
        },
        // 异常 errors 字段
        {
          name: "errors as primitive string",
          status: 400,
          body: { errors: "not_a_record" },
          expectedMessage: "请求失败: 400",
        },
        {
          name: "errors with non-string first value (number)",
          status: 400,
          body: { errors: { code: 12345 } },
          expectedMessage: "请求失败: 400",
        },
        {
          name: "errors with non-string first value (object)",
          status: 400,
          body: { errors: { code: { nested: true } } },
          expectedMessage: "请求失败: 400",
        },
        {
          name: "errors with valid string first value",
          status: 400,
          body: { errors: { field: "参数错误" } },
          expectedMessage: "参数错误",
        },
        {
          name: "errors with empty string first value falls back to default",
          status: 400,
          body: { errors: { field: "" } },
          expectedMessage: "请求失败: 400",
        },
        // detail 对象嵌套错误
        {
          name: "detail.errors is null",
          status: 503,
          body: { detail: { errors: null } },
          expectedMessage: "请求失败: 503",
        },
        {
          name: "detail.errors with empty string falls back to default",
          status: 503,
          body: { detail: { errors: { config: "" } } },
          expectedMessage: "请求失败: 503",
        },
        {
          name: "detail.errors with non-string value",
          status: 503,
          body: { detail: { errors: { db: 999 } } },
          expectedMessage: "请求失败: 503",
        },
        {
          name: "detail.errors with valid string",
          status: 503,
          body: { detail: { errors: { redis: "连接失败" } } },
          expectedMessage: "连接失败",
        },
        {
          name: "detail.message is non-string (number)",
          status: 500,
          body: { detail: { message: 123 } },
          expectedMessage: "请求失败: 500",
        },
        {
          name: "detail.message is valid string",
          status: 500,
          body: { detail: { message: "数据库连接超时" } },
          expectedMessage: "数据库连接超时",
        },
        {
          name: "detail.message is empty string (falls back to JSON stringify)",
          status: 500,
          body: { detail: { message: "" } },
          expectedMessage: '{"message":""}',
        },
        {
          name: "detail.message is empty string with other fields preserves full object in JSON fallback",
          status: 500,
          body: { detail: { message: "", code: "ERR_CUSTOM", retryable: false } },
          expectedMessage: '{"message":"","code":"ERR_CUSTOM","retryable":false}',
        },
        // 顶层 message 字段
        {
          name: "top-level message is non-string (object)",
          status: 500,
          body: { message: { text: "err" } },
          expectedMessage: "请求失败: 500",
        },
        {
          name: "top-level message is valid string",
          status: 500,
          body: { message: "服务器内部异常" },
          expectedMessage: "服务器内部异常",
        },
        {
          name: "empty top-level message yields empty message",
          status: 500,
          body: { message: "" },
          expectedMessage: "",
          expectedData: { message: "" },
        },
        // 顶层原始非 Record body
        {
          name: "body is null",
          status: 500,
          body: null,
          expectedMessage: "请求失败: 500",
          expectedData: null,
        },
        {
          name: "body is number",
          status: 500,
          body: 12345,
          expectedMessage: "请求失败: 500",
          expectedData: 12345,
        },
        {
          name: "body is array of primitives",
          status: 500,
          body: [1, 2, 3],
          expectedMessage: "请求失败: 500",
          expectedData: [1, 2, 3],
        },
        {
          name: "body is boolean",
          status: 500,
          body: false,
          expectedMessage: "请求失败: 500",
          expectedData: false,
        },
      ];

      it.each(testCases)(
        "table-driven error parsing: $name",
        async ({ status, body, expectedMessage, expectedData }) => {
          fetchMock().mockResolvedValue({
            ok: false,
            status,
            json: () => Promise.resolve(body),
          } as unknown as Response);

          try {
            await checkHealthReady();
            expect.fail("Should have thrown ApiError");
          } catch (e: unknown) {
            expect(e).toBeInstanceOf(ApiError);
            if (e instanceof ApiError) {
              expect(e.status).toBe(status);
              expect(e.message).toBe(expectedMessage);
              if (expectedData !== undefined) {
                expect(e.data).toEqual(expectedData);
              }
            }
          }
          expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        },
      );

      it("handles non-JSON response when res.json rejects", async () => {
        fetchMock().mockResolvedValue({
          ok: false,
          status: 502,
          json: () => Promise.reject(new Error("Unexpected token < in JSON at position 0")),
        } as unknown as Response);

        try {
          await checkHealthReady();
          expect.fail("Should have thrown ApiError");
        } catch (e: unknown) {
          expect(e).toBeInstanceOf(ApiError);
          if (e instanceof ApiError) {
            expect(e.status).toBe(502);
            expect(e.message).toBe("请求失败: 502");
            expect(e.data).toEqual({});
          }
        }
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      });

      it("invalidates auth session on 401 even with abnormal body and preserves ApiError", async () => {
        const initialRev = getAuthRevision();
        fetchMock().mockResolvedValue({
          ok: false,
          status: 401,
          json: () => Promise.resolve({ detail: [null] }),
        } as unknown as Response);

        try {
          await checkHealthReady();
          expect.fail("Should have thrown ApiError");
        } catch (e: unknown) {
          expect(e).toBeInstanceOf(ApiError);
          if (e instanceof ApiError) {
            expect(e.status).toBe(401);
            expect(e.message).toBe("请求失败: 401");
            expect(e.data).toEqual({ detail: [null] });
          }
        }
        expect(getAuthRevision()).toBeGreaterThan(initialRev);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      });

      it("protects new auth session from late 401 response (revision guard)", async () => {
        let resolveFetch!: (res: Response) => void;
        const fetchPromise = new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        });

        const initialRev = getAuthRevision();
        fetchMock().mockImplementation(async () => {
          // 在 fetch 已经在途期间，发生外部重新认证使代际递增
          invalidateAuthSession();
          return fetchPromise;
        });

        const requestPromise = checkHealthReady();
        // 等待微任务使 fetch 被调用，此时 session 已被 invalidateAuthSession 递增
        await Promise.resolve();

        const updatedRev = getAuthRevision();
        expect(updatedRev).toBeGreaterThan(initialRev);

        // 迟到的 401 响应返回
        resolveFetch({
          ok: false,
          status: 401,
          json: () => Promise.resolve({ detail: "Session expired" }),
        } as unknown as Response);

        await expect(requestPromise).rejects.toThrow(ApiError);

        // 确认迟到的 401 没有再次使更新的 session 失效
        expect(getAuthRevision()).toBe(updatedRev);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      });

      it("never replays write requests on error and calls fetch exactly once", async () => {
        fetchMock().mockResolvedValue({
          ok: false,
          status: 422,
          json: () => Promise.resolve({ detail: [{ loc: "string", msg: "Invalid" }] }),
        } as unknown as Response);

        await expect(createSession("chat")).rejects.toThrow(ApiError);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      });

      it("proves request delegates header construction with final headers and one fetch", async () => {
        const validSessionId = "123e4567-e89b-12d3-a456-426614174000";
        const validDeviceId = "123e4567-e89b-12d3-a456-426614174001";
        const owner: CallLeaseOwner = { device_id: validDeviceId, generation: 7 };
        const delegatedHeaders = new Headers({
          "Content-Type": "application/problem+json",
          Authorization: "Bearer test-access-token",
          "X-Call-Device-Id": validDeviceId,
          "X-Call-Generation": "7",
          "X-Delegated": "true",
        });
        const spy = vi
          .spyOn(apiRequestHeadersModule, "buildApiRequestHeaders")
          .mockReturnValue(delegatedHeaders);
        fetchMock().mockResolvedValue({
          ok: true,
          json: () => Promise.resolve({ token: "token-1", ws_url: "wss://example.com" }),
        } as unknown as Response);

        try {
          await getSessionToken(validSessionId, owner);

          expect(spy).toHaveBeenCalledTimes(1);
          const [inputHeaders, accessToken] = spy.mock.calls[0]!;
          expect(new Headers(inputHeaders).get("X-Call-Device-Id")).toBe(validDeviceId);
          expect(new Headers(inputHeaders).get("X-Call-Generation")).toBe("7");
          expect(accessToken).toBe("test-access-token");

          const options = fetchMock().mock.calls[0]?.[1];
          expect(options?.headers).toBe(delegatedHeaders);
          const headers = new Headers(options?.headers);
          expect(headers.get("Content-Type")).toBe("application/problem+json");
          expect(headers.get("Authorization")).toBe("Bearer test-access-token");
          expect(headers.get("X-Call-Device-Id")).toBe(validDeviceId);
          expect(headers.get("X-Call-Generation")).toBe("7");
          expect(headers.get("X-Delegated")).toBe("true");
          expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        } finally {
          spy.mockRestore();
        }
      });

      it("proves request delegates to getApiErrorMessage on HTTP error with falsifiable test double", async () => {
        const spy = vi
          .spyOn(apiErrorMessageModule, "getApiErrorMessage")
          .mockReturnValue("falsifiable delegated error message");
        const mockBody = { detail: "original detail" };
        fetchMock().mockResolvedValue({
          ok: false,
          status: 422,
          json: () => Promise.resolve(mockBody),
        } as unknown as Response);

        try {
          await checkHealthReady();
          expect.fail("Should have thrown ApiError");
        } catch (e: unknown) {
          expect(e).toBeInstanceOf(ApiError);
          if (e instanceof ApiError) {
            expect(e.status).toBe(422);
            expect(e.message).toBe("falsifiable delegated error message");
            expect(e.data).toEqual(mockBody);
          }
          expect(spy).toHaveBeenCalledTimes(1);
          expect(spy).toHaveBeenCalledWith(422, mockBody);
          expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        } finally {
          spy.mockRestore();
        }
      });
    });
  });

  describe("Call capabilities API", () => {
    it("fetches call capabilities successfully with cache: no-store and token", async () => {
      const mockResult = { protocol_version: 1, call_lease_mode: "disabled" };
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockResult),
      } as unknown as Response);

      const res = await getCallCapabilities();
      expect(res).toEqual(mockResult);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/call-capabilities`,
        expect.objectContaining({
          cache: "no-store",
        }),
      );
      const options = fetchMock().mock.calls[0]?.[1];
      const headers = new Headers(options?.headers);
      expect(headers.get("Authorization")).toBe("Bearer test-access-token");
    });

    it("parses livekit_cloud mode correctly", async () => {
      const mockResult = { protocol_version: 1, call_lease_mode: "livekit_cloud" };
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockResult),
      } as unknown as Response);

      const res = await getCallCapabilities();
      expect(res).toEqual(mockResult);
    });

    it("rejects responses with extra fields", () => {
      expect(() =>
        parseCallCapabilities({
          protocol_version: 1,
          call_lease_mode: "disabled",
          extra_field: "unexpected",
        }),
      ).toThrow(/expected exactly protocol_version and call_lease_mode/);
    });

    it("rejects responses with missing fields", () => {
      expect(() => parseCallCapabilities({ protocol_version: 1 })).toThrow(
        /expected exactly protocol_version and call_lease_mode/,
      );
      expect(() => parseCallCapabilities({ call_lease_mode: "disabled" })).toThrow(
        /expected exactly protocol_version and call_lease_mode/,
      );
    });

    it("rejects responses with unsupported protocol_version", () => {
      expect(() =>
        parseCallCapabilities({ protocol_version: 2, call_lease_mode: "disabled" }),
      ).toThrow(/Unsupported capabilities protocol_version/);
      expect(() =>
        parseCallCapabilities({ protocol_version: 0, call_lease_mode: "disabled" }),
      ).toThrow(/Unsupported capabilities protocol_version/);
    });

    it("rejects responses with unsupported call_lease_mode", () => {
      expect(() =>
        parseCallCapabilities({ protocol_version: 1, call_lease_mode: "standalone" }),
      ).toThrow(/Unsupported call_lease_mode/);
    });

    it("rejects non-object responses", () => {
      expect(() => parseCallCapabilities(null)).toThrow(/expected an object/);
      expect(() => parseCallCapabilities([])).toThrow(/expected an object/);
      expect(() => parseCallCapabilities("string")).toThrow(/expected an object/);
    });

    it("propagates ApiError on 401 and invalidates auth session", async () => {
      const initialRev = getAuthRevision();
      fetchMock().mockResolvedValue({
        ok: false,
        status: 401,
        json: () => Promise.resolve({ detail: "Unauthorized" }),
      } as unknown as Response);

      await expect(getCallCapabilities()).rejects.toThrow(ApiError);
      expect(getAuthRevision()).toBeGreaterThan(initialRev);
    });
  });

  describe("Call lease API (CP-02 §9)", () => {
    const validSessionId = "550e8400-e29b-41d4-a716-446655440000";
    const validDeviceId = "a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d";
    const validExpiresAt = "2026-10-22T10:15:20Z";

    describe("Validation helpers", () => {
      it("validates UUIDs case-insensitively and rejects invalid formats", () => {
        expect(isValidUuid(validSessionId)).toBe(true);
        expect(isValidUuid(validSessionId.toUpperCase())).toBe(true);
        expect(isValidUuid("not-a-uuid")).toBe(false);
        expect(isValidUuid("550e8400e29b41d4a716446655440000")).toBe(false);
        expect(isValidUuid("")).toBe(false);
        expect(isValidUuid(null)).toBe(false);
        expect(isValidUuid(123)).toBe(false);
      });

      it("validates positive safe integers and rejects invalid values", () => {
        expect(isPositiveSafeInteger(1)).toBe(true);
        expect(isPositiveSafeInteger(42)).toBe(true);
        expect(isPositiveSafeInteger(Number.MAX_SAFE_INTEGER)).toBe(true);
        expect(isPositiveSafeInteger(0)).toBe(false);
        expect(isPositiveSafeInteger(-1)).toBe(false);
        expect(isPositiveSafeInteger(1.5)).toBe(false);
        expect(isPositiveSafeInteger(NaN)).toBe(false);
        expect(isPositiveSafeInteger(Infinity)).toBe(false);
        expect(isPositiveSafeInteger(Number.MAX_SAFE_INTEGER + 1)).toBe(false);
        expect(isPositiveSafeInteger("1")).toBe(false);
      });

      it("validates ISO calendar timestamps strictly without normalizing non-existent dates", () => {
        expect(isValidIsoCalendarTimestamp("2026-10-22T10:15:20Z")).toBe(true);
        expect(isValidIsoCalendarTimestamp("2026-10-22T10:15:20.123456Z")).toBe(true);
        expect(isValidIsoCalendarTimestamp("2026-10-22T10:15:20+08:00")).toBe(true);
        expect(isValidIsoCalendarTimestamp("2026-10-22T10:15:20-05:00")).toBe(true);
        expect(isValidIsoCalendarTimestamp("2024-02-29T12:00:00Z")).toBe(true); // 2024 is leap year

        // Non-existent calendar dates that Date.parse would otherwise roll forward
        expect(isValidIsoCalendarTimestamp("2026-02-29T10:00:00Z")).toBe(false); // 2026 is non-leap
        expect(isValidIsoCalendarTimestamp("2026-04-31T10:00:00Z")).toBe(false); // April has 30 days
        expect(isValidIsoCalendarTimestamp("2026-13-01T00:00:00Z")).toBe(false); // Invalid month
        expect(isValidIsoCalendarTimestamp("2026-00-01T00:00:00Z")).toBe(false);
        expect(isValidIsoCalendarTimestamp("2026-01-00T00:00:00Z")).toBe(false);
        expect(isValidIsoCalendarTimestamp("2026-01-01T24:00:00Z")).toBe(false); // Invalid hour

        // Missing or invalid timezone
        expect(isValidIsoCalendarTimestamp("2026-10-22T10:15:20")).toBe(false);
        expect(isValidIsoCalendarTimestamp("2026-10-22T10:15:20+25:00")).toBe(false);
        expect(isValidIsoCalendarTimestamp("invalid-timestamp")).toBe(false);
        expect(isValidIsoCalendarTimestamp(null)).toBe(false);
      });

      it("validates owner objects", () => {
        expect(validateCallLeaseOwner({ device_id: validDeviceId, generation: 2 })).toEqual({
          device_id: validDeviceId,
          generation: 2,
        });
        expect(() => validateCallLeaseOwner(null)).toThrow(/expected an object/);
        expect(() => validateCallLeaseOwner("owner")).toThrow(/expected an object/);
        expect(() => validateCallLeaseOwner({ device_id: "bad", generation: 1 })).toThrow(
          /Invalid owner.device_id/,
        );
        expect(() => validateCallLeaseOwner({ device_id: validDeviceId, generation: 0 })).toThrow(
          /Invalid owner.generation/,
        );
      });
    });

    describe("Input parameter guards (fetch guarding)", () => {
      it("claimCallLease rejects invalid parameters without fetching", async () => {
        await expect(claimCallLease("bad-session", validDeviceId)).rejects.toThrow(
          /Invalid sessionId/,
        );
        await expect(claimCallLease(validSessionId, "bad-device")).rejects.toThrow(
          /Invalid deviceId/,
        );
        await expect(
          claimCallLease(validSessionId, validDeviceId, "true" as unknown as boolean),
        ).rejects.toThrow(/Invalid takeover: expected a boolean/);
        await expect(
          claimCallLease(validSessionId, validDeviceId, 1 as unknown as boolean),
        ).rejects.toThrow(/Invalid takeover: expected a boolean/);
        await expect(
          claimCallLease(validSessionId, validDeviceId, null as unknown as boolean),
        ).rejects.toThrow(/Invalid takeover: expected a boolean/);

        expect(globalThis.fetch).not.toHaveBeenCalled();
      });

      it("heartbeatCallLease rejects invalid parameters without fetching", async () => {
        await expect(
          heartbeatCallLease("bad-session", { device_id: validDeviceId, generation: 1 }),
        ).rejects.toThrow(/Invalid sessionId/);
        await expect(
          heartbeatCallLease(validSessionId, null as unknown as CallLeaseOwner),
        ).rejects.toThrow(/Invalid owner/);
        await expect(
          heartbeatCallLease(validSessionId, { device_id: "bad-device", generation: 1 }),
        ).rejects.toThrow(/Invalid owner.device_id/);
        await expect(
          heartbeatCallLease(validSessionId, { device_id: validDeviceId, generation: -1 }),
        ).rejects.toThrow(/Invalid owner.generation/);

        expect(globalThis.fetch).not.toHaveBeenCalled();
      });

      it("releaseCallLease rejects invalid parameters without fetching", async () => {
        await expect(
          releaseCallLease("bad-session", { device_id: validDeviceId, generation: 1 }),
        ).rejects.toThrow(/Invalid sessionId/);
        await expect(
          releaseCallLease(validSessionId, null as unknown as CallLeaseOwner),
        ).rejects.toThrow(/Invalid owner/);
        await expect(
          releaseCallLease(validSessionId, { device_id: "bad-device", generation: 1 }),
        ).rejects.toThrow(/Invalid owner.device_id/);
        await expect(
          releaseCallLease(validSessionId, { device_id: validDeviceId, generation: 0 }),
        ).rejects.toThrow(/Invalid owner.generation/);

        expect(globalThis.fetch).not.toHaveBeenCalled();
      });

      it("getSessionToken with invalid owner rejects without fetching and does not silently fall back", async () => {
        await expect(
          getSessionToken(validSessionId, null as unknown as CallLeaseOwner),
        ).rejects.toThrow(/Invalid owner/);
        await expect(
          getSessionToken(validSessionId, {} as unknown as CallLeaseOwner),
        ).rejects.toThrow(/Invalid owner.device_id/);
        await expect(
          getSessionToken("bad-session", { device_id: validDeviceId, generation: 1 }),
        ).rejects.toThrow(/Invalid sessionId/);

        expect(globalThis.fetch).not.toHaveBeenCalled();
      });

      it("dispatchAgent with invalid owner rejects without fetching and does not silently fall back", async () => {
        await expect(
          dispatchAgent(validSessionId, null as unknown as CallLeaseOwner),
        ).rejects.toThrow(/Invalid owner/);
        await expect(
          dispatchAgent(validSessionId, {} as unknown as CallLeaseOwner),
        ).rejects.toThrow(/Invalid owner.device_id/);
        await expect(
          dispatchAgent("bad-session", { device_id: validDeviceId, generation: 1 }),
        ).rejects.toThrow(/Invalid sessionId/);

        expect(globalThis.fetch).not.toHaveBeenCalled();
      });
    });

    describe("Request protocols and header isolation", () => {
      it("claimCallLease defaults to takeover=false and only serializes contract fields", async () => {
        const mockResponse = {
          session_id: validSessionId,
          device_id: validDeviceId,
          generation: 1,
          state: "held",
          expires_at: validExpiresAt,
        };
        fetchMock().mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockResponse),
        } as unknown as Response);

        const result = await claimCallLease(validSessionId, validDeviceId);
        expect(result).toEqual(mockResponse);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        expect(globalThis.fetch).toHaveBeenCalledWith(
          `${getBaseUrl()}/sessions/${validSessionId}/call/claim`,
          expect.objectContaining({
            method: "POST",
            body: JSON.stringify({
              device_id: validDeviceId,
              takeover: false,
            }),
          }),
        );
        const options = fetchMock().mock.calls[0]?.[1];
        const headers = new Headers(options?.headers);
        expect(headers.get("Content-Type")).toBe("application/json");
        expect(headers.get("Authorization")).toBe("Bearer test-access-token");
        expect(headers.has("X-Call-Device-Id")).toBe(false);
      });

      it("claimCallLease sends takeover=true when explicitly requested", async () => {
        const mockResponse = {
          session_id: validSessionId,
          device_id: validDeviceId,
          generation: 2,
          state: "held",
          expires_at: validExpiresAt,
        };
        fetchMock().mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockResponse),
        } as unknown as Response);

        const result = await claimCallLease(validSessionId, validDeviceId, true);
        expect(result).toEqual(mockResponse);
        expect(globalThis.fetch).toHaveBeenCalledWith(
          `${getBaseUrl()}/sessions/${validSessionId}/call/claim`,
          expect.objectContaining({
            method: "POST",
            body: JSON.stringify({
              device_id: validDeviceId,
              takeover: true,
            }),
          }),
        );
      });

      it("heartbeatCallLease sends POST with exact contract fields", async () => {
        const mockResponse = {
          session_id: validSessionId,
          device_id: validDeviceId,
          generation: 3,
          state: "held",
          expires_at: validExpiresAt,
        };
        fetchMock().mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockResponse),
        } as unknown as Response);

        const owner: CallLeaseOwner = { device_id: validDeviceId, generation: 3 };
        const result = await heartbeatCallLease(validSessionId, owner);
        expect(result).toEqual(mockResponse);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        expect(globalThis.fetch).toHaveBeenCalledWith(
          `${getBaseUrl()}/sessions/${validSessionId}/call/heartbeat`,
          expect.objectContaining({
            method: "POST",
            body: JSON.stringify({
              device_id: validDeviceId,
              generation: 3,
            }),
          }),
        );
      });

      it("releaseCallLease sends POST with exact contract fields", async () => {
        const mockResponse = {
          released: true,
          generation: 3,
        };
        fetchMock().mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockResponse),
        } as unknown as Response);

        const owner: CallLeaseOwner = { device_id: validDeviceId, generation: 3 };
        const result = await releaseCallLease(validSessionId, owner);
        expect(result).toEqual(mockResponse);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        expect(globalThis.fetch).toHaveBeenCalledWith(
          `${getBaseUrl()}/sessions/${validSessionId}/call/release`,
          expect.objectContaining({
            method: "POST",
            body: JSON.stringify({
              device_id: validDeviceId,
              generation: 3,
            }),
          }),
        );
      });

      it("getSessionToken and dispatchAgent support optional owner with header isolation", async () => {
        const mockToken = { token: "token-1", ws_url: "wss://livekit.example.com" };
        const mockDispatch = { dispatched: true };
        fetchMock()
          .mockResolvedValueOnce({
            ok: true,
            json: () => Promise.resolve(mockToken),
          } as unknown as Response)
          .mockResolvedValueOnce({
            ok: true,
            json: () => Promise.resolve(mockToken),
          } as unknown as Response)
          .mockResolvedValueOnce({
            ok: true,
            json: () => Promise.resolve(mockDispatch),
          } as unknown as Response)
          .mockResolvedValueOnce({
            ok: true,
            json: () => Promise.resolve(mockDispatch),
          } as unknown as Response);

        const owner: CallLeaseOwner = { device_id: validDeviceId, generation: 5 };

        // 1. getSessionToken with owner
        await getSessionToken(validSessionId, owner);
        const tokenWithOptions = fetchMock().mock.calls[0]?.[1];
        const tokenWithHeaders = new Headers(tokenWithOptions?.headers);
        expect(tokenWithHeaders.get("X-Call-Device-Id")).toBe(validDeviceId);
        expect(tokenWithHeaders.get("X-Call-Generation")).toBe("5");
        expect(tokenWithHeaders.get("Authorization")).toBe("Bearer test-access-token");

        // 2. getSessionToken without owner (verifying no header leak)
        await getSessionToken(validSessionId);
        const tokenWithoutOptions = fetchMock().mock.calls[1]?.[1];
        const tokenWithoutHeaders = new Headers(tokenWithoutOptions?.headers);
        expect(tokenWithoutHeaders.has("X-Call-Device-Id")).toBe(false);
        expect(tokenWithoutHeaders.has("X-Call-Generation")).toBe(false);

        // 3. dispatchAgent with owner
        await dispatchAgent(validSessionId, owner);
        const dispatchWithOptions = fetchMock().mock.calls[2]?.[1];
        const dispatchWithHeaders = new Headers(dispatchWithOptions?.headers);
        expect(dispatchWithHeaders.get("X-Call-Device-Id")).toBe(validDeviceId);
        expect(dispatchWithHeaders.get("X-Call-Generation")).toBe("5");

        // 4. dispatchAgent without owner (verifying no header leak)
        await dispatchAgent(validSessionId);
        const dispatchWithoutOptions = fetchMock().mock.calls[3]?.[1];
        const dispatchWithoutHeaders = new Headers(dispatchWithoutOptions?.headers);
        expect(dispatchWithoutHeaders.has("X-Call-Device-Id")).toBe(false);
        expect(dispatchWithoutHeaders.has("X-Call-Generation")).toBe(false);
      });
    });

    describe("Request timeout and cancellation", () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      it("consumes the timeout module and classifies internal timeout exactly once", async () => {
        vi.useFakeTimers();
        const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
        const originalCreateHandle = apiRequestTimeoutModule.createApiRequestAbortHandle;
        let combinedSignal: AbortSignal | undefined;
        const createHandleSpy = vi
          .spyOn(apiRequestTimeoutModule, "createApiRequestAbortHandle")
          .mockImplementation((externalSignal, options) => {
            const handle = originalCreateHandle(externalSignal, options);
            combinedSignal = handle.signal;
            return handle;
          });
        fetchMock().mockImplementation(
          (_url, init) =>
            new Promise<Response>((_resolve, reject) => {
              const signal = init?.signal;
              expect(signal).toBeInstanceOf(AbortSignal);
              if (!signal) throw new Error("Expected the request abort signal");
              signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            }),
        );

        const requestPromise = checkHealthReady();
        await Promise.resolve();
        await Promise.resolve();

        expect(fetchMock()).toHaveBeenCalledTimes(1);
        const fetchOptions = fetchMock().mock.calls[0]?.[1];
        expect(fetchOptions?.signal).toBeInstanceOf(AbortSignal);
        expect(fetchOptions?.signal).toBe(combinedSignal);
        expect(createHandleSpy).toHaveBeenCalledWith(undefined, undefined);

        vi.advanceTimersByTime(DEFAULT_API_REQUEST_TIMEOUT_MS);

        await expect(requestPromise).rejects.toSatisfy((error: unknown) => {
          expect(error).toBeInstanceOf(ApiRequestTimeoutError);
          expect(error).not.toBeInstanceOf(ApiError);
          expect(error).toMatchObject({ kind: "timeout" });
          return true;
        });
        expect(fetchMock()).toHaveBeenCalledTimes(1);
        expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
        expect(consoleErrorSpy.mock.calls[0]?.[1]).toMatchObject({
          event: "api_request_timeout",
        });
      });

      it("classifies caller cancellation as a distinct error exactly once", async () => {
        const combinedController = new AbortController();
        const disposeSpy = vi.fn();
        let currentFailure: ApiRequestAbortedError | null = null;
        vi.spyOn(apiRequestTimeoutModule, "createApiRequestAbortHandle").mockReturnValue({
          signal: combinedController.signal,
          getFailure: () => currentFailure,
          dispose: disposeSpy,
        });
        const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
        fetchMock().mockImplementation(
          (_url, init) =>
            new Promise<Response>((_resolve, reject) => {
              const signal = init?.signal;
              if (!signal) throw new Error("Expected the request abort signal");
              signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            }),
        );

        const requestPromise = checkHealthReady();
        await Promise.resolve();
        await Promise.resolve();

        expect(fetchMock()).toHaveBeenCalledTimes(1);
        expect(fetchMock().mock.calls[0]?.[1]?.signal).toBe(combinedController.signal);

        const cancellation = new ApiRequestAbortedError();
        currentFailure = cancellation;
        combinedController.abort(cancellation);

        await expect(requestPromise).rejects.toBe(cancellation);
        expect(fetchMock()).toHaveBeenCalledTimes(1);
        expect(disposeSpy).toHaveBeenCalledTimes(1);
        expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
        expect(consoleErrorSpy.mock.calls[0]?.[1]).toMatchObject({
          event: "api_request_aborted",
        });
      });

      it("uses a longer explicit timeout budget for user settings updates", async () => {
        const createHandleSpy = vi.spyOn(apiRequestTimeoutModule, "createApiRequestAbortHandle");
        fetchMock().mockResolvedValue({
          ok: true,
          json: () => Promise.resolve({ is_custom_mode: false }),
        } as unknown as Response);

        await updateUserSettings({ theme: "warm" });

        expect(createHandleSpy).toHaveBeenCalledWith(undefined, {
          timeoutMs: UPDATE_USER_SETTINGS_REQUEST_TIMEOUT_MS,
        });
        expect(UPDATE_USER_SETTINGS_REQUEST_TIMEOUT_MS).toBeGreaterThan(
          DEFAULT_API_REQUEST_TIMEOUT_MS,
        );
        expect(fetchMock()).toHaveBeenCalledTimes(1);
      });
    });

    describe("Response parsing and failure closure", () => {
      it("accepts valid lease response with case-insensitive UUID matching", () => {
        const uppercaseSession = validSessionId.toUpperCase();
        const raw = {
          session_id: uppercaseSession,
          device_id: validDeviceId,
          generation: 1,
          state: "held",
          expires_at: validExpiresAt,
        };
        const parsed = parseCallLeaseResponse(raw, validSessionId, validDeviceId, 1);
        expect(parsed.session_id).toBe(uppercaseSession);
        expect(parsed.state).toBe("held");
      });

      it("rejects lease response with extra fields", () => {
        expect(() =>
          parseCallLeaseResponse(
            {
              session_id: validSessionId,
              device_id: validDeviceId,
              generation: 1,
              state: "held",
              expires_at: validExpiresAt,
              extra_property: "disallowed",
            },
            validSessionId,
            validDeviceId,
          ),
        ).toThrow(/expected exactly/);
      });

      it("rejects lease response with missing fields", () => {
        expect(() =>
          parseCallLeaseResponse(
            {
              session_id: validSessionId,
              device_id: validDeviceId,
              generation: 1,
              state: "held",
            },
            validSessionId,
            validDeviceId,
          ),
        ).toThrow(/expected exactly/);
      });

      it("rejects lease response with mismatched session_id or device_id", () => {
        expect(() =>
          parseCallLeaseResponse(
            {
              session_id: "00000000-0000-0000-0000-000000000000",
              device_id: validDeviceId,
              generation: 1,
              state: "held",
              expires_at: validExpiresAt,
            },
            validSessionId,
            validDeviceId,
          ),
        ).toThrow(/Mismatched lease response session_id/);

        expect(() =>
          parseCallLeaseResponse(
            {
              session_id: validSessionId,
              device_id: "00000000-0000-0000-0000-000000000000",
              generation: 1,
              state: "held",
              expires_at: validExpiresAt,
            },
            validSessionId,
            validDeviceId,
          ),
        ).toThrow(/Mismatched lease response device_id/);
      });

      it("rejects lease response with non-positive safe integer generation or mismatched generation", () => {
        expect(() =>
          parseCallLeaseResponse(
            {
              session_id: validSessionId,
              device_id: validDeviceId,
              generation: 0,
              state: "held",
              expires_at: validExpiresAt,
            },
            validSessionId,
            validDeviceId,
          ),
        ).toThrow(/generation must be a positive safe integer/);

        expect(() =>
          parseCallLeaseResponse(
            {
              session_id: validSessionId,
              device_id: validDeviceId,
              generation: 2,
              state: "held",
              expires_at: validExpiresAt,
            },
            validSessionId,
            validDeviceId,
            1, // expectedGeneration
          ),
        ).toThrow(/Mismatched lease response generation/);
      });

      it("rejects lease response with non-held state", () => {
        expect(() =>
          parseCallLeaseResponse(
            {
              session_id: validSessionId,
              device_id: validDeviceId,
              generation: 1,
              state: "free",
              expires_at: validExpiresAt,
            },
            validSessionId,
            validDeviceId,
          ),
        ).toThrow(/state must be 'held'/);
      });

      it("rejects lease response with non-existent calendar date", () => {
        expect(() =>
          parseCallLeaseResponse(
            {
              session_id: validSessionId,
              device_id: validDeviceId,
              generation: 1,
              state: "held",
              expires_at: "2026-02-29T10:00:00Z", // Non-leap year
            },
            validSessionId,
            validDeviceId,
          ),
        ).toThrow(/expires_at must be a valid ISO 8601 calendar timestamp/);
      });

      it("rejects non-object lease response", () => {
        expect(() => parseCallLeaseResponse(null, validSessionId, validDeviceId)).toThrow(
          /expected an object/,
        );
        expect(() => parseCallLeaseResponse([], validSessionId, validDeviceId)).toThrow(
          /expected an object/,
        );
      });

      it("parses valid release response and rejects invalid release response", () => {
        const validRelease = { released: true, generation: 4 };
        expect(parseCallReleaseResponse(validRelease, 4)).toEqual(validRelease);

        expect(() => parseCallReleaseResponse({ released: false, generation: 4 }, 4)).toThrow(
          /released must be true/,
        );
        expect(() => parseCallReleaseResponse({ released: true, generation: 5 }, 4)).toThrow(
          /Mismatched release response generation/,
        );
        expect(() =>
          parseCallReleaseResponse({ released: true, generation: 4, extra: 1 }, 4),
        ).toThrow(/expected exactly/);
        expect(() => parseCallReleaseResponse({ released: true }, 4)).toThrow(/expected exactly/);
      });
    });

    describe("HTTP errors and failure closure (no retry, no compensation)", () => {
      it("preserves ApiError with status and structured detail on 409 conflict", async () => {
        const conflictDetail = {
          code: "call_in_use",
          message: "Another device holds the call lease",
          conflict_session_id: "660e8400-e29b-41d4-a716-446655440000",
        };
        fetchMock().mockResolvedValue({
          ok: false,
          status: 409,
          json: () => Promise.resolve({ detail: conflictDetail }),
        } as unknown as Response);

        try {
          await claimCallLease(validSessionId, validDeviceId);
          expect.fail("Should have thrown ApiError");
        } catch (e: unknown) {
          expect(e).toBeInstanceOf(ApiError);
          const apiError = e as ApiError;
          expect(apiError.status).toBe(409);
          expect(apiError.data).toEqual({ detail: conflictDetail });
        }
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      });

      it("preserves ApiError on 502 provider unavailable without automatic compensation", async () => {
        const providerError = {
          code: "call_provider_unavailable",
          message: "LiveKit Cloud revocation failed",
        };
        fetchMock().mockResolvedValue({
          ok: false,
          status: 502,
          json: () => Promise.resolve({ detail: providerError }),
        } as unknown as Response);

        await expect(claimCallLease(validSessionId, validDeviceId, true)).rejects.toThrow(ApiError);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      });

      it("preserves ApiError on 503 disabled mode", async () => {
        fetchMock().mockResolvedValue({
          ok: false,
          status: 503,
          json: () =>
            Promise.resolve({
              detail: { code: "call_leases_disabled", message: "Call lease disabled" },
            }),
        } as unknown as Response);

        await expect(
          heartbeatCallLease(validSessionId, { device_id: validDeviceId, generation: 1 }),
        ).rejects.toThrow(ApiError);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      });

      it("invalidates auth session on 401 and does not replay write requests", async () => {
        const initialRev = getAuthRevision();
        fetchMock().mockResolvedValue({
          ok: false,
          status: 401,
          json: () => Promise.resolve({ detail: "Unauthorized" }),
        } as unknown as Response);

        await expect(
          releaseCallLease(validSessionId, { device_id: validDeviceId, generation: 1 }),
        ).rejects.toThrow(ApiError);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        expect(getAuthRevision()).toBeGreaterThan(initialRev);
      });

      it("propagates network errors directly without compensation", async () => {
        fetchMock().mockRejectedValue(new Error("Network connection failed"));

        await expect(claimCallLease(validSessionId, validDeviceId)).rejects.toThrow(
          "Network connection failed",
        );
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("Health check API", () => {
    it("calls checkHealthReady successfully", async () => {
      const mockResult = { status: "ready" };
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockResult),
      } as unknown as Response);

      const res = await checkHealthReady();
      expect(res).toEqual(mockResult);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/health/ready`,
        expect.any(Object),
      );
      const options = fetchMock().mock.calls[0]?.[1];
      const headers = new Headers(options?.headers);
      expect(headers.get("Content-Type")).toBe("application/json");
      expect(headers.get("Authorization")).toBe("Bearer test-access-token");
    });

    it("stops sending authorization immediately after logout", async () => {
      setAccessTokenProvider(() => null);
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ status: "ready" }),
      } as unknown as Response);

      await checkHealthReady();
      const options = fetchMock().mock.calls[0]?.[1];
      expect(new Headers(options?.headers).has("Authorization")).toBe(false);
    });
  });

  describe("Session API", () => {
    it("creates a session without docContext", async () => {
      const mockSession = {
        id: "sess-1",
        user_id: "u-1",
        mode: "free_talk",
        status: "active",
        started_at: "2025-01-01T00:00:00Z",
        ended_at: null,
        transcripts: [],
      };
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockSession),
      } as unknown as Response);

      const res = await createSession("free_talk");
      expect(res).toEqual(mockSession);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/sessions`,
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ mode: "free_talk" }),
        }),
      );
    });

    it("keeps the same UUID header on create and bodyless cancellation only", async () => {
      const id = "64570c01-a63b-4587-9d35-46c543ef8470";
      const key = "f94e4e44-e216-43ab-811e-b9c58acdf07d";
      fetchMock().mockResolvedValue({ ok: true, json: async () => ({ id }) } as Response);
      await createSession("scenario", undefined, { idempotencyKey: key });
      await cancelSessionStart(id, key);
      await createSession("free_talk");
      const [create, cancel, legacy] = fetchMock().mock.calls;
      expect(create[1]?.body).toBe(JSON.stringify({ mode: "scenario" }));
      expect(cancel[0]).toBe(`${getBaseUrl()}/sessions/${id}/cancel-start`);
      expect(cancel[1]?.body).toBeUndefined();
      for (const [, init] of [create, cancel]) {
        expect(init?.method).toBe("POST");
        expect(new Headers(init?.headers).get("Idempotency-Key")).toBe(key);
      }
      expect(new Headers(legacy[1]?.headers).has("Idempotency-Key")).toBe(false);
      expect(() => createSession("scenario", undefined, { idempotencyKey: "" })).toThrow();
      await expect(cancelSessionStart(id, "")).rejects.toThrow();
      await expect(cancelSessionStart("bad", key)).rejects.toThrow();
      expect(fetchMock()).toHaveBeenCalledTimes(3);
    });

    it("creates a session with docContext", async () => {
      const docContext = {
        content_type: "article",
        raw_text: "Sample text",
        prompt: "Discuss this article",
      };
      const mockSession = {
        id: "sess-2",
        user_id: "u-1",
        mode: "doc_chat",
        status: "active",
        started_at: "2025-01-01T00:00:00Z",
        ended_at: null,
        transcripts: [],
      };
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockSession),
      } as unknown as Response);

      const res = await createSession("doc_chat", docContext);
      expect(res).toEqual(mockSession);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/sessions`,
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ mode: "doc_chat", doc_context: docContext }),
        }),
      );
    });

    it("fetches session token", async () => {
      const mockToken = { token: "token-123", ws_url: "wss://livekit.example.com" };
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockToken),
      } as unknown as Response);

      const res = await getSessionToken("sess-1");
      expect(res).toEqual(mockToken);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/sessions/sess-1/token`,
        expect.anything(),
      );
    });

    it("ends a session", async () => {
      const mockSession = {
        id: "sess-1",
        user_id: "u-1",
        mode: "free_talk",
        status: "ended",
        started_at: "2025-01-01T00:00:00Z",
        ended_at: "2025-01-01T00:10:00Z",
        transcripts: [],
      };
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockSession),
      } as unknown as Response);

      const res = await endSession("sess-1");
      expect(res).toEqual(mockSession);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/sessions/sess-1/end`,
        expect.objectContaining({ method: "POST" }),
      );
    });

    it("dispatches agent", async () => {
      const mockDispatch = { dispatched: true };
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockDispatch),
      } as unknown as Response);

      const res = await dispatchAgent("sess-1");
      expect(res).toEqual(mockDispatch);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/sessions/sess-1/dispatch`,
        expect.objectContaining({ method: "POST" }),
      );
    });

    it("lists sessions with pagination envelope and query params", async () => {
      const mockResponse = {
        items: [
          {
            id: "38752299-15c9-4423-8920-dea740cc4801",
            mode: "free_talk",
            status: "completed",
            started_at: "2025-01-01T00:00:00Z",
            ended_at: "2025-01-01T00:10:00Z",
          },
        ],
        next_cursor: "next-cursor-123",
      };
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      } as unknown as Response);

      const res = await listSessions({
        status: "completed",
        start: "2025-01-01T00:00:00Z",
        end: "2025-01-01T12:00:00Z",
        limit: 10,
        cursor: "prev-cursor",
      });
      expect(res).toEqual(mockResponse);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/sessions?status=completed&start=2025-01-01T00%3A00%3A00Z&end=2025-01-01T12%3A00%3A00Z&limit=10&cursor=prev-cursor`,
        expect.anything(),
      );
    });

    it("lists active sessions preserving backend order and passing auth token", async () => {
      const mockActiveResponse = {
        items: [
          {
            id: "8f7e6d5c-4b3a-4210-9876-543210fedcba",
            mode: "doc_chat",
            status: "active",
            started_at: "2025-01-01T01:00:00Z",
            ended_at: null,
          },
          {
            id: "38752299-15c9-4423-8920-dea740cc4801",
            mode: "free_talk",
            status: "active",
            started_at: "2025-01-01T00:00:00Z",
            ended_at: null,
          },
        ],
        next_cursor: null,
      };
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockActiveResponse),
      } as unknown as Response);

      const res = await listActiveSessions();
      expect(res).toEqual(mockActiveResponse);
      expect(res.items[0].id).toBe("8f7e6d5c-4b3a-4210-9876-543210fedcba");
      expect(res.items[1].id).toBe("38752299-15c9-4423-8920-dea740cc4801");
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/sessions/active`,
        expect.objectContaining({
          headers: expect.any(Headers),
        }),
      );
      const options = fetchMock().mock.calls[0]?.[1];
      const headers = new Headers(options?.headers);
      expect(headers.get("Authorization")).toBe("Bearer test-access-token");
    });

    it("gets daily progress aggregation", async () => {
      const mockDaily = {
        completed_sessions: 3,
        total_turns: 18,
      };
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockDaily),
      } as unknown as Response);

      const res = await getDailyProgress("2025-01-01T00:00:00Z", "2025-01-01T23:59:59Z");
      expect(res).toEqual(mockDaily);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/sessions/daily-progress?start=2025-01-01T00%3A00%3A00Z&end=2025-01-01T23%3A59%3A59Z`,
        expect.anything(),
      );
    });

    it("parses valid and rejects invalid session list envelopes fail-closed", () => {
      // 成功用例
      const validEnvelope = {
        items: [
          {
            id: "38752299-15c9-4423-8920-dea740cc4801",
            mode: "free_talk",
            status: "active",
            started_at: "2026-10-25T10:00:00Z",
            ended_at: null,
          },
        ],
        next_cursor: "cur-1",
      };
      expect(parseSessionListResponse(validEnvelope)).toEqual(validEnvelope);

      // 非对象
      expect(() => parseSessionListResponse(null)).toThrow();
      expect(() => parseSessionListResponse([])).toThrow();
      // items 不是数组
      expect(() => parseSessionListResponse({ items: "not-array" })).toThrow();
      // next_cursor 类型错误
      expect(() => parseSessionListResponse({ items: [], next_cursor: 123 })).toThrow();
      // item 中 id 非合法 UUID
      expect(() =>
        parseSessionListResponse({
          items: [
            {
              id: "invalid-uuid",
              mode: "free_talk",
              status: "active",
              started_at: "2026-10-25T10:00:00Z",
            },
          ],
        }),
      ).toThrow();
      // started_at 非时区 ISO 时间戳
      expect(() =>
        parseSessionListResponse({
          items: [
            {
              id: "38752299-15c9-4423-8920-dea740cc4801",
              mode: "free_talk",
              status: "active",
              started_at: "2026-10-25 10:00:00",
            },
          ],
        }),
      ).toThrow();
    });

    it("parses valid and rejects invalid daily progress envelopes fail-closed", () => {
      // 成功用例
      const valid = { completed_sessions: 5, total_turns: 20 };
      expect(parseDailyProgressResponse(valid)).toEqual(valid);

      // 负数
      expect(() =>
        parseDailyProgressResponse({ completed_sessions: -1, total_turns: 0 }),
      ).toThrow();
      expect(() =>
        parseDailyProgressResponse({ completed_sessions: 0, total_turns: -5 }),
      ).toThrow();
      // 浮点数
      expect(() =>
        parseDailyProgressResponse({ completed_sessions: 1.5, total_turns: 0 }),
      ).toThrow();
      // 缺少字段
      expect(() => parseDailyProgressResponse({ completed_sessions: 1 })).toThrow();
      // 非对象
      expect(() => parseDailyProgressResponse("not-object")).toThrow();
    });

    it("gets session detail", async () => {
      const mockDetail = {
        id: "sess-1",
        user_id: "u-1",
        mode: "free_talk",
        status: "ended",
        started_at: "2025-01-01T00:00:00Z",
        ended_at: "2025-01-01T00:10:00Z",
        transcripts: [
          {
            id: 1,
            session_id: "sess-1",
            role: "user",
            content: "Hello",
            audio_url: null,
            timestamp_ms: 1000,
          },
        ],
      };
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockDetail),
      } as unknown as Response);

      const res = await getSessionDetail("sess-1");
      expect(res).toEqual(mockDetail);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/sessions/sess-1`,
        expect.anything(),
      );
    });

    it("gets explicit analysis status", async () => {
      const status = {
        session_id: "sess-1",
        status: "running",
        attempt_count: 1,
        error_code: null,
        retryable: false,
        started_at: "2025-01-01T00:00:01Z",
        finished_at: null,
        updated_at: "2025-01-01T00:00:01Z",
      };
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(status),
      } as unknown as Response);

      await expect(getAnalysisStatus("sess-1")).resolves.toEqual(status);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/sessions/sess-1/analysis-status`,
        expect.anything(),
      );
    });

    it("retries a failed analysis", async () => {
      const status = {
        session_id: "sess-1",
        status: "pending",
        attempt_count: 3,
        error_code: null,
        retryable: false,
        started_at: "2025-01-01T00:00:01Z",
        finished_at: null,
        updated_at: "2025-01-01T00:01:00Z",
      };
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(status),
      } as unknown as Response);

      await expect(retryAnalysis("sess-1")).resolves.toEqual(status);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/sessions/sess-1/analysis-retry`,
        expect.objectContaining({ method: "POST" }),
      );
    });
  });

  describe("Assessment API", () => {
    it("gets assessment", async () => {
      const mockAssessment = {
        id: "asm-1",
        session_id: "sess-1",
        overall_score: 85,
        phoneme_alignment: [],
        source: "demo_mock",
        provider: null,
        model_version: "demo-phoneme-rules-v1",
        is_synthetic: true,
        confidence: 0,
        provider_response_ref: null,
        created_at: "2025-01-01T00:00:00Z",
      };
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockAssessment),
      } as unknown as Response);

      const res = await getAssessment("sess-1");
      expect(res).toEqual(mockAssessment);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/assessments/sess-1`,
        expect.anything(),
      );
    });

    it("gets grammar errors", async () => {
      const mockGrammarErrors = [
        {
          id: "ge-1",
          session_id: "sess-1",
          skill_tag: "past_tense",
          original: "I go yesterday",
          corrected: "I went yesterday",
          error_type: "tense",
          created_at: "2025-01-01T00:00:00Z",
        },
      ];
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockGrammarErrors),
      } as unknown as Response);

      const res = await getGrammarErrors("sess-1");
      expect(res).toEqual(mockGrammarErrors);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/assessments/sess-1/grammar`,
        expect.anything(),
      );
    });

    it("gets knowledge states", async () => {
      const mockKnowledge = [
        {
          id: "ks-1",
          user_id: "u-1",
          skill_id: "sk-1",
          skill_name: "Past Tense",
          skill_category: "grammar",
          p_mastery: 0.75,
          updated_at: "2025-01-01T00:00:00Z",
        },
      ];
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockKnowledge),
      } as unknown as Response);

      const res = await getKnowledgeStates();
      expect(res).toEqual(mockKnowledge);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/assessments/knowledge/states?include_practice=true`,
        expect.anything(),
      );
    });

    it("gets skills", async () => {
      const mockSkills = [
        {
          id: "sk-1",
          name: "Past Tense",
          category: "grammar",
          description: "Use of past tense verbs",
        },
      ];
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockSkills),
      } as unknown as Response);

      const res = await getSkills();
      expect(res).toEqual(mockSkills);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/assessments/knowledge/skills`,
        expect.anything(),
      );
    });
  });

  describe("Curriculum API", () => {
    it("gets recommended curriculum", async () => {
      const mockCurriculum = {
        weakest_skill: "Past Tense",
        weakest_skill_mastery: 0.4,
        target_level: "B1",
        recommendations: [
          {
            scenario_name: "Job Interview",
            difficulty_cefr: "B1",
            category: "business",
            focus_skills: ["past_tense"],
            system_prompt_template: "Act as an interviewer",
          },
        ],
      };
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockCurriculum),
      } as unknown as Response);

      const res = await getRecommendedCurriculum();
      expect(res).toEqual(mockCurriculum);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/curriculum/next?include_goals=true`,
        expect.anything(),
      );
    });
  });

  describe("User Settings API", () => {
    it("gets user settings", async () => {
      const mockSettings = {
        is_custom_mode: false,
        stt_provider: "deepgram",
        llm_provider: "openrouter",
        llm_model: "gpt-4o",
        tts_provider: "cartesia",
        has_stt_key: true,
        has_llm_key: true,
        has_tts_key: true,
        stt_status: "verified",
        llm_status: "verified",
        tts_status: "verified",
      };
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockSettings),
      } as unknown as Response);

      const res = await getUserSettings();
      expect(res).toEqual(mockSettings);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/user/settings`,
        expect.anything(),
      );
    });

    it("updates user settings", async () => {
      const updateData = {
        voice_preset: "custom" as const,
        voice_revision: 5,
        is_custom_mode: true,
        llm_provider: "siliconflow" as const,
        llm_key: "sk-secret-key",
      };
      const mockResponse = {
        is_custom_mode: true,
        stt_provider: "deepgram",
        llm_provider: "siliconflow",
        llm_model: "deepseek-v3",
        tts_provider: "cartesia",
        has_stt_key: true,
        has_llm_key: true,
        has_tts_key: true,
        stt_status: "verified",
        llm_status: "verified",
        tts_status: "verified",
      };
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      } as unknown as Response);

      const res = await updateUserSettings(updateData);
      expect(res).toEqual(mockResponse);
      expect(globalThis.fetch).toHaveBeenCalledWith(
        `${getBaseUrl()}/user/settings`,
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify(updateData),
        }),
      );
    });
  });

  describe("Public cancellation API (RF-11 A66)", () => {
    const validSessionId = "550e8400-e29b-41d4-a716-446655440000";
    const validDeviceId = "a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d";
    const owner: CallLeaseOwner = { device_id: validDeviceId, generation: 3 };
    const docContext = {
      content_type: "article",
      raw_text: "Sample text",
      prompt: "Discuss this article",
    };

    const publicCalls: ReadonlyArray<{
      name: string;
      invoke: (options: ApiRequestOptions) => Promise<unknown>;
    }> = [
      { name: "getCallCapabilities", invoke: (options) => getCallCapabilities(options) },
      {
        name: "claimCallLease",
        invoke: (options) => claimCallLease(validSessionId, validDeviceId, true, options),
      },
      {
        name: "heartbeatCallLease",
        invoke: (options) => heartbeatCallLease(validSessionId, owner, options),
      },
      {
        name: "releaseCallLease",
        invoke: (options) => releaseCallLease(validSessionId, owner, options),
      },
      { name: "checkHealthReady", invoke: (options) => checkHealthReady(options) },
      {
        name: "createSession",
        invoke: (options) => createSession("doc_chat", docContext, options),
      },
      {
        name: "getSessionToken without owner",
        invoke: (options) => getSessionToken(validSessionId, undefined, options),
      },
      {
        name: "getSessionToken with owner",
        invoke: (options) => getSessionToken(validSessionId, owner, options),
      },
      {
        name: "endSession",
        invoke: (options) => endSession(validSessionId, options),
      },
      {
        name: "dispatchAgent without owner",
        invoke: (options) => dispatchAgent(validSessionId, undefined, options),
      },
      {
        name: "dispatchAgent with owner",
        invoke: (options) => dispatchAgent(validSessionId, owner, options),
      },
      {
        name: "listSessions",
        invoke: (options) => listSessions({ status: "completed", limit: 10 }, options),
      },
      {
        name: "listActiveSessions",
        invoke: (options) => listActiveSessions({ limit: 10 }, options),
      },
      {
        name: "getDailyProgress",
        invoke: (options) =>
          getDailyProgress("2026-11-01T00:00:00Z", "2026-11-01T23:59:59Z", options),
      },
      {
        name: "getWeeklyProgress",
        invoke: (options) => getWeeklyProgress("2026-11-03", "Asia/Singapore", options),
      },
      {
        name: "getWeeklyGrammar",
        invoke: (options) => getWeeklyGrammar("2026-11-03", "Asia/Singapore", options),
      },
      {
        name: "getSessionDetail",
        invoke: (options) => getSessionDetail(validSessionId, options),
      },
      {
        name: "getAnalysisStatus",
        invoke: (options) => getAnalysisStatus(validSessionId, options),
      },
      {
        name: "retryAnalysis",
        invoke: (options) => retryAnalysis(validSessionId, options),
      },
      {
        name: "getAssessment",
        invoke: (options) => getAssessment(validSessionId, options),
      },
      {
        name: "getGrammarErrors",
        invoke: (options) => getGrammarErrors(validSessionId, options),
      },
      {
        name: "getKnowledgeStates",
        invoke: (options) => getKnowledgeStates(options),
      },
      { name: "getSkills", invoke: (options) => getSkills(options) },
      {
        name: "getRecommendedCurriculum",
        invoke: (options) => getRecommendedCurriculum(options),
      },
      { name: "getUserSettings", invoke: (options) => getUserSettings(options) },
      {
        name: "updateUserSettings",
        invoke: (options) => updateUserSettings({ theme: "warm" }, options),
      },
    ];

    it.each(publicCalls)(
      "$name short-circuits a pre-cancelled public signal before fetch",
      async ({ invoke }) => {
        const controller = new AbortController();
        controller.abort();

        await expect(invoke({ signal: controller.signal })).rejects.toBeInstanceOf(
          ApiRequestAbortedError,
        );
        expect(fetchMock()).not.toHaveBeenCalled();
      },
    );

    it("forwards a public signal in flight and isolates a concurrent request", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      let resolveCapabilities!: (response: Response) => void;
      let capabilitiesSignal: AbortSignal | null | undefined;
      fetchMock().mockImplementation((url, init) => {
        const signal = init?.signal;
        if (!signal) throw new Error("Expected the combined request signal");

        if (String(url).endsWith("/health/ready")) {
          return new Promise<Response>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        }

        if (String(url).endsWith("/call-capabilities")) {
          capabilitiesSignal = signal;
          return new Promise<Response>((resolve) => {
            resolveCapabilities = resolve;
          });
        }

        throw new Error(`Unexpected URL: ${String(url)}`);
      });

      const healthController = new AbortController();
      const capabilitiesController = new AbortController();
      const healthRequest = checkHealthReady({ signal: healthController.signal });
      const capabilitiesRequest = getCallCapabilities({
        signal: capabilitiesController.signal,
      });

      await vi.waitFor(() => expect(fetchMock()).toHaveBeenCalledTimes(2));
      expect(capabilitiesSignal).toBeInstanceOf(AbortSignal);

      healthController.abort();
      await expect(healthRequest).rejects.toBeInstanceOf(ApiRequestAbortedError);
      expect(capabilitiesController.signal.aborted).toBe(false);
      expect(capabilitiesSignal?.aborted).toBe(false);

      resolveCapabilities({
        ok: true,
        json: () => Promise.resolve({ protocol_version: 1, call_lease_mode: "disabled" }),
      } as unknown as Response);
      await expect(capabilitiesRequest).resolves.toEqual({
        protocol_version: 1,
        call_lease_mode: "disabled",
      });
      expect(fetchMock()).toHaveBeenCalledTimes(2);
    });

    it("preserves write bodies and owner headers with one fetch per request", async () => {
      const controller = new AbortController();
      const options = Object.freeze({ signal: controller.signal });
      const leaseResponse = {
        session_id: validSessionId,
        device_id: validDeviceId,
        generation: 4,
        state: "held",
        expires_at: "2026-11-01T10:15:20Z",
      };
      fetchMock()
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve(leaseResponse),
        } as unknown as Response)
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ dispatched: true }),
        } as unknown as Response);

      await claimCallLease(validSessionId, validDeviceId, true, options);
      expect(fetchMock()).toHaveBeenCalledTimes(1);
      const claimOptions = fetchMock().mock.calls[0]?.[1];
      expect(claimOptions?.body).toBe(JSON.stringify({ device_id: validDeviceId, takeover: true }));
      expect(claimOptions?.signal).toBeInstanceOf(AbortSignal);
      const claimHeaders = new Headers(claimOptions?.headers);
      expect(claimHeaders.has("X-Call-Device-Id")).toBe(false);
      expect(claimHeaders.get("Authorization")).toBe("Bearer test-access-token");

      await dispatchAgent(validSessionId, owner, options);
      expect(fetchMock()).toHaveBeenCalledTimes(2);
      const dispatchOptions = fetchMock().mock.calls[1]?.[1];
      expect(dispatchOptions?.method).toBe("POST");
      expect(dispatchOptions?.signal).toBeInstanceOf(AbortSignal);
      const dispatchHeaders = new Headers(dispatchOptions?.headers);
      expect(dispatchHeaders.get("X-Call-Device-Id")).toBe(validDeviceId);
      expect(dispatchHeaders.get("X-Call-Generation")).toBe("3");
      expect(dispatchHeaders.get("Authorization")).toBe("Bearer test-access-token");
      expect(options).toEqual({ signal: controller.signal });
    });

    it("cancels an in-flight public write once without replay", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const controller = new AbortController();
      fetchMock().mockImplementation(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            if (!signal) throw new Error("Expected the combined request signal");
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          }),
      );

      const requestPromise = updateUserSettings({ theme: "warm" }, { signal: controller.signal });
      await vi.waitFor(() => expect(fetchMock()).toHaveBeenCalledTimes(1));
      const requestOptions = fetchMock().mock.calls[0]?.[1];
      expect(requestOptions?.method).toBe("PUT");
      expect(requestOptions?.body).toBe(JSON.stringify({ theme: "warm" }));

      controller.abort();
      await expect(requestPromise).rejects.toBeInstanceOf(ApiRequestAbortedError);
      expect(fetchMock()).toHaveBeenCalledTimes(1);
    });

    it("treats absent and null signals as equivalent without mutation", async () => {
      const createHandleSpy = vi.spyOn(apiRequestTimeoutModule, "createApiRequestAbortHandle");
      const nullSignalOptions = Object.freeze({ signal: null });
      fetchMock()
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ status: "ready" }),
        } as unknown as Response)
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ protocol_version: 1, call_lease_mode: "disabled" }),
        } as unknown as Response);

      await checkHealthReady();
      await getCallCapabilities(nullSignalOptions);

      expect(createHandleSpy).toHaveBeenNthCalledWith(1, undefined, undefined);
      expect(createHandleSpy).toHaveBeenNthCalledWith(2, null, undefined);
      expect(nullSignalOptions).toEqual({ signal: null });
      expect(fetchMock()).toHaveBeenCalledTimes(2);
    });

    it("preserves HTTP 401 ApiError and auth invalidation when a signal is provided", async () => {
      const initialRev = getAuthRevision();
      const controller = new AbortController();
      const options = Object.freeze({ signal: controller.signal });
      vi.spyOn(console, "error").mockImplementation(() => {});
      fetchMock().mockResolvedValue({
        ok: false,
        status: 401,
        json: () => Promise.resolve({ detail: "Unauthorized" }),
      } as unknown as Response);

      await expect(listSessions(undefined, options)).rejects.toSatisfy((error: unknown) => {
        expect(error).toBeInstanceOf(ApiError);
        expect(error).toMatchObject({ status: 401 });
        return true;
      });
      expect(getAuthRevision()).toBeGreaterThan(initialRev);
      expect(fetchMock()).toHaveBeenCalledTimes(1);
      expect(controller.signal.aborted).toBe(false);
    });

    it("keeps the auth revision guard ahead of a pre-cancelled public signal", async () => {
      const controller = new AbortController();
      controller.abort();
      setAccessTokenProvider(async () => {
        invalidateAuthSession();
        return "token-1";
      });

      await expect(checkHealthReady({ signal: controller.signal })).rejects.toThrow(
        zhCN.auth.sessionChanged,
      );
      expect(fetchMock()).not.toHaveBeenCalled();
    });

    it("keeps the 15s settings budget when a public signal is provided", async () => {
      const controller = new AbortController();
      const options = Object.freeze({ signal: controller.signal });
      const createHandleSpy = vi.spyOn(apiRequestTimeoutModule, "createApiRequestAbortHandle");
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ is_custom_mode: false }),
      } as unknown as Response);

      await updateUserSettings({ theme: "warm" }, options);

      expect(createHandleSpy).toHaveBeenCalledWith(controller.signal, {
        timeoutMs: UPDATE_USER_SETTINGS_REQUEST_TIMEOUT_MS,
      });
      expect(fetchMock()).toHaveBeenCalledTimes(1);
      expect(options).toEqual({ signal: controller.signal });
    });
  });

  describe("Auth revision and 401 handling", () => {
    it("aborts before fetch if auth revision changes during token acquisition", async () => {
      fetchMock().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ status: "ready" }),
      } as unknown as Response);

      let triggerRevisionChangeDuringToken: () => void = () => undefined;
      setAccessTokenProvider(async () => {
        triggerRevisionChangeDuringToken();
        return "token-1";
      });

      triggerRevisionChangeDuringToken = () => {
        invalidateAuthSession();
      };

      await expect(checkHealthReady()).rejects.toThrow(zhCN.auth.sessionChanged);
      // 绝不能用新账号凭据发送旧意图请求
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it("triggers invalidateAuthSession on 401 and propagates ApiError(401) without retrying", async () => {
      const initialRev = getAuthRevision();
      fetchMock().mockResolvedValue({
        ok: false,
        status: 401,
        json: () => Promise.resolve({ detail: "Token invalid" }),
      } as unknown as Response);

      await expect(checkHealthReady()).rejects.toThrow(ApiError);
      // revision 应被递增
      expect(getAuthRevision()).toBeGreaterThan(initialRev);
      // 绝不重放写请求或重试
      expect(fetchMock()).toHaveBeenCalledTimes(1);
    });

    it("handles 401 on listActiveSessions by invalidating session", async () => {
      const initialRev = getAuthRevision();
      fetchMock().mockResolvedValue({
        ok: false,
        status: 401,
        json: () => Promise.resolve({ detail: "Unauthorized" }),
      } as unknown as Response);

      await expect(listActiveSessions()).rejects.toThrow(ApiError);
      expect(getAuthRevision()).toBeGreaterThan(initialRev);
      expect(fetchMock()).toHaveBeenCalledTimes(1);
    });

    it("does not invalidate newer session if 401 is from a stale request with an older revision", async () => {
      let resolveFetch!: (res: Response) => void;
      fetchMock().mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveFetch = resolve;
          }),
      );

      const requestPromise = checkHealthReady();
      // 等待微任务让 fetch 被发起调用
      await Promise.resolve();

      // 在请求在途期间，发生登出或新登录，revision 递增
      invalidateAuthSession();
      const currentRev = getAuthRevision();

      // 旧请求迟到返回 401
      resolveFetch({
        ok: false,
        status: 401,
        json: () => Promise.resolve({ detail: "Stale 401" }),
      } as unknown as Response);

      await expect(requestPromise).rejects.toThrow(ApiError);
      // 当前较新的 revision 绝不应被旧 401 冲掉！
      expect(getAuthRevision()).toBe(currentRev);
    });
  });

  describe("Safe Local Diagnostics Instrumentation (CP-06)", () => {
    let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
    let consoleWarnSpy: ReturnType<typeof vi.spyOn>;
    let consoleLogSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      consoleLogSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    });

    it("emits zero diagnostic logs on successful API request", async () => {
      fetchMock().mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ status: "ready" }),
      } as unknown as Response);

      const res = await checkHealthReady();
      expect(res).toEqual({ status: "ready" });
      expect(consoleErrorSpy).not.toHaveBeenCalled();
      expect(consoleWarnSpy).not.toHaveBeenCalled();
      expect(consoleLogSpy).not.toHaveBeenCalled();
    });

    it("emits sanitized api_http_failed on HTTP 503 and preserves original ApiError & data", async () => {
      const sensitiveCanaryBody = {
        detail: "Database connection failed",
        secret_jwt: "canary-super-secret-jwt-token",
        internal_doc: "confidential student analysis transcript",
      };

      fetchMock().mockResolvedValue({
        ok: false,
        status: 503,
        json: () => Promise.resolve(sensitiveCanaryBody),
      } as unknown as Response);

      await expect(checkHealthReady()).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(ApiError);
        const apiErr = err as ApiError;
        expect(apiErr.status).toBe(503);
        expect(apiErr.message).toBe("Database connection failed");
        expect(apiErr.data).toEqual(sensitiveCanaryBody);
        return true;
      });

      // 验证控制台日志仅有前缀与纯净白名单 record
      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
      const [prefix, record] = consoleErrorSpy.mock.calls[0];
      expect(prefix).toBe("[diagnostic]");
      expect(record).toEqual({
        schema_version: 1,
        app_version: expect.any(String),
        platform: expect.any(String),
        event: "api_http_failed",
        status: 503,
      });

      // 序列化后断言绝无敏感 canary 泄漏
      const serialized = JSON.stringify(record);
      expect(serialized).not.toContain("canary-super-secret-jwt-token");
      expect(serialized).not.toContain("confidential student analysis transcript");
      expect(serialized).not.toContain("Database connection failed");
      expect(serialized).not.toContain("Authorization");
      expect(serialized).not.toContain("/health/ready");
    });

    it("emits sanitized api_http_failed on 401 and preserves auth invalidation semantics", async () => {
      const initialRev = getAuthRevision();
      fetchMock().mockResolvedValue({
        ok: false,
        status: 401,
        json: () =>
          Promise.resolve({
            detail: "Token expired",
            canary_leak: "secret-bearer-token-12345",
          }),
      } as unknown as Response);

      await expect(listSessions()).rejects.toThrow(ApiError);

      // 原认证失效逻辑与代际递增保持不变
      expect(getAuthRevision()).toBeGreaterThan(initialRev);

      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
      const [prefix, record] = consoleErrorSpy.mock.calls[0];
      expect(prefix).toBe("[diagnostic]");
      expect(record).toEqual({
        schema_version: 1,
        app_version: expect.any(String),
        platform: expect.any(String),
        event: "api_http_failed",
        status: 401,
      });

      const serialized = JSON.stringify(record);
      expect(serialized).not.toContain("secret-bearer-token-12345");
      expect(serialized).not.toContain("Token expired");
      expect(serialized).not.toContain("/sessions");
    });

    it("rethrows exact network error on fetch reject and emits api_network_failed once", async () => {
      const networkError = new TypeError("Failed to fetch: net::ERR_CONNECTION_REFUSED");
      fetchMock().mockRejectedValue(networkError);

      let thrownError: unknown = null;
      try {
        await checkHealthReady();
      } catch (err) {
        thrownError = err;
      }

      // 严格全等：原对象原样 rethrow
      expect(thrownError).toBe(networkError);
      expect(fetchMock()).toHaveBeenCalledTimes(1);

      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
      const [prefix, record] = consoleErrorSpy.mock.calls[0];
      expect(prefix).toBe("[diagnostic]");
      expect(record).toEqual({
        schema_version: 1,
        app_version: expect.any(String),
        platform: expect.any(String),
        event: "api_network_failed",
      });

      const serialized = JSON.stringify(record);
      expect(serialized).not.toContain("ERR_CONNECTION_REFUSED");
      expect(serialized).not.toContain("/health/ready");
    });

    it("does not classify auth provider error as api_network_failed", async () => {
      setAccessTokenProvider(() => {
        throw new Error("Local auth storage corrupted");
      });

      await expect(checkHealthReady()).rejects.toThrow("Local auth storage corrupted");
      expect(fetchMock()).not.toHaveBeenCalled();
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    it("preserves response.json parsing error without emitting inaccurate events", async () => {
      const jsonParseError = new SyntaxError("Unexpected token < in JSON at position 0");
      fetchMock().mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.reject(jsonParseError),
      } as unknown as Response);

      await expect(checkHealthReady()).rejects.toBe(jsonParseError);
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    it("does not disrupt API request or response if console.error throws", async () => {
      consoleErrorSpy.mockImplementation(() => {
        throw new Error("Console pipe broken");
      });

      fetchMock().mockResolvedValue({
        ok: false,
        status: 503,
        json: () => Promise.resolve({ detail: "Unavailable" }),
      } as unknown as Response);

      // 控制台 sink 失败绝不影响原有的 ApiError 抛出和处理
      await expect(checkHealthReady()).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(ApiError);
        expect((err as ApiError).status).toBe(503);
        return true;
      });
    });
  });

  describe("parseSessionListResponse strict schema validation", () => {
    const validItem = {
      id: "3fa85f64-5717-4562-b3fc-2c963f66afa6",
      mode: "free_talk",
      status: "completed",
      started_at: "2026-10-25T10:00:00Z",
      ended_at: "2026-10-25T10:10:00Z",
    };

    it("accepts valid list response with null or valid next_cursor", () => {
      const res1 = parseSessionListResponse({
        items: [validItem],
        next_cursor: null,
      });
      expect(res1.items).toHaveLength(1);
      expect(res1.next_cursor).toBeNull();

      const res2 = parseSessionListResponse({
        items: [{ ...validItem, ended_at: null }],
        next_cursor: "valid-cursor-token",
      });
      expect(res2.items[0].ended_at).toBeNull();
      expect(res2.next_cursor).toBe("valid-cursor-token");
    });

    it("rejects empty string next_cursor", () => {
      expect(() =>
        parseSessionListResponse({
          items: [validItem],
          next_cursor: "",
        }),
      ).toThrow("next_cursor cannot be an empty string");
    });

    it("rejects next_cursor exceeding 1024 chars", () => {
      expect(() =>
        parseSessionListResponse({
          items: [validItem],
          next_cursor: "a".repeat(1025),
        }),
      ).toThrow("next_cursor length exceeds 1024");
    });

    it("rejects items exceeding maximum limit of 100", () => {
      const items = Array.from({ length: 101 }, (_, i) => ({
        ...validItem,
        id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      }));
      expect(() =>
        parseSessionListResponse({
          items,
          next_cursor: null,
        }),
      ).toThrow("items length exceeds maximum limit of 100");
    });

    it("rejects session item missing ended_at property", () => {
      const itemWithoutEndedAt = {
        id: validItem.id,
        mode: validItem.mode,
        status: validItem.status,
        started_at: validItem.started_at,
      };
      expect(() =>
        parseSessionListResponse({
          items: [itemWithoutEndedAt],
          next_cursor: null,
        }),
      ).toThrow("ended_at is required");
    });

    it("rejects invalid ended_at format", () => {
      expect(() =>
        parseSessionListResponse({
          items: [{ ...validItem, ended_at: "not-a-timestamp" }],
          next_cursor: null,
        }),
      ).toThrow("ended_at must be null or an ISO calendar timestamp with timezone");
    });
  });
});
