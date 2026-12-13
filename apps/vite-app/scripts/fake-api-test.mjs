/**
 * Fake API 真实子进程与契约回归测试套件
 * 使用 Node 原生 node:test 与 node:assert/strict
 * 严格遵从 CP-06 与 A29 契约规范
 */

/* global AbortController, Buffer, URLSearchParams, clearTimeout, console, fetch, process, setTimeout, structuredClone */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  auditJsonSchema,
  classifyOpenApiSuccessCoverage,
  compareOperationKeys,
  listOpenApiOperations,
  validateJsonSchema,
} from "./fake-api-contract.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const fakeApiScript = path.resolve(__dirname, "../e2e/fake-api.mjs");
const openApiScript = path.resolve(__dirname, "../../../backend/openapi.json");

const READY_LINE_REGEX = /^\[fake-api\] ready on http:\/\/(127\.0\.0\.1):(\d+)$/;
const VALID_TOKEN = "e2e-dev-token";
const AUTH_HEADER = { Authorization: `Bearer ${VALID_TOKEN}` };

describe("七天聚合 Fake API 真实独立子进程契约", { timeout: 30_000 }, () => {
  let instance;
  before(async () => {
    instance = await startFakeApiServer();
  });
  after(async () => {
    await terminateServer(instance?.child);
  });
  const get = (query, fixture) =>
    timedFetch(`${instance.baseUrl}/api/sessions/weekly-progress?${new URLSearchParams(query)}`, {
      headers: { ...AUTH_HEADER, ...(fixture ? { "x-e2e-weekly-fixture": fixture } : {}) },
    });
  const getGrammar = (query, fixture, status) =>
    timedFetch(`${instance.baseUrl}/api/assessments/weekly-grammar?${new URLSearchParams(query)}`, {
      headers: {
        ...AUTH_HEADER,
        ...(fixture ? { "x-e2e-weekly-grammar-fixture": fixture } : {}),
        ...(status ? { "x-e2e-weekly-grammar-status": status } : {}),
      },
    });

  it("严格认证，静态路由不被详情吞掉", async () => {
    const res = await timedFetch(
      `${instance.baseUrl}/api/sessions/weekly-progress?end_date=2026-11-03&timezone=UTC`,
    );
    assert.equal(res.status, 401);
    await res.json();
    const valid = await get({ end_date: "2026-11-03", timezone: "UTC" });
    assert.equal(valid.status, 200);
    assert.equal((await valid.json()).days.length, 7);
  });

  it("空库严格返回有序七个零桶，固定日界而非七次日报", async () => {
    const res = await get({ end_date: "2026-11-03", timezone: "Asia/Singapore" });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(Object.keys(body), ["days"]);
    assert.deepEqual(
      body.days.map((day) => day.date),
      [
        "2026-10-28",
        "2026-10-29",
        "2026-10-30",
        "2026-10-31",
        "2026-11-01",
        "2026-11-02",
        "2026-11-03",
      ],
    );
    assert.deepEqual(
      body.days.map((day) => day.completed_sessions),
      [0, 0, 0, 0, 0, 0, 0],
    );
    assert.equal(body.days[0].start, "2026-10-27T16:00:00.000Z");
    assert.equal(body.days[6].end, "2026-11-03T16:00:00.000Z");
    body.days.slice(1).forEach((day, index) => assert.equal(day.start, body.days[index].end));
  });

  it("请求局部合成数据：55+1 零转录会话准确统计，active/其他用户排除，无全局播种", async () => {
    const res = await get({ end_date: "2026-11-03", timezone: "Asia/Singapore" }, "weekly");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(
      body.days.map((day) => day.completed_sessions),
      [0, 0, 0, 0, 0, 1, 55],
    );
    const untouched = await get({ end_date: "2026-11-03", timezone: "Asia/Singapore" });
    assert.equal(
      (await untouched.json()).days.reduce((sum, day) => sum + day.completed_sessions, 0),
      0,
    );
  });

  it("时长扩展在 true/1 时启用，默认/false 保持四字段并校验布尔、过滤与未知态", async () => {
    const query = { end_date: "2026-11-03", timezone: "Asia/Singapore" };
    for (const include_recorded_duration of [undefined, "false"]) {
      const res = await get(
        { ...query, ...(include_recorded_duration ? { include_recorded_duration } : {}) },
        "duration",
      );
      assert.equal(res.status, 200);
      const body = await res.json();
      body.days.forEach((day) => assert.equal(Object.keys(day).length, 4));
    }

    const optedInBodies = [];
    for (const include_recorded_duration of ["true", "1"]) {
      const optedIn = await get({ ...query, include_recorded_duration }, "duration");
      assert.equal(optedIn.status, 200);
      optedInBodies.push(await optedIn.json());
    }
    assert.deepEqual(optedInBodies[1], optedInBodies[0]);
    const body = optedInBodies[0];
    assert.deepEqual(
      body.days.map((day) => day.completed_sessions),
      [1, 2, 1, 1, 2, 1, 55],
    );
    assert.deepEqual(
      body.days.map((day) => day.recorded_duration_ms),
      [125_951_992, 4, 1, 1, 1, 0, 0],
    );
    assert.deepEqual(
      body.days.map((day) => day.duration_unavailable_count),
      [0, 1, 0, 0, 1, 0, 0],
    );
    body.days.forEach((day) => {
      assert.deepEqual(Object.keys(day), [
        "date",
        "start",
        "end",
        "completed_sessions",
        "recorded_duration_ms",
        "duration_unavailable_count",
      ]);
      assert.ok(Number.isSafeInteger(day.recorded_duration_ms));
      assert.ok(Number.isSafeInteger(day.duration_unavailable_count));
      assert.ok(day.duration_unavailable_count <= day.completed_sessions);
    });

    const invalid = await get({ ...query, include_recorded_duration: "not-a-boolean" }, "duration");
    assert.equal(invalid.status, 422);
    await invalid.json();
  });

  for (const [date, start, end, hours] of [
    ["2026-03-08", "2026-03-08T05:00:00.000Z", "2026-03-09T04:00:00.000Z", 23],
    ["2026-11-01", "2026-11-01T04:00:00.000Z", "2026-11-02T05:00:00.000Z", 25],
  ]) {
    it(`${date} 纽约 ${hours}h DST 半开窗口边界与用户/状态过滤`, async () => {
      const res = await get({ end_date: date, timezone: "America/New_York" }, "dst");
      assert.equal(res.status, 200);
      const days = (await res.json()).days;
      assert.deepEqual(days[6], { date, start, end, completed_sessions: 1 });
      assert.equal((Date.parse(end) - Date.parse(start)) / 3_600_000, hours);
      assert.equal(
        days.reduce((sum, day) => sum + day.completed_sessions, 0),
        1,
      );
    });
  }

  it("Samoa 极端跳日保留零长度零桶", async () => {
    const res = await get({ end_date: "2011-12-31", timezone: "Pacific/Apia" }, "dst");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.days[5], {
      date: "2011-12-30",
      start: "2011-12-30T10:00:00.000Z",
      end: "2011-12-30T10:00:00.000Z",
      completed_sessions: 0,
    });
  });

  it("缺参、严格日期、未知时区与溢出均 422", async () => {
    const bad = [
      {},
      { end_date: "2026-11-03" },
      { timezone: "UTC" },
      ...["", "2026-02-29", "2026-04-31", "2026-1-01", "20261103", "0001-01-06", "9999-12-31"].map(
        (end_date) => ({ end_date, timezone: "UTC" }),
      ),
      ...["", "Not/AZone", "a".repeat(129), "+08:00"].map((timezone) => ({
        end_date: "2026-11-03",
        timezone,
      })),
    ];
    for (const query of bad) {
      const res = await get(query);
      assert.equal(res.status, 422, JSON.stringify(query));
      await res.json();
    }
  });

  it("选择一天后真实 keyset 分页，不漏不重；旧 cursor 换日拒绝，旧48h限制保持", async () => {
    const headers = { ...AUTH_HEADER, "x-e2e-weekly-fixture": "weekly" };
    const query = {
      status: "completed",
      start: "2026-11-02T16:00:00Z",
      end: "2026-11-03T16:00:00Z",
      limit: "10",
    };
    const ids = [];
    let cursor = null;
    let firstCursor = null;
    for (let index = 0; index < 6; index++) {
      const qs = new URLSearchParams({ ...query, ...(cursor ? { cursor } : {}) });
      const res = await timedFetch(`${instance.baseUrl}/api/sessions?${qs}`, { headers });
      assert.equal(res.status, 200);
      const body = await res.json();
      ids.push(...body.items.map((entry) => entry.id));
      cursor = body.next_cursor;
      firstCursor ??= cursor;
      if (index < 5) assert.ok(cursor);
      else assert.equal(cursor, null);
    }
    assert.equal(ids.length, 55);
    assert.equal(new Set(ids).size, 55);
    assert.deepEqual(
      ids,
      Array.from(
        { length: 55 },
        (_, index) => `77300000-0000-4000-8000-${String(55 - index).padStart(12, "0")}`,
      ),
    );
    const changed = new URLSearchParams({
      ...query,
      start: "2026-11-01T16:00:00Z",
      end: "2026-11-02T16:00:00Z",
      cursor: firstCursor,
    });
    const badCursor = await timedFetch(`${instance.baseUrl}/api/sessions?${changed}`, { headers });
    assert.equal(badCursor.status, 422);
    await badCursor.json();
    const tooWide = new URLSearchParams({ ...query, start: "2026-10-27T16:00:00Z" });
    const wide = await timedFetch(`${instance.baseUrl}/api/sessions?${tooWide}`, { headers });
    assert.equal(wide.status, 422);
    await wide.json();
  });

  it("七天语法静态路由严格认证，空库返回零记录空列表", async () => {
    const anonymous = await timedFetch(
      `${instance.baseUrl}/api/assessments/weekly-grammar?end_date=2026-11-03&timezone=UTC`,
    );
    assert.equal(anonymous.status, 401);
    await anonymous.json();
    const res = await getGrammar({ end_date: "2026-11-03", timezone: "Asia/Singapore" });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      start: "2026-10-27T16:00:00.000Z",
      end: "2026-11-03T16:00:00.000Z",
      total_errors: 0,
      items: [],
    });
  });

  it("七天语法固定聚合、过滤、unknown合并与稳定Top3，且fixture不污染下一次请求", async () => {
    const res = await getGrammar({ end_date: "2026-11-03", timezone: "Asia/Singapore" }, "weekly");
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      start: "2026-10-27T16:00:00.000Z",
      end: "2026-11-03T16:00:00.000Z",
      total_errors: 15,
      items: [
        { skill_tag: "article_usage", count: 4 },
        { skill_tag: "other", count: 3 },
        { skill_tag: "verb_tense_past", count: 3 },
      ],
    });
    const untouched = await getGrammar({ end_date: "2026-11-03", timezone: "Asia/Singapore" });
    assert.equal((await untouched.json()).total_errors, 0);
  });

  it("七天语法缺参、非法日期时区422；未知参数忽略、同名取最后且可控失败503", async () => {
    const bad = [
      {},
      { end_date: "2026-11-03" },
      { timezone: "UTC" },
      ...["", "2026-02-29", "2026-04-31", "2026-1-01", "0001-01-06", "9999-12-31"].map(
        (end_date) => ({ end_date, timezone: "UTC" }),
      ),
      ...["", "Not/AZone", "a".repeat(129), "+08:00"].map((timezone) => ({
        end_date: "2026-11-03",
        timezone,
      })),
    ];
    for (const query of bad) {
      const res = await getGrammar(query);
      assert.equal(res.status, 422, JSON.stringify(query));
      await res.json();
    }
    const tolerated = await getGrammar({
      end_date: "2026-11-03",
      timezone: "UTC",
      extra: "ignored",
    });
    assert.equal(tolerated.status, 200);
    await tolerated.json();
    const duplicated = await timedFetch(
      `${instance.baseUrl}/api/assessments/weekly-grammar?end_date=1999-01-01&end_date=2026-11-03&timezone=Not%2FAZone&timezone=UTC&extra=ignored`,
      { headers: AUTH_HEADER },
    );
    assert.equal(duplicated.status, 200);
    assert.equal((await duplicated.json()).start, "2026-10-28T00:00:00.000Z");
    const failed = await getGrammar({ end_date: "2026-11-03", timezone: "UTC" }, undefined, "503");
    assert.equal(failed.status, 503);
    await failed.json();
  });
});

/**
 * 判断指定 PID 对应的操作系统进程是否仍然存活
 */
function isPidAlive(pid) {
  if (typeof pid !== "number" || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * 有界请求封装，确保“请求 + 响应体读取”全生命周期均处于同一个 deadline 内
 */
function timedFetch(url, options = {}, timeoutMs = 5_000) {
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), timeoutMs);

  return fetch(url, { ...options, signal: controller.signal })
    .then((res) => {
      const originalJson = res.json.bind(res);
      const originalText = res.text.bind(res);
      let cleared = false;

      const clear = () => {
        if (!cleared) {
          cleared = true;
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
        }
      };

      res.json = async () => {
        try {
          return await originalJson();
        } finally {
          clear();
        }
      };

      res.text = async () => {
        try {
          return await originalText();
        } finally {
          clear();
        }
      };

      return res;
    })
    .catch((err) => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      throw err;
    });
}

/**
 * 优雅终止子进程并确认真实退出（两段有界等待，不以 killed 信号标志为退出）
 */
function terminateServer(child, gracefulTimeoutMs = 2_000, forceTimeoutMs = 2_000) {
  if (!child) return Promise.resolve();

  // 严格依据 exitCode / signalCode 判定是否真正已退出
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }

  if (child._terminatePromise) {
    return child._terminatePromise;
  }

  child._terminatePromise = new Promise((resolve, reject) => {
    let resolved = false;
    let gracefulTimer = null;
    let forceTimer = null;

    const cleanup = () => {
      if (gracefulTimer) clearTimeout(gracefulTimer);
      if (forceTimer) clearTimeout(forceTimer);
      child.removeListener("exit", onExit);
    };

    const onExit = (code, signal) => {
      if (!resolved) {
        resolved = true;
        cleanup();
        resolve({ code, signal });
      }
    };

    child.once("exit", onExit);

    // 阶段 1: 发送 SIGTERM
    try {
      child.kill("SIGTERM");
    } catch (err) {
      cleanup();
      if (err.code === "ESRCH") {
        resolve({ code: child.exitCode, signal: child.signalCode });
        return;
      }
      reject(err);
      return;
    }

    // 阶段 2: SIGTERM 有界超时，未退出则升级为 SIGKILL
    gracefulTimer = setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null) {
        onExit(child.exitCode, child.signalCode);
        return;
      }
      try {
        child.kill("SIGKILL");
      } catch (err) {
        if (err.code === "ESRCH") {
          onExit(child.exitCode, child.signalCode);
          return;
        }
        cleanup();
        reject(err);
        return;
      }

      // 阶段 3: SIGKILL 第二段有界超时确认真实退出
      forceTimer = setTimeout(() => {
        cleanup();
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve({ code: child.exitCode, signal: child.signalCode });
        } else {
          reject(
            new Error(`子进程 (PID=${child.pid}) 在 SIGKILL 后 ${forceTimeoutMs}ms 内仍未真实退出`),
          );
        }
      }, forceTimeoutMs);
    }, gracefulTimeoutMs);
  });

  return child._terminatePromise;
}

/**
 * 启动真实 Fake API 进程并解析动态端口，启动失败/异常时有界清理并等待退出
 */
function startFakeApiServer(extraEnv = {}, options = {}) {
  const startupTimeoutMs = options.startupTimeoutMs ?? 10_000;
  const scriptArgs = options.scriptArgs ?? [fakeApiScript];
  const terminateFn = options.terminateFn ?? terminateServer;

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, scriptArgs, {
      env: {
        ...process.env,
        E2E_API_PORT: "0",
        ...extraEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    options.onSpawn?.(child);

    let settled = false;
    let outputBuffer = "";
    let errorBuffer = "";
    let startupTimer = null;

    const fail = async (err) => {
      if (settled) return;
      settled = true;
      if (startupTimer) clearTimeout(startupTimer);
      child.stdout?.removeAllListeners("data");
      child.stderr?.removeAllListeners("data");
      try {
        await terminateFn(child, 1_000, 1_000);
      } catch (cleanupErr) {
        // 绝不吞掉清理失败！同时暴露启动错误与清理错误
        const combinedError = new AggregateError(
          [err, cleanupErr],
          `Fake API 启动失败且清理异常: ${err.message}; 清理错误: ${cleanupErr.message}`,
        );
        combinedError.cause = cleanupErr;
        reject(combinedError);
        return;
      }
      reject(err);
    };

    startupTimer = setTimeout(() => {
      fail(new Error(`Fake API 启动超时 (${startupTimeoutMs}ms)。Stderr: ${errorBuffer}`));
    }, startupTimeoutMs);

    child.stdout.on("data", (chunk) => {
      outputBuffer += chunk.toString("utf8");
      const lines = outputBuffer.split("\n");
      for (const line of lines) {
        const trimmed = line.trim();
        const match = trimmed.match(READY_LINE_REGEX);
        if (match && !settled) {
          settled = true;
          if (startupTimer) clearTimeout(startupTimer);
          const host = match[1];
          const port = Number(match[2]);
          resolve({
            child,
            host,
            port,
            readyMessage: trimmed,
            baseUrl: `http://${host}:${port}`,
          });
          return;
        }
      }
    });

    child.stderr.on("data", (chunk) => {
      errorBuffer += chunk.toString("utf8");
    });

    child.once("error", (err) => {
      fail(err);
    });

    child.once("exit", (code, signal) => {
      fail(
        new Error(
          `Fake API 进程在就绪前退出 (code=${code}, signal=${signal}). Stderr: ${errorBuffer}`,
        ),
      );
    });
  });
}

describe("Fake API 契约与真实进程回归测试", () => {
  let serverInstance = null;

  before(async () => {
    serverInstance = await startFakeApiServer();
  });

  after(async () => {
    if (serverInstance?.child) {
      await terminateServer(serverInstance.child);
      serverInstance = null;
    }
  });

  describe("1. 动态端口与稳定就绪输出", () => {
    it("就绪消息格式严格为 loopback 及合法端口，且不输出 env/凭据", () => {
      assert.ok(serverInstance, "服务实例必须已创建");
      assert.strictEqual(serverInstance.host, "127.0.0.1");
      assert.ok(
        serverInstance.port > 0 && serverInstance.port <= 65535,
        `端口必须为有效正整数: ${serverInstance.port}`,
      );
      assert.strictEqual(
        serverInstance.readyMessage,
        `[fake-api] ready on http://127.0.0.1:${serverInstance.port}`,
      );
      assert.doesNotMatch(serverInstance.readyMessage, /Bearer|token|secret|env/i);
    });
  });

  describe("2. 健康检查认证边界", () => {
    it("GET /api/health 无需 token 返回 200 与服务状态", async () => {
      const res = await timedFetch(`${serverInstance.baseUrl}/api/health`);
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.headers.get("content-type"), "application/json; charset=utf-8");
      const json = await res.json();
      assert.deepStrictEqual(json, { status: "ok", service: "echotalk-e2e-fake" });
    });

    it("GET /api/health/system-ready 无 token 返回固定系统就绪契约", async () => {
      const res = await timedFetch(`${serverInstance.baseUrl}/api/health/system-ready`);
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.headers.get("content-type"), "application/json; charset=utf-8");
      assert.deepStrictEqual(await res.json(), { status: "ready" });
    });

    it("GET /api/health/system-ready 忽略错误 Bearer 且不改变旧 ready 认证", async () => {
      const systemReady = await timedFetch(`${serverInstance.baseUrl}/api/health/system-ready`, {
        headers: { Authorization: "Bearer wrong-token-xyz" },
      });
      assert.strictEqual(systemReady.status, 200);
      assert.deepStrictEqual(await systemReady.json(), { status: "ready" });

      for (const headers of [undefined, { Authorization: "Bearer wrong-token-xyz" }]) {
        const legacyReady = await timedFetch(`${serverInstance.baseUrl}/api/health/ready`, {
          headers,
        });
        assert.strictEqual(legacyReady.status, 401);
        assert.deepStrictEqual(await legacyReady.json(), {
          detail: "Authentication required.",
        });
      }
    });

    it("GET /api/health/ready 缺少 token 时返回 401", async () => {
      const res = await timedFetch(`${serverInstance.baseUrl}/api/health/ready`);
      assert.strictEqual(res.status, 401);
      const json = await res.json();
      assert.deepStrictEqual(json, { detail: "Authentication required." });
    });

    it("GET /api/health/ready 携带错误 token 时返回 401", async () => {
      const res = await timedFetch(`${serverInstance.baseUrl}/api/health/ready`, {
        headers: { Authorization: "Bearer wrong-token-xyz" },
      });
      assert.strictEqual(res.status, 401);
      const json = await res.json();
      assert.deepStrictEqual(json, { detail: "Authentication required." });
    });

    it("GET /api/health/ready 携带有效 token 时返回 200 与服务状态", async () => {
      const res = await timedFetch(`${serverInstance.baseUrl}/api/health/ready`, {
        headers: AUTH_HEADER,
      });
      assert.strictEqual(res.status, 200);
      const json = await res.json();
      assert.deepStrictEqual(json, { status: "ok", service: "echotalk-e2e-fake" });
    });
  });

  describe("3. 鉴权门禁 (401)", () => {
    it("缺少 Authorization 请求头返回 401", async () => {
      const paths = [
        "/api/user/settings",
        "/api/call-capabilities",
        "/api/curriculum/next",
        "/api/assessments/analysis-success",
        "/api/assessments/analysis-success/grammar",
      ];
      for (const p of paths) {
        const res = await timedFetch(`${serverInstance.baseUrl}${p}`);
        assert.strictEqual(res.status, 401, `路径 ${p} 应返回 401`);
        const json = await res.json();
        assert.deepStrictEqual(json, { detail: "Authentication required." });
      }
    });

    it("提供错误 Token 返回 401", async () => {
      const res = await timedFetch(`${serverInstance.baseUrl}/api/user/settings`, {
        headers: { Authorization: "Bearer wrong-token-xyz" },
      });
      assert.strictEqual(res.status, 401);
      const json = await res.json();
      assert.deepStrictEqual(json, { detail: "Authentication required." });
    });
  });

  describe("4. GET /api/user/settings 契约", () => {
    it("返回既有必需 theme 字段且默认 warm，符合三值枚举契约", async () => {
      const res = await timedFetch(`${serverInstance.baseUrl}/api/user/settings`, {
        headers: AUTH_HEADER,
      });
      assert.strictEqual(res.status, 200);
      const json = await res.json();

      assert.strictEqual(json.theme, "warm", "默认 theme 必须为 warm");
      assert.ok(
        ["warm", "cool", "dark"].includes(json.theme),
        `theme 必须为 warm/cool/dark 三值之一: ${json.theme}`,
      );
      assert.strictEqual(json.is_custom_mode, true);
      assert.strictEqual(json.voice_revision, 0);
      assert.strictEqual(json.voice_preset, "custom");
      assert.strictEqual(json.subscription_tier, "free");
      assert.strictEqual(json.has_stt_key, false);
      assert.strictEqual(json.stt_status, "unconfigured");
    });
  });

  describe("5. Assessment 路由精确解析与 session_id 契约", () => {
    const validCases = [
      { id: "analysis-success", expectedSessionId: "analysis-success" },
      { id: "analysis-failure", expectedSessionId: "analysis-failure" },
      { id: "analysis-success-chromium", expectedSessionId: "analysis-success-chromium" },
      { id: "analysis-failure-chromium", expectedSessionId: "analysis-failure-chromium" },
      { id: "analysis-success-webkit", expectedSessionId: "analysis-success-webkit" },
      { id: "analysis-failure-webkit", expectedSessionId: "analysis-failure-webkit" },
      {
        id: "analysis-success-sub-project-123",
        expectedSessionId: "analysis-success-sub-project-123",
      },
      {
        id: "analysis-failure-sub-project-123",
        expectedSessionId: "analysis-failure-sub-project-123",
      },
    ];

    for (const { id, expectedSessionId } of validCases) {
      it(`GET /api/assessments/${id} 返回完整数据且 session_id 完全匹配`, async () => {
        const res = await timedFetch(`${serverInstance.baseUrl}/api/assessments/${id}`, {
          headers: AUTH_HEADER,
        });
        assert.strictEqual(res.status, 200);
        const json = await res.json();
        assert.strictEqual(json.session_id, expectedSessionId);
        assert.strictEqual(typeof json.id, "string");
        assert.strictEqual(json.overall_score, 88);
        assert.ok(Array.isArray(json.phoneme_alignment));
        assert.strictEqual(json.source, "demo_mock");
        assert.strictEqual(json.is_synthetic, true);
      });
    }
  });

  describe("6. Grammar 路由精确解析与空数组契约", () => {
    const validGrammarCases = [
      "analysis-success",
      "analysis-failure",
      "analysis-success-chromium",
      "analysis-failure-chromium",
      "analysis-success-webkit",
      "analysis-failure-webkit",
      "analysis-success-my-slug-42",
      "analysis-failure-my-slug-42",
    ];

    for (const id of validGrammarCases) {
      it(`GET /api/assessments/${id}/grammar 精确返回空数组 []`, async () => {
        const res = await timedFetch(`${serverInstance.baseUrl}/api/assessments/${id}/grammar`, {
          headers: AUTH_HEADER,
        });
        assert.strictEqual(res.status, 200);
        const json = await res.json();
        assert.ok(Array.isArray(json));
        assert.strictEqual(json.length, 0);
      });
    }

    it("grammar-only 返回一条语法记录，grammar-only-empty 返回空数组", async () => {
      const withHints = await timedFetch(
        `${serverInstance.baseUrl}/api/assessments/grammar-only/grammar`,
        { headers: AUTH_HEADER },
      );
      assert.strictEqual(withHints.status, 200);
      assert.strictEqual((await withHints.json()).length, 1);

      for (const id of ["grammar-only-empty", "grammar-only-empty-webkit"]) {
        const empty = await timedFetch(`${serverInstance.baseUrl}/api/assessments/${id}/grammar`, {
          headers: AUTH_HEADER,
        });
        assert.strictEqual(empty.status, 200);
        assert.deepStrictEqual(await empty.json(), []);
      }
    });
  });

  describe("6b. 会话 Token 与 dispatch 夹具契约", () => {
    it("活动会话返回假 Token 与不可达信令地址，dispatch 返回 dispatched", async () => {
      const created = await timedFetch(`${serverInstance.baseUrl}/api/sessions`, {
        method: "POST",
        headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "scenario" }),
      });
      assert.strictEqual(created.status, 200);
      const session = await created.json();

      const token = await timedFetch(`${serverInstance.baseUrl}/api/sessions/${session.id}/token`, {
        headers: AUTH_HEADER,
      });
      assert.strictEqual(token.status, 200);
      assert.deepStrictEqual(await token.json(), {
        token: "e2e-fake-livekit-token",
        ws_url: "wss://127.0.0.1:9",
      });

      const dispatched = await timedFetch(
        `${serverInstance.baseUrl}/api/sessions/${session.id}/dispatch`,
        { method: "POST", headers: AUTH_HEADER },
      );
      assert.strictEqual(dispatched.status, 200);
      assert.deepStrictEqual(await dispatched.json(), { dispatched: true });

      const ended = await timedFetch(`${serverInstance.baseUrl}/api/sessions/${session.id}/end`, {
        method: "POST",
        headers: AUTH_HEADER,
      });
      assert.strictEqual(ended.status, 200);

      const afterEnd = await timedFetch(
        `${serverInstance.baseUrl}/api/sessions/${session.id}/token`,
        { headers: AUTH_HEADER },
      );
      assert.strictEqual(afterEnd.status, 400);
    });

    it("未知会话的 Token 与 dispatch 返回 404，未认证返回 401", async () => {
      const unknown = "00000000-0000-4000-8000-00000000dead";
      const token = await timedFetch(`${serverInstance.baseUrl}/api/sessions/${unknown}/token`, {
        headers: AUTH_HEADER,
      });
      assert.strictEqual(token.status, 404);
      const dispatched = await timedFetch(
        `${serverInstance.baseUrl}/api/sessions/${unknown}/dispatch`,
        { method: "POST", headers: AUTH_HEADER },
      );
      assert.strictEqual(dispatched.status, 404);
      const anonymous = await timedFetch(`${serverInstance.baseUrl}/api/sessions/${unknown}/token`);
      assert.strictEqual(anonymous.status, 401);
    });
  });

  describe("7. Assessment / Grammar 负向路由与 404", () => {
    const invalidPaths = [
      // lookalike prefix
      "/api/assessments/analysis-successful",
      "/api/assessments/analysis-successful/grammar",
      "/api/assessments/analysis-fail",
      "/api/assessments/analysis-failures",
      // 空后缀
      "/api/assessments/analysis-success-",
      "/api/assessments/analysis-success-/grammar",
      "/api/assessments/analysis-failure-",
      "/api/assessments/analysis-failure-/grammar",
      // 前缀垃圾
      "/api/assessments/foo-analysis-success",
      "/api/assessments/foo-analysis-success/grammar",
      "/api/assessments/not-analysis-failure",
      // 内部连续连字符或非法字符
      "/api/assessments/analysis-success--test",
      "/api/assessments/analysis-success--test/grammar",
      "/api/assessments/analysis-success-Chromium",
      "/api/assessments/analysis-success-test!",
      // 额外路径段
      "/api/assessments/analysis-success/extra",
      "/api/assessments/analysis-success/extra/grammar",
      "/api/assessments/analysis-success/grammar/extra",
      "/api/assessments/analysis-success/grammar/grammar",
      // /grammar 当作 ID
      "/api/assessments/grammar",
      // 空 ID
      "/api/assessments/",
    ];

    for (const p of invalidPaths) {
      it(`拒绝非法或类似路径并返回 404: ${p}`, async () => {
        const res = await timedFetch(`${serverInstance.baseUrl}${p}`, {
          headers: AUTH_HEADER,
        });
        assert.strictEqual(res.status, 404, `路径 ${p} 应返回 404`);
        const json = await res.json().catch(() => ({}));
        assert.match(json.detail ?? "", /No fake route for GET/);
      });
    }
  });

  describe("8. 请求与响应体全程有界 Deadline (FAKE-03 回归)", () => {
    it("服务器返回 headers 后若 body 挂起不结束，必须在同一 deadline 内超时拒绝", async () => {
      const connections = new Set();
      const hangServer = createServer((req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.write('{"partial":');
        // 故意不调用 res.end()，保持连接挂起
      });

      hangServer.on("connection", (socket) => {
        connections.add(socket);
        socket.once("close", () => connections.delete(socket));
      });

      await new Promise((resolve) => hangServer.listen(0, "127.0.0.1", resolve));
      const hangPort = hangServer.address().port;
      const hangUrl = `http://127.0.0.1:${hangPort}/test-hang`;

      try {
        // 50ms 紧凑 deadline
        const res = await timedFetch(hangUrl, {}, 50);
        assert.strictEqual(res.status, 200);

        // res.json 读取 body 必须在 50ms deadline 内被 AbortError 拒绝
        await assert.rejects(
          async () => {
            await res.json();
          },
          (err) => err.name === "AbortError",
        );
      } finally {
        for (const conn of connections) {
          conn.destroy();
        }
        await new Promise((resolve) => hangServer.close(resolve));
      }
    });
  });

  describe("9. 子进程生命周期、异常清理与真实退出确认 (FAKE-02/FAKE-04 回归)", () => {
    it("独立启动的子进程在 terminateServer 后真实退出且 OS 进程不残留", async () => {
      let independent = null;
      try {
        independent = await startFakeApiServer();
        assert.strictEqual(independent.host, "127.0.0.1");
        assert.ok(independent.port > 0);

        const res = await timedFetch(`${independent.baseUrl}/api/health`);
        assert.strictEqual(res.status, 200);
        await res.json();
      } finally {
        if (independent?.child) {
          await terminateServer(independent.child);
        }
      }

      assert.ok(
        independent.child.exitCode !== null || independent.child.signalCode !== null,
        "子进程 exitCode/signalCode 必须非 null",
      );
      assert.strictEqual(
        isPidAlive(independent.child.pid),
        false,
        "OS 进程必须已彻底退出 (PID not alive)",
      );

      // 再次向该端口发起请求必须被连接拒绝
      await assert.rejects(async () => {
        await timedFetch(`${independent.baseUrl}/api/health`, {}, 1_000);
      });
    });

    it("重复调用 terminateServer 保持幂等且安全", async () => {
      let independent = null;
      try {
        independent = await startFakeApiServer();
      } finally {
        if (independent?.child) {
          await terminateServer(independent.child);
          // 第二次调用已终止的子进程
          await terminateServer(independent.child);
        }
      }
      assert.ok(
        independent.child.exitCode !== null || independent.child.signalCode !== null,
        "子进程已确认退出",
      );
      assert.strictEqual(isPidAlive(independent.child.pid), false);
    });

    it("第一次 terminateServer 尚未结束时并发第二次调用，共享退出等待且安全退出", async () => {
      let independent = null;
      try {
        independent = await startFakeApiServer();
        const child = independent.child;

        // 并发触发两个 terminate 调用
        const p1 = terminateServer(child);
        const p2 = terminateServer(child);
        await Promise.all([p1, p2]);

        assert.ok(child.exitCode !== null || child.signalCode !== null);
        assert.strictEqual(isPidAlive(child.pid), false);
      } finally {
        if (independent?.child) {
          await terminateServer(independent.child);
        }
      }
    });

    it("子进程启动异常（如端口非法）时自动有界清理子进程并抛错", async () => {
      await assert.rejects(async () => {
        await startFakeApiServer({ E2E_API_PORT: "invalid-port-not-number" });
      }, /就绪前退出/);
    });

    it("子进程启动超时（永不就绪）时有界终止并确认真实退出", async () => {
      let spawnedChild = null;
      // 启动一个纯挂起但不输出就绪消息的 Node 脚本，短超时 150ms
      await assert.rejects(async () => {
        await startFakeApiServer(
          {},
          {
            scriptArgs: ["-e", "setInterval(() => {}, 1000)"],
            startupTimeoutMs: 150,
            onSpawn: (c) => {
              spawnedChild = c;
            },
          },
        );
      }, /启动超时/);
      assert.ok(spawnedChild, "子进程必须已创建");
      assert.ok(
        spawnedChild.exitCode !== null || spawnedChild.signalCode !== null,
        "超时后子进程必须已被标记退出",
      );
      assert.strictEqual(isPidAlive(spawnedChild.pid), false, "超时后 OS 进程必须已彻底退出");
    });

    it("子进程清理异常时错误不被吞掉，暴露原错误与清理错误 (AggregateError)", async () => {
      const mockCleanupErr = new Error("simulated cleanup reporting failure");
      const failingTerminate = async (child) => {
        // 先真实杀掉子进程以防泄漏
        await terminateServer(child);
        // 模拟清理上报环节抛出错误
        throw mockCleanupErr;
      };

      let errorCaught = null;
      try {
        await startFakeApiServer(
          { E2E_API_PORT: "invalid-port-for-fail" },
          { terminateFn: failingTerminate },
        );
      } catch (err) {
        errorCaught = err;
      }

      assert.ok(errorCaught instanceof AggregateError, "必须暴露 AggregateError");
      assert.ok(
        errorCaught.errors.some((e) => e.message.includes("simulated cleanup reporting failure")),
        "必须包含清理异常详情",
      );
    });

    it("测试用例异常时 finally 能可靠回收子进程", async () => {
      let independent = null;
      let caught = false;
      try {
        try {
          independent = await startFakeApiServer();
          assert.strictEqual(independent.host, "127.0.0.1");
          assert.fail("intentional test assertion error");
        } finally {
          if (independent?.child) {
            await terminateServer(independent.child);
          }
        }
      } catch (err) {
        if (err.message.includes("intentional test assertion error")) {
          caught = true;
        } else {
          throw err;
        }
      }

      assert.strictEqual(caught, true, "异常必须被正确捕获");
      assert.ok(independent?.child, "子进程实例必须存在");
      assert.ok(
        independent.child.exitCode !== null || independent.child.signalCode !== null,
        "子进程必须在 finally 中完成退出",
      );
      assert.strictEqual(isPidAlive(independent.child.pid), false, "OS 进程必须已终止");
    });
  });

  describe("10. 会话分页与每日聚合 Fake API 契约回归", () => {
    it("GET /api/sessions 返回分页包封 {items, next_cursor}", async () => {
      const res = await timedFetch(`${serverInstance.baseUrl}/api/sessions`, {
        headers: AUTH_HEADER,
      });
      assert.strictEqual(res.status, 200);
      const json = await res.json();
      assert.ok(Array.isArray(json.items));
      assert.ok("next_cursor" in json);
    });

    it("GET /api/sessions/active 返回活跃会话分页包封", async () => {
      const res = await timedFetch(`${serverInstance.baseUrl}/api/sessions/active`, {
        headers: AUTH_HEADER,
      });
      assert.strictEqual(res.status, 200);
      const json = await res.json();
      assert.ok(Array.isArray(json.items));
      assert.ok("next_cursor" in json);
    });

    it("GET /api/sessions 校验非法 limit 参数 (0, 101, 1.5, abc) 返回 422", async () => {
      for (const badLimit of ["0", "101", "1.5", "abc", "-10"]) {
        const res = await timedFetch(`${serverInstance.baseUrl}/api/sessions?limit=${badLimit}`, {
          headers: AUTH_HEADER,
        });
        assert.strictEqual(res.status, 422, `limit=${badLimit} 应返回 422`);
      }
    });

    it("GET /api/sessions 校验非法 status 参数返回 422", async () => {
      const res = await timedFetch(
        `${serverInstance.baseUrl}/api/sessions?status=unknown_bad_status`,
        {
          headers: AUTH_HEADER,
        },
      );
      assert.strictEqual(res.status, 422);
    });

    it("校验时间窗口规则：无时区、start >= end、>48h、单边缺失均返回 422", async () => {
      const badWindows = [
        "start=2026-10-25T00:00:00", // 缺少时区
        "start=2026-10-25T10:00:00Z&end=2026-10-25T09:00:00Z", // start > end
        "start=2026-10-20T00:00:00Z&end=2026-10-25T00:00:00Z", // 跨度 > 48h
        "start=2026-10-25T00:00:00Z", // 只有 start
        "end=2026-10-25T00:00:00Z", // 只有 end
      ];
      for (const qs of badWindows) {
        const res1 = await timedFetch(`${serverInstance.baseUrl}/api/sessions?${qs}`, {
          headers: AUTH_HEADER,
        });
        assert.strictEqual(res1.status, 422, `GET /api/sessions?${qs} 应返回 422`);

        const res2 = await timedFetch(
          `${serverInstance.baseUrl}/api/sessions/daily-progress?${qs}`,
          {
            headers: AUTH_HEADER,
          },
        );
        assert.strictEqual(res2.status, 422, `GET /api/sessions/daily-progress?${qs} 应返回 422`);
      }
    });

    it("校验坏游标及跨端点/跨条件复用返回 422", async () => {
      const badCursors = [
        "not-base64url-???",
        Buffer.from("abc").toString("base64url"),
        Buffer.from(JSON.stringify({ v: 1 })).toString("base64url"),
        Buffer.from(
          JSON.stringify({
            v: 1,
            u: "00000000-0000-0000-0000-000000000001",
            ep: "active", // 跨端点：发给 history
            st: null,
            s: null,
            e: null,
            t: "2026-10-25T10:00:00Z",
            id: "3fa85f64-5717-4562-b3fc-2c963f66afa6",
          }),
        ).toString("base64url"),
        Buffer.from(
          JSON.stringify({
            v: 1,
            u: "00000000-0000-0000-0000-999999999999", // 错用户
            ep: "history",
            st: null,
            s: null,
            e: null,
            t: "2026-10-25T10:00:00Z",
            id: "3fa85f64-5717-4562-b3fc-2c963f66afa6",
          }),
        ).toString("base64url"),
        Buffer.from(
          JSON.stringify({
            v: 1,
            u: "00000000-0000-0000-0000-000000000001",
            ep: "history",
            st: "completed", // 错筛选上下文
            s: null,
            e: null,
            t: "2026-10-25T10:00:00Z",
            id: "3fa85f64-5717-4562-b3fc-2c963f66afa6",
          }),
        ).toString("base64url"),
        Buffer.from(
          JSON.stringify({
            v: 1,
            u: "00000000-0000-0000-0000-000000000001",
            ep: "history",
            st: null,
            s: null,
            e: null,
            t: "2026-10-25T10:00:00Z",
            id: "------------------------------------", // 36连字符坏UUID
          }),
        ).toString("base64url"),
        Buffer.from(
          JSON.stringify({
            v: true, // bool 版本
            u: "00000000-0000-0000-0000-000000000001",
            ep: "history",
            st: null,
            s: null,
            e: null,
            t: "2026-10-25T10:00:00Z",
            id: "3fa85f64-5717-4562-b3fc-2c963f66afa6",
          }),
        ).toString("base64url"),
      ];

      for (const cursor of badCursors) {
        const res = await timedFetch(`${serverInstance.baseUrl}/api/sessions?cursor=${cursor}`, {
          headers: AUTH_HEADER,
        });
        assert.strictEqual(res.status, 422, `坏游标应返回 422: ${cursor}`);
      }
    });

    it("等价时区 offset 时间窗口正确返回 200 并按绝对数值比对", async () => {
      // 北京时间 (+08:00) 对应 UTC
      const res = await timedFetch(
        `${serverInstance.baseUrl}/api/sessions/daily-progress?start=2026-10-25T08:00:00%2B08:00&end=2026-10-25T20:00:00%2B08:00`,
        { headers: AUTH_HEADER },
      );
      assert.strictEqual(res.status, 200);
      const json = await res.json();
      assert.strictEqual(typeof json.completed_sessions, "number");
      assert.strictEqual(typeof json.total_turns, "number");
    });

    it("独立Fake子进程完整遍历多页且准确聚合2个零转录completed会话(等价UTC与+08:00一致)", async () => {
      const isolatedServer = await startFakeApiServer();
      try {
        // 在隔离子进程中创建 3 个会话，分别记录 ID
        const s1Res = await timedFetch(`${isolatedServer.baseUrl}/api/sessions`, {
          method: "POST",
          headers: AUTH_HEADER,
          body: JSON.stringify({ mode: "free_talk" }),
        });
        assert.strictEqual(s1Res.status, 200);
        const s1 = await s1Res.json();

        const s2Res = await timedFetch(`${isolatedServer.baseUrl}/api/sessions`, {
          method: "POST",
          headers: AUTH_HEADER,
          body: JSON.stringify({ mode: "scenario" }),
        });
        assert.strictEqual(s2Res.status, 200);
        const s2 = await s2Res.json();

        const s3Res = await timedFetch(`${isolatedServer.baseUrl}/api/sessions`, {
          method: "POST",
          headers: AUTH_HEADER,
          body: JSON.stringify({ mode: "free_talk" }),
        });
        assert.strictEqual(s3Res.status, 200);
        const s3 = await s3Res.json();

        const expectedIds = new Set([s1.id, s2.id, s3.id]);
        assert.strictEqual(expectedIds.size, 3, "创建的 3 个会话 ID 必须互不相同");

        // 完整多页 keyset 游标遍历（limit=1），核对所有 ID 唯一且不遗漏
        const collectedIds = [];
        let currentCursor = null;
        let pageCount = 0;
        while (pageCount < 10) {
          pageCount++;
          const url = currentCursor
            ? `${isolatedServer.baseUrl}/api/sessions?limit=1&cursor=${currentCursor}`
            : `${isolatedServer.baseUrl}/api/sessions?limit=1`;
          const pageRes = await timedFetch(url, { headers: AUTH_HEADER });
          assert.strictEqual(pageRes.status, 200);
          const pageJson = await pageRes.json();
          assert.strictEqual(pageJson.items.length, 1);
          collectedIds.push(pageJson.items[0].id);

          if (!pageJson.next_cursor) {
            break;
          }
          currentCursor = pageJson.next_cursor;
        }

        assert.strictEqual(collectedIds.length, 3, "必须完整遍历 3 页");
        assert.strictEqual(new Set(collectedIds).size, 3, "遍历到的所有 ID 必须严格唯一");
        for (const id of expectedIds) {
          assert.ok(collectedIds.includes(id), `遍历结果中必须包含创建的会话 ID ${id}`);
        }

        // 结束前两个会话使其进入 completed 状态（0条转录），第三个保持 active
        const end1Res = await timedFetch(`${isolatedServer.baseUrl}/api/sessions/${s1.id}/end`, {
          method: "POST",
          headers: AUTH_HEADER,
        });
        assert.strictEqual(end1Res.status, 200);

        const end2Res = await timedFetch(`${isolatedServer.baseUrl}/api/sessions/${s2.id}/end`, {
          method: "POST",
          headers: AUTH_HEADER,
        });
        assert.strictEqual(end2Res.status, 200);

        // 构造覆盖这 2 个已完成会话的时间窗口（跨度 2 小时，绝对小于 48h 限制）
        const now = new Date();
        const startUtc = new Date(now.getTime() - 3600_000).toISOString();
        const endUtc = new Date(now.getTime() + 3600_000).toISOString();

        // 构造等价的 +08:00 offset ISO 字符串
        const formatOffsetIso = (isoStr, offsetHours = 8) => {
          const date = new Date(isoStr);
          const offsetMs = offsetHours * 3600_000;
          const local = new Date(date.getTime() + offsetMs);
          const y = local.getUTCFullYear();
          const m = String(local.getUTCMonth() + 1).padStart(2, "0");
          const d = String(local.getUTCDate()).padStart(2, "0");
          const h = String(local.getUTCHours()).padStart(2, "0");
          const min = String(local.getUTCMinutes()).padStart(2, "0");
          const s = String(local.getUTCSeconds()).padStart(2, "0");
          return `${y}-${m}-${d}T${h}:${min}:${s}+08:00`;
        };

        const startOffset = formatOffsetIso(startUtc, 8);
        const endOffset = formatOffsetIso(endUtc, 8);

        // 使用 UTC 窗口发起聚合统计查询，精确断言 completed_sessions 为 2，total_turns 为 0
        const progressUtcRes = await timedFetch(
          `${isolatedServer.baseUrl}/api/sessions/daily-progress?start=${encodeURIComponent(startUtc)}&end=${encodeURIComponent(endUtc)}`,
          { headers: AUTH_HEADER },
        );
        assert.strictEqual(progressUtcRes.status, 200);
        const progressUtcJson = await progressUtcRes.json();
        assert.strictEqual(
          progressUtcJson.completed_sessions,
          2,
          "独立进程聚合精确统计 2 个已完成会话",
        );
        assert.strictEqual(progressUtcJson.total_turns, 0, "零转录会话总轮次严格为 0");

        // 使用等价 +08:00 offset 窗口发起聚合统计查询，断言得到完全一致的数值
        const progressOffsetRes = await timedFetch(
          `${isolatedServer.baseUrl}/api/sessions/daily-progress?start=${encodeURIComponent(startOffset)}&end=${encodeURIComponent(endOffset)}`,
          { headers: AUTH_HEADER },
        );
        assert.strictEqual(progressOffsetRes.status, 200);
        const progressOffsetJson = await progressOffsetRes.json();
        assert.strictEqual(
          progressOffsetJson.completed_sessions,
          2,
          "等价时区 offset 聚合统计结果一致",
        );
        assert.strictEqual(progressOffsetJson.total_turns, 0, "等价时区 offset 轮次统计结果一致");
      } finally {
        await terminateServer(isolatedServer.child);
      }
    });
  });
});

const openApi = JSON.parse(readFileSync(openApiScript, "utf8"));
const openApiOperations = listOpenApiOperations(openApi);
const openApiOperationsByKey = new Map(
  openApiOperations.map((operation) => [operation.key, operation]),
);

function sortedOperationKeys(operationKeys) {
  return [...operationKeys].sort(compareOperationKeys);
}

const EXPECTED_MISSING_OPERATIONS = [];

const EXPECTED_UNMODELED_RESPONSES = [];

const EXPECTED_CONTRACT_DEVIATIONS = [
  {
    operation: "GET /api/assessments/{session_id}",
    actualStatus: 200,
    field: "$.session_id",
    keyword: "format",
    reason: "format: 值不符合 format=uuid",
  },
  {
    operation: "GET /api/assessments/{session_id}/grammar",
    actualStatus: 200,
    field: "$[0].session_id",
    keyword: "format",
    reason: "format: 值不符合 format=uuid",
  },
];

const BOUND_ACTIVE_NO_RUN_GOALS = [
  {
    goal_id: "mat_biz_greet_b1:introduce_name_and_role",
    goal_version: 1,
    description_en: "Introduce your name and your job or role.",
    description_zh: "介绍自己的姓名及工作/角色。",
    criteria: ["State your name.", "State your job or role."],
    evidence_types: ["transcript"],
    result: "not_assessed",
  },
  {
    goal_id: "mat_biz_greet_b1:ask_other_work_question",
    goal_version: 1,
    description_en: "Ask the other person a question about their work.",
    description_zh: "向对方提出一个与其工作相关的问题。",
    criteria: ["Ask the other person a question about their work."],
    evidence_types: ["transcript"],
    result: "not_assessed",
  },
];

const FAKE_SUCCESS_CASES = [
  {
    operation: "GET /api/health",
    expectedStatus: 200,
    buildRequest: () => ({ method: "GET", path: "/api/health", authenticated: false }),
  },
  {
    operation: "GET /api/health/system-ready",
    expectedStatus: 200,
    buildRequest: () => ({
      method: "GET",
      path: "/api/health/system-ready",
      authenticated: false,
    }),
  },
  {
    operation: "GET /api/health/ready",
    expectedStatus: 200,
    buildRequest: () => ({
      method: "GET",
      path: "/api/health/ready",
      headers: { "x-e2e-readiness": "ready" },
    }),
  },
  {
    operation: "GET /api/call-capabilities",
    expectedStatus: 200,
    buildRequest: () => ({ method: "GET", path: "/api/call-capabilities" }),
  },
  {
    operation: "GET /api/user/settings",
    expectedStatus: 200,
    buildRequest: () => ({ method: "GET", path: "/api/user/settings" }),
  },
  {
    operation: "GET /api/user/data-export",
    expectedStatus: 200,
    buildRequest: () => ({ method: "GET", path: "/api/user/data-export" }),
  },
  {
    operation: "GET /api/curriculum/practice",
    expectedStatus: 200,
    buildRequest: () => ({ method: "GET", path: "/api/curriculum/practice" }),
  },
  {
    operation: "GET /api/curriculum/next",
    expectedStatus: 200,
    buildRequest: () => ({ method: "GET", path: "/api/curriculum/next" }),
  },
  {
    operation: "GET /api/assessments/knowledge/skills",
    expectedStatus: 200,
    buildRequest: () => ({ method: "GET", path: "/api/assessments/knowledge/skills" }),
  },
  {
    operation: "GET /api/assessments/knowledge/states",
    expectedStatus: 200,
    buildRequest: () => ({ method: "GET", path: "/api/assessments/knowledge/states" }),
  },
  {
    operation: "POST /api/sessions",
    expectedStatus: 200,
    buildRequest: () => ({
      method: "POST",
      path: "/api/sessions",
      body: { mode: "scenario" },
    }),
    capture: (body, context) => {
      context.sessionId = body.id;
      context.sessionStartedAt = body.started_at;
    },
  },
  {
    operation: "POST /api/conversation/chat",
    expectedStatus: 200,
    buildRequest: (context) => ({
      method: "POST",
      path: "/api/conversation/chat",
      body: { session_id: context.sessionId, message: "Synthetic contract message" },
    }),
  },
  {
    operation: "POST /api/sessions/{session_id}/call/claim",
    expectedStatus: 200,
    buildRequest: (context) => ({
      method: "POST",
      path: `/api/sessions/${context.sessionId}/call/claim`,
      headers: { "x-e2e-call-lease-mode": "synthetic", "x-e2e-call-fixture": "contract" },
      body: { device_id: "00000000-0000-4000-8000-000000000091" },
    }),
    capture: (body, context) => {
      context.generation = body.generation;
    },
  },
  {
    operation: "POST /api/sessions/{session_id}/call/heartbeat",
    expectedStatus: 200,
    buildRequest: (context) => ({
      method: "POST",
      path: `/api/sessions/${context.sessionId}/call/heartbeat`,
      headers: { "x-e2e-call-lease-mode": "synthetic", "x-e2e-call-fixture": "contract" },
      body: { device_id: "00000000-0000-4000-8000-000000000091", generation: context.generation },
    }),
  },
  {
    operation: "POST /api/sessions/{session_id}/call/release",
    expectedStatus: 200,
    buildRequest: (context) => ({
      method: "POST",
      path: `/api/sessions/${context.sessionId}/call/release`,
      headers: { "x-e2e-call-lease-mode": "synthetic", "x-e2e-call-fixture": "contract" },
      body: { device_id: "00000000-0000-4000-8000-000000000091", generation: context.generation },
    }),
  },
  {
    operation: "PUT /api/user/settings",
    expectedStatus: 200,
    buildRequest: () => ({
      method: "PUT",
      path: "/api/user/settings",
      headers: { "x-e2e-settings-fixture": "contract" },
      body: { theme: "cool" },
    }),
  },
  {
    operation: "GET /api/sessions/{session_id}",
    expectedStatus: 200,
    buildRequest: (context) => ({
      method: "GET",
      path: `/api/sessions/${context.sessionId}`,
    }),
  },
  {
    operation: "GET /api/sessions/{session_id}/goals",
    expectedStatus: 200,
    buildRequest: (context) => ({
      method: "GET",
      path: `/api/sessions/${context.sessionId}/goals`,
    }),
  },
  {
    operation: "GET /api/sessions/{session_id}/token",
    expectedStatus: 200,
    buildRequest: (context) => ({
      method: "GET",
      path: `/api/sessions/${context.sessionId}/token`,
    }),
  },
  {
    operation: "POST /api/sessions/{session_id}/dispatch",
    expectedStatus: 200,
    buildRequest: (context) => ({
      method: "POST",
      path: `/api/sessions/${context.sessionId}/dispatch`,
    }),
  },
  {
    operation: "GET /api/sessions",
    expectedStatus: 200,
    buildRequest: () => ({ method: "GET", path: "/api/sessions" }),
  },
  {
    operation: "GET /api/sessions/active",
    expectedStatus: 200,
    buildRequest: () => ({
      method: "GET",
      path: "/api/sessions/active",
      headers: { "x-e2e-weekly-fixture": "dst" },
    }),
  },
  {
    operation: "POST /api/sessions/{session_id}/cancel-start",
    expectedStatus: 200,
    buildRequest: (context) => ({
      method: "POST",
      path: "/api/sessions/" + context.pendingId + "/cancel-start",
      headers: { "Idempotency-Key": context.pendingKey },
    }),
  },
  {
    operation: "POST /api/sessions/{session_id}/end",
    expectedStatus: 200,
    buildRequest: (context) => ({
      method: "POST",
      path: `/api/sessions/${context.sessionId}/end`,
      headers: { "x-e2e-analysis-fixture": "failed" },
    }),
  },
  {
    operation: "POST /api/sessions/{session_id}/analysis-retry",
    expectedStatus: 200,
    buildRequest: (context) => ({
      method: "POST",
      path: `/api/sessions/${context.sessionId}/analysis-retry`,
    }),
  },
  {
    operation: "GET /api/sessions/{session_id}/analysis-status",
    expectedStatus: 200,
    buildRequest: (context) => ({
      method: "GET",
      path: `/api/sessions/${context.sessionId}/analysis-status`,
    }),
  },
  {
    operation: "GET /api/sessions/daily-progress",
    expectedStatus: 200,
    buildRequest: (context) => {
      const startedAt = Date.parse(context.sessionStartedAt);
      const query = new URLSearchParams({
        start: new Date(startedAt - 1_000).toISOString(),
        end: new Date(startedAt + 1_000).toISOString(),
      });
      return {
        method: "GET",
        path: `/api/sessions/daily-progress?${query}`,
      };
    },
  },
  {
    operation: "GET /api/sessions/weekly-progress",
    expectedStatus: 200,
    buildRequest: () => ({
      method: "GET",
      path: "/api/sessions/weekly-progress?end_date=2026-11-03&timezone=UTC",
      headers: { "x-e2e-weekly-fixture": "weekly" },
    }),
  },
  {
    operation: "GET /api/assessments/weekly-grammar",
    expectedStatus: 200,
    buildRequest: () => ({
      method: "GET",
      path: "/api/assessments/weekly-grammar?end_date=2026-11-03&timezone=UTC",
      headers: { "x-e2e-weekly-grammar-fixture": "weekly" },
    }),
  },
  {
    operation: "GET /api/assessments/{session_id}",
    expectedStatus: 200,
    buildRequest: () => ({
      method: "GET",
      path: "/api/assessments/analysis-success-contract",
    }),
  },
  {
    operation: "GET /api/assessments/{session_id}/grammar",
    expectedStatus: 200,
    buildRequest: () => ({
      method: "GET",
      path: "/api/assessments/grammar-only-contract/grammar",
    }),
  },
  {
    operation: "DELETE /api/user/account",
    expectedStatus: 200,
    buildRequest: () => ({ method: "DELETE", path: "/api/user/account" }),
  },
];

function contractDeviationsForResult(result) {
  const operation = openApiOperationsByKey.get(result.operation);
  assert.ok(operation, `OpenAPI 缺少已覆盖 operation: ${result.operation}`);
  const deviations = [];
  const declaredSuccessStatuses = operation.successResponses.map(({ status }) => status);
  if (!declaredSuccessStatuses.includes(String(result.status))) {
    deviations.push({
      operation: result.operation,
      actualStatus: result.status,
      field: "status",
      keyword: "declared-success-status",
      reason: `Fake 返回 ${result.status}，而 OpenAPI 仅声明 ${declaredSuccessStatuses.join(",")}`,
    });
  }

  const declaredResponse = operation.successResponses.find(
    ({ status }) => status === String(result.status),
  );
  const modeledResponse = declaredResponse
    ? Object.keys(declaredResponse.schema).length > 0
      ? declaredResponse
      : null
    : operation.successResponses.find(({ schema }) => Object.keys(schema).length > 0);
  if (modeledResponse) {
    for (const violation of validateJsonSchema(result.body, modeledResponse.schema, openApi)) {
      deviations.push({
        operation: result.operation,
        actualStatus: result.status,
        field: violation.path,
        keyword: violation.keyword,
        reason: `${violation.keyword}: ${violation.message}`,
      });
    }
  }
  return deviations;
}

function normalizedDeviations(deviations) {
  return [...deviations].sort(
    (left, right) =>
      left.operation.localeCompare(right.operation) ||
      left.actualStatus - right.actualStatus ||
      left.field.localeCompare(right.field) ||
      left.keyword.localeCompare(right.keyword),
  );
}

describe("Fake API 与 backend/openapi.json 成功响应契约", { timeout: 30_000 }, () => {
  let serverInstance = null;
  const context = {};
  const results = new Map();

  before(async () => {
    serverInstance = await startFakeApiServer();
    // Keep the cancel-start contract independent of the other (connected) session.
    context.pendingKey = "eb48a0e8-f301-4fe0-8526-315d116eea22";
    const pending = await timedFetch(serverInstance.baseUrl + "/api/sessions", {
      method: "POST",
      headers: {
        ...AUTH_HEADER,
        "Content-Type": "application/json",
        "Idempotency-Key": context.pendingKey,
      },
      body: JSON.stringify({ mode: "scenario" }),
    });
    assert.equal(pending.status, 200);
    context.pendingId = (await pending.json()).id;
    for (const testCase of FAKE_SUCCESS_CASES) {
      const request = testCase.buildRequest(context);
      const headers = {
        ...(request.authenticated === false ? {} : AUTH_HEADER),
        ...(request.headers ?? {}),
      };
      const options = { method: request.method, headers };
      if ("body" in request) {
        headers["Content-Type"] = "application/json";
        options.body = JSON.stringify(request.body);
      }
      const response = await timedFetch(`${serverInstance.baseUrl}${request.path}`, options);
      const contentType = response.headers.get("content-type") ?? "";
      assert.match(contentType, /^application\/json\b/i, testCase.operation);
      const body = await response.json();
      testCase.capture?.(body, context);
      results.set(testCase.operation, {
        operation: testCase.operation,
        status: response.status,
        body,
        headers: Object.fromEntries(response.headers.entries()),
      });
    }
  });

  after(async () => {
    if (serverInstance?.child) {
      await terminateServer(serverInstance.child);
      serverInstance = null;
    }
  });

  it("缺失 operation 清单为空，真实 HTTP 成功目录覆盖全部模型", () => {
    const classification = classifyOpenApiSuccessCoverage(
      openApi,
      FAKE_SUCCESS_CASES.map(({ operation }) => operation),
    );
    assert.deepEqual(
      sortedOperationKeys(classification.missingOperations),
      sortedOperationKeys(EXPECTED_MISSING_OPERATIONS),
    );
    assert.deepEqual(classification.unmodeledResponses, EXPECTED_UNMODELED_RESPONSES);
    console.log(
      "[fake-api-contract]",
      JSON.stringify({
        missingOperations: sortedOperationKeys(classification.missingOperations),
        unmodeledResponses: classification.unmodeledResponses,
      }),
    );
  });

  it("缺失 operation 由真实 fallback 验证，空 schema 清单固定且可输出", async () => {
    const method = "POST";
    const pathname = "/api/__b1_fake_fallback_probe";
    const response = await timedFetch(`${serverInstance.baseUrl}${pathname}`, {
      method,
      headers: {
        ...AUTH_HEADER,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/i);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), {
      detail: `No fake route for ${method} ${pathname}`,
    });

    const classification = classifyOpenApiSuccessCoverage(
      openApi,
      FAKE_SUCCESS_CASES.map(({ operation }) => operation),
    );
    assert.deepEqual(classification.missingOperations, []);
    assert.deepEqual(classification.unmodeledResponses, []);
    console.log(
      "[fake-api-contract]",
      JSON.stringify({
        missingOperations: [],
        unmodeledResponses: [],
      }),
    );
  });

  it("Fake 成功路由恰好覆盖 OpenAPI 中全部 operation", () => {
    const classification = classifyOpenApiSuccessCoverage(
      openApi,
      FAKE_SUCCESS_CASES.map(({ operation }) => operation),
    );
    const expectedCovered = classification.operations
      .map(({ key }) => key)
      .filter((key) => !EXPECTED_MISSING_OPERATIONS.includes(key));
    assert.deepEqual(
      sortedOperationKeys(FAKE_SUCCESS_CASES.map(({ operation: key }) => key)),
      sortedOperationKeys(expectedCovered),
    );
    assert.equal(results.size, expectedCovered.length);
  });

  it("Fake 成功路由恰好覆盖 OpenAPI 中除固定缺失项外的全部 operation", () => {
    const classification = classifyOpenApiSuccessCoverage(
      openApi,
      FAKE_SUCCESS_CASES.map(({ operation }) => operation),
    );
    const expectedCovered = classification.operations
      .map(({ key }) => key)
      .filter((key) => !EXPECTED_MISSING_OPERATIONS.includes(key));
    assert.deepEqual(
      sortedOperationKeys(FAKE_SUCCESS_CASES.map(({ operation: key }) => key)),
      sortedOperationKeys(expectedCovered),
    );
    assert.equal(results.size, expectedCovered.length);
  });

  for (const testCase of FAKE_SUCCESS_CASES) {
    it(`${testCase.operation} 返回真实成功响应并完成契约校验`, () => {
      const result = results.get(testCase.operation);
      assert.ok(result, `未取得 ${testCase.operation} 的真实 HTTP 响应`);
      assert.equal(result.status, testCase.expectedStatus);
      assert.notEqual(result.body, undefined);
      const expected = EXPECTED_CONTRACT_DEVIATIONS.filter(
        ({ operation }) => operation === testCase.operation,
      );
      assert.deepEqual(
        normalizedDeviations(contractDeviationsForResult(result)),
        normalizedDeviations(expected),
      );
    });
  }

  it("GET /api/sessions/{session_id}/goals 对默认无绑定会话返回空未配置视图", () => {
    const result = results.get("GET /api/sessions/{session_id}/goals");
    assert.ok(result, "未取得 GET /api/sessions/{session_id}/goals 的真实 HTTP 响应");
    assert.deepStrictEqual(result.body, {
      session_id: context.sessionId,
      configured: false,
      material_id: null,
      material_version: null,
      goals: [],
      execution: null,
      summary: null,
    });
  });

  it("GET /api/sessions/{session_id}/goals 对绑定 active/no-run 派生 not_assessed 且无副作用，未知会话404", async () => {
    const isolated = await startFakeApiServer();
    try {
      const createdResponse = await timedFetch(`${isolated.baseUrl}/api/sessions`, {
        method: "POST",
        headers: {
          ...AUTH_HEADER,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          mode: "scenario",
          goal_binding: {
            material_id: "mat_biz_greet_b1",
            material_version: 1,
          },
        }),
      });
      assert.equal(createdResponse.status, 200);
      const session = await createdResponse.json();

      const goalsUrl = `${isolated.baseUrl}/api/sessions/${session.id}/goals`;
      const firstResponse = await timedFetch(goalsUrl, { headers: AUTH_HEADER });
      assert.equal(firstResponse.status, 200);
      const firstBody = await firstResponse.json();
      assert.deepStrictEqual(firstBody, {
        session_id: session.id,
        configured: true,
        material_id: "mat_biz_greet_b1",
        material_version: 1,
        goals: BOUND_ACTIVE_NO_RUN_GOALS,
        execution: null,
        summary: {
          total: 2,
          achieved: 0,
          not_achieved: 0,
          assessed: 0,
          unknown: 0,
          not_assessed: 2,
        },
      });

      const secondResponse = await timedFetch(goalsUrl, { headers: AUTH_HEADER });
      assert.equal(secondResponse.status, 200);
      assert.deepStrictEqual(await secondResponse.json(), firstBody);

      const sessionResponse = await timedFetch(`${isolated.baseUrl}/api/sessions/${session.id}`, {
        headers: AUTH_HEADER,
      });
      assert.equal(sessionResponse.status, 200);
      assert.equal((await sessionResponse.json()).status, "active");

      const unknownResponse = await timedFetch(
        `${isolated.baseUrl}/api/sessions/00000000-0000-4000-8000-00000000dead/goals`,
        { headers: AUTH_HEADER },
      );
      assert.equal(unknownResponse.status, 404);
      await unknownResponse.json();
    } finally {
      await terminateServer(isolated.child);
    }
  });

  it("GET /api/user/data-export 返回可审计本人数据与固定安全头", async () => {
    const result = results.get("GET /api/user/data-export");
    assert.ok(result, "未取得 GET /api/user/data-export 的真实 HTTP 响应");
    assert.equal(result.headers["cache-control"], "no-store");
    assert.equal(
      result.headers["content-disposition"],
      'attachment; filename="echotalk-user-data-export.json"',
    );
    assert.equal(result.headers["x-content-type-options"], "nosniff");
    assert.deepEqual(Object.keys(result.body), [
      "schema_version",
      "exported_at",
      "sessions",
      "transcripts",
      "pronunciation_assessments",
      "grammar_assessments",
      "learning_events",
      "knowledge_states",
    ]);
    assert.equal(result.body.schema_version, 1);
    assert.equal(result.body.sessions.length, 1);
    assert.equal(result.body.transcripts.length, 2);
    assert.equal(result.body.pronunciation_assessments.length, 1);
    assert.equal(result.body.grammar_assessments.length, 1);
    assert.equal(result.body.learning_events.length, 4);
    assert.equal(result.body.knowledge_states.length, 1);

    const eventTypes = result.body.learning_events.map(({ event_type }) => event_type);
    assert.deepEqual(eventTypes, [
      "analysis_completed",
      "pronunciation_observation",
      "grammar_observation",
      "baseline_snapshot",
    ]);
    assert.equal(result.body.pronunciation_assessments[0].model_version, "acme-phoneme-v1");
    assert.equal(result.body.grammar_assessments[0].model_version, null);
    assert.equal(result.body.learning_events[0].algorithm_version, "bkt-v1");
    assert.equal(result.body.learning_events[3].source, "legacy_unknown");
    assert.equal(result.body.learning_events[3].details.legacy_synthetic_impact, "unknown");

    const forbiddenKeys = new Set([
      "api_key",
      "audio_url",
      "auth_issuer",
      "auth_subject",
      "custom_prompt",
      "document_content",
      "elsa_response",
      "encrypted_llm_key",
      "encrypted_stt_key",
      "encrypted_tts_key",
      "idempotency_key",
      "internal_prompt",
      "password_hash",
      "provider_raw_response",
      "provider_response_ref",
      "user_id",
    ]);
    const collectKeys = (value, keys = new Set()) => {
      if (Array.isArray(value)) {
        value.forEach((entry) => collectKeys(entry, keys));
      } else if (value !== null && typeof value === "object") {
        for (const [key, nested] of Object.entries(value)) {
          keys.add(key);
          collectKeys(nested, keys);
        }
      }
      return keys;
    };
    const leakedKeys = [...collectKeys(result.body)].filter((key) => forbiddenKeys.has(key));
    assert.deepEqual(leakedKeys, []);

    const anonymous = await timedFetch(`${serverInstance.baseUrl}/api/user/data-export`);
    assert.equal(anonymous.status, 401);
    assert.equal((await anonymous.json()).detail, "Authentication required.");
  });

  it("DELETE /api/user/account 返回固定成功正文且仍要求认证", async () => {
    const result = results.get("DELETE /api/user/account");
    assert.ok(result, "未取得 DELETE /api/user/account 的真实 HTTP 响应");
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { status: "deleted" });

    const anonymous = await timedFetch(`${serverInstance.baseUrl}/api/user/account`, {
      method: "DELETE",
    });
    assert.equal(anonymous.status, 401);
    await anonymous.json();
  });

  it("删除后 Session 与 Job 失效，重复删除幂等且导出不返回固定历史", async () => {
    const isolated = await startFakeApiServer();
    try {
      const createdResponse = await timedFetch(`${isolated.baseUrl}/api/sessions`, {
        method: "POST",
        headers: {
          ...AUTH_HEADER,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ mode: "scenario" }),
      });
      assert.equal(createdResponse.status, 200);
      const session = await createdResponse.json();

      const endedResponse = await timedFetch(`${isolated.baseUrl}/api/sessions/${session.id}/end`, {
        method: "POST",
        headers: AUTH_HEADER,
      });
      assert.equal(endedResponse.status, 200);
      const jobResponse = await timedFetch(
        `${isolated.baseUrl}/api/sessions/${session.id}/analysis-status`,
        { headers: AUTH_HEADER },
      );
      assert.equal(jobResponse.status, 200);
      const job = await jobResponse.json();
      assert.equal(job.status, "pending");
      assert.equal(job.attempt_count, 0);

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const deletedResponse = await timedFetch(`${isolated.baseUrl}/api/user/account`, {
          method: "DELETE",
          headers: AUTH_HEADER,
        });
        assert.equal(deletedResponse.status, 200);
        assert.deepEqual(await deletedResponse.json(), { status: "deleted" });
      }

      const sessionAfterDelete = await timedFetch(
        `${isolated.baseUrl}/api/sessions/${session.id}`,
        { headers: AUTH_HEADER },
      );
      assert.equal(sessionAfterDelete.status, 404);
      await sessionAfterDelete.json();

      const jobAfterDelete = await timedFetch(
        `${isolated.baseUrl}/api/sessions/${session.id}/analysis-status`,
        { headers: AUTH_HEADER },
      );
      assert.equal(jobAfterDelete.status, 404);
      await jobAfterDelete.json();

      const exportAfterDelete = await timedFetch(`${isolated.baseUrl}/api/user/data-export`, {
        headers: AUTH_HEADER,
      });
      assert.equal(exportAfterDelete.status, 200);
      const exportBody = await exportAfterDelete.json();
      assert.equal(exportBody.schema_version, 1);
      for (const section of [
        "sessions",
        "transcripts",
        "pronunciation_assessments",
        "grammar_assessments",
        "learning_events",
        "knowledge_states",
      ]) {
        assert.deepEqual(exportBody[section], [], section);
      }
    } finally {
      await terminateServer(isolated.child);
    }
  });

  it("全部成功响应的状态与字段偏差恰为固定的具体清单", () => {
    const actual = normalizedDeviations(
      [...results.values()].flatMap((result) => contractDeviationsForResult(result)),
    );
    assert.deepEqual(actual, normalizedDeviations(EXPECTED_CONTRACT_DEVIATIONS));
  });

  it("schema 能力与 JSON 自有属性语义均失败关闭", () => {
    const unsupportedType = auditJsonSchema(
      { type: "object", properties: { future: { type: "not-supported" } } },
      openApi,
    );
    assert.ok(unsupportedType.some(({ keyword }) => keyword === "type"));

    const unsupportedFormat = auditJsonSchema(
      { type: "object", properties: { future: { type: "string", format: "not-supported" } } },
      openApi,
    );
    assert.ok(unsupportedFormat.some(({ keyword }) => keyword === "format"));

    const inheritedRef = auditJsonSchema({ $ref: "#/components/schemas/__proto__" }, openApi);
    assert.ok(inheritedRef.some(({ keyword }) => keyword === "$ref"));

    const inheritedRequired = validateJsonSchema(
      {},
      { type: "object", required: ["constructor"] },
      openApi,
    );
    assert.ok(
      inheritedRequired.some(
        ({ path, keyword }) => path === "$.constructor" && keyword === "required",
      ),
    );

    const inheritedProperty = validateJsonSchema(
      JSON.parse('{"toString":"x"}'),
      { type: "object", properties: {}, additionalProperties: false },
      openApi,
    );
    assert.ok(
      inheritedProperty.some(
        ({ path, keyword }) => path === "$.toString" && keyword === "additionalProperties",
      ),
    );
  });

  it("date 与 date-time 使用严格公历边界且支持四位小年份", () => {
    const invalidDateTime = validateJsonSchema(
      "2026-02-30T12:00:00Z",
      { type: "string", format: "date-time" },
      openApi,
    );
    assert.ok(invalidDateTime.some(({ keyword }) => keyword === "format"));

    const smallYearDate = validateJsonSchema(
      "0050-01-01",
      { type: "string", format: "date" },
      openApi,
    );
    assert.deepEqual(smallYearDate, []);
  });

  const stringLengthCodePointCases = [
    { name: "单个非 BMP emoji", value: "🙂", minLength2: false, maxLength1: true },
    { name: "非 BMP emoji 加 ASCII", value: "🙂A", minLength2: true, maxLength1: false },
    { name: "e 加组合重音", value: "e\u0301", minLength2: true, maxLength1: false },
    { name: "单个 BMP 中文", value: "中", minLength2: false, maxLength1: true },
    { name: "单个 ASCII", value: "A", minLength2: false, maxLength1: true },
  ];
  for (const testCase of stringLengthCodePointCases) {
    it(`字符串长度按 Unicode 码点计算：${testCase.name}`, () => {
      const actual = {
        minLength: validateJsonSchema(
          testCase.value,
          { type: "string", minLength: 2 },
          openApi,
        ).map(({ keyword }) => keyword),
        maxLength: validateJsonSchema(
          testCase.value,
          { type: "string", maxLength: 1 },
          openApi,
        ).map(({ keyword }) => keyword),
      };
      assert.deepEqual(
        actual,
        {
          minLength: testCase.minLength2 ? [] : ["minLength"],
          maxLength: testCase.maxLength1 ? [] : ["maxLength"],
        },
        `${testCase.name} 的长度结果不符合 Unicode 码点语义`,
      );
    });
  }

  it("operation 盘点包含全部标准方法并忽略路径级 metadata", () => {
    const syntheticOpenApi = structuredClone(openApi);
    const response = {
      description: "A3 method inventory probe",
      content: { "application/json": { schema: { type: "string" } } },
    };
    syntheticOpenApi.paths["/api/a3-method-probe"] = {
      summary: "path-level metadata is not an operation",
      parameters: [],
      servers: [],
      head: { operationId: "probeHead", responses: { 200: response } },
      options: { operationId: "probeOptions", responses: { 200: response } },
      trace: { operationId: "probeTrace", responses: { 200: response } },
    };
    const methods = listOpenApiOperations(syntheticOpenApi)
      .filter(({ path: operationPath }) => operationPath === "/api/a3-method-probe")
      .map(({ method }) => method);
    assert.deepEqual(
      sortedOperationKeys(methods),
      sortedOperationKeys(["HEAD", "OPTIONS", "TRACE"]),
    );
  });

  it("未知 schema 关键字、断链 ref 与单字段变异均不能通过", () => {
    const unsupported = auditJsonSchema(
      {
        type: "object",
        properties: {
          omitted_future_field: { type: "string", unsupportedKeyword: true },
        },
      },
      openApi,
    );
    assert.ok(unsupported.some(({ keyword }) => keyword === "unsupportedSchemaKeyword"));

    const missingRef = validateJsonSchema(
      {},
      { $ref: "#/components/schemas/NotARealSchema" },
      openApi,
    );
    assert.ok(missingRef.some(({ keyword }) => keyword === "$ref"));

    const ignoredRefConstraint = validateJsonSchema(
      {},
      {
        $ref: "#/components/schemas/CallCapabilitiesResponse",
        required: ["protocol_version"],
      },
      openApi,
    );
    assert.ok(ignoredRefConstraint.some(({ keyword }) => keyword === "$refSiblingKeyword"));

    const capabilitiesResult = results.get("GET /api/call-capabilities");
    const capabilitiesOperation = openApiOperationsByKey.get("GET /api/call-capabilities");
    const schema = capabilitiesOperation.successResponses[0].schema;
    const mutated = { ...capabilitiesResult.body, protocol_version: 2 };
    const mutatedViolations = validateJsonSchema(mutated, schema, openApi);
    assert.ok(
      mutatedViolations.some(
        ({ path, keyword }) => path === "$.protocol_version" && keyword === "const",
      ),
    );
  });
});

describe("G-WIRE curriculum goals and session binding", { timeout: 30_000 }, () => {
  let instance;
  before(async () => {
    instance = await startFakeApiServer();
  });
  after(async () => {
    await terminateServer(instance?.child);
  });

  it("keeps legacy curriculum bytes by default and exposes only pilot goals on opt-in", async () => {
    const legacyResponse = await timedFetch(instance.baseUrl + "/api/curriculum/next", {
      headers: AUTH_HEADER,
    });
    assert.equal(legacyResponse.status, 200);
    const legacy = await legacyResponse.json();
    assert.deepEqual(legacy.recommendations, [
      {
        scenario_name: "travel_planning",
        difficulty_cefr: "B1",
        category: "conversation",
        focus_skills: ["grammar_past_tense"],
        system_prompt_template: "Practice planning a trip.",
      },
    ]);

    const optedResponse = await timedFetch(
      instance.baseUrl + "/api/curriculum/next?include_goals=true",
      { headers: AUTH_HEADER },
    );
    assert.equal(optedResponse.status, 200);
    const opted = await optedResponse.json();
    assert.deepEqual(
      opted.recommendations.map((item) => item.scenario_name),
      ["business_meeting_greetings", "th_minimal_pairs", "hotel_checkin_roleplay"],
    );
    const business = opted.recommendations[0];
    const th = opted.recommendations[1];
    const hotel = opted.recommendations[2];
    assert.equal(business.goal_binding.material_id, "mat_biz_greet_b1");
    assert.equal(business.goal_binding.material_version, 1);
    assert.equal(business.goal_binding.goals.length, 2);
    assert.equal(
      business.goal_binding.goals[1].goal_id,
      "mat_biz_greet_b1:ask_other_work_question",
    );
    assert.equal(hotel.goal_binding.material_id, "mat_hotel_checkin_b1");
    assert.equal(hotel.goal_binding.goals.length, 2);
    assert.equal("goal_binding" in th, false);
  });

  it("lists ten versioned practice lessons and binds an actual self-selected lesson", async () => {
    const url = instance.baseUrl + "/api/curriculum/practice";
    assert.equal((await timedFetch(url)).status, 401);
    const result = await timedFetch(url, { headers: AUTH_HEADER });
    assert.equal(result.status, 200);
    const { recommendations } = await result.json();
    assert.equal(new Set(recommendations.map((r) => r.goal_binding.material_id)).size, 10);
    // Same ten user-visible bindings as backend/tests/test_curriculum_practice.py.
    const skills = [
      "verb_tense_past",
      "article_usage",
      "verb_tense_present",
      "subject_verb_agreement",
      "preposition",
    ];
    assert.deepEqual(
      recommendations.map(({ goal_binding: binding, focus_skills, difficulty_cefr }) => [
        binding.material_id,
        binding.material_version,
        binding.goals.map((goal) => goal.goal_version),
        focus_skills,
        difficulty_cefr,
      ]),
      ["", "_b2"].flatMap((suffix) =>
        skills.map((skill) => [
          "mat_practice_" + skill + suffix,
          1,
          [1],
          [skill],
          suffix ? "B2" : "A2",
        ]),
      ),
    );
    const lesson = recommendations.find((r) => r.scenario_name === "yesterdays_trip");
    const { material_id, material_version } = lesson.goal_binding;
    assert.equal(material_id, "mat_practice_verb_tense_past");
    const response = await timedFetch(instance.baseUrl + "/api/sessions", {
      method: "POST",
      headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "scenario",
        scenario_name: lesson.scenario_name,
        speaking_difficulty: "advanced",
        goal_binding: { material_id, material_version },
      }),
    });
    assert.equal(response.status, 200);
    const { id } = await response.json();
    const view = await timedFetch(instance.baseUrl + "/api/sessions/" + id + "/goals", {
      headers: AUTH_HEADER,
    });
    const snapshot = await view.json();
    assert.equal(snapshot.material_id, material_id);
    assert.equal(snapshot.goals[0].goal_id, lesson.goal_binding.goals[0].goal_id);
  });

  it("only cancels an unissued start with its own key and replays the terminal state", async () => {
    const url = instance.baseUrl + "/api/sessions";
    const start = (key, body = { mode: "scenario" }) =>
      timedFetch(url, {
        method: "POST",
        headers: { ...AUTH_HEADER, "Content-Type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify(body),
      });
    const cancel = (id, key) =>
      timedFetch(url + "/" + id + "/cancel-start", {
        method: "POST",
        headers: { ...AUTH_HEADER, "Idempotency-Key": key },
      });
    const first = "bca9d63d-d672-4eda-b1df-a941917a67cb";
    const second = "4f8fe1e6-253f-4424-9721-511396862153";
    assert.equal((await start("invalid")).status, 400);
    const { id } = await (await start(first)).json();
    assert.equal((await cancel(id, second)).status, 409);
    const ended = await (await cancel(id, first)).json();
    assert.equal(ended.status, "cancelled");
    assert.deepEqual(await (await cancel(id, first)).json(), ended);
    assert.deepEqual(await (await start(first)).json(), ended);
    const compactKey = first.replaceAll("-", "").toUpperCase();
    assert.deepEqual(await (await start(compactKey)).json(), ended);
    assert.deepEqual(await (await cancel(id, compactKey)).json(), ended);
    for (const [method, action, expected] of [
      ["POST", "dispatch", 400],
      ["POST", "analysis-retry", 404],
      ["GET", "analysis-status", 404],
      ["GET", "token", 400],
    ]) {
      const denied = await timedFetch(url + "/" + id + "/" + action, {
        method,
        headers: AUTH_HEADER,
      });
      assert.equal(denied.status, expected, action);
    }
    const detail = await timedFetch(url + "/" + id, { headers: AUTH_HEADER });
    assert.deepEqual(await detail.json(), ended);
    assert.equal(
      (await timedFetch(url + "/" + id + "/end", { method: "POST", headers: AUTH_HEADER })).status,
      400,
    );
    const body = { mode: "doc_chat", doc_context: { raw_text: "Sample A", prompt: "Explain" } };
    const other = await (await start(second, body)).json();
    assert.equal(
      (await start(second, { ...body, doc_context: { ...body.doc_context, raw_text: "Sample B" } }))
        .status,
      409,
    );
    assert.equal(
      (await timedFetch(url + "/" + other.id + "/token", { headers: AUTH_HEADER })).status,
      200,
    );
    assert.equal((await cancel(other.id, second)).status, 409);
  });

  it("manual retry keeps prior attempts until the worker starts and rejects a second retry", async () => {
    const url = instance.baseUrl + "/api/sessions";
    const session = await timedFetch(url, {
      method: "POST",
      headers: { ...AUTH_HEADER, "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "free_talk" }),
    });
    assert.equal(session.status, 200);
    const { id } = await session.json();
    const ended = await timedFetch(url + "/" + id + "/end", {
      method: "POST",
      headers: { ...AUTH_HEADER, "x-e2e-analysis-fixture": "failed" },
    });
    assert.equal(ended.status, 200);
    await ended.json();

    const job = async (action, method = "GET", expected = 200) => {
      const response = await timedFetch(url + "/" + id + "/analysis-" + action, {
        headers: AUTH_HEADER,
        method,
      });
      assert.equal(response.status, expected);
      return response.json();
    };
    const failed = await job("status");
    assert.equal(failed.status, "failed");
    assert.equal(failed.attempt_count, 3);
    for (const pending of [await job("retry", "POST"), await job("status")]) {
      assert.equal(pending.session_id, id);
      assert.equal(pending.status, "pending");
      assert.equal(pending.attempt_count, failed.attempt_count);
      assert.equal(pending.retryable, false);
    }
    await job("retry", "POST", 409);
    const blocked = await timedFetch(url + "/analysis-unsupported/analysis-retry", {
      method: "POST",
      headers: AUTH_HEADER,
    });
    assert.equal(blocked.status, 409);
    await blocked.json();
  });

  it("validates catalog scenario levels and fingerprints the effective selection", async () => {
    const post = (body, key) =>
      timedFetch(instance.baseUrl + "/api/sessions", {
        method: "POST",
        headers: {
          ...AUTH_HEADER,
          "Content-Type": "application/json",
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        body: JSON.stringify(body),
      });
    const body = {
      mode: "scenario",
      scenario_name: "business_meeting_greetings",
      goal_binding: { material_id: "mat_biz_greet_b1", material_version: 1 },
    };
    const key = "d8fb8ecc-a1cb-4aa6-87df-6372da102c28";
    const created = await post(body, key);
    assert.equal(created.status, 200);
    const createdId = (await created.json()).id;
    const replay = await post({ ...body, speaking_difficulty: "basic" }, key);
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).id, createdId);
    const changed = await post({ ...body, speaking_difficulty: "advanced" }, key);
    assert.equal(changed.status, 409);
    await changed.json();
    const stale = { ...body, goal_binding: { ...body.goal_binding, material_version: 2 } };
    for (const request of [stale, { ...body, scenario_name: "no_longer_in_catalog" }]) {
      const sameKey = await post(request, key);
      assert.equal(sameKey.status, 409);
      await sameKey.json();
      const fresh = await post(request, "c27e1335-1a1b-4400-9444-5687d262cee7");
      assert.equal(fresh.status, 422);
      await fresh.json();
    }
    const invalid = await post(
      { ...body, goal_binding: { ...body.goal_binding, material_version: "2" } },
      key,
    );
    assert.equal(invalid.status, 422);
    await invalid.json();
    for (const level of ["basic", "intermediate", "advanced"]) {
      const response = await post({
        mode: "scenario",
        scenario_name: "th_minimal_pairs",
        speaking_difficulty: level,
      });
      assert.equal(response.status, 200);
      await response.json();
    }
    for (const invalid of [
      { ...body, speaking_difficulty: "B2" },
      { ...body, scenario_name: "hotel_checkin_roleplay" },
      { mode: "scenario", scenario_name: "not_in_catalog" },
      { mode: "free_talk", speaking_difficulty: "basic" },
      { mode: "doc_chat", scenario_name: "restaurant_ordering" },
    ]) {
      const response = await post(invalid);
      assert.equal(response.status, 422);
      await response.json();
    }
  });

  it("uses the minimal binding in idempotency fingerprint and rejects forged goals", async () => {
    const key = "2da3e936-bcb6-4e97-baf8-92749c7c0e2d";
    const body = {
      mode: "scenario",
      goal_binding: {
        material_id: "mat_biz_greet_b1",
        material_version: 1,
      },
    };
    const headers = {
      ...AUTH_HEADER,
      "Content-Type": "application/json",
      "Idempotency-Key": key,
    };

    const first = await timedFetch(instance.baseUrl + "/api/sessions", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    assert.equal(first.status, 200);
    const firstSession = await first.json();

    const replay = await timedFetch(instance.baseUrl + "/api/sessions", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).id, firstSession.id);

    const conflict = await timedFetch(instance.baseUrl + "/api/sessions", {
      method: "POST",
      headers,
      body: JSON.stringify({
        mode: "scenario",
        goal_binding: {
          material_id: "mat_hotel_checkin_b1",
          material_version: 1,
        },
      }),
    });
    assert.equal(conflict.status, 409);
    await conflict.json();

    const forgedGoals = await timedFetch(instance.baseUrl + "/api/sessions", {
      method: "POST",
      headers: {
        ...AUTH_HEADER,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        mode: "scenario",
        goal_binding: {
          material_id: "mat_biz_greet_b1",
          material_version: 1,
          goals: [{ goal_id: "client-authored" }],
        },
      }),
    });
    assert.equal(forgedGoals.status, 422);
    await forgedGoals.json();
  });
});

// G2：真实HTTP状态与跨操作语义；不把显式合成 Cloud/Provider 结果当作外部验收。
describe("G2 五个补齐 operation 的真实 HTTP 行为边界", { timeout: 30_000 }, () => {
  let instance;
  before(async () => {
    instance = await startFakeApiServer();
  });
  after(async () => {
    await terminateServer(instance?.child);
  });

  const http = async (method, pathname, { body, headers = {}, authenticated = true } = {}) => {
    const response = await timedFetch(`${instance.baseUrl}${pathname}`, {
      method,
      headers: {
        ...(authenticated ? AUTH_HEADER : {}),
        ...headers,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  const success = (operation, result) => {
    assert.equal(result.status, 200, operation);
    assert.deepEqual(contractDeviationsForResult({ operation, ...result }), [], operation);
    return result.body;
  };
  const create = async () =>
    success(
      "POST /api/sessions",
      await http("POST", "/api/sessions", { body: { mode: "free_talk" } }),
    );
  const call = (session, action, body, headers = {}) =>
    http("POST", `/api/sessions/${session.id}/call/${action}`, { body, headers });
  const cloud = () => ({
    "x-e2e-call-lease-mode": "synthetic",
    "x-e2e-call-fixture": randomUUID(),
  });
  const settingsFixture = () => ({ "x-e2e-settings-fixture": randomUUID() });
  const getSettings = async (headers) =>
    success("GET /api/user/settings", await http("GET", "/api/user/settings", { headers }));
  const missingId = "00000000-0000-4000-8000-000000000099";

  it("五个新增写接口即使带合成模式也拒绝缺失/错误认证", async () => {
    for (const pathname of [
      "/api/conversation/chat",
      "/api/user/settings",
      ...["claim", "heartbeat", "release"].map(
        (action) => `/api/sessions/${missingId}/call/${action}`,
      ),
    ]) {
      for (const headers of [{}, { Authorization: "Bearer wrong-token" }]) {
        const result = await http(pathname === "/api/user/settings" ? "PUT" : "POST", pathname, {
          body: {},
          authenticated: false,
          headers: { ...cloud(), ...headers },
        });
        assert.equal(result.status, 401, pathname);
        assert.deepEqual(result.body, { detail: "Authentication required." });
      }
    }
  });

  it("聊天使用活动会话、成对持久转录可由详情读取，返回绑定真实响应模型", async () => {
    const session = await create();
    const replies = [];
    for (const message of ["Synthetic first turn", "Synthetic second turn"]) {
      replies.push(
        success(
          "POST /api/conversation/chat",
          await http("POST", "/api/conversation/chat", {
            body: { session_id: session.id, message },
          }),
        ),
      );
    }
    const detail = success(
      "GET /api/sessions/{session_id}",
      await http("GET", `/api/sessions/${session.id}`),
    );
    assert.equal(detail.transcripts.length, 4);
    assert.deepEqual(
      detail.transcripts.map(({ role }) => role),
      ["user", "assistant", "user", "assistant"],
    );
    assert.deepEqual(
      detail.transcripts.filter(({ role }) => role === "user").map(({ content }) => content),
      ["Synthetic first turn", "Synthetic second turn"],
    );
    assert.deepEqual(
      detail.transcripts.filter(({ role }) => role === "assistant").map(({ id }) => id),
      replies.map(({ transcript_id }) => transcript_id),
    );
    assert.ok(detail.transcripts.every(({ session_id }) => session_id === session.id));
    assert.ok(replies.every(({ audio_base64 }) => audio_base64 === null));
    assert.equal(new Set(detail.transcripts.map(({ id }) => id)).size, 4);
  });

  it("聊天拒绝不存在/已结束/坏输入，不增加转录且失败后服务可继续响应", async () => {
    const session = await create();
    for (const body of [
      { session_id: "bad-id", message: "x" },
      { session_id: session.id, message: 42 },
      [],
      null,
    ]) {
      assert.equal((await http("POST", "/api/conversation/chat", { body })).status, 422);
    }
    assert.equal(
      (
        await http("POST", "/api/conversation/chat", {
          body: { session_id: missingId, message: "x" },
        })
      ).status,
      404,
    );
    success(
      "POST /api/sessions/{session_id}/end",
      await http("POST", `/api/sessions/${session.id}/end`, { body: {} }),
    );
    assert.equal(
      (
        await http("POST", "/api/conversation/chat", {
          body: { session_id: session.id, message: "x" },
        })
      ).status,
      400,
    );
    assert.deepEqual(
      success("GET /api/sessions/{session_id}", await http("GET", `/api/sessions/${session.id}`))
        .transcripts,
      [],
    );
  });

  it("租约默认disabled三个端点503，模式拼错也不能静默启用", async () => {
    const session = await create();
    const device_id = randomUUID();
    assert.equal(
      success("GET /api/call-capabilities", await http("GET", "/api/call-capabilities"))
        .call_lease_mode,
      "disabled",
    );
    for (const action of ["claim", "heartbeat", "release"]) {
      for (const headers of [{}, { "x-e2e-call-lease-mode": "livekit_cloud" }]) {
        const result = await call(session, action, { device_id, generation: 1 }, headers);
        assert.equal(result.status, 503);
        assert.equal(result.body.detail.code, "call_leases_disabled");
      }
    }
  });

  it("租约模型先校验UUID/正整数和takeover类型，坏请求不会变成成功", async () => {
    const session = await create();
    const device_id = randomUUID();
    assert.equal((await call(session, "claim", { device_id: "bad-id" })).status, 422);
    assert.equal(
      (await call(session, "claim", { device_id, takeover: "true" }, cloud())).status,
      422,
    );
    assert.equal(
      (await call(session, "claim", { device_id, takeover: null }, cloud())).status,
      422,
    );
    for (const generation of [0, -1, 1.5, null]) {
      for (const action of ["heartbeat", "release"])
        assert.equal((await call(session, action, { device_id, generation }, cloud())).status, 422);
    }
    assert.equal((await call({ id: "invalid" }, "claim", { device_id }, cloud())).status, 422);
  });

  it("显式合成claim幂等、heartbeat续期、冲突需takeover且旧代际不可操作", async () => {
    const headers = cloud();
    assert.equal(
      success(
        "GET /api/call-capabilities",
        await http("GET", "/api/call-capabilities", { headers }),
      ).call_lease_mode,
      "livekit_cloud",
    );
    const first = await create();
    const second = await create();
    const device_id = randomUUID();
    const otherDevice = randomUUID();
    const claim = success(
      "POST /api/sessions/{session_id}/call/claim",
      await call(first, "claim", { device_id }, headers),
    );
    const again = success(
      "POST /api/sessions/{session_id}/call/claim",
      await call(first, "claim", { device_id }, headers),
    );
    assert.equal(again.generation, claim.generation);
    assert.equal(claim.state, "held");
    assert.equal(claim.session_id, first.id);
    assert.equal(claim.device_id, device_id);
    const heartbeat = success(
      "POST /api/sessions/{session_id}/call/heartbeat",
      await call(first, "heartbeat", { device_id, generation: claim.generation }, headers),
    );
    assert.ok(Date.parse(heartbeat.expires_at) >= Date.parse(claim.expires_at));
    const conflict = await call(second, "claim", { device_id: otherDevice }, headers);
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.detail.code, "call_in_use");
    assert.equal(conflict.body.detail.conflict_session_id, first.id);
    const takeover = success(
      "POST /api/sessions/{session_id}/call/claim",
      await call(second, "claim", { device_id: otherDevice, takeover: true }, headers),
    );
    assert.equal(takeover.generation, claim.generation + 1);
    for (const action of ["heartbeat", "release"]) {
      const stale = await call(first, action, { device_id, generation: claim.generation }, headers);
      assert.equal(stale.status, 409);
      assert.equal(stale.body.detail.code, "call_lease_lost");
    }
  });

  it("合成释放允许已结束会话、完整tuple幂等，重获递增代际并拒绝旧owner", async () => {
    const session = await create();
    const headers = cloud();
    const device_id = randomUUID();
    assert.equal(
      (await call(session, "release", { device_id, generation: 1 }, headers)).status,
      409,
    );
    const lease = success(
      "POST /api/sessions/{session_id}/call/claim",
      await call(session, "claim", { device_id }, headers),
    );
    success(
      "POST /api/sessions/{session_id}/end",
      await http("POST", `/api/sessions/${session.id}/end`, { body: {} }),
    );
    for (const action of ["claim", "heartbeat"])
      assert.equal(
        (await call(session, action, { device_id, generation: lease.generation }, headers)).status,
        400,
      );
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.deepEqual(
        success(
          "POST /api/sessions/{session_id}/call/release",
          await call(session, "release", { device_id, generation: lease.generation }, headers),
        ),
        { released: true, generation: lease.generation },
      );
    }
    assert.equal(
      (
        await call(
          session,
          "release",
          { device_id: randomUUID(), generation: lease.generation },
          headers,
        )
      ).status,
      409,
    );
    const next = await create();
    const reacquired = success(
      "POST /api/sessions/{session_id}/call/claim",
      await call(next, "claim", { device_id }, headers),
    );
    assert.equal(reacquired.generation, lease.generation + 1);
    assert.equal(
      (await call(session, "release", { device_id, generation: lease.generation }, headers)).status,
      409,
    );
    for (const action of ["claim", "heartbeat", "release"])
      assert.equal(
        (
          await call(
            { id: missingId },
            action,
            { device_id, generation: lease.generation },
            headers,
          )
        ).status,
        404,
      );
  });

  it("合成撤销失败返回502并保留旧租约，不能伪装Cloud成功或释放新owner", async () => {
    const headers = cloud();
    const session = await create();
    const device_id = randomUUID();
    const lease = success(
      "POST /api/sessions/{session_id}/call/claim",
      await call(session, "claim", { device_id }, headers),
    );
    const blocked = { ...headers, "x-e2e-call-revoke": "unavailable" };
    for (const [action, body] of [
      ["claim", { device_id: randomUUID(), takeover: true }],
      ["release", { device_id, generation: lease.generation }],
    ]) {
      const result = await call(session, action, body, blocked);
      assert.equal(result.status, 502);
      assert.equal(result.body.detail.code, "call_provider_unavailable");
      assert.equal(
        success(
          "POST /api/sessions/{session_id}/call/heartbeat",
          await call(session, "heartbeat", { device_id, generation: lease.generation }, headers),
        ).generation,
        lease.generation,
      );
    }
  });

  it("显式租约fixture之间不共享owner或代际", async () => {
    const session = await create();
    for (const headers of [cloud(), cloud()]) {
      const lease = success(
        "POST /api/sessions/{session_id}/call/claim",
        await call(session, "claim", { device_id: randomUUID() }, headers),
      );
      assert.equal(lease.generation, 1);
    }
  });

  it("设置部分更新后GET一致，合成Provider验证显式选择且响应不回显任何Key", async () => {
    const headers = settingsFixture();
    const before = await getSettings(headers);
    const values = {
      theme: "dark",
      is_custom_mode: true,
      voice_preset: "custom",
      voice_revision: 0,
      stt_provider: "deepgram",
      llm_provider: "openrouter",
      llm_model: "  synthetic-model  ",
      tts_provider: "cartesia",
      stt_key: "synthetic-stt-key-canary",
      llm_key: "synthetic-llm-key-canary",
      tts_key: "synthetic-tts-key-canary",
    };
    const rejected = await http("PUT", "/api/user/settings", { headers, body: values });
    assert.equal(rejected.status, 422);
    assert.equal(rejected.body.detail.code, "provider_key_validation_failed");
    assert.deepEqual(await getSettings(headers), before);
    const updated = success(
      "PUT /api/user/settings",
      await http("PUT", "/api/user/settings", {
        headers: { ...headers, "x-e2e-provider-validation": "verified" },
        body: values,
      }),
    );
    assert.equal(updated.theme, "dark");
    assert.equal(updated.llm_model, "synthetic-model");
    assert.equal(updated.llm_provider, "openrouter");
    assert.equal(updated.voice_revision, 1);
    assert.equal(updated.is_custom_mode, true);
    assert.equal(updated.is_custom_verified, true);
    for (const role of ["stt", "llm", "tts"]) {
      assert.equal(updated[`has_${role}_key`], true);
      assert.equal(updated[`${role}_status`], "verified");
    }
    assert.deepEqual(await getSettings(headers), updated);
    const partial = success(
      "PUT /api/user/settings",
      await http("PUT", "/api/user/settings", { headers, body: { theme: "cool", llm_key: null } }),
    );
    assert.deepEqual(partial, { ...updated, theme: "cool" });
    assert.deepEqual(await getSettings(headers), partial);
    for (const value of [updated, partial, rejected.body, await getSettings(headers)]) {
      assert.doesNotMatch(
        JSON.stringify(value),
        /synthetic-(?:stt|llm|tts)-key-canary|encrypted_|"(?:stt|llm|tts)_key"/,
      );
    }
  });

  it("设置空请求体及无效 JSON 返回脱敏的 422，空对象仍可保存", async () => {
    const headers = settingsFixture();
    const path = "/api/user/settings";
    const before = await getSettings(headers);
    const responses = openApi.paths[path].put.responses;
    const invalid = responses["422"].content["application/json"].schema;
    for (const body of [
      "",
      '{"platform_key":"broken-canary"',
      "null",
      "[]",
      '{"illegal":true}',
      '{"voice_revision":-1}',
      ...["\0", "\r", "\n"].map((char) =>
        JSON.stringify({ platform_key: "a" + char + "b", voice_revision: 2 }),
      ),
    ]) {
      const response = await timedFetch(`${instance.baseUrl}${path}`, {
        method: "PUT",
        headers: { ...AUTH_HEADER, ...headers, "Content-Type": "application/json" },
        body,
      });
      assert.equal(response.status, 422);
      const json = await response.json();
      assert.deepEqual(validateJsonSchema(json, invalid, openApi), []);
      assert.deepEqual(json, { detail: "Invalid settings." });
      assert.deepEqual(await getSettings(headers), before);
    }
    for (const [body, status] of [
      [{ voice_revision: 2, is_custom_mode: true }, 409],
      [{ llm_key: "legacy-canary" }, 422],
      [{ is_custom_mode: true, voice_preset: "openrouter" }, 422],
    ]) {
      const invalidWrite = await http("PUT", path, { headers, body });
      assert.equal(invalidWrite.status, status);
      const schema = responses[String(status)].content["application/json"].schema;
      assert.deepEqual(validateJsonSchema(invalidWrite.body, schema, openApi), []);
      assert.doesNotMatch(JSON.stringify(invalidWrite.body), /canary/);
      assert.deepEqual(await getSettings(headers), before);
    }
    assert.deepEqual(
      success("PUT /api/user/settings", await http("PUT", path, { headers, body: {} })),
      before,
    );
  });

  it("设置无效值/验证失败/免费禁用拒绝且更新原子，不泄露输入", async () => {
    const headers = settingsFixture();
    const before = await getSettings(headers);
    for (const body of [
      { theme: "unknown" },
      { stt_provider: "unknown" },
      { voice_revision: -1 },
      { voice_revision: null },
      { voice_revision: "0" },
      { voice_revision: 0.5 },
      { voice_revision: true },
      { llm_model: " " },
      { llm_key: " " },
      { tts_key: 123 },
      [],
    ]) {
      assert.equal((await http("PUT", "/api/user/settings", { headers, body })).status, 422);
      assert.deepEqual(await getSettings(headers), before);
    }
    assert.equal(
      (await http("PUT", "/api/user/settings", { headers, body: { is_custom_mode: false } }))
        .status,
      403,
    );
    assert.deepEqual(await getSettings(headers), before);
  });

  it("新账号和既有托管账号的版本与模式互相隔离", async () => {
    for (const tier of ["free", "pro"]) {
      const fresh = await getSettings({ ...settingsFixture(), "x-e2e-settings-tier": tier });
      assert.equal(fresh.is_custom_mode, true);
      assert.equal(fresh.subscription_tier, tier);
      assert.equal(fresh.voice_revision, 0);
      assert.equal(fresh.has_platform_key, false);
    }
    const managed = await getSettings({
      ...settingsFixture(),
      "x-e2e-settings-tier": "pro",
      "x-e2e-settings-initial": "managed",
    });
    assert.equal(managed.is_custom_mode, false);
    assert.equal(managed.voice_revision, 1);
  });

  it("旧版 LLM 密钥缺少任一绑定字段时整批拒绝，历史同版留空允许保存", async () => {
    const headers = { ...settingsFixture(), "x-e2e-provider-validation": "verified" };
    const put = (body) => http("PUT", "/api/user/settings", { headers, body });
    const initial = await getSettings(headers);
    const valid = {
      is_custom_mode: true,
      voice_preset: "custom",
      llm_provider: "siliconflow",
      llm_key: "llm-canary",
      stt_provider: "deepgram",
      stt_key: "stt-canary",
    };
    for (const field of ["is_custom_mode", "voice_preset", "llm_provider"]) {
      const old = { ...valid };
      delete old[field];
      const rejected = await put(old);
      assert.equal(rejected.status, 422);
      assert.equal(rejected.body.detail.code, "voice_client_update_required");
      assert.doesNotMatch(JSON.stringify(rejected.body), /canary/);
      assert.deepEqual(await getSettings(headers), initial);
    }
    const created = success("PUT /api/user/settings", await put(valid));
    assert.equal(created.voice_revision, 1);
    for (const body of [
      { llm_key: "legacy-canary", llm_provider: "siliconflow" },
      { llm_model: "only-model" },
      { is_custom_mode: false },
      { voice_revision: 0, theme: "cool" },
    ]) {
      assert.deepEqual(await put(body), {
        status: 409,
        body: { detail: { code: "voice_settings_conflict" } },
      });
      assert.deepEqual(await getSettings(headers), created);
    }
    const model = success(
      "PUT /api/user/settings",
      await put({ voice_revision: 1, llm_model: "only-model" }),
    );
    assert.deepEqual(model, { ...created, voice_revision: 2, llm_model: "only-model" });
    const kept = success(
      "PUT /api/user/settings",
      await put({ voice_revision: 2, llm_provider: "siliconflow" }),
    );
    assert.deepEqual(kept, { ...model, voice_revision: 3 });
    assert.deepEqual(success("PUT /api/user/settings", await put({})), kept);
    assert.deepEqual(success("PUT /api/user/settings", await put({ theme: "cool" })), {
      ...kept,
      theme: "cool",
    });
  });

  it("单平台密钥绑定、失败回滚、托管保留与高级组合恢复", async () => {
    const headers = {
      ...settingsFixture(),
      "x-e2e-settings-tier": "pro",
      "x-e2e-provider-validation": "verified",
    };
    let revision = 0;
    const put = async (body, fixture = headers) => {
      const result = await http("PUT", "/api/user/settings", {
        headers: fixture,
        body: { voice_revision: revision, ...body },
      });
      if (result.status === 200) {
        revision += 1;
        assert.equal(result.body.voice_revision, revision);
      }
      assert.doesNotMatch(
        JSON.stringify(result.body),
        /fixture-secret|"(?:platform|stt|llm|tts)_key"/,
      );
      return result;
    };
    const save = async (body) => success("PUT /api/user/settings", await put(body));
    const roles = {
      is_custom_mode: true,
      voice_preset: "custom",
      stt_provider: "deepgram",
      llm_provider: "siliconflow",
      tts_provider: "cartesia",
    };
    const saved = await save({
      ...roles,
      llm_model: "old-model",
      stt_key: "fixture-secret-stt",
      llm_key: "fixture-secret-llm",
      tts_key: "fixture-secret-tts",
    });
    const single = { is_custom_mode: true, voice_preset: "openrouter" };
    for (const body of [
      single,
      { llm_provider: "openrouter" },
      { llm_key: "fixture-secret-llm" },
      { ...single, platform_key: "fixture-secret-platform", llm_key: null },
      { ...single, platform_key: "  " },
      { ...single, platform_key: "two parts" },
      { ...single, platform_key: "非英文" },
    ]) {
      assert.equal((await put(body)).status, 422);
      assert.deepEqual(await getSettings(headers), saved);
    }
    const bound = await save({ ...single, platform_key: "fixture-secret-platform" });
    assert.deepEqual(bound, {
      ...saved,
      voice_revision: 2,
      voice_preset: "openrouter",
      has_platform_key: true,
      platform_status: "verified",
    });
    const stale = await put({ ...roles, voice_revision: 1 });
    assert.deepEqual(stale, { status: 409, body: { detail: { code: "voice_settings_conflict" } } });
    assert.deepEqual(await getSettings(headers), bound);
    assert.deepEqual(await save({ is_custom_mode: false }), {
      ...bound,
      is_custom_mode: false,
      voice_revision: 3,
    });
    const resumed = { ...bound, voice_revision: 4 };
    assert.deepEqual(await save(single), resumed);
    const other = { ...single, voice_preset: "siliconflow" };
    assert.equal((await put(other)).status, 422);
    assert.equal(
      (
        await put(
          { ...other, platform_key: "fixture-secret-invalid" },
          { ...headers, "x-e2e-provider-validation": "failed" },
        )
      ).status,
      422,
    );
    assert.deepEqual(await getSettings(headers), resumed);
    assert.deepEqual(await save({ ...other, platform_key: "fixture-secret-other" }), {
      ...bound,
      voice_revision: 5,
      voice_preset: "siliconflow",
    });
    assert.deepEqual(await save(roles), { ...saved, voice_revision: 6 });
    const changed = await save({
      ...roles,
      llm_provider: "openrouter",
      llm_key: "fixture-secret-fresh",
    });
    assert.equal(changed.llm_model, null);
    assert.equal((await put({ llm_provider: "siliconflow" })).status, 422);
    assert.deepEqual(await getSettings(headers), changed);
  });

  it("设置fixture隔离，拒绝未知字段，空更新不改既有值", async () => {
    const first = settingsFixture();
    const second = settingsFixture();
    const changed = success(
      "PUT /api/user/settings",
      await http("PUT", "/api/user/settings", { headers: first, body: { theme: "dark" } }),
    );
    assert.equal(changed.theme, "dark");
    assert.equal((await getSettings(second)).theme, "warm");
    assert.equal(
      (
        await http("PUT", "/api/user/settings", {
          headers: first,
          body: { future_field: "ignored" },
        })
      ).status,
      422,
    );
    assert.deepEqual(await getSettings(first), changed);
    assert.deepEqual(
      success(
        "PUT /api/user/settings",
        await http("PUT", "/api/user/settings", { headers: first, body: {} }),
      ),
      changed,
    );
  });
});
