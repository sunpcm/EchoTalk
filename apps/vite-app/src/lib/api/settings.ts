/**
 * 用户设置（settings）相关 API 与类型。
 */

import type { ApiRequestOptions, ApiSchemas, OptionalNonNullable, WithRequired } from "./client";
import { ApiError, request } from "./client";
import { zhCN } from "@/i18n/zh-CN";
import * as apiRequestTimeoutModule from "../apiRequestTimeout";

/** 用户双轨制配置（GET 响应） */
type GeneratedUserSettingsResponse = WithRequired<
  ApiSchemas["UserSettingsResponse"],
  "stt_provider" | "llm_provider" | "llm_model" | "tts_provider"
>;

// 旧版响应缺少平台字段；生成器会将带默认值的字段标为必填。
type OptionalSettings =
  | "is_custom_verified"
  | "subscription_tier"
  | "voice_revision"
  | "voice_preset"
  | "has_platform_key"
  | "platform_status";

export type UserSettingsResponse = Omit<GeneratedUserSettingsResponse, OptionalSettings> &
  Partial<Pick<GeneratedUserSettingsResponse, OptionalSettings>>;

/** 密钥只写。平台密钥为 null 或省略时不更新。 */
type GeneratedUserSettingsUpdate = ApiSchemas["UserSettingsUpdate"];
export type UserSettingsUpdate = OptionalNonNullable<
  Omit<GeneratedUserSettingsUpdate, "platform_key">
> &
  Pick<GeneratedUserSettingsUpdate, "platform_key">;

// ─── 用户设置 API ───

/** 获取当前用户的双轨制配置 */
export function getUserSettings(options?: ApiRequestOptions): Promise<UserSettingsResponse> {
  return request<UserSettingsResponse>("/user/settings", {
    signal: options?.signal,
  });
}

/** 更新当前用户的双轨制配置（部分更新） */
export function updateUserSettings(
  data: UserSettingsUpdate,
  options?: ApiRequestOptions,
): Promise<UserSettingsResponse> {
  return request<UserSettingsResponse>(
    "/user/settings",
    {
      method: "PUT",
      body: JSON.stringify(data),
      signal: options?.signal,
    },
    { timeoutMs: apiRequestTimeoutModule.UPDATE_USER_SETTINGS_REQUEST_TIMEOUT_MS },
  ).catch((error: unknown) => {
    // 拦截可能回显提交字段的错误正文，避免它通过 err.message 进入全局设置状态。
    if (error instanceof ApiError) {
      const t = zhCN.settings;
      let message: string = t.saveError;
      if (error.status === 409) message = t.voiceConflict;
      if (error.status === 422) {
        message =
          error.data?.detail?.code === "voice_client_update_required"
            ? t.clientUpdateRequired
            : t.rejected;
      }
      throw new ApiError(error.status, message);
    }
    throw error;
  });
}
