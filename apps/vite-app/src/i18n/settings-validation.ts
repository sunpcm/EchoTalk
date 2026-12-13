import { zhCN } from "./zh-CN";

const t = zhCN.settings;
const roles = { platform: "平台", stt: "语音识别", llm: "对话模型", tts: "语音合成" };
const actions = {
  auth_error: "认证失败，请核对服务商和密钥。",
  rate_limited: "验证请求过于频繁，请稍后重试。",
  timeout: "验证超时，请稍后重试。",
  network_error: "验证服务暂时无法连接，请稍后重试。",
  provider_error: "验证未完成，请稍后重试。",
};

// Only render fixed local strings. Never interpolate an upstream field into the message.
const messages = new Map(
  Object.entries(roles).flatMap(([role, name]) =>
    Object.entries(actions).map(
      ([code, action]) => [role + "/" + code, name + action + "原配置已保留。"] as const,
    ),
  ),
);
const safeMessages = new Set<string>([t.rejected, t.clientUpdateRequired, ...messages.values()]);

export function isSettingsRejection(message: unknown): message is string {
  return typeof message === "string" && safeMessages.has(message);
}

export function settingsRejection(detail: unknown): string {
  if (!detail || typeof detail !== "object" || !("code" in detail)) return t.rejected;
  if (detail.code === "voice_client_update_required") return t.clientUpdateRequired;
  if (detail.code !== "provider_key_validation_failed" || !("providers" in detail))
    return t.rejected;
  const failures = detail.providers;
  if (!failures || typeof failures !== "object" || Array.isArray(failures)) return t.rejected;
  // For a multi-key save, surface the first actionable cause in a stable order.
  for (const code of Object.keys(actions)) {
    for (const [role, failure] of Object.entries(failures)) {
      if (failure !== code) continue;
      const message = messages.get(role + "/" + code);
      if (message) return message;
    }
  }
  return t.rejected;
}
