import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UserSettingsResponse } from "@/lib/api";
import { useSettingsForm } from "./useSettingsForm";

const BASE_SETTINGS: UserSettingsResponse = {
  is_custom_mode: true,
  subscription_tier: "vip",
  theme: "warm",
  stt_provider: "deepgram",
  llm_provider: "siliconflow",
  llm_model: "backend/model",
  tts_provider: "cartesia",
  has_stt_key: false,
  has_llm_key: false,
  has_tts_key: false,
  stt_status: "unconfigured",
  llm_status: "unconfigured",
  tts_status: "unconfigured",
};

function makeSettings(overrides: Partial<UserSettingsResponse> = {}): UserSettingsResponse {
  return { ...BASE_SETTINGS, ...overrides };
}

interface SettingsProps {
  settings: UserSettingsResponse | null;
}

interface OpenSettingsProps extends SettingsProps {
  open: boolean;
}

interface RevisionSettingsProps extends SettingsProps {
  settingsHydrationRevision: number;
}

describe("useSettingsForm hydration", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const fresh = makeSettings({
    voice_preset: "custom",
    voice_revision: 0,
    subscription_tier: "free",
    stt_provider: null,
    llm_provider: null,
    llm_model: null,
    tts_provider: null,
  });
  it.each([
    [{}, "siliconflow"],
    [{ voice_revision: undefined }, "custom"],
    [{ voice_revision: 1 }, "custom"],
    [{ subscription_tier: "pro" }, "custom"],
    [{ is_custom_mode: false }, "custom"],
    [{ voice_preset: "openrouter" }, "openrouter"],
    [{ llm_model: "preserved/model" }, "custom"],
    [{ stt_provider: "deepgram" }, "custom"],
    [{ llm_provider: "openrouter" }, "custom"],
    [{ tts_provider: "cartesia" }, "custom"],
    [{ has_llm_key: true }, "custom"],
    [{ has_platform_key: true }, "custom"],
    [{ has_tts_key: true }, "custom"],
    [{ has_stt_key: true }, "custom"],
  ] as const)("only preselects SiliconFlow for an untouched free account %o", (patch, preset) => {
    const updateSettings = vi.fn();
    const { result } = renderHook(() =>
      useSettingsForm({
        open: true,
        settings: { ...fresh, ...patch },
        settingsHydrationRevision: 1,
        updateSettings,
      }),
    );
    expect(result.current.draft.voicePreset).toBe(preset);
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("uses current defaults before settings arrive and falls back from null or empty references", () => {
    const updateSettings = vi.fn(async () => ({ success: true }));
    const initialProps: SettingsProps = { settings: null };
    const { result, rerender } = renderHook(
      ({ settings }: SettingsProps) => useSettingsForm({ open: true, settings, updateSettings }),
      { initialProps },
    );

    expect(result.current.draft).toEqual({
      voicePreset: "custom",
      voiceRevision: 0,
      platformKey: "",
      isCustomMode: false,
      sttProvider: "deepgram",
      llmProvider: "siliconflow",
      llmModel: "",
      ttsProvider: "cartesia",
      sttKey: "",
      llmKey: "",
      ttsKey: "",
    });

    rerender({
      settings: makeSettings({
        stt_provider: null,
        llm_provider: "",
        llm_model: null,
        tts_provider: "",
      }),
    });

    expect(result.current.draft).toMatchObject({
      sttProvider: "deepgram",
      llmProvider: "siliconflow",
      llmModel: "",
      ttsProvider: "cartesia",
    });

    act(() => {
      result.current.setSttKey("draft-stt-key");
      result.current.setLlmKey("draft-llm-key");
      result.current.setTtsKey("draft-tts-key");
    });

    rerender({
      settings: makeSettings({
        stt_provider: "",
        llm_provider: null,
        llm_model: "",
        tts_provider: null,
        is_custom_mode: false,
      }),
    });

    expect(result.current.draft).toEqual({
      voicePreset: "custom",
      voiceRevision: 0,
      platformKey: "",
      isCustomMode: false,
      sttProvider: "deepgram",
      llmProvider: "siliconflow",
      llmModel: "",
      ttsProvider: "cartesia",
      sttKey: "",
      llmKey: "",
      ttsKey: "",
    });
  });

  it("drops all drafts on close, even if the same settings object is used on reopen", () => {
    const updateSettings = vi.fn(async () => ({ success: true }));
    const backendSettings = makeSettings({
      stt_provider: "deepgram",
      llm_provider: "openrouter",
      llm_model: "  custom/user-model:v2  ",
      tts_provider: "cartesia",
    });
    const initialProps: OpenSettingsProps = { open: true, settings: backendSettings };
    const { result, rerender } = renderHook(
      ({ open, settings }: OpenSettingsProps) =>
        useSettingsForm({ open, settings, updateSettings }),
      { initialProps },
    );

    expect(result.current.draft).toMatchObject({
      isCustomMode: true,
      sttProvider: "deepgram",
      llmProvider: "openrouter",
      llmModel: "  custom/user-model:v2  ",
      ttsProvider: "cartesia",
    });

    act(() => {
      result.current.setSttProvider("draft-stt");
      result.current.setLlmProvider("siliconflow");
      result.current.setLlmModel("draft/model");
      result.current.setTtsProvider("draft-tts");
      result.current.setSttKey("draft-stt-key");
      result.current.setLlmKey("draft-llm-key");
      result.current.setTtsKey("draft-tts-key");
    });

    rerender({ open: false, settings: backendSettings });
    expect(result.current.draft).toMatchObject({
      sttKey: "",
      llmKey: "",
      ttsKey: "",
      platformKey: "",
    });
    rerender({ open: true, settings: backendSettings });

    expect(result.current.draft).toEqual({
      voicePreset: "custom",
      voiceRevision: 0,
      platformKey: "",
      isCustomMode: true,
      sttProvider: "deepgram",
      llmProvider: "openrouter",
      llmModel: "  custom/user-model:v2  ",
      ttsProvider: "cartesia",
      sttKey: "",
      llmKey: "",
      ttsKey: "",
    });
  });

  it("preserves provider state and key drafts for a theme-only settings clone at the same revision", () => {
    const updateSettings = vi.fn(async () => ({ success: true }));
    const initialProps: RevisionSettingsProps = {
      settings: makeSettings({
        is_custom_mode: false,
        theme: "warm",
      }),
      settingsHydrationRevision: 7,
    };
    const { result, rerender } = renderHook(
      ({ settings, settingsHydrationRevision }: RevisionSettingsProps) =>
        useSettingsForm({
          open: true,
          settings,
          settingsHydrationRevision,
          updateSettings,
        }),
      { initialProps },
    );

    act(() => {
      result.current.toggleCustomMode();
      result.current.setLlmProvider("openrouter");
      result.current.setLlmKey("draft-value");
    });

    rerender({
      settings: makeSettings({
        is_custom_mode: false,
        theme: "cool",
      }),
      settingsHydrationRevision: 7,
    });

    expect(result.current.draft).toMatchObject({
      isCustomMode: true,
      llmProvider: "openrouter",
      llmKey: "draft-value",
    });
  });

  it("rehydrates an authoritative settings snapshot when the hydration revision advances", () => {
    const updateSettings = vi.fn(async () => ({ success: true }));
    const initialProps: RevisionSettingsProps = {
      settings: makeSettings({
        is_custom_mode: false,
        llm_provider: "siliconflow",
        theme: "warm",
      }),
      settingsHydrationRevision: 11,
    };
    const { result, rerender } = renderHook(
      ({ settings, settingsHydrationRevision }: RevisionSettingsProps) =>
        useSettingsForm({
          open: true,
          settings,
          settingsHydrationRevision,
          updateSettings,
        }),
      { initialProps },
    );

    act(() => {
      result.current.toggleCustomMode();
      result.current.setLlmProvider("openrouter");
      result.current.setLlmKey("draft-value");
    });

    rerender({
      settings: makeSettings({
        is_custom_mode: false,
        llm_provider: "deepgram",
        theme: "cool",
      }),
      settingsHydrationRevision: 12,
    });

    expect(result.current.draft).toMatchObject({
      isCustomMode: false,
      llmProvider: "deepgram",
      llmKey: "",
    });
  });
});
