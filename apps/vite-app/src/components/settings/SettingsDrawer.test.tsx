import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "@/lib/api";
import type { UserSettingsResponse } from "@/lib/api";
import * as authModule from "@/lib/auth";
import { zhCN } from "@/i18n/zh-CN";
import { useSettingsStore } from "@/store/settings";
import { ApiRequestTimeoutError } from "@/lib/apiRequestTimeout";
import { SettingsDrawer } from "./SettingsDrawer";
import * as settingsPayloadModule from "./settingsPayload";
import { clearDiagnosticBuffer, getDiagnosticSnapshot, logDiagnostic } from "@/lib/diagnostics";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    getUserSettings: vi.fn(),
    updateUserSettings: vi.fn(),
  };
});

vi.mock("@/lib/auth", () => ({
  beginLogout: vi.fn(async () => {}),
  getAuthMode: vi.fn(() => "invalid" as const),
  getAuthSnapshot: vi.fn(() => ({ state: "anonymous" as const, principal: null })),
  getAuthRevision: vi.fn(() => 1),
  subscribeAuthSnapshot: vi.fn(() => () => {}),
  arePrincipalsEqual: vi.fn(
    (
      left: { issuer: string; subject: string } | null,
      right: { issuer: string; subject: string } | null,
    ) => left?.issuer === right?.issuer && left?.subject === right?.subject,
  ),
}));

const t = zhCN.settings;

type UpdateResult = { success: boolean; error?: string };
type SettingsStoreState = ReturnType<typeof useSettingsStore.getState>;

const DEFAULT_SETTINGS: UserSettingsResponse = {
  is_custom_mode: true,
  subscription_tier: "vip",
  theme: "warm",
  stt_provider: "deepgram",
  llm_provider: "siliconflow",
  llm_model: "test-model-1",
  tts_provider: "cartesia",
  has_stt_key: true,
  has_llm_key: false,
  has_tts_key: false,
  stt_status: "verified",
  llm_status: "unconfigured",
  tts_status: "unconfigured",
};

function makeSettings(overrides: Partial<UserSettingsResponse> = {}): UserSettingsResponse {
  return { ...DEFAULT_SETTINGS, ...overrides };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function installStore(
  settings: UserSettingsResponse | null,
  overrides: Partial<SettingsStoreState> = {},
) {
  const fetchSettings = vi.fn().mockResolvedValue(undefined);
  const updateSettings = vi.fn().mockResolvedValue({ success: true });

  useSettingsStore.setState({
    settings,
    loading: false,
    saving: false,
    error: null,
    theme: "warm",
    fetchSettings,
    updateSettings,
    ...overrides,
  });

  const installed = useSettingsStore.getState();
  return {
    fetchSettings: installed.fetchSettings,
    updateSettings: installed.updateSettings,
  };
}

async function resolveDeferred<T>(pending: ReturnType<typeof deferred<T>>, value: T) {
  await act(async () => {
    pending.resolve(value);
    await pending.promise;
  });
}

async function rejectDeferred<T>(pending: ReturnType<typeof deferred<T>>, reason: Error) {
  await act(async () => {
    pending.reject(reason);
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("SettingsDrawer Component", () => {
  let originalShowModal: typeof HTMLDialogElement.prototype.showModal;
  let originalClose: typeof HTMLDialogElement.prototype.close;
  let originalFetchSettings: SettingsStoreState["fetchSettings"];
  let originalUpdateSettings: SettingsStoreState["updateSettings"];

  beforeEach(() => {
    const store = useSettingsStore.getState();
    originalFetchSettings = store.fetchSettings;
    originalUpdateSettings = store.updateSettings;

    originalShowModal = HTMLDialogElement.prototype.showModal;
    originalClose = HTMLDialogElement.prototype.close;

    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
      this.open = true;
    });
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
      this.open = false;
    });

    vi.clearAllMocks();
    vi.mocked(authModule.getAuthMode).mockReset().mockReturnValue("invalid");
    vi.mocked(authModule.getAuthSnapshot).mockReset().mockReturnValue({
      state: "anonymous",
      principal: null,
    });
    vi.mocked(authModule.getAuthRevision).mockReset().mockReturnValue(1);
    vi.mocked(authModule.beginLogout).mockReset().mockResolvedValue(undefined);
    vi.mocked(authModule.arePrincipalsEqual).mockImplementation(
      (left, right) => left?.issuer === right?.issuer && left?.subject === right?.subject,
    );

    localStorage.clear();
    document.body.style.overflow = "";
    useSettingsStore.getState().reset();
    clearDiagnosticBuffer();
    installStore(makeSettings());
  });

  afterEach(() => {
    cleanup();
    clearDiagnosticBuffer();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();

    HTMLDialogElement.prototype.showModal = originalShowModal;
    HTMLDialogElement.prototype.close = originalClose;

    useSettingsStore.setState({
      fetchSettings: originalFetchSettings,
      updateSettings: originalUpdateSettings,
    });
    useSettingsStore.getState().reset();
    document.body.style.overflow = "";
    localStorage.clear();
  });

  it("does not render when open is false", () => {
    const { fetchSettings } = installStore(makeSettings());

    render(<SettingsDrawer open={false} onClose={vi.fn()} />);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchSettings).not.toHaveBeenCalled();
  });

  it("keeps diagnostics independent from provider drafts, saving, loading, and dialog lifetime", async () => {
    const diagnosticText = t.diagnostics;
    const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { fetchSettings, updateSettings } = installStore(makeSettings());
    const { rerender } = render(<SettingsDrawer open={true} onClose={vi.fn()} />);
    try {
      const key = screen.getByLabelText(t.apiKey, { selector: "#llm-key-input" });
      fireEvent.change(key, { target: { value: "synthetic-draft-key-canary" } });
      act(() => {
        logDiagnostic("api_http_failed", { status: 503 });
      });
      expect(writeText).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: diagnosticText.copy }));
      });
      expect(screen.getByRole("status")).toHaveTextContent(diagnosticText.copied);
      expect(writeText.mock.calls[0][0]).not.toContain("synthetic-draft-key-canary");
      fireEvent.click(screen.getByRole("button", { name: diagnosticText.clear }));
      expect(getDiagnosticSnapshot()).toEqual([]);
      expect(key).toHaveValue("synthetic-draft-key-canary");
      expect(fetchSettings).toHaveBeenCalledTimes(1);
      expect(updateSettings).not.toHaveBeenCalled();
      expect(HTMLDialogElement.prototype.showModal).toHaveBeenCalledTimes(1);
      act(() => {
        useSettingsStore.setState({ loading: true });
      });
      expect(screen.getByRole("region", { name: diagnosticText.title })).toBeInTheDocument();
      act(() => {
        useSettingsStore.setState({ loading: false });
      });
      rerender(<SettingsDrawer open={false} onClose={vi.fn()} />);
      rerender(<SettingsDrawer open={true} onClose={vi.fn()} />);
      expect(screen.getByRole("status")).toBeEmptyDOMElement();
      expect(screen.getByLabelText(t.apiKey, { selector: "#llm-key-input" })).toHaveValue("");
      expect(updateSettings).not.toHaveBeenCalled();
    } finally {
      if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("renders the accessible native modal, locks scroll, and restores it on unmount", () => {
    const { unmount } = render(<SettingsDrawer open={true} onClose={vi.fn()} />);

    const dialog = screen.getByRole("dialog", { name: t.drawerTitle });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("aria-labelledby", "settings-drawer-title");
    expect(HTMLDialogElement.prototype.showModal).toHaveBeenCalledTimes(1);
    expect(document.body.style.overflow).toBe("hidden");

    // nearest 对齐时，滚动区要为输入框焦点环和亚像素取整留出空间。
    const input = screen.getByLabelText(t.apiKey, { selector: "#stt-key-input" });
    expect(input.closest(".overflow-y-auto")).toHaveClass("scroll-py-1");

    unmount();

    expect(document.body.style.overflow).toBe("");
    expect(HTMLDialogElement.prototype.close).toHaveBeenCalledTimes(1);
  });

  it("closes from the close button", () => {
    const onClose = vi.fn();
    render(<SettingsDrawer open={true} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: t.closeAriaLabel || t.close }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("runs dialog lifecycle only on open transitions and keeps the draft across theme changes only until close", () => {
    const settings = makeSettings();
    const { fetchSettings, updateSettings } = installStore(settings);
    const { rerender } = render(<SettingsDrawer open={true} onClose={vi.fn()} />);

    const llmKeyInput = screen.getByLabelText(t.apiKey, { selector: "#llm-key-input" });
    fireEvent.change(llmKeyInput, { target: { value: "draft-key" } });

    act(() => {
      useSettingsStore.getState().setTheme("dark");
    });
    rerender(<SettingsDrawer open={true} onClose={vi.fn()} />);

    expect(HTMLDialogElement.prototype.showModal).toHaveBeenCalledTimes(1);
    expect(llmKeyInput).toHaveValue("draft-key");
    expect(screen.getByRole("radio", { name: `${t.themeDark}${t.themeTitle}` })).toBeChecked();

    rerender(<SettingsDrawer open={false} onClose={vi.fn()} />);
    expect(screen.queryByRole("dialog")).toBeNull();

    rerender(<SettingsDrawer open={true} onClose={vi.fn()} />);

    expect(HTMLDialogElement.prototype.showModal).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText(t.apiKey, { selector: "#llm-key-input" })).toHaveValue("");
    expect(fetchSettings).toHaveBeenCalledTimes(2);
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("preserves provider defaults, order, status, theme local-first behavior and free-account constraint", () => {
    const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});
    const { updateSettings } = installStore(
      makeSettings({
        subscription_tier: "free",
        is_custom_mode: true,
        stt_provider: null,
        llm_provider: "openrouter",
        llm_status: "error",
        tts_provider: null,
      }),
    );

    render(<SettingsDrawer open={true} onClose={vi.fn()} />);

    const sttSelect = screen.getByLabelText(t.sttProvider);
    const llmSelect = screen.getByLabelText(t.llmProvider);
    const ttsSelect = screen.getByLabelText(t.ttsProvider);

    expect(sttSelect).toHaveValue("deepgram");
    expect(llmSelect).toHaveValue("openrouter");
    expect(ttsSelect).toHaveValue("cartesia");
    expect(Array.from(sttSelect.querySelectorAll("option")).map((option) => option.value)).toEqual([
      "deepgram",
    ]);
    expect(Array.from(sttSelect.querySelectorAll("option")).map((option) => option.text)).toEqual([
      "Deepgram",
    ]);
    expect(Array.from(llmSelect.querySelectorAll("option")).map((option) => option.value)).toEqual([
      "siliconflow",
      "openrouter",
    ]);
    expect(Array.from(llmSelect.querySelectorAll("option")).map((option) => option.text)).toEqual([
      "SiliconFlow",
      "OpenRouter",
    ]);
    expect(Array.from(ttsSelect.querySelectorAll("option")).map((option) => option.value)).toEqual([
      "cartesia",
    ]);
    expect(Array.from(ttsSelect.querySelectorAll("option")).map((option) => option.text)).toEqual([
      "Cartesia",
    ]);
    expect(screen.getByText(t.statusVerified)).toBeInTheDocument();
    expect(screen.getByText(t.statusError)).toBeInTheDocument();
    expect(screen.getByText(t.statusUnconfigured)).toBeInTheDocument();
    expect(screen.getByLabelText(t.apiKey, { selector: "#stt-key-input" })).toHaveAttribute(
      "placeholder",
      t.apiKeyConfiguredPlaceholder,
    );

    fireEvent.click(screen.getByRole("switch", { name: t.customModeLabel }));
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("switch", { name: t.customModeLabel })).toBeChecked();

    const coolThemeRadio = screen.getByRole("radio", { name: `${t.themeCool}${t.themeTitle}` });
    expect(coolThemeRadio).toHaveClass("focus-visible:ring-2", "focus-visible:ring-accent");
    fireEvent.click(coolThemeRadio);
    expect(screen.getByRole("radio", { name: `${t.themeCool}${t.themeTitle}` })).toBeChecked();
    expect(useSettingsStore.getState().theme).toBe("cool");
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("hydrates provider and free-text model values when the settings reference changes", () => {
    installStore(
      makeSettings({
        stt_provider: null,
        llm_provider: null,
        llm_model: null,
        tts_provider: null,
      }),
    );
    const { rerender } = render(<SettingsDrawer open={true} onClose={vi.fn()} />);

    expect(screen.getByLabelText(t.sttProvider)).toHaveValue("deepgram");
    expect(screen.getByLabelText(t.llmProvider)).toHaveValue("siliconflow");
    expect(screen.getByLabelText(t.ttsProvider)).toHaveValue("cartesia");
    expect(screen.getByLabelText(t.llmModel)).toHaveValue("");

    act(() => {
      useSettingsStore.setState({
        settings: makeSettings({
          stt_provider: "deepgram",
          llm_provider: "openrouter",
          llm_model: "custom/user-model",
          tts_provider: "cartesia",
        }),
        settingsHydrationRevision: useSettingsStore.getState().settingsHydrationRevision + 1,
      });
    });
    rerender(<SettingsDrawer open={true} onClose={vi.fn()} />);

    expect(screen.getByLabelText(t.sttProvider)).toHaveValue("deepgram");
    expect(screen.getByLabelText(t.llmProvider)).toHaveValue("openrouter");
    expect(screen.getByLabelText(t.ttsProvider)).toHaveValue("cartesia");
    expect(screen.getByLabelText(t.llmModel)).toHaveValue("custom/user-model");
  });

  it("uses buildSettingsUpdate and passes the exact custom-mode payload", async () => {
    const pending = deferred<UpdateResult>();
    const llmKeyDraft = "  llm-draft-value  ";
    const { updateSettings } = installStore(makeSettings(), {
      updateSettings: vi.fn(() => pending.promise),
    });
    const buildSpy = vi.spyOn(settingsPayloadModule, "buildSettingsUpdate");

    render(<SettingsDrawer open={true} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(t.apiKey, { selector: "#llm-key-input" }), {
      target: { value: llmKeyDraft },
    });
    fireEvent.click(screen.getByRole("button", { name: t.save }));

    expect(buildSpy).toHaveBeenCalledTimes(1);
    expect(buildSpy).toHaveBeenCalledWith({
      voicePreset: "custom",
      voiceRevision: 0,
      platformKey: "",
      isCustomMode: true,
      sttProvider: "deepgram",
      llmProvider: "siliconflow",
      llmModel: "test-model-1",
      ttsProvider: "cartesia",
      sttKey: "",
      llmKey: llmKeyDraft,
      ttsKey: "",
    });
    expect(updateSettings).toHaveBeenCalledWith({
      is_custom_mode: true,
      voice_revision: 0,
      voice_preset: "custom",
      stt_provider: "deepgram",
      llm_provider: "siliconflow",
      tts_provider: "cartesia",
      llm_model: "test-model-1",
      llm_key: llmKeyDraft.trim(),
    });
    expect(updateSettings).toHaveBeenCalledTimes(1);

    await resolveDeferred(pending, { success: true });
  });

  it("sends the managed mode and defaults a missing voice revision to zero", () => {
    const { updateSettings } = installStore(makeSettings({ is_custom_mode: false }));

    render(<SettingsDrawer open={true} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: t.save }));

    expect(updateSettings).toHaveBeenCalledWith({ is_custom_mode: false, voice_revision: 0 });
  });

  it("gives every repeated error its own full three-second timer", async () => {
    vi.useFakeTimers();
    const first = deferred<UpdateResult>();
    const second = deferred<UpdateResult>();
    installStore(makeSettings(), {
      updateSettings: vi
        .fn()
        .mockImplementationOnce(() => first.promise)
        .mockImplementationOnce(() => second.promise),
    });

    render(<SettingsDrawer open={true} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: t.save }));
    await resolveDeferred(first, { success: false, error: "first-error" });
    expect(screen.getByText(t.saveError)).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1000);
    });

    fireEvent.click(screen.getByRole("button", { name: t.save }));
    await resolveDeferred(second, { success: false, error: "second-error" });
    expect(screen.getByText(t.saveError)).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(2999);
    });
    expect(screen.getByText(t.saveError)).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText(t.saveError)).toBeNull();
  });

  it("keeps the current success notice for two seconds", async () => {
    vi.useFakeTimers();
    const pending = deferred<UpdateResult>();
    installStore(makeSettings(), { updateSettings: vi.fn(() => pending.promise) });

    render(<SettingsDrawer open={true} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: t.save }));
    await resolveDeferred(pending, { success: true });
    expect(screen.getByText(t.saveSuccess)).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1999);
    });
    expect(screen.getByText(t.saveSuccess)).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText(t.saveSuccess)).toBeNull();
  });

  it("preserves custom mode, provider controls and key draft after a deferred theme-only response settles", async () => {
    vi.useFakeTimers();
    vi.mocked(authModule.getAuthSnapshot).mockReturnValue({
      state: "authenticated",
      principal: { issuer: "urn:echotalk:auth:dev", subject: "settings-user" },
    });
    installStore(
      makeSettings({
        is_custom_mode: false,
        stt_provider: "deepgram",
        llm_provider: "siliconflow",
        llm_model: "",
        tts_provider: "cartesia",
        has_llm_key: false,
      }),
    );
    const pending = deferred<UserSettingsResponse>();
    const updateUserSettings = vi
      .mocked(api.updateUserSettings)
      .mockReturnValueOnce(pending.promise);

    render(<SettingsDrawer open={true} onClose={vi.fn()} />);

    const customModeSwitch = screen.getByRole("switch", { name: t.customModeLabel });
    fireEvent.click(customModeSwitch);
    const llmKeyInput = screen.getByLabelText(t.apiKey, { selector: "#llm-key-input" });
    fireEvent.change(llmKeyInput, { target: { value: "synthetic-draft-key" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: `${t.themeCool}${t.themeTitle}` }));
      await vi.advanceTimersByTimeAsync(300);
    });

    expect(updateUserSettings).toHaveBeenCalledWith({ theme: "cool" });
    const revisionBefore = useSettingsStore.getState().settingsHydrationRevision;

    await act(async () => {
      pending.resolve(
        makeSettings({
          is_custom_mode: false,
          theme: "cool",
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
        }),
      );
      await pending.promise;
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(customModeSwitch).toBeChecked();
    expect(llmKeyInput.closest("fieldset")).not.toBeDisabled();
    expect(llmKeyInput).toHaveValue("synthetic-draft-key");
    expect(useSettingsStore.getState().theme).toBe("cool");
    expect(revisionBefore).toEqual(expect.any(Number));
    expect(useSettingsStore.getState().settingsHydrationRevision).toBe(revisionBefore);
  });

  it.each([
    {
      name: "an old failure",
      staleResult: { success: false, error: "old-error" },
      currentResult: { success: true },
      currentText: t.saveSuccess,
      staleText: t.saveError,
    },
    {
      name: "an old success",
      staleResult: { success: true },
      currentResult: { success: false, error: "current-error" },
      currentText: t.saveError,
      staleText: t.saveSuccess,
    },
  ])(
    "ignores $name after close/reopen and lets the current save recover",
    async ({ staleResult, currentResult, currentText, staleText }) => {
      vi.useFakeTimers();
      const stale = deferred<UpdateResult>();
      const current = deferred<UpdateResult>();
      installStore(makeSettings(), {
        updateSettings: vi
          .fn()
          .mockImplementationOnce(() => stale.promise)
          .mockImplementationOnce(() => current.promise),
      });

      const { rerender } = render(<SettingsDrawer open={true} onClose={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: t.save }));

      rerender(<SettingsDrawer open={false} onClose={vi.fn()} />);
      rerender(<SettingsDrawer open={true} onClose={vi.fn()} />);

      fireEvent.click(screen.getByRole("button", { name: t.save }));
      await resolveDeferred(current, currentResult);
      expect(screen.getByText(currentText)).toBeInTheDocument();

      await resolveDeferred(stale, staleResult);
      expect(screen.getByText(currentText)).toBeInTheDocument();
      expect(screen.queryByText(staleText)).toBeNull();
    },
  );

  it("has zero local side effects when an in-flight save settles after unmount", async () => {
    vi.useFakeTimers();
    const pending = deferred<UpdateResult>();
    installStore(makeSettings(), { updateSettings: vi.fn(() => pending.promise) });

    const { unmount } = render(<SettingsDrawer open={true} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: t.save }));
    unmount();

    await resolveDeferred(pending, { success: false, error: "late-after-unmount" });

    expect(screen.queryByText("late-after-unmount")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("silently drops a current stale result and lets the next save show its own result", async () => {
    vi.useFakeTimers();
    const stale = deferred<UpdateResult>();
    const next = deferred<UpdateResult>();
    installStore(makeSettings(), {
      updateSettings: vi
        .fn()
        .mockImplementationOnce(() => stale.promise)
        .mockImplementationOnce(() => next.promise),
    });

    render(<SettingsDrawer open={true} onClose={vi.fn()} />);
    act(() => {
      vi.advanceTimersByTime(20);
    });

    fireEvent.click(screen.getByRole("button", { name: t.save }));
    await resolveDeferred(stale, { success: false, error: "stale" });

    expect(screen.queryByText("stale")).toBeNull();
    expect(screen.queryByText(t.saveError)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: t.save }));
    await resolveDeferred(next, { success: false, error: "next-error" });
    expect(screen.getByText(t.saveError)).toBeInTheDocument();
  });

  it("keeps a current logout failure until the next operation while ignoring a prior-cycle failure", async () => {
    vi.useFakeTimers();
    vi.mocked(authModule.getAuthMode).mockReturnValue("oidc");
    const staleLogout = deferred<void>();
    vi.mocked(authModule.beginLogout).mockImplementationOnce(() => staleLogout.promise);

    const { rerender } = render(<SettingsDrawer open={true} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: t.logout }));

    rerender(<SettingsDrawer open={false} onClose={vi.fn()} />);
    rerender(<SettingsDrawer open={true} onClose={vi.fn()} />);

    await rejectDeferred(staleLogout, new Error("late logout failure"));
    expect(screen.queryByText(t.logoutError)).toBeNull();

    const currentLogout = deferred<void>();
    vi.mocked(authModule.beginLogout).mockImplementationOnce(() => currentLogout.promise);
    fireEvent.click(screen.getByRole("button", { name: t.logout }));
    await rejectDeferred(currentLogout, new Error("current logout failure"));

    expect(screen.getByText(t.logoutError)).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByText(t.logoutError)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: t.save }));
    expect(screen.queryByText(t.logoutError)).toBeNull();
  });

  it("only surfaces safe load errors and prevents saving an unavailable snapshot", () => {
    installStore(null, { error: "store-error" });

    render(<SettingsDrawer open={true} onClose={vi.fn()} />);

    expect(screen.queryByText("store-error")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(t.loadError);
    expect(screen.queryByRole("button", { name: t.save })).toBeNull();
  });

  it.each([
    ["siliconflow", "openrouter"],
    ["openrouter", "siliconflow"],
  ] as const)(
    "requires a new LLM key from %s to %s and restores only the saved binding",
    async (from, to) => {
      const { updateSettings } = installStore(
        makeSettings({
          llm_provider: from,
          has_llm_key: true,
          llm_status: "verified",
          stt_status: "unconfigured",
        }),
      );
      render(<SettingsDrawer open onClose={vi.fn()} />);
      const select = screen.getByLabelText(t.llmProvider);
      const key = () => screen.getByLabelText(t.apiKey, { selector: "#llm-key-input" });
      const model = screen.getByLabelText(t.llmModel);
      const save = screen.getByRole("button", { name: t.save });
      expect(screen.getByRole("radio", { name: t.plans.custom })).toBeChecked();
      expect(key()).toHaveAttribute("placeholder", t.apiKeyConfiguredPlaceholder);
      fireEvent.change(key(), { target: { value: "unsaved-old" } });
      fireEvent.change(model, { target: { value: "unsaved/model" } });
      expect(screen.queryByText(t.statusVerified)).toBeNull();
      fireEvent.change(select, { target: { value: to } });
      expect(model).toHaveValue("");
      expect(key()).toHaveValue("");
      expect(key()).toBeRequired();
      expect(key()).toHaveAttribute("placeholder", t.apiKeyPlaceholder);
      expect(screen.queryByText(t.statusVerified)).toBeNull();
      fireEvent.change(key(), { target: { value: "   " } });
      fireEvent.click(save);
      expect(screen.getByRole("alert")).toHaveTextContent(t.newLlmRequired);
      expect(updateSettings).not.toHaveBeenCalled();
      fireEvent.change(key(), { target: { value: "unsaved-new" } });
      fireEvent.change(select, { target: { value: from } });
      expect(key()).toHaveValue("");
      expect(model).toHaveValue("test-model-1");
      expect(screen.getByText(t.statusVerified)).toBeVisible();
      expect(screen.queryByRole("alert")).toBeNull();
      fireEvent.click(save);
      expect(await screen.findByText(t.saveSuccess)).toBeVisible();
      expect(updateSettings).toHaveBeenLastCalledWith({
        is_custom_mode: true,
        voice_revision: 0,
        voice_preset: "custom",
        stt_provider: "deepgram",
        llm_provider: from,
        tts_provider: "cartesia",
        llm_model: "test-model-1",
      });
      fireEvent.change(select, { target: { value: to } });
      expect(screen.queryByText(t.saveSuccess)).toBeNull();
      fireEvent.change(key(), { target: { value: " fresh " } });
      fireEvent.click(save);
      expect(await screen.findByText(t.saveSuccess)).toBeVisible();
      expect(updateSettings).toHaveBeenLastCalledWith({
        is_custom_mode: true,
        voice_revision: 0,
        voice_preset: "custom",
        stt_provider: "deepgram",
        llm_provider: to,
        tts_provider: "cartesia",
        llm_key: "fresh",
      });
      expect(key()).toHaveValue("");
    },
  );

  it.each([
    ["siliconflow", "openrouter"],
    ["openrouter", "siliconflow"],
  ] as const)(
    "isolates %s and %s with the real store through rejected and accepted saves",
    async (from, to) => {
      vi.mocked(authModule.getAuthSnapshot).mockReturnValue({
        state: "authenticated",
        principal: { issuer: "urn:echotalk:auth:dev", subject: "settings-user" },
      });
      const initial = makeSettings({
        voice_revision: 4,
        voice_preset: from,
        has_platform_key: true,
        platform_status: "verified",
        is_custom_verified: true,
      });
      installStore(initial, { updateSettings: originalUpdateSettings });
      const update = vi
        .mocked(api.updateUserSettings)
        .mockRejectedValueOnce(
          new api.ApiError(422, t.rejected, { detail: "untrusted-synthetic-secret" }),
        )
        .mockResolvedValueOnce({ ...initial, voice_preset: to, voice_revision: 5 })
        .mockResolvedValueOnce({ ...initial, voice_preset: to, voice_revision: 6 });
      const { rerender } = render(<SettingsDrawer open onClose={vi.fn()} />);
      const choose = (preset: keyof typeof t.plans) =>
        fireEvent.click(screen.getByRole("radio", { name: t.plans[preset] }));
      const key = () => screen.getByLabelText(new RegExp(t.platformKey));
      const save = () => fireEvent.click(screen.getByRole("button", { name: t.save }));
      expect(screen.getByText(t.accountVerified)).toBeVisible();
      expect(key()).toHaveAttribute("type", "password");
      expect(key()).not.toBeRequired();
      fireEvent.change(key(), { target: { value: "unsaved-platform" } });
      expect(screen.queryByText(t.accountVerified)).toBeNull();
      choose(to);
      expect(screen.queryByText(t.accountVerified)).toBeNull();
      expect(key()).toBeRequired();
      expect(key()).toHaveValue("");
      expect(screen.queryByLabelText(t.llmModel)).toBeNull();
      save();
      expect(update).not.toHaveBeenCalled();
      expect(screen.getByRole("alert")).toHaveTextContent(t.platformRequired);
      fireEvent.change(key(), { target: { value: "untrusted-synthetic-secret" } });
      save();
      expect(await screen.findByRole("alert")).toHaveTextContent(t.rejected);
      expect(document.body).not.toHaveTextContent("untrusted-synthetic-secret");
      expect(key()).toHaveValue("");
      expect(useSettingsStore.getState().settings).toEqual(initial);
      choose(from);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByText(t.accountVerified)).toBeVisible();
      choose(to);
      fireEvent.change(key(), { target: { value: " synthetic-retry " } });
      save();
      expect(await screen.findByText(t.saveSuccess)).toBeVisible();
      expect(update).toHaveBeenLastCalledWith({
        is_custom_mode: true,
        voice_preset: to,
        voice_revision: 4,
        platform_key: "synthetic-retry",
      });
      expect(key()).toHaveValue("");
      expect(key()).not.toBeRequired();
      expect(screen.getByText(t.accountVerified)).toBeVisible();
      save();
      expect(await screen.findByText(t.saveSuccess)).toBeVisible();
      expect(update).toHaveBeenLastCalledWith({
        is_custom_mode: true,
        voice_preset: to,
        voice_revision: 5,
      });
      fireEvent.change(key(), { target: { value: "discard-on-close" } });
      rerender(<SettingsDrawer open={false} onClose={vi.fn()} />);
      rerender(<SettingsDrawer open onClose={vi.fn()} />);
      expect(key()).toHaveValue("");
      expect(update).toHaveBeenCalledTimes(3);
    },
  );

  it("requires the first platform key even when the same LLM is verified and clears hidden drafts", async () => {
    const { updateSettings } = installStore(
      makeSettings({ has_llm_key: true, llm_status: "verified" }),
    );
    render(<SettingsDrawer open onClose={vi.fn()} />);
    const choose = (preset: keyof typeof t.plans) =>
      fireEvent.click(screen.getByRole("radio", { name: t.plans[preset] }));
    const save = screen.getByRole("button", { name: t.save });
    fireEvent.change(screen.getByLabelText(t.apiKey, { selector: "#llm-key-input" }), {
      target: { value: "role-draft" },
    });
    choose("siliconflow");
    const key = screen.getByLabelText(new RegExp(t.platformKey));
    expect(key).toHaveAccessibleDescription(expect.stringContaining(t.verification));
    expect(key).toHaveValue("");
    fireEvent.change(key, { target: { value: "  " } });
    fireEvent.click(save);
    expect(updateSettings).not.toHaveBeenCalled();
    fireEvent.change(key, { target: { value: "two parts" } });
    fireEvent.click(save);
    expect(screen.getByRole("alert")).toHaveTextContent(t.invalidPlatformKey);
    expect(updateSettings).not.toHaveBeenCalled();
    fireEvent.change(key, { target: { value: "platform-draft" } });
    choose("custom");
    expect(screen.getByLabelText(t.apiKey, { selector: "#llm-key-input" })).toHaveValue("");
    fireEvent.click(save);
    expect(await screen.findByText(t.saveSuccess)).toBeVisible();
    expect(updateSettings).toHaveBeenCalledWith({
      is_custom_mode: true,
      voice_revision: 0,
      voice_preset: "custom",
      stt_provider: "deepgram",
      llm_provider: "siliconflow",
      llm_model: "test-model-1",
      tts_provider: "cartesia",
    });
  });

  it("keeps the saved platform separate when switching to managed or advanced", async () => {
    const { updateSettings } = installStore(
      makeSettings({
        voice_preset: "openrouter",
        has_platform_key: true,
        platform_status: "error",
        has_llm_key: true,
        llm_status: "verified",
        has_tts_key: true,
        tts_status: "verified",
      }),
    );
    render(<SettingsDrawer open onClose={vi.fn()} />);
    expect(screen.getByText(t.statusError)).toBeVisible();
    expect(screen.getByLabelText(new RegExp(t.platformKey))).toBeRequired();
    fireEvent.click(screen.getByRole("button", { name: t.save }));
    expect(screen.getByRole("alert")).toHaveTextContent(t.replacePlatform);
    expect(updateSettings).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(new RegExp(t.platformKey)), {
      target: { value: "discard-on-toggle" },
    });
    const toggle = screen.getByRole("switch");
    fireEvent.click(toggle);
    expect(screen.queryByLabelText(new RegExp(t.platformKey))).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t.save }));
    expect(await screen.findByText(t.saveSuccess)).toBeVisible();
    expect(updateSettings).toHaveBeenCalledWith({ is_custom_mode: false, voice_revision: 0 });
    fireEvent.click(toggle);
    expect(screen.getByLabelText(new RegExp(t.platformKey))).toHaveValue("");
    fireEvent.click(screen.getByRole("radio", { name: t.plans.custom }));
    expect(screen.getByText(t.switchToCustom)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: t.save }));
    expect(await screen.findByText(t.saveSuccess)).toBeVisible();
    expect(updateSettings).toHaveBeenLastCalledWith({
      is_custom_mode: true,
      voice_revision: 0,
      voice_preset: "custom",
      stt_provider: "deepgram",
      llm_provider: "siliconflow",
      llm_model: "test-model-1",
      tts_provider: "cartesia",
    });
  });

  it("protects the platform when the retained combination lacks verified keys", async () => {
    const { updateSettings } = installStore(
      makeSettings({
        voice_preset: "siliconflow",
        has_platform_key: true,
        platform_status: "verified",
      }),
    );
    render(<SettingsDrawer open onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: t.plans.custom }));
    const save = screen.getByRole("button", { name: t.save });
    fireEvent.click(save);
    expect(screen.getByRole("alert")).toHaveTextContent(t.missingRoles);
    expect(updateSettings).not.toHaveBeenCalled();
    for (const role of ["llm", "tts"]) {
      const key = screen.getByLabelText(t.apiKey, { selector: "#" + role + "-key-input" });
      expect(key).toBeRequired();
      fireEvent.change(key, { target: { value: "new-" + role } });
    }
    fireEvent.click(save);
    expect(await screen.findByText(t.saveSuccess)).toBeVisible();
    expect(updateSettings).toHaveBeenLastCalledWith({
      is_custom_mode: true,
      voice_revision: 0,
      voice_preset: "custom",
      stt_provider: "deepgram",
      llm_provider: "siliconflow",
      llm_model: "test-model-1",
      tts_provider: "cartesia",
      llm_key: "new-llm",
      tts_key: "new-tts",
    });
  });

  it("does not re-fetch or show an old verified badge when reopening during a save", () => {
    const { fetchSettings } = installStore(
      makeSettings({
        voice_preset: "openrouter",
        has_platform_key: true,
        platform_status: "verified",
      }),
      { saving: true },
    );
    render(<SettingsDrawer open onClose={vi.fn()} />);
    expect(fetchSettings).not.toHaveBeenCalled();
    expect(screen.queryByText(t.accountVerified)).toBeNull();
    expect(screen.getByRole("switch")).toBeDisabled();
    expect(screen.getByRole("radio", { name: t.plans.siliconflow })).toBeDisabled();
    expect(screen.getByLabelText(new RegExp(t.platformKey))).toBeDisabled();
  });

  describe("voice revision and reload recovery with the real store", () => {
    const advanced = makeSettings({
      voice_preset: "custom",
      voice_revision: 12,
      is_custom_verified: true,
      has_llm_key: true,
      llm_status: "verified",
      has_tts_key: true,
      tts_status: "verified",
    });
    const platform = {
      ...advanced,
      voice_revision: 13,
      voice_preset: "openrouter",
      has_platform_key: true,
      platform_status: "verified",
    } as const;
    const get = vi.mocked(api.getUserSettings);
    const put = vi.mocked(api.updateUserSettings);
    const save = () => screen.getByRole("button", { name: t.save });
    const reload = () => screen.getByRole("button", { name: t.reloadSettings });
    const plan = (name: keyof typeof t.plans) => screen.getByRole("radio", { name: t.plans[name] });
    const key = () => screen.getByLabelText(new RegExp(t.platformKey));

    beforeEach(() => {
      vi.mocked(authModule.getAuthSnapshot).mockReturnValue({
        state: "authenticated",
        principal: { issuer: "urn:echotalk:auth:dev", subject: "settings-user" },
      });
      get.mockReset();
      put.mockReset();
      installStore(advanced, {
        fetchSettings: originalFetchSettings,
        updateSettings: originalUpdateSettings,
      });
    });

    it("blocks a cached advanced snapshot on failed GET and only removes the platform on explicit re-selection", async () => {
      get.mockRejectedValueOnce(new Error("load-canary")).mockResolvedValueOnce(platform);
      put.mockResolvedValueOnce({ ...advanced, voice_revision: 14 });
      render(<SettingsDrawer open onClose={vi.fn()} />);
      expect(await screen.findByRole("alert")).toHaveTextContent(t.loadError);
      expect(screen.queryByRole("button", { name: t.save })).toBeNull();
      expect(screen.queryByLabelText(t.llmModel)).toBeNull();
      expect(document.body).not.toHaveTextContent("load-canary");
      expect(put).not.toHaveBeenCalled();
      fireEvent.click(reload());
      expect(await screen.findByRole("radio", { name: t.plans.openrouter })).toBeChecked();
      expect(key()).toHaveValue("");
      expect(put).not.toHaveBeenCalled();
      fireEvent.click(plan("custom"));
      expect(screen.getByText(t.switchToCustom)).toBeVisible();
      fireEvent.click(save());
      expect(await screen.findByText(t.saveSuccess)).toBeVisible();
      expect(put).toHaveBeenCalledTimes(1);
      expect(put).toHaveBeenCalledWith({
        is_custom_mode: true,
        voice_revision: 13,
        voice_preset: "custom",
        stt_provider: "deepgram",
        llm_provider: "siliconflow",
        tts_provider: "cartesia",
        llm_model: "test-model-1",
      });
    });

    it("waits for the pending PUT on reopen, then reads again before another save", async () => {
      const pending = deferred<UserSettingsResponse>();
      const refresh = deferred<UserSettingsResponse>();
      get.mockResolvedValueOnce(advanced).mockReturnValueOnce(refresh.promise);
      put.mockReturnValueOnce(pending.promise);
      const { rerender } = render(<SettingsDrawer open onClose={vi.fn()} />);
      fireEvent.click(await screen.findByRole("radio", { name: t.plans.openrouter }));
      fireEvent.change(key(), { target: { value: "lost-canary" } });
      fireEvent.click(save());
      expect(put).toHaveBeenCalledWith({
        voice_preset: "openrouter",
        is_custom_mode: true,
        platform_key: "lost-canary",
        voice_revision: 12,
      });
      rerender(<SettingsDrawer open={false} onClose={vi.fn()} />);
      rerender(<SettingsDrawer open onClose={vi.fn()} />);
      expect(get).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: t.saving })).toBeDisabled();
      await rejectDeferred(pending, new ApiRequestTimeoutError());
      expect(get).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("button", { name: t.save })).toBeNull();
      expect(put).toHaveBeenCalledTimes(1);
      await resolveDeferred(refresh, platform);
      expect(plan("openrouter")).toBeChecked();
      expect(key()).toHaveValue("");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(put).toHaveBeenCalledTimes(1);
      expect(save()).toBeEnabled();
      expect(screen.queryByText(t.switchToCustom)).toBeNull();
    });

    it.each([
      [new api.ApiError(409, "conflict-canary"), t.voiceConflict],
      [new ApiRequestTimeoutError(), t.voiceUnknown],
    ] as const)(
      "keeps recovery visible after %s, even if retrying GET fails",
      async (error, message) => {
        get
          .mockResolvedValueOnce(advanced)
          .mockRejectedValueOnce(new Error("offline"))
          .mockResolvedValueOnce(platform);
        put.mockRejectedValueOnce(error).mockResolvedValueOnce({ ...platform, voice_revision: 14 });
        render(<SettingsDrawer open onClose={vi.fn()} />);
        fireEvent.change(await screen.findByLabelText(t.llmModel), {
          target: { value: "draft/model" },
        });
        fireEvent.click(save());
        expect(await screen.findByRole("alert")).toHaveTextContent(message);
        expect(put).toHaveBeenCalledWith({
          voice_preset: "custom",
          voice_revision: 12,
          is_custom_mode: true,
          stt_provider: "deepgram",
          llm_provider: "siliconflow",
          tts_provider: "cartesia",
          llm_model: "draft/model",
        });
        expect(screen.queryByRole("button", { name: t.save })).toBeNull();
        fireEvent.click(reload());
        expect(await screen.findByRole("alert")).toHaveTextContent(t.loadError);
        expect(screen.queryByRole("button", { name: t.save })).toBeNull();
        expect(put).toHaveBeenCalledTimes(1);
        fireEvent.click(reload());
        expect(await screen.findByRole("radio", { name: t.plans.openrouter })).toBeChecked();
        expect(put).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole("alert")).toBeNull();
        fireEvent.click(save());
        expect(await screen.findByText(t.saveSuccess)).toBeVisible();
        expect(put).toHaveBeenLastCalledWith({
          voice_preset: "openrouter",
          voice_revision: 13,
          is_custom_mode: true,
        });
        expect(get).toHaveBeenCalledTimes(3);
      },
    );

    it("keeps the captured version through theme-only sync and uses the new version after managed save", async () => {
      vi.useFakeTimers();
      get.mockResolvedValueOnce(advanced);
      put
        .mockResolvedValueOnce({ ...platform, theme: "cool", voice_revision: 35 })
        .mockResolvedValueOnce({ ...advanced, is_custom_mode: false, voice_revision: 13 })
        .mockResolvedValueOnce({ ...advanced, voice_revision: 14 });
      await act(async () => {
        render(<SettingsDrawer open onClose={vi.fn()} />);
      });
      fireEvent.click(screen.getByRole("radio", { name: t.themeCool + t.themeTitle }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(put).toHaveBeenNthCalledWith(1, { theme: "cool" });
      expect(plan("custom")).toBeChecked();
      fireEvent.click(screen.getByRole("switch"));
      await act(async () => {
        fireEvent.click(save());
      });
      expect(put).toHaveBeenNthCalledWith(2, { is_custom_mode: false, voice_revision: 12 });
      fireEvent.click(screen.getByRole("switch"));
      await act(async () => {
        fireEvent.click(save());
      });
      expect(put).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({ voice_preset: "custom", voice_revision: 13 }),
      );
      expect(get).toHaveBeenCalledTimes(1);
    });
  });

  it("shows a local update instruction for an ambiguous legacy LLM key instead of the response text", async () => {
    const client = await import("@/lib/api/client");
    const settingsApi = await import("@/lib/api/settings");
    vi.spyOn(client, "request").mockRejectedValueOnce(
      new client.ApiError(422, "private-canary", {
        detail: { code: "voice_client_update_required", message: "private-canary" },
      }),
    );
    await expect(settingsApi.updateUserSettings({ llm_key: "sentinel" })).rejects.toMatchObject({
      status: 422,
      message: t.clientUpdateRequired,
      data: undefined,
    });
  });

  it.each([
    [{ platform: "auth_error" }, "平台认证失败"],
    [{ platform: "rate_limited" }, "验证请求过于频繁"],
    [{ tts: "timeout" }, "语音合成验证超时"],
    [{ stt: "network_error" }, "语音识别验证服务暂时无法连接"],
    [{ llm: "provider_error" }, "对话模型验证未完成"],
    [{ stt: "timeout", llm: "auth_error" }, "对话模型认证失败"],
    [{ other: "auth_error" }, t.rejected],
    [{ platform: "unknown-secret-canary" }, t.rejected],
  ] as const)("shows only the local validation guidance for %o", async (providers, expected) => {
    const client = await import("@/lib/api/client");
    const settingsApi = await import("@/lib/api/settings");
    vi.mocked(authModule.getAuthSnapshot).mockReturnValue({
      state: "authenticated",
      principal: { issuer: "urn:echotalk:auth:dev", subject: "settings-user" },
    });
    const original = makeSettings({ voice_preset: "siliconflow", voice_revision: 1 });
    installStore(original, { updateSettings: originalUpdateSettings });
    vi.mocked(api.updateUserSettings).mockImplementationOnce(settingsApi.updateUserSettings);
    const submit = vi.spyOn(client, "request").mockRejectedValueOnce(
      new client.ApiError(422, "unknown-secret-canary", {
        detail: { code: "provider_key_validation_failed", providers, input: "canary" },
      }),
    );
    const calls = submit.mock.calls.length;
    render(<SettingsDrawer open onClose={vi.fn()} />);
    const key = screen.getByLabelText(new RegExp(t.platformKey));
    fireEvent.change(key, { target: { value: "submitted-key-canary" } });
    fireEvent.click(screen.getByRole("button", { name: t.save }));
    expect(await screen.findByRole("alert")).toHaveTextContent(expected);
    expect(key).toHaveValue("");
    expect(document.body).not.toHaveTextContent("canary");
    expect(useSettingsStore.getState().error).not.toContain("canary");
    expect(useSettingsStore.getState().settings).toEqual(original);
    expect(submit.mock.calls.length - calls).toBe(1);
  });

  it("sanitizes rejected settings at the API boundary before the store can retain the error", async () => {
    const client = await import("@/lib/api/client");
    const settingsApi = await import("@/lib/api/settings");
    const untrusted = "mock-echo-canary";
    vi.spyOn(client, "request").mockRejectedValueOnce(
      new client.ApiError(422, untrusted, { detail: { input: untrusted } }),
    );
    await expect(
      settingsApi.updateUserSettings({
        is_custom_mode: true,
        voice_preset: "openrouter",
        platform_key: untrusted,
      }),
    ).rejects.toMatchObject({
      status: 422,
      message: t.rejected,
      data: undefined,
    });
  });

  it("renders the confirmed literal settings dialog and heading name", () => {
    render(<SettingsDrawer open={true} onClose={vi.fn()} />);

    expect(screen.getByRole("dialog", { name: "设置" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "设置" })).toBeInTheDocument();
  });
});
