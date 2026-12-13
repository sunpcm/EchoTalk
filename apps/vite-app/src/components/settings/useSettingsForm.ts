import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { UserSettingsResponse, UserSettingsUpdate } from "@/lib/api";
import { beginLogout } from "@/lib/auth";
import { zhCN } from "@/i18n/zh-CN";
import { isSettingsRejection } from "@/i18n/settings-validation";
import { DEFAULT_PROVIDER_IDS } from "@/lib/providerMetadata";
import {
  buildSettingsUpdate,
  type SettingsPayloadInput,
  type VoicePreset,
} from "./settingsPayload";

const t = zhCN.settings;
const SAVE_SUCCESS_DURATION_MS = 2000;
const LOCAL_ERROR_DURATION_MS = 3000;

type SettingsUpdateResult = { success: boolean; error?: string };

const EMPTY_KEYS = { sttKey: "", llmKey: "", ttsKey: "", platformKey: "" };

const INITIAL_DRAFT: SettingsPayloadInput = {
  ...EMPTY_KEYS,
  voiceRevision: 0,
  voicePreset: "custom",
  isCustomMode: false,
  sttProvider: DEFAULT_PROVIDER_IDS.stt,
  llmProvider: DEFAULT_PROVIDER_IDS.llm,
  llmModel: "",
  ttsProvider: DEFAULT_PROVIDER_IDS.tts,
};

// 仅为可确认的全新免费账号预选。旧数据缺少版本时保留原方案。
function initialPreset(settings: UserSettingsResponse | null): VoicePreset {
  const saved = settings?.voice_preset ?? "custom";
  if (
    settings?.subscription_tier !== "free" ||
    !settings.is_custom_mode ||
    settings.voice_revision !== 0 ||
    saved !== "custom"
  )
    return saved;
  const configured =
    settings.has_platform_key ||
    settings.has_stt_key ||
    settings.has_llm_key ||
    settings.has_tts_key ||
    settings.stt_provider ||
    settings.llm_provider ||
    settings.tts_provider ||
    settings.llm_model ||
    settings.is_custom_verified;
  return configured ? saved : "siliconflow";
}

function savedDraft(
  settings: UserSettingsResponse | null,
  voicePreset: VoicePreset = initialPreset(settings),
): SettingsPayloadInput {
  if (!settings) return INITIAL_DRAFT;
  return {
    ...EMPTY_KEYS,
    voiceRevision: settings.voice_revision ?? 0,
    isCustomMode: settings.is_custom_mode,
    voicePreset,
    sttProvider: settings.stt_provider || DEFAULT_PROVIDER_IDS.stt,
    llmProvider: settings.llm_provider || DEFAULT_PROVIDER_IDS.llm,
    llmModel: voicePreset === "custom" ? settings.llm_model || "" : "",
    ttsProvider: settings.tts_provider || DEFAULT_PROVIDER_IDS.tts,
  };
}

interface UseSettingsFormOptions {
  open: boolean;
  settings: UserSettingsResponse | null;
  settingsHydrationRevision?: number;
  updateSettings: (data: UserSettingsUpdate) => Promise<SettingsUpdateResult>;
}

/**
 * 设置草稿、显式保存及本地提示的单一所有者。
 * 本地提示绑定真实打开周期与操作序号；旧异步结果只能静默退出。
 */
export function useSettingsForm({
  open,
  settings,
  settingsHydrationRevision,
  updateSettings,
}: UseSettingsFormOptions) {
  const [draft, setDraft] = useState(INITIAL_DRAFT);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [toastError, setToastError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const hydratedSettingsRevisionRef = useRef<number | null>(null);
  const openCycleRef = useRef(0);
  const activeOpenCycleRef = useRef<number | null>(null);
  const operationSequenceRef = useRef(0);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearNoticeTimer = useCallback(() => {
    if (noticeTimerRef.current !== null) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
  }, []);

  const clearLocalNotices = useCallback(() => {
    clearNoticeTimer();
    setSaveSuccess(false);
    setToastError(null);
  }, [clearNoticeTimer]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      operationSequenceRef.current += 1;
      clearNoticeTimer();
    };
  }, [clearNoticeTimer]);

  useLayoutEffect(() => {
    const cycle = open ? ++openCycleRef.current : null;
    activeOpenCycleRef.current = cycle;
    operationSequenceRef.current += 1;
    clearNoticeTimer();

    if (!open) {
      hydratedSettingsRevisionRef.current = null;
      setDraft(INITIAL_DRAFT);
      setSaveSuccess(false);
      setToastError(null);
    }

    return () => {
      operationSequenceRef.current += 1;
      if (activeOpenCycleRef.current === cycle) {
        activeOpenCycleRef.current = null;
      }
      clearNoticeTimer();
    };
  }, [clearNoticeTimer, open]);

  // 未提供 revision 时保留原有对象引用语义；提供后只由权威快照 revision 驱动水合。
  useLayoutEffect(() => {
    if (!open) return;
    if (!settings) {
      hydratedSettingsRevisionRef.current = null;
      operationSequenceRef.current += 1;
      setDraft(INITIAL_DRAFT);
      clearLocalNotices();
      return;
    }
    if (
      settingsHydrationRevision !== undefined &&
      hydratedSettingsRevisionRef.current === settingsHydrationRevision
    ) {
      return;
    }
    if (settingsHydrationRevision !== undefined) {
      hydratedSettingsRevisionRef.current = settingsHydrationRevision;
    }

    setDraft(savedDraft(settings));
  }, [clearLocalNotices, open, settings, settingsHydrationRevision]);

  // 只有当前供应商名下的已存密钥可以沿用。高级组合与单平台分别判断。
  const hasPlatformKey =
    settings?.voice_preset === draft.voicePreset && !!settings.has_platform_key;
  const canKeepPlatformKey = hasPlatformKey && settings?.platform_status === "verified";
  const changedLlm = settings?.llm_provider !== draft.llmProvider;
  const needsNewLlmKey = changedLlm && !!settings?.has_llm_key;
  const returning =
    draft.voicePreset === "custom" && (settings?.voice_preset ?? "custom") !== "custom";
  const requiredKeys = {
    stt: returning && (!settings?.has_stt_key || settings.stt_status !== "verified"),
    llm:
      needsNewLlmKey ||
      (returning && (!settings?.has_llm_key || settings.llm_status !== "verified")),
    tts: returning && (!settings?.has_tts_key || settings.tts_status !== "verified"),
  };

  function missingKeyMessage() {
    if (!draft.isCustomMode) return null;
    if (draft.voicePreset !== "custom") {
      const key = draft.platformKey.trim();
      if (key && !/^[!-~]+$/.test(key)) return t.invalidPlatformKey;
      if (canKeepPlatformKey || key) return null;
      return hasPlatformKey ? t.replacePlatform : t.platformRequired;
    }
    if (needsNewLlmKey && !draft.llmKey.trim()) return t.newLlmRequired;
    const missing =
      (requiredKeys.stt && !draft.sttKey.trim()) ||
      (requiredKeys.llm && !draft.llmKey.trim()) ||
      (requiredKeys.tts && !draft.ttsKey.trim());
    return missing ? t.missingRoles : null;
  }
  const missingKey = missingKeyMessage();

  const isCurrentOperation = useCallback((cycle: number | null, operation: number) => {
    return (
      mountedRef.current &&
      cycle !== null &&
      activeOpenCycleRef.current === cycle &&
      operationSequenceRef.current === operation
    );
  }, []);

  const showSuccess = useCallback(
    (cycle: number, operation: number) => {
      clearNoticeTimer();
      setToastError(null);
      setSaveSuccess(true);
      noticeTimerRef.current = setTimeout(() => {
        if (!isCurrentOperation(cycle, operation)) return;
        noticeTimerRef.current = null;
        setSaveSuccess(false);
      }, SAVE_SUCCESS_DURATION_MS);
    },
    [clearNoticeTimer, isCurrentOperation],
  );

  const showError = useCallback(
    (message: string, cycle: number, operation: number, durationMs: number | null) => {
      clearNoticeTimer();
      setSaveSuccess(false);
      setToastError(message);
      if (durationMs === null) return;

      noticeTimerRef.current = setTimeout(() => {
        if (!isCurrentOperation(cycle, operation)) return;
        noticeTimerRef.current = null;
        setToastError(null);
      }, durationMs);
    },
    [clearNoticeTimer, isCurrentOperation],
  );

  const handleSave = useCallback(async () => {
    const cycle = activeOpenCycleRef.current;
    if (!mountedRef.current || cycle === null) return;

    const operation = ++operationSequenceRef.current;
    clearLocalNotices();

    if (missingKey) {
      showError(missingKey, cycle, operation, null);
      return;
    }
    const payload = buildSettingsUpdate(draft);
    setDraft((current) => ({ ...current, ...EMPTY_KEYS }));
    const result = await updateSettings(payload);

    if (!isCurrentOperation(cycle, operation)) return;
    if (result.success) {
      showSuccess(cycle, operation);
    } else if (result.error !== "stale") {
      // 不展示服务端原始报错，错误正文可能包含请求字段。
      let message: string = t.saveError;
      if (result.error === zhCN.errors.keyValidation) message = t.incomplete;
      if (isSettingsRejection(result.error)) message = result.error;
      showError(message, cycle, operation, LOCAL_ERROR_DURATION_MS);
    }
  }, [
    clearLocalNotices,
    draft,
    isCurrentOperation,
    missingKey,
    showError,
    showSuccess,
    updateSettings,
  ]);

  const handleLogout = useCallback(async () => {
    const cycle = activeOpenCycleRef.current;
    if (!mountedRef.current || cycle === null) return;

    const operation = ++operationSequenceRef.current;
    clearLocalNotices();

    try {
      await beginLogout();
    } catch {
      if (isCurrentOperation(cycle, operation)) {
        showError(t.logoutError, cycle, operation, null);
      }
    }
  }, [clearLocalNotices, isCurrentOperation, showError]);

  function edit(change: Partial<SettingsPayloadInput>) {
    operationSequenceRef.current += 1;
    clearLocalNotices();
    setDraft((current) => ({ ...current, ...change }));
  }

  function toggleCustomMode() {
    if (draft.isCustomMode && settings?.subscription_tier === "free") {
      alert(t.vipOnlyNotice);
      return;
    }
    edit({
      ...savedDraft(settings),
      voiceRevision: draft.voiceRevision,
      isCustomMode: !draft.isCustomMode,
    });
  }

  function setVoicePreset(voicePreset: VoicePreset) {
    if (voicePreset === draft.voicePreset) return;
    edit({
      ...savedDraft(settings, voicePreset),
      voiceRevision: draft.voiceRevision,
      isCustomMode: true,
    });
  }

  function setLlmProvider(llmProvider: string) {
    if (llmProvider === draft.llmProvider) return;
    edit({
      llmProvider,
      llmKey: "",
      llmModel: settings?.llm_provider === llmProvider ? settings.llm_model || "" : "",
    });
  }

  return {
    draft,
    saveSuccess,
    toastError,
    hasPlatformKey,
    canKeepPlatformKey,
    requiredKeys,
    changedLlm,
    setVoicePreset,
    setPlatformKey: (platformKey: string) => edit({ platformKey }),
    setSttProvider: (sttProvider: string) => edit({ sttProvider, sttKey: "" }),
    setLlmProvider,
    setLlmModel: (llmModel: string) => edit({ llmModel }),
    setTtsProvider: (ttsProvider: string) => edit({ ttsProvider, ttsKey: "" }),
    setSttKey: (sttKey: string) => edit({ sttKey }),
    setLlmKey: (llmKey: string) => edit({ llmKey }),
    setTtsKey: (ttsKey: string) => edit({ ttsKey }),
    toggleCustomMode,
    handleSave,
    handleLogout,
  };
}
