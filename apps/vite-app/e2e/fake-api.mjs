// Node ESM globals used by this standalone test server.
/* global Buffer, URL, console, process */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";

const host = "127.0.0.1";
const port = Number(process.env.E2E_API_PORT ?? 18181);
const sessions = new Map();
const analysisJobs = new Map();
const sessionIdempotency = new Map();
const pendingStarts = new Set();
const sessionGoalBindings = new Map();
let accountDeleted = false;
const settingsFixtures = new Map();
const callLeaseFixtures = new Map();
let transcriptId = 0;

const isUuid = (value) =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

function readIdempotencyKey(request) {
  const key = request.headers["idempotency-key"]?.trim().toLowerCase();
  if (key === undefined) return undefined;
  if (isUuid(key)) return key.replaceAll("-", "");
  return /^[0-9a-f]{32}$/.test(key) ? key : null;
}

const INVALID_SETTINGS = "Invalid settings.";

async function readObject(request, response, { settings = false } = {}) {
  try {
    const body = await readJson(request, { allowEmpty: !settings });
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch {
    // 与新接口的模型校验一致：错误正文不能带入请求内容或密钥。
  }
  sendJson(response, 422, { detail: settings ? INVALID_SETTINGS : "Invalid request body" });
  return null;
}

function defaultSettings(headers) {
  const tier = headers["x-e2e-settings-tier"];
  const managed = tier === "pro" && headers["x-e2e-settings-initial"] === "managed";
  return {
    is_custom_mode: !managed,
    voice_revision: managed ? 1 : 0,
    is_custom_verified: false,
    subscription_tier: tier === "pro" ? "pro" : "free",
    voice_preset: "custom",
    has_platform_key: false,
    platform_status: "unconfigured",
    theme: "warm",
    stt_provider: null,
    llm_provider: null,
    llm_model: null,
    tts_provider: null,
    has_stt_key: false,
    has_llm_key: false,
    has_tts_key: false,
    stt_status: "unconfigured",
    llm_status: "unconfigured",
    tts_status: "unconfigured",
  };
}

function updateSettings(current, body, validationFixture) {
  const invalid = { status: 422, detail: INVALID_SETTINGS };
  const reject = (role, code) => ({
    status: 422,
    detail: { code: "provider_key_validation_failed", providers: { [role]: code } },
  });
  const choices = {
    theme: ["warm", "cool", "dark"],
    voice_preset: ["custom", "siliconflow", "openrouter"],
    stt_provider: ["deepgram"],
    llm_provider: ["siliconflow", "openrouter"],
    tts_provider: ["cartesia"],
  };
  const roles = ["stt", "llm", "tts"];
  const roleFields = ["llm_model", ...roles.flatMap((role) => [role + "_provider", role + "_key"])];
  const allowed = new Set([
    "theme",
    "voice_preset",
    "voice_revision",
    "platform_key",
    "is_custom_mode",
    ...roleFields,
  ]);
  if (Object.keys(body).some((name) => !allowed.has(name))) return invalid;
  for (const [name, values] of Object.entries(choices)) {
    if (body[name] != null && !values.includes(body[name])) return invalid;
  }
  if (body.is_custom_mode != null && typeof body.is_custom_mode !== "boolean") return invalid;
  for (const name of ["llm_model", "stt_key", "llm_key", "tts_key", "platform_key"]) {
    const value = body[name];
    if (value == null) continue;
    if (typeof value !== "string" || !value.trim()) return invalid;
    if (
      name === "llm_model" ? [...value].length > 100 : value.includes("\0") || /[\r\n]/.test(value)
    )
      return invalid;
  }
  const revisionProvided = Object.hasOwn(body, "voice_revision");
  if (revisionProvided && (!Number.isSafeInteger(body.voice_revision) || body.voice_revision < 0))
    return invalid;
  const writesVoice = Object.keys(body).some(
    (field) => field !== "theme" && field !== "voice_revision" && body[field] != null,
  );
  if ((writesVoice || revisionProvided) && (body.voice_revision ?? 0) !== current.voice_revision)
    return { status: 409, detail: { code: "voice_settings_conflict" } };
  if (body.is_custom_mode === false && current.subscription_tier === "free") {
    return { status: 403, detail: "Free tier users cannot disable custom mode." };
  }
  if (
    body.llm_key != null &&
    (body.is_custom_mode !== true || body.voice_preset !== "custom" || !body.llm_provider)
  ) {
    return {
      status: 422,
      detail: {
        code: "voice_client_update_required",
        message: "请更新客户端后重新选择供应商并输入密钥。",
      },
    };
  }
  const hasRoles = roleFields.some((name) => Object.hasOwn(body, name));
  const target = body.voice_preset ?? current.voice_preset;
  if (
    (body.is_custom_mode === false && hasRoles) ||
    (body.voice_preset != null && body.is_custom_mode !== true) ||
    (target !== "custom" && hasRoles)
  )
    return reject("platform", "conflicting_settings");
  if (body.platform_key != null && (!body.voice_preset || target === "custom"))
    return reject("platform", "missing_provider");
  if (current.voice_preset !== "custom" && !body.voice_preset && body.is_custom_mode === true)
    return reject("platform", "preset_required");

  // 只提交整份校验成功的状态快照，绝不缓存请求或明文。
  const next = {
    ...current,
    voice_preset: target,
    voice_revision: current.voice_revision + (writesVoice ? 1 : 0),
    theme: body.theme ?? current.theme,
    is_custom_mode: body.is_custom_mode ?? current.is_custom_mode,
  };
  if (target !== "custom") {
    if (body.platform_key != null) {
      if (!/^[!-~]+$/.test(body.platform_key.trim())) return reject("platform", "invalid_key");
      if (validationFixture !== "verified") return reject("platform", "provider_error");
      next.has_platform_key = true;
      next.platform_status = "verified";
    } else if (
      body.voice_preset &&
      (target !== current.voice_preset ||
        !current.has_platform_key ||
        current.platform_status !== "verified")
    ) {
      return reject("platform", "missing_key");
    }
    next.is_custom_verified = next.platform_status === "verified" && next.has_platform_key;
    return { settings: next };
  }
  next.has_platform_key = false;
  next.platform_status = "unconfigured";
  const returning = current.voice_preset !== "custom";
  if (returning && roles.some((role) => !body[role + "_provider"]))
    return reject("platform", "custom_settings_required");
  const providers = {};
  for (const role of roles) {
    const provider = role + "_provider";
    const key = role + "_key";
    const hasKey = "has_" + key;
    const status = role + "_status";
    next[provider] = body[provider] ?? current[provider];
    if (body[key] == null) {
      if (
        (next[provider] !== current[provider] && current[hasKey]) ||
        (returning && (!current[hasKey] || current[status] !== "verified"))
      )
        return reject(role, "missing_key");
      continue;
    }
    if (!next[provider]) return reject(role, "missing_provider");
    if (validationFixture !== "verified") providers[role] = "provider_error";
    next[hasKey] = true;
    next[status] = "verified";
  }
  if (Object.keys(providers).length) {
    return { status: 422, detail: { code: "provider_key_validation_failed", providers } };
  }
  const model = body.llm_model?.trim();
  next.llm_model =
    next.llm_provider === current.llm_provider
      ? (model ?? current.llm_model)
      : model && model !== current.llm_model
        ? model
        : null;
  next.is_custom_verified = roles.every((role) => next[role + "_status"] === "verified");
  return { settings: next };
}

function sendJson(response, status, body, extraHeaders = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  response.end(JSON.stringify(body));
}

function userDataExportFixture() {
  const exportedAt = new Date().toISOString();
  if (accountDeleted) {
    return {
      schema_version: 1,
      exported_at: exportedAt,
      sessions: [],
      transcripts: [],
      pronunciation_assessments: [],
      grammar_assessments: [],
      learning_events: [],
      knowledge_states: [],
    };
  }
  const sessionId = "78100000-0000-4000-8000-000000000001";
  const jobId = "78100000-0000-4000-8000-000000000002";
  const pronunciationId = "78100000-0000-4000-8000-000000000003";
  const grammarId = "78100000-0000-4000-8000-000000000004";
  return {
    schema_version: 1,
    exported_at: exportedAt,
    sessions: [
      {
        id: sessionId,
        mode: "pronunciation",
        status: "completed",
        started_at: "2026-11-13T04:00:00Z",
        ended_at: "2026-11-13T04:10:00Z",
      },
    ],
    transcripts: [
      {
        id: 1,
        session_id: sessionId,
        event_id: "78100000-0000-4000-8000-000000000005",
        role: "user",
        content: "I go yesterday, but I said the word three.",
        timestamp_ms: 1,
      },
      {
        id: 2,
        session_id: sessionId,
        event_id: "78100000-0000-4000-8000-000000000006",
        role: "assistant",
        content: "Try the past tense and the TH sound again.",
        timestamp_ms: 2,
      },
    ],
    pronunciation_assessments: [
      {
        id: pronunciationId,
        session_id: sessionId,
        overall_score: 82.5,
        phoneme_alignment: [
          {
            position: 0,
            phoneme: "TH",
            expected: "TH",
            actual: "S",
            type: "substitution",
          },
        ],
        source: "acme_pronunciation",
        provider: "acme",
        model_version: "acme-phoneme-v1",
        is_synthetic: false,
        confidence: 0.91,
        created_at: "2026-11-13T04:10:01Z",
      },
    ],
    grammar_assessments: [
      {
        id: grammarId,
        session_id: sessionId,
        skill_tag: "verb_tense_past",
        original: "I go yesterday.",
        corrected: "I went yesterday.",
        error_type: "tense",
        source: "acme_grammar",
        provider: null,
        model_version: null,
        is_synthetic: true,
        confidence: 0.63,
        created_at: "2026-11-13T04:10:02Z",
      },
    ],
    learning_events: [
      {
        apply_seq: 9001,
        event_type: "analysis_completed",
        session_id: sessionId,
        analysis_job_id: jobId,
        pronunciation_assessment_id: null,
        grammar_error_id: null,
        skill_id: null,
        source_ordinal: null,
        observation_correct: null,
        observation_code: null,
        source: "analysis",
        provider: null,
        model_version: null,
        confidence: null,
        is_synthetic: null,
        algorithm_version: "bkt-v1",
        algorithm_params: {
          p_init: 0.1,
          p_transit: 0.2,
          p_slip: 0.1,
          p_guess: 0.2,
        },
        p_mastery_snapshot: null,
        cutover_revision: null,
        occurred_at: "2026-11-13T04:10:00Z",
        recorded_at: "2026-11-13T04:10:03Z",
        details: {
          schema_version: 1,
          coverage: {
            pronunciation: {
              status: "evaluated",
              source: "acme_pronunciation",
              provider: "acme",
              model_version: "acme-phoneme-v1",
              is_synthetic: false,
            },
            grammar: {
              status: "evaluated",
              source: "acme_grammar",
              provider: null,
              model_version: null,
              is_synthetic: true,
            },
          },
          unmapped: {
            pronunciation: 1,
            grammar: 0,
          },
          legacy_synthetic_impact: null,
        },
      },
      {
        apply_seq: 9002,
        event_type: "pronunciation_observation",
        session_id: sessionId,
        analysis_job_id: jobId,
        pronunciation_assessment_id: pronunciationId,
        grammar_error_id: null,
        skill_id: "th_sounds",
        source_ordinal: 0,
        observation_correct: false,
        observation_code: "th_substitution",
        source: "acme_pronunciation",
        provider: "acme",
        model_version: "acme-phoneme-v1",
        confidence: 0.91,
        is_synthetic: false,
        algorithm_version: null,
        algorithm_params: null,
        p_mastery_snapshot: null,
        cutover_revision: null,
        occurred_at: "2026-11-13T04:10:00Z",
        recorded_at: "2026-11-13T04:10:04Z",
        details: {
          schema_version: 1,
          coverage: null,
          unmapped: null,
          legacy_synthetic_impact: null,
        },
      },
      {
        apply_seq: 9003,
        event_type: "grammar_observation",
        session_id: sessionId,
        analysis_job_id: jobId,
        pronunciation_assessment_id: null,
        grammar_error_id: grammarId,
        skill_id: "verb_tense_past",
        source_ordinal: 0,
        observation_correct: false,
        observation_code: "verb_tense_past",
        source: "acme_grammar",
        provider: null,
        model_version: null,
        confidence: 0.63,
        is_synthetic: true,
        algorithm_version: null,
        algorithm_params: null,
        p_mastery_snapshot: null,
        cutover_revision: null,
        occurred_at: "2026-11-13T04:10:00Z",
        recorded_at: "2026-11-13T04:10:05Z",
        details: {
          schema_version: 1,
          coverage: null,
          unmapped: null,
          legacy_synthetic_impact: null,
        },
      },
      {
        apply_seq: 9004,
        event_type: "baseline_snapshot",
        session_id: null,
        analysis_job_id: null,
        pronunciation_assessment_id: null,
        grammar_error_id: null,
        skill_id: "article_usage",
        source_ordinal: null,
        observation_correct: null,
        observation_code: null,
        source: "legacy_unknown",
        provider: null,
        model_version: null,
        confidence: null,
        is_synthetic: null,
        algorithm_version: null,
        algorithm_params: null,
        p_mastery_snapshot: 0.42,
        cutover_revision: "b1-4-fake-export-v1",
        occurred_at: "2026-11-12T23:59:00Z",
        recorded_at: "2026-11-13T04:10:06Z",
        details: {
          schema_version: 1,
          coverage: null,
          unmapped: null,
          legacy_synthetic_impact: "unknown",
        },
      },
    ],
    knowledge_states: [
      {
        skill_id: "article_usage",
        p_mastery: 0.42,
        updated_at: "2026-11-13T04:10:06Z",
      },
    ],
  };
}

async function readJson(request, { allowEmpty = true } = {}) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  if (chunks.length === 0) return allowEmpty ? {} : null;
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function analysisFixture(id) {
  if (id.startsWith("analysis-success") || id.startsWith("grammar-only"))
    return { status: "succeeded", attempt_count: 1 };
  if (id.startsWith("analysis-failure") || id.startsWith("analysis-unsupported"))
    return { status: "failed", attempt_count: 3 };
  if (id.startsWith("analysis-pending")) return { status: "pending", attempt_count: 0 };
  if (id.startsWith("analysis-running")) return { status: "running", attempt_count: 1 };
}

function createSession(mode) {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    user_id: "00000000-0000-0000-0000-000000000001",
    mode,
    status: "active",
    started_at: now,
    ended_at: null,
    transcripts: [],
  };
}

// Versioned, public teaching fixtures come from the same checked-in catalog as the API.
const catalog = JSON.parse(
  readFileSync(new URL("../../../backend/data/teaching_materials.json", import.meta.url), "utf8"),
).sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
const boundMaterials = new Map(
  catalog
    .filter((item) => item.goals?.length && item.material_version)
    .map((item) => [item.id, item]),
);
const scenarios = new Map(catalog.map((item) => [item.scenario_name, item.id]));

function curriculumGoalBinding(id) {
  const item = boundMaterials.get(id);
  return { material_id: id, material_version: item.material_version, goals: item.goals };
}

function practiceRecommendations() {
  return [...boundMaterials.values()]
    .filter((item) => item.id.startsWith("mat_practice_"))
    .map((item) => ({
      scenario_name: item.scenario_name,
      difficulty_cefr: item.difficulty_cefr,
      category: item.category,
      focus_skills: item.skill_tags,
      system_prompt_template: item.document,
      goal_binding: curriculumGoalBinding(item.id),
    }));
}

function curriculumRecommendations(includeGoals) {
  if (!includeGoals) {
    return [
      {
        scenario_name: "travel_planning",
        difficulty_cefr: "B1",
        category: "conversation",
        focus_skills: ["grammar_past_tense"],
        system_prompt_template: "Practice planning a trip.",
      },
    ];
  }
  const recommendations = [
    {
      scenario_name: "business_meeting_greetings",
      difficulty_cefr: "B1",
      category: "conversation",
      focus_skills: ["word_stress", "linking_sounds"],
      system_prompt_template: "Practice introducing yourself and making professional small talk.",
      material_id: "mat_biz_greet_b1",
    },
    {
      scenario_name: "th_minimal_pairs",
      difficulty_cefr: "A2",
      category: "pronunciation",
      focus_skills: ["th_sounds", "consonant_clusters"],
      system_prompt_template: "Practice distinguishing TH minimal pairs.",
      material_id: "mat_th_minimal_a2",
    },
    {
      scenario_name: "hotel_checkin_roleplay",
      difficulty_cefr: "B1",
      category: "conversation",
      focus_skills: ["preposition", "linking_sounds"],
      system_prompt_template: "Practice a polite hotel check-in conversation.",
      material_id: "mat_hotel_checkin_b1",
    },
  ];
  return recommendations.map(({ material_id, ...recommendation }) => ({
    ...recommendation,
    ...(includeGoals && boundMaterials.has(material_id)
      ? { goal_binding: curriculumGoalBinding(material_id) }
      : {}),
  }));
}

function validateSessionGoalBinding(body) {
  if (body.goal_binding === undefined || body.goal_binding === null) {
    return null;
  }
  const topLevelKeys = Object.keys(body);
  if (
    topLevelKeys.some(
      (key) =>
        !["mode", "doc_context", "goal_binding", "speaking_difficulty", "scenario_name"].includes(
          key,
        ),
    )
  ) {
    return { error: "goal_binding requests reject extra top-level fields" };
  }
  if (body.mode !== "scenario") {
    return { error: "goal_binding is only valid for mode=scenario" };
  }
  const binding = body.goal_binding;
  if (typeof binding !== "object" || binding === null || Array.isArray(binding)) {
    return { error: "goal_binding must be an object" };
  }
  if (
    Object.keys(binding).length !== 2 ||
    !Object.hasOwn(binding, "material_id") ||
    !Object.hasOwn(binding, "material_version")
  ) {
    return { error: "goal_binding accepts only material_id and material_version" };
  }
  if (
    typeof binding.material_id !== "string" ||
    !/^mat_[a-z0-9_-]+$/.test(binding.material_id) ||
    !Number.isInteger(binding.material_version) ||
    binding.material_version < 1
  ) {
    return { error: "Invalid goal_binding reference" };
  }
  return {
    material_id: binding.material_id,
    material_version: binding.material_version,
  };
}

function validateScenarioOptions(body) {
  const level = body.speaking_difficulty;
  const name = body.scenario_name;
  if (level == null && name == null) return null;
  if (body.mode !== "scenario") {
    return { error: "Scenario options require mode=scenario" };
  }
  if (level != null && !["basic", "intermediate", "advanced"].includes(level)) {
    return { error: "Invalid speaking_difficulty" };
  }
  if (name != null && typeof name !== "string") return { error: "Invalid scenario_name" };
  return {
    speaking_difficulty: level ?? "basic",
    ...(name != null ? { scenario_name: name } : {}),
  };
}

const VALID_STATUSES = new Set(["active", "completed", "cancelled"]);
const TRUE_QUERY_BOOLEANS = new Set(["1", "on", "t", "true", "y", "yes"]);
const FALSE_QUERY_BOOLEANS = new Set(["0", "off", "f", "false", "n", "no"]);
const FAKE_USER_ID = "00000000-0000-0000-0000-000000000001";
const REQUIRED_CURSOR_KEYS = ["v", "u", "ep", "st", "s", "e", "t", "id"];
const WEEKLY_GRAMMAR_TAGS = new Set([
  "article_usage",
  "verb_tense_past",
  "verb_tense_present",
  "subject_verb_agreement",
  "preposition",
  "other",
]);

// 请求局部合成记录；不会污染浏览器 worker 共享的 sessions，也不进入产品默认数据。
function weeklyFixtures(name) {
  const make = (index, started_at, status = "completed", user_id = FAKE_USER_ID) => ({
    id: `77300000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    user_id,
    mode: "free_talk",
    status,
    started_at,
    ended_at: status === "completed" ? started_at : null,
    transcripts: [],
  });
  if (name === "weekly") {
    return [
      ...Array.from({ length: 55 }, (_, i) =>
        make(i + 1, new Date(Date.parse("2026-11-02T16:00:00Z") + i * 60_000).toISOString()),
      ),
      make(56, "2026-11-01T16:00:00Z"),
      make(57, "2026-11-02T16:00:00Z", "active"),
      make(58, "2026-11-02T16:00:00Z", "completed", "00000000-0000-0000-0000-000000000002"),
    ];
  }
  if (name === "dst") {
    return [
      make(101, "2026-03-08T05:00:00Z"),
      make(102, "2026-03-09T04:00:00Z"),
      make(103, "2026-11-01T04:00:00Z"),
      make(104, "2026-11-02T05:00:00Z"),
      make(105, "2026-11-01T04:00:00Z", "active"),
      make(106, "2026-11-01T04:00:00Z", "completed", "00000000-0000-0000-0000-000000000002"),
    ];
  }
  if (name === "duration") {
    const withEnd = (
      index,
      started_at,
      ended_at,
      status = "completed",
      user_id = FAKE_USER_ID,
    ) => ({
      ...make(index, started_at, status, user_id),
      ended_at,
    });
    return [
      withEnd(201, "2026-10-28T01:00:00.000Z", "2026-10-29T11:59:11.992Z"),
      withEnd(202, "2026-10-29T01:00:00.000Z", "2026-10-29T01:00:00.004Z"),
      withEnd(203, "2026-10-29T02:00:00.000Z", null),
      withEnd(204, "2026-10-30T01:00:00.000Z", "2026-10-30T01:00:00.001Z"),
      withEnd(205, "2026-10-31T01:00:00.000Z", "2026-10-31T01:00:00.001Z"),
      withEnd(206, "2026-11-01T01:00:00.000Z", "2026-11-01T01:00:00.001Z"),
      withEnd(207, "2026-11-01T02:00:00.000Z", "2026-11-01T01:59:59.999Z"),
      withEnd(208, "2026-11-02T01:00:00.000Z", "2026-11-02T01:00:00.000Z"),
      withEnd(209, "2026-11-03T01:00:00.000Z", "2026-11-03T01:00:00.000Z"),
      ...Array.from({ length: 54 }, (_, index) =>
        withEnd(
          210 + index,
          new Date(Date.parse("2026-11-03T01:00:00.000Z") + (index + 1) * 60_000).toISOString(),
          new Date(Date.parse("2026-11-03T01:00:00.000Z") + (index + 1) * 60_000).toISOString(),
        ),
      ),
      withEnd(290, "2026-11-03T03:00:00.000Z", "2026-11-03T04:00:00.000Z", "active"),
      withEnd(
        291,
        "2026-11-03T03:00:00.000Z",
        "2026-11-03T04:00:00.000Z",
        "completed",
        "00000000-0000-0000-0000-000000000002",
      ),
    ];
  }
  return [];
}

function weeklyWindows(endDate, timezone) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(endDate ?? "") ||
    !timezone ||
    timezone.length > 128 ||
    /^[+-]/.test(timezone)
  ) {
    throw new Error("Invalid weekly window");
  }
  const last = new Date(`${endDate}T00:00:00Z`);
  if (
    !Number.isFinite(last.getTime()) ||
    last.getUTCFullYear() < 1 ||
    last.toISOString().slice(0, 10) !== endDate
  ) {
    throw new Error("Invalid weekly date");
  }
  const formatter = new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    era: "short",
    hourCycle: "h23",
  });
  const wallTime = (instant) => {
    const parts = formatter.formatToParts(new Date(instant));
    const part = (type) => Number(parts.find((p) => p.type === type)?.value);
    const result = new Date(0);
    const year =
      parts.find((p) => p.type === "era")?.value === "BC" ? 1 - part("year") : part("year");
    result.setUTCFullYear(year, part("month") - 1, part("day"));
    result.setUTCHours(part("hour"), part("minute"), part("second"), 0);
    return result.getTime();
  };
  const dates = Array.from({ length: 8 }, (_, i) => {
    const date = new Date(last);
    date.setUTCDate(date.getUTCDate() + i - 6);
    if (date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999) throw new Error("Date overflow");
    return date;
  });
  const boundaries = dates.map((date) => {
    const wall = date.getTime();
    const offsets = new Set(
      [-48, -24, 0, 24, 48].map((hours) => {
        const probe = wall + hours * 3_600_000;
        return wallTime(probe) - probe;
      }),
    );
    const candidates = [...offsets].map((offset) => wall - offset);
    const exact = candidates.filter((candidate) => wallTime(candidate) === wall);
    const boundary = new Date(exact.length ? Math.min(...exact) : Math.max(...candidates));
    if (boundary.getUTCFullYear() < 1 || boundary.getUTCFullYear() > 9999)
      throw new Error("UTC overflow");
    return boundary.toISOString();
  });
  return dates.slice(0, 7).map((date, index) => ({
    date: date.toISOString().slice(0, 10),
    start: boundaries[index],
    end: boundaries[index + 1],
  }));
}

function grammarFixtures(name) {
  if (name !== "weekly") return [];
  const make = (index, skill_tag, source = "provider", is_synthetic = false) => ({
    id: `77400000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    user_id: FAKE_USER_ID,
    session_status: "completed",
    started_at: "2026-11-02T16:30:00Z",
    skill_tag,
    source,
    is_synthetic,
  });
  return [
    ...Array.from({ length: 4 }, (_, i) => make(i + 1, "article_usage")),
    ...Array.from({ length: 3 }, (_, i) => make(i + 11, "verb_tense_past")),
    make(21, "unknown_tag"),
    make(22, "  "),
    make(23, "pronunciation"),
    ...Array.from({ length: 2 }, (_, i) => make(i + 31, "subject_verb_agreement")),
    ...Array.from({ length: 2 }, (_, i) => make(i + 41, "verb_tense_present")),
    make(51, "preposition"),
    make(61, "article_usage", "demo_rule"),
    make(62, "article_usage", "demo_mock"),
    make(63, "article_usage", "provider", true),
    {
      ...make(64, "article_usage"),
      session_status: "active",
    },
    {
      ...make(65, "article_usage"),
      user_id: "00000000-0000-0000-0000-000000000002",
    },
  ];
}

function weeklyGrammarSummary(endDate, timezone, fixture) {
  const windows = weeklyWindows(endDate, timezone);
  const firstDay = windows[0];
  const lastDay = windows[windows.length - 1];
  const counts = new Map();
  let total = 0;
  for (const record of grammarFixtures(fixture)) {
    if (
      record.user_id !== FAKE_USER_ID ||
      record.session_status !== "completed" ||
      record.is_synthetic ||
      record.source === "demo_rule" ||
      record.source === "demo_mock"
    ) {
      continue;
    }
    const startedMs = Date.parse(record.started_at);
    if (startedMs < Date.parse(firstDay.start) || startedMs >= Date.parse(lastDay.end)) continue;
    const tag = WEEKLY_GRAMMAR_TAGS.has(record.skill_tag) ? record.skill_tag : "other";
    counts.set(tag, (counts.get(tag) ?? 0) + 1);
    total += 1;
  }
  const items = [...counts.entries()]
    .map(([skill_tag, count]) => ({ skill_tag, count }))
    .sort(
      (a, b) =>
        b.count - a.count || (a.skill_tag < b.skill_tag ? -1 : a.skill_tag > b.skill_tag ? 1 : 0),
    );
  return {
    start: firstDay.start,
    end: lastDay.end,
    total_errors: total,
    items: items.slice(0, 3),
  };
}

function validateWindow(startStr, endStr, { required = false } = {}) {
  if (required && (!startStr || !endStr)) {
    return { error: 422, detail: "start and end required" };
  }
  if ((startStr && !endStr) || (!startStr && endStr)) {
    return { error: 422, detail: "start and end must be paired" };
  }
  if (!startStr && !endStr) {
    return { startMs: null, endMs: null, startIso: null, endIso: null };
  }

  // 必须带有明确时区指示 (Z 或 +HH:MM 或 -HH:MM)
  if (!/([zZ]|[+-]\d{2}:\d{2})$/.test(startStr) || !/([zZ]|[+-]\d{2}:\d{2})$/.test(endStr)) {
    return { error: 422, detail: "Time window must contain timezone info" };
  }

  const startDate = new Date(startStr);
  const endDate = new Date(endStr);
  if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
    return { error: 422, detail: "Invalid datetime format" };
  }

  const startMs = startDate.getTime();
  const endMs = endDate.getTime();

  if (startMs >= endMs) {
    return { error: 422, detail: "start must be earlier than end" };
  }

  if (endMs - startMs > 48 * 3600 * 1000) {
    return { error: 422, detail: "Window span cannot exceed 48 hours" };
  }

  return {
    startMs,
    endMs,
    startIso: startDate.toISOString(),
    endIso: endDate.toISOString(),
  };
}

function paginateItems(allList, url, { endpoint, statusFilter, startIso, endIso }) {
  const rawLimit = url.searchParams.get("limit");
  let limit = 50;
  if (rawLimit !== null) {
    if (!/^\d+$/.test(rawLimit)) {
      return { error: 422, body: { detail: "limit must be a positive integer" } };
    }
    limit = parseInt(rawLimit, 10);
    if (limit < 1 || limit > 100) {
      return { error: 422, body: { detail: "limit must be between 1 and 100" } };
    }
  }

  const cursor = url.searchParams.get("cursor");
  let filtered = allList;

  if (cursor !== null) {
    if (typeof cursor !== "string" || cursor.length === 0 || cursor.length > 1024) {
      return { error: 422, body: { detail: "Invalid pagination cursor" } };
    }
    if (!/^[A-Za-z0-9_-]+={0,2}$/.test(cursor)) {
      return { error: 422, body: { detail: "Invalid pagination cursor" } };
    }

    let decoded;
    try {
      decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    } catch {
      return { error: 422, body: { detail: "Invalid pagination cursor" } };
    }

    if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) {
      return { error: 422, body: { detail: "Invalid pagination cursor" } };
    }

    const keys = Object.keys(decoded);
    if (keys.length !== 8 || !REQUIRED_CURSOR_KEYS.every((k) => k in decoded)) {
      return { error: 422, body: { detail: "Invalid pagination cursor" } };
    }

    if (typeof decoded.v !== "number" || !Number.isInteger(decoded.v) || decoded.v !== 1) {
      return { error: 422, body: { detail: "Invalid pagination cursor" } };
    }

    if (decoded.u !== FAKE_USER_ID) {
      return { error: 422, body: { detail: "Invalid pagination cursor" } };
    }

    if (decoded.ep !== endpoint) {
      return { error: 422, body: { detail: "Invalid pagination cursor" } };
    }

    if (decoded.st !== (statusFilter ?? null)) {
      return { error: 422, body: { detail: "Invalid pagination cursor" } };
    }

    if (decoded.s !== (startIso ?? null) || decoded.e !== (endIso ?? null)) {
      return { error: 422, body: { detail: "Invalid pagination cursor" } };
    }

    if (typeof decoded.t !== "string" || !/([zZ]|[+-]\d{2}:\d{2})$/.test(decoded.t)) {
      return { error: 422, body: { detail: "Invalid pagination cursor" } };
    }

    const cursorTime = new Date(decoded.t).getTime();
    if (isNaN(cursorTime)) {
      return { error: 422, body: { detail: "Invalid pagination cursor" } };
    }

    const cursorId = decoded.id;
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (typeof cursorId !== "string" || !UUID_RE.test(cursorId)) {
      return { error: 422, body: { detail: "Invalid pagination cursor" } };
    }

    filtered = allList.filter((item) => {
      const itemTime = new Date(item.started_at).getTime();
      if (itemTime < cursorTime) return true;
      if (itemTime === cursorTime && item.id < cursorId) return true;
      return false;
    });
  }

  const hasMore = filtered.length > limit;
  const items = filtered.slice(0, limit);
  let nextCursor = null;
  if (hasMore && items.length > 0) {
    const last = items[items.length - 1];
    const payload = {
      v: 1,
      u: FAKE_USER_ID,
      ep: endpoint,
      st: statusFilter ?? null,
      s: startIso ?? null,
      e: endIso ?? null,
      t: new Date(last.started_at).toISOString(),
      id: last.id,
    };
    nextCursor = Buffer.from(JSON.stringify(payload)).toString("base64url");
  }
  return { items, next_cursor: nextCursor };
}

const server = createServer(async (request, response) => {
  const method = request.method ?? "GET";
  const pathname = new URL(request.url ?? "/", `http://${host}:${port}`).pathname;

  const publicHealthPath = pathname === "/api/health" || pathname === "/api/health/system-ready";
  if (!publicHealthPath && request.headers.authorization !== "Bearer e2e-dev-token") {
    sendJson(response, 401, { detail: "Authentication required." });
    return;
  }

  // Per-request fixtures avoid global mutable state across browser workers.
  if (method === "GET" && pathname === "/api/health/system-ready") {
    sendJson(response, 200, { status: "ready" });
    return;
  }

  if (method === "GET" && pathname === "/api/health/ready") {
    const fixture = request.headers["x-e2e-readiness"];
    const codes = new Set([
      "database_unavailable",
      "user_unavailable",
      "settings_required",
      "custom_unverified",
      "custom_incomplete",
      "permission_denied",
      "livekit_unconfigured",
      "provider_unconfigured",
    ]);
    if (fixture === "html") {
      response.writeHead(503, { "Content-Type": "text/html; charset=utf-8" });
      response.end("<html>synthetic-readiness-canary</html>");
      return;
    }
    if (codes.has(fixture) || fixture === "unknown" || fixture === "legacy") {
      sendJson(response, 503, {
        detail: {
          status: "not_ready",
          ...(fixture === "legacy" ? {} : { code: fixture }),
          errors: { config: "synthetic-readiness-canary" },
        },
      });
      return;
    }
    if (fixture === "ready") {
      sendJson(response, 200, { status: "ready" });
      return;
    }
  }

  if (method === "GET" && (pathname === "/api/health" || pathname === "/api/health/ready")) {
    sendJson(response, 200, { status: "ok", service: "echotalk-e2e-fake" });
    return;
  }

  if (method === "GET" && pathname === "/api/call-capabilities") {
    sendJson(response, 200, {
      protocol_version: 1,
      call_lease_mode:
        request.headers["x-e2e-call-lease-mode"] === "synthetic" ? "livekit_cloud" : "disabled",
    });
    return;
  }

  if (method === "GET" && pathname === "/api/user/settings") {
    sendJson(
      response,
      200,
      settingsFixtures.get(request.headers["x-e2e-settings-fixture"] ?? "default") ??
        defaultSettings(request.headers),
    );
    return;
  }

  if (method === "PUT" && pathname === "/api/user/settings") {
    const body = await readObject(request, response, { settings: true });
    if (!body) return;
    const fixture = request.headers["x-e2e-settings-fixture"] ?? "default";
    const result = updateSettings(
      settingsFixtures.get(fixture) ?? defaultSettings(request.headers),
      body,
      request.headers["x-e2e-provider-validation"],
    );
    if (result.status) {
      sendJson(response, result.status, { detail: result.detail });
      return;
    }
    settingsFixtures.set(fixture, result.settings);
    sendJson(response, 200, result.settings);
    return;
  }

  if (method === "DELETE" && pathname === "/api/user/account") {
    sessions.clear();
    analysisJobs.clear();
    sessionIdempotency.clear();
    pendingStarts.clear();
    sessionGoalBindings.clear();
    accountDeleted = true;
    sendJson(response, 200, { status: "deleted" });
    return;
  }

  if (method === "GET" && pathname === "/api/user/data-export") {
    sendJson(response, 200, userDataExportFixture(), {
      "Content-Disposition": 'attachment; filename="echotalk-user-data-export.json"',
      "X-Content-Type-Options": "nosniff",
    });
    return;
  }

  if (method === "GET" && pathname === "/api/curriculum/practice") {
    sendJson(response, 200, { recommendations: practiceRecommendations() });
    return;
  }

  if (method === "GET" && pathname === "/api/curriculum/next") {
    const url = new URL(request.url ?? "/", `http://${host}:${port}`);
    const rawIncludeGoals = url.searchParams.get("include_goals");
    const normalizedIncludeGoals = rawIncludeGoals?.toLowerCase();
    const includeGoals =
      rawIncludeGoals === null
        ? false
        : TRUE_QUERY_BOOLEANS.has(normalizedIncludeGoals)
          ? true
          : FALSE_QUERY_BOOLEANS.has(normalizedIncludeGoals)
            ? false
            : undefined;
    if (includeGoals === undefined) {
      sendJson(response, 422, { detail: "include_goals must be a boolean" });
      return;
    }
    sendJson(response, 200, {
      weakest_skill: "grammar_past_tense",
      weakest_skill_mastery: 0.4,
      target_level: "B1",
      recommendations: curriculumRecommendations(includeGoals),
    });
    return;
  }

  if (method === "GET" && pathname === "/api/assessments/knowledge/states") {
    sendJson(response, 200, []);
    return;
  }

  if (method === "GET" && pathname === "/api/assessments/knowledge/skills") {
    sendJson(response, 200, []);
    return;
  }

  if (method === "POST" && pathname === "/api/sessions") {
    const body = await readJson(request);
    const goalBinding = validateSessionGoalBinding(body);
    if (goalBinding?.error) {
      sendJson(response, 422, { detail: goalBinding.error });
      return;
    }

    const scenarioOptions = validateScenarioOptions(body);
    if (scenarioOptions?.error) {
      sendJson(response, 422, { detail: scenarioOptions.error });
      return;
    }

    const idempotencyKey = readIdempotencyKey(request);
    if (idempotencyKey === null) {
      sendJson(response, 400, { detail: "Invalid Idempotency-Key" });
      return;
    }
    const doc = body.doc_context;
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          mode: body.mode,
          doc_context: doc ? [doc.content_type ?? "text/markdown", doc.prompt, doc.raw_text] : null,
          goal_binding: goalBinding,
          ...scenarioOptions,
        }),
      )
      .digest("hex");
    if (typeof idempotencyKey === "string" && sessionIdempotency.has(idempotencyKey)) {
      const existingRequest = sessionIdempotency.get(idempotencyKey);
      if (existingRequest.fingerprint !== fingerprint) {
        sendJson(response, 409, {
          detail: "Idempotency-Key has already been used with different parameters",
        });
        return;
      }
      sendJson(response, 200, sessions.get(existingRequest.sessionId));
      return;
    }

    // As in FastAPI, validate the shape before replay and the current catalog only for new sessions.
    if (
      goalBinding &&
      boundMaterials.get(goalBinding.material_id)?.material_version !== goalBinding.material_version
    ) {
      sendJson(response, 422, {
        detail: "goal_binding does not match a current goal catalog version",
      });
      return;
    }
    const name = scenarioOptions?.scenario_name;
    if (
      name != null &&
      (!scenarios.has(name) || (goalBinding && scenarios.get(name) !== goalBinding.material_id))
    ) {
      sendJson(response, 422, { detail: "Invalid scenario_name or inconsistent goal_binding" });
      return;
    }
    const session = createSession(typeof body.mode === "string" ? body.mode : "scenario");
    sessions.set(session.id, session);
    if (goalBinding) {
      sessionGoalBindings.set(session.id, {
        material_id: goalBinding.material_id,
        material_version: goalBinding.material_version,
      });
    }
    if (typeof idempotencyKey === "string") {
      if (request.headers["x-e2e-call-lease-mode"] !== "synthetic") pendingStarts.add(session.id);
      sessionIdempotency.set(idempotencyKey, {
        fingerprint,
        sessionId: session.id,
      });
    }
    sendJson(response, 200, session);
    return;
  }

  if (method === "POST" && pathname === "/api/conversation/chat") {
    const body = await readObject(request, response);
    if (!body) return;
    if (!isUuid(body.session_id) || typeof body.message !== "string") {
      sendJson(response, 422, { detail: "Invalid chat request" });
      return;
    }
    const session = sessions.get(body.session_id);
    if (!session) {
      sendJson(response, 404, { detail: "会话不存在" });
      return;
    }
    if (session.status !== "active") {
      sendJson(response, 400, { detail: "会话已结束，无法发送消息" });
      return;
    }
    const now = Date.now();
    const reply = "Synthetic Fake API reply.";
    pendingStarts.delete(session.id);
    session.transcripts.push(
      {
        id: ++transcriptId,
        session_id: session.id,
        role: "user",
        content: body.message,
        timestamp_ms: now,
        audio_url: null,
        emotion_state: null,
      },
      {
        id: ++transcriptId,
        session_id: session.id,
        role: "assistant",
        content: reply,
        timestamp_ms: now,
        audio_url: null,
        emotion_state: null,
      },
    );
    sendJson(response, 200, { reply, transcript_id: transcriptId, audio_base64: null });
    return;
  }

  const userSessions = [
    ...sessions.values(),
    ...weeklyFixtures(request.headers["x-e2e-weekly-fixture"]),
  ].filter((session) => session.user_id === FAKE_USER_ID);

  if (method === "GET" && pathname === "/api/sessions/weekly-progress") {
    const url = new URL(request.url ?? "/", `http://${host}:${port}`);
    try {
      const rawIncludeRecordedDuration = url.searchParams.get("include_recorded_duration");
      const normalizedIncludeRecordedDuration = rawIncludeRecordedDuration?.toLowerCase();
      const includeRecordedDuration =
        rawIncludeRecordedDuration === null
          ? false
          : TRUE_QUERY_BOOLEANS.has(normalizedIncludeRecordedDuration)
            ? true
            : FALSE_QUERY_BOOLEANS.has(normalizedIncludeRecordedDuration)
              ? false
              : undefined;
      if (includeRecordedDuration === undefined) {
        sendJson(response, 422, { detail: "include_recorded_duration must be a boolean" });
        return;
      }
      const days = weeklyWindows(
        url.searchParams.get("end_date"),
        url.searchParams.get("timezone"),
      ).map((day) => {
        const completedSessions = userSessions.filter(
          (session) =>
            session.status === "completed" &&
            Date.parse(session.started_at) >= Date.parse(day.start) &&
            Date.parse(session.started_at) < Date.parse(day.end),
        );
        const result = { ...day, completed_sessions: completedSessions.length };
        if (!includeRecordedDuration) return result;

        let recordedDurationMs = 0;
        let durationUnavailableCount = 0;
        for (const session of completedSessions) {
          const startedAt = Date.parse(session.started_at);
          const endedAt = session.ended_at === null ? null : Date.parse(session.ended_at);
          if (endedAt === null || !Number.isFinite(endedAt) || endedAt < startedAt) {
            durationUnavailableCount += 1;
          } else {
            recordedDurationMs += endedAt - startedAt;
          }
        }
        return {
          ...result,
          recorded_duration_ms: recordedDurationMs,
          duration_unavailable_count: durationUnavailableCount,
        };
      });
      sendJson(response, 200, { days });
    } catch {
      sendJson(response, 422, { detail: "Invalid weekly window" });
    }
    return;
  }

  if (method === "GET" && pathname === "/api/assessments/weekly-grammar") {
    const url = new URL(request.url ?? "/", `http://${host}:${port}`);
    if (request.headers["x-e2e-weekly-grammar-status"] === "503") {
      sendJson(response, 503, { detail: "Controlled weekly grammar failure." });
      return;
    }
    try {
      sendJson(
        response,
        200,
        weeklyGrammarSummary(
          url.searchParams.getAll("end_date").at(-1),
          url.searchParams.getAll("timezone").at(-1),
          request.headers["x-e2e-weekly-grammar-fixture"],
        ),
      );
    } catch {
      sendJson(response, 422, { detail: "Invalid weekly grammar window" });
    }
    return;
  }

  if (method === "GET" && pathname === "/api/sessions/daily-progress") {
    const url = new URL(request.url ?? "/", `http://${host}:${port}`);
    const win = validateWindow(url.searchParams.get("start"), url.searchParams.get("end"), {
      required: true,
    });
    if (win.error) {
      sendJson(response, win.error, { detail: win.detail });
      return;
    }

    const completedSessions = userSessions.filter((s) => {
      if (s.status !== "completed") return false;
      const t = new Date(s.started_at).getTime();
      return t >= win.startMs && t < win.endMs;
    });

    const totalTurns = completedSessions.reduce(
      (sum, s) => sum + (s.transcripts ? s.transcripts.length : 0),
      0,
    );
    sendJson(response, 200, {
      completed_sessions: completedSessions.length,
      total_turns: totalTurns,
    });
    return;
  }

  if (method === "GET" && pathname === "/api/sessions") {
    const url = new URL(request.url ?? "/", `http://${host}:${port}`);
    const statusFilter = url.searchParams.get("status");
    if (statusFilter !== null && !VALID_STATUSES.has(statusFilter)) {
      sendJson(response, 422, { detail: `无效的 status 值: '${statusFilter}'` });
      return;
    }

    const win = validateWindow(url.searchParams.get("start"), url.searchParams.get("end"), {
      required: false,
    });
    if (win.error) {
      sendJson(response, win.error, { detail: win.detail });
      return;
    }

    const allSessions = userSessions
      .filter((s) => {
        if (statusFilter && s.status !== statusFilter) return false;
        if (win.startMs !== null && win.endMs !== null) {
          const t = new Date(s.started_at).getTime();
          if (t < win.startMs || t >= win.endMs) return false;
        }
        return true;
      })
      .map(({ id, mode, status, started_at, ended_at }) => ({
        id,
        mode,
        status,
        started_at,
        ended_at,
      }))
      .sort((a, b) => {
        const timeDiff = new Date(b.started_at).getTime() - new Date(a.started_at).getTime();
        if (timeDiff !== 0) return timeDiff;
        return b.id.localeCompare(a.id);
      });

    const res = paginateItems(allSessions, url, {
      endpoint: "history",
      statusFilter,
      startIso: win.startIso,
      endIso: win.endIso,
    });
    if (res.error) {
      sendJson(response, res.error, res.body);
      return;
    }
    sendJson(response, 200, res);
    return;
  }

  if (method === "GET" && pathname === "/api/sessions/active") {
    const url = new URL(request.url ?? "/", `http://${host}:${port}`);
    const win = validateWindow(url.searchParams.get("start"), url.searchParams.get("end"), {
      required: false,
    });
    if (win.error) {
      sendJson(response, win.error, { detail: win.detail });
      return;
    }

    const activeSessions = userSessions
      .filter((s) => {
        if (s.status !== "active") return false;
        if (win.startMs !== null && win.endMs !== null) {
          const t = new Date(s.started_at).getTime();
          if (t < win.startMs || t >= win.endMs) return false;
        }
        return true;
      })
      .map(({ id, mode, status, started_at, ended_at }) => ({
        id,
        mode,
        status,
        started_at,
        ended_at,
      }))
      .sort((a, b) => {
        const timeDiff = new Date(b.started_at).getTime() - new Date(a.started_at).getTime();
        if (timeDiff !== 0) return timeDiff;
        return b.id.localeCompare(a.id);
      });

    const res = paginateItems(activeSessions, url, {
      endpoint: "active",
      statusFilter: "active",
      startIso: win.startIso,
      endIso: win.endIso,
    });
    if (res.error) {
      sendJson(response, res.error, res.body);
      return;
    }
    sendJson(response, 200, res);
    return;
  }

  const sessionGoalsMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/goals$/);
  if (method === "GET" && sessionGoalsMatch) {
    const sessionId = sessionGoalsMatch[1];
    if (!sessions.has(sessionId)) {
      sendJson(response, 404, { detail: "Session not found" });
      return;
    }

    const binding = sessionGoalBindings.get(sessionId);
    if (!binding) {
      sendJson(response, 200, {
        session_id: sessionId,
        configured: false,
        material_id: null,
        material_version: null,
        goals: [],
        execution: null,
        summary: null,
      });
      return;
    }

    const goals = boundMaterials.get(binding.material_id).goals.map((goal) => ({
      ...goal,
      result: "not_assessed",
    }));
    sendJson(response, 200, {
      session_id: sessionId,
      configured: true,
      material_id: binding.material_id,
      material_version: binding.material_version,
      goals,
      execution: null,
      summary: {
        total: goals.length,
        achieved: 0,
        not_achieved: 0,
        assessed: 0,
        unknown: 0,
        not_assessed: goals.length,
      },
    });
    return;
  }

  const sessionDetailMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
  if (method === "GET" && sessionDetailMatch) {
    const session = sessions.get(sessionDetailMatch[1]);
    sendJson(response, session ? 200 : 404, session ?? { detail: "Session not found" });
    return;
  }

  const callMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/call\/(claim|heartbeat|release)$/);
  if (method === "POST" && callMatch) {
    const [, sessionId, action] = callMatch;
    const body = await readObject(request, response);
    if (!body) return;
    if (
      !isUuid(sessionId) ||
      !isUuid(body.device_id) ||
      (action === "claim"
        ? "takeover" in body && typeof body.takeover !== "boolean"
        : !Number.isInteger(body.generation) || body.generation <= 0)
    ) {
      sendJson(response, 422, { detail: "Invalid call lease request" });
      return;
    }
    if (request.headers["x-e2e-call-lease-mode"] !== "synthetic") {
      sendJson(response, 503, {
        detail: { code: "call_leases_disabled", message: "Call lease service is disabled" },
      });
      return;
    }
    // 仅显式合成模式：一用户一租约的内存状态，不调用 Cloud、不签发/撤销真实 Token。
    const session = sessions.get(sessionId);
    if (!session) {
      sendJson(response, 404, { detail: "会话不存在" });
      return;
    }
    if (action !== "release" && session.status !== "active") {
      sendJson(response, 400, { detail: "会话已结束" });
      return;
    }
    const fixture = request.headers["x-e2e-call-fixture"] ?? "default";
    const lease = callLeaseFixtures.get(fixture);
    const sameOwner = lease?.session_id === sessionId && lease?.device_id === body.device_id;
    const error = (status, code) => sendJson(response, status, { detail: { code, message: code } });
    if (action === "claim") {
      if (lease?.state === "held" && !sameOwner && !body.takeover) {
        sendJson(response, 409, {
          detail: {
            code: "call_in_use",
            message: "Call is in use by another session or device",
            conflict_session_id: lease.session_id,
            expires_at: lease.expires_at,
          },
        });
        return;
      }
      if (
        lease?.state === "held" &&
        !sameOwner &&
        request.headers["x-e2e-call-revoke"] === "unavailable"
      ) {
        error(502, "call_provider_unavailable");
        return;
      }
      const generation =
        lease?.state === "held" && sameOwner ? lease.generation : (lease?.generation ?? 0) + 1;
      pendingStarts.delete(sessionId);
      const next = {
        session_id: sessionId,
        device_id: body.device_id,
        generation,
        state: "held",
        expires_at: new Date(Date.now() + 90_000).toISOString(),
      };
      callLeaseFixtures.set(fixture, next);
      sendJson(response, 200, next);
      return;
    }
    if (
      !sameOwner ||
      lease.generation !== body.generation ||
      (action === "heartbeat" && lease.state !== "held")
    ) {
      error(409, "call_lease_lost");
      return;
    }
    if (action === "heartbeat") {
      if (Date.parse(lease.expires_at) <= Date.now()) {
        error(409, "call_lease_expired");
        return;
      }
      lease.expires_at = new Date(Date.now() + 90_000).toISOString();
      sendJson(response, 200, lease);
      return;
    }
    if (lease.state === "held" && request.headers["x-e2e-call-revoke"] === "unavailable") {
      error(502, "call_provider_unavailable");
      return;
    }
    callLeaseFixtures.set(fixture, { ...lease, state: "free", expires_at: null });
    sendJson(response, 200, { released: true, generation: lease.generation });
    return;
  }

  // 主路径夹具：只签发明确标注的假 Token 与不可达信令地址，不连接任何真实 LiveKit。
  const tokenMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/token$/);
  if (method === "GET" && tokenMatch) {
    const session = sessions.get(tokenMatch[1]);
    if (!session) {
      sendJson(response, 404, { detail: "Session not found" });
      return;
    }
    if (session.status !== "active") {
      sendJson(response, 400, { detail: "Session is not active" });
      return;
    }
    pendingStarts.delete(session.id);
    sendJson(response, 200, { token: "e2e-fake-livekit-token", ws_url: "wss://127.0.0.1:9" });
    return;
  }

  const dispatchMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/dispatch$/);
  if (method === "POST" && dispatchMatch) {
    const session = sessions.get(dispatchMatch[1]);
    if (!session) {
      sendJson(response, 404, { detail: "Session not found" });
      return;
    }
    if (session.status !== "active") {
      sendJson(response, 400, { detail: "Session is not active" });
      return;
    }
    sendJson(response, 200, { dispatched: true });
    return;
  }

  const cancelStart = pathname.match(/^\/api\/sessions\/([^/]+)\/cancel-start$/);
  if (method === "POST" && cancelStart) {
    const key = readIdempotencyKey(request);
    const session = sessions.get(cancelStart[1]);
    if (!key) {
      sendJson(response, 400, { detail: "Invalid Idempotency-Key" });
    } else if (!session) {
      sendJson(response, 404, { detail: "Session not found" });
    } else if (sessionIdempotency.get(key)?.sessionId !== session.id) {
      sendJson(response, 409, { detail: "Startup request does not match" });
    } else if (session.status === "cancelled") {
      sendJson(response, 200, session);
    } else if (
      session.status !== "active" ||
      !pendingStarts.has(session.id) ||
      session.transcripts.length ||
      request.headers["x-e2e-call-lease-mode"] === "synthetic"
    ) {
      sendJson(response, 409, { detail: "Startup can no longer be cancelled" });
    } else {
      pendingStarts.delete(session.id);
      session.status = "cancelled";
      session.ended_at = new Date().toISOString();
      sendJson(response, 200, session);
    }
    return;
  }

  const endSessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/end$/);
  if (method === "POST" && endSessionMatch) {
    const session = sessions.get(endSessionMatch[1]);
    if (!session) {
      sendJson(response, 404, { detail: "Session not found" });
      return;
    }
    if (session.status === "cancelled") {
      sendJson(response, 400, { detail: "Session cancelled" });
      return;
    }
    if (session.status === "completed") {
      sendJson(response, 200, session);
      return;
    }
    pendingStarts.delete(session.id);
    session.status = "completed";
    session.ended_at = new Date().toISOString();
    const failed = request.headers["x-e2e-analysis-fixture"] === "failed";
    analysisJobs.set(
      session.id,
      failed ? { status: "failed", attempt_count: 3 } : { status: "pending", attempt_count: 0 },
    );
    sendJson(response, 200, session);
    return;
  }

  const analysisMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/analysis-(status|retry)$/);
  const retry = method === "POST" && analysisMatch?.[2] === "retry";
  if (retry || (method === "GET" && analysisMatch?.[2] === "status")) {
    const sessionId = analysisMatch[1];
    const job = analysisJobs.get(sessionId) ?? analysisFixture(sessionId);
    if (!job) {
      sendJson(response, 404, { detail: "Analysis job not found" });
      return;
    }
    const unsupported = sessionId.startsWith("analysis-unsupported");
    if (retry) {
      if (job.status !== "failed" || unsupported) {
        sendJson(response, 409, { detail: "Analysis job is not retryable" });
        return;
      }
      job.status = "pending";
      analysisJobs.set(sessionId, job);
    }
    const { status } = job;
    sendJson(response, 200, {
      session_id: sessionId,
      ...job,
      error_code:
        status === "failed" ? (unsupported ? "analysis_unsupported" : "analysis_failed") : null,
      retryable: status === "failed" && !unsupported,
      started_at: status === "pending" ? null : new Date().toISOString(),
      finished_at: status === "succeeded" || status === "failed" ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    });
    if (!retry && sessionId.startsWith("analysis-failure") && status === "pending") {
      analysisJobs.set(sessionId, { status: "succeeded", attempt_count: job.attempt_count + 1 });
    }
    return;
  }

  const grammarOnlyMatch = pathname.match(
    /^\/api\/assessments\/(grammar-only(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?)\/grammar$/,
  );
  if (method === "GET" && grammarOnlyMatch) {
    const sessionId = grammarOnlyMatch[1];
    if (sessionId.startsWith("grammar-only-empty")) {
      sendJson(response, 200, []);
      return;
    }
    sendJson(response, 200, [
      {
        id: "77500000-0000-4000-8000-000000000001",
        session_id: sessionId,
        skill_tag: "verb_tense_past",
        original: "I go",
        corrected: "I went",
        error_type: "wrong_tense",
        source: "demo_rule",
        provider: null,
        model_version: "demo-grammar-rules-v1",
        is_synthetic: true,
        confidence: 0.5,
        created_at: new Date().toISOString(),
      },
    ]);
    return;
  }

  const assessmentGrammarMatch = pathname.match(
    /^\/api\/assessments\/((?:analysis-success|analysis-failure)(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?)\/grammar$/,
  );
  if (method === "GET" && assessmentGrammarMatch) {
    sendJson(response, 200, []);
    return;
  }

  const assessmentDetailMatch = pathname.match(
    /^\/api\/assessments\/((?:analysis-success|analysis-failure)(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?)$/,
  );
  if (method === "GET" && assessmentDetailMatch) {
    const sessionId = assessmentDetailMatch[1];
    sendJson(response, 200, {
      id: randomUUID(),
      session_id: sessionId,
      overall_score: 88,
      phoneme_alignment: [
        {
          position: 0,
          phoneme: "HH",
          expected: "HH",
          actual: "HH",
          type: "correct",
        },
      ],
      source: "demo_mock",
      provider: null,
      model_version: "demo-phoneme-rules-v1",
      is_synthetic: true,
      confidence: 0,
      provider_response_ref: null,
      created_at: new Date().toISOString(),
    });
    return;
  }

  sendJson(response, 404, { detail: `No fake route for ${method} ${pathname}` });
});

server.listen(port, host, () => {
  const address = server.address();
  const actualPort = typeof address === "object" && address !== null ? address.port : port;
  console.log(`[fake-api] ready on http://${host}:${actualPort}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
