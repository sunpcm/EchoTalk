/**
 * 设置抽屉公共入口。
 * 负责 store 接线、打开时加载和行为模块组装。
 */

import { useLayoutEffect, useRef } from "react";
import { useSettingsStore } from "@/store/settings";
import { zhCN } from "@/i18n/zh-CN";
import { getAuthMode } from "@/lib/auth";
import { SettingsVoicePlan } from "./SettingsVoicePlan";
import { SettingsAppearance } from "./SettingsAppearance";
import { SettingsProviderFields } from "./SettingsProviderFields";
import { SettingsDiagnostics } from "./SettingsDiagnostics";
import { useSettingsDialog } from "./useSettingsDialog";
import { useSettingsForm } from "./useSettingsForm";

const t = zhCN.settings;

interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
}

export function SettingsDrawer({ open, onClose }: SettingsDrawerProps) {
  const {
    settings,
    settingsHydrationRevision,
    loading,
    saving,
    voiceReloadReason,
    error,
    fetchSettings,
    updateSettings,
  } = useSettingsStore();
  const theme = useSettingsStore((state) => state.theme);
  const setTheme = useSettingsStore((state) => state.setTheme);

  const form = useSettingsForm({
    open,
    settings: voiceReloadReason ? null : settings,
    settingsHydrationRevision,
    updateSettings,
  });
  const {
    dialogRef,
    closeButtonRef,
    scrollContainerRef,
    handleDialogClick,
    handleKeyDown,
    handleCancel,
  } = useSettingsDialog({ open, onClose });

  // 每次打开只刷新一次。若正在保存，等 PUT 返回或超时后再读，禁止并行读旧值。
  const refreshOnOpen = useRef(true);
  useLayoutEffect(() => {
    if (!open) {
      refreshOnOpen.current = true;
    } else if (refreshOnOpen.current && !saving) {
      refreshOnOpen.current = false;
      void fetchSettings();
    }
  }, [fetchSettings, open, saving]);

  const reloadMessage =
    voiceReloadReason === "conflict"
      ? t.voiceConflict
      : voiceReloadReason === "unknown"
        ? t.voiceUnknown
        : t.loadError;

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-drawer-title"
      onClick={handleDialogClick}
      onKeyDown={handleKeyDown}
      onCancel={handleCancel}
      className="settings-drawer bg-bg fixed inset-y-0 right-0 z-50 m-0 ml-auto flex h-full max-h-none w-full max-w-sm animate-[slideInRight_0.25s_ease-out] flex-col border-0 p-0 shadow-xl"
      style={{
        height: "100dvh",
        maxHeight: "100dvh",
        paddingTop: "max(0px, env(safe-area-inset-top))",
        paddingBottom: "max(0px, env(safe-area-inset-bottom))",
        paddingLeft: "max(0px, env(safe-area-inset-left))",
        paddingRight: "max(0px, env(safe-area-inset-right))",
      }}
    >
      <div className="border-border-default bg-bg sticky top-0 z-20 flex shrink-0 items-center justify-between border-b px-6 py-3">
        <h2 id="settings-drawer-title" className="text-text-default text-lg font-semibold">
          {t.drawerTitle}
        </h2>
        <button
          ref={closeButtonRef}
          type="button"
          onClick={onClose}
          className="text-text-faint hover:bg-surface-alt hover:text-text-default focus-visible:ring-accent flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg p-2.5 transition-colors focus-visible:ring-2 focus-visible:outline-none"
          title={t.close}
          aria-label={t.closeAriaLabel || t.close}
        >
          <svg className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
            <path d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z" />
          </svg>
        </button>
      </div>

      {!voiceReloadReason && form.toastError && (
        <div
          role="alert"
          className="bg-danger-bg ring-danger-border mx-6 mt-3 shrink-0 rounded-lg p-4 shadow-lg ring-1"
        >
          <div className="flex gap-3">
            <svg className="text-danger h-5 w-5 shrink-0" viewBox="0 0 20 20" fill="currentColor">
              <path
                fillRule="evenodd"
                d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.28 7.22a.75.75 0 00-1.06 1.06L8.94 10l-1.72 1.72a.75.75 0 101.06 1.06L10 11.06l1.72 1.72a.75.75 0 101.06-1.06L11.06 10l1.72-1.72a.75.75 0 00-1.06-1.06L10 8.94 8.28 7.22z"
                clipRule="evenodd"
              />
            </svg>
            <p className="text-danger-text text-sm font-medium">{form.toastError}</p>
          </div>
        </div>
      )}

      <div
        ref={scrollContainerRef}
        className="flex-1 scroll-py-1 space-y-6 overflow-x-visible overflow-y-auto px-6 py-6"
      >
        <SettingsAppearance theme={theme} onThemeChange={setTheme} />

        <hr className="border-border-default" />

        {loading && (
          <div className="flex items-center justify-center py-8">
            <div className="border-accent h-6 w-6 animate-spin rounded-full border-2 border-t-transparent" />
          </div>
        )}

        {!loading && (voiceReloadReason || (!settings && error)) && (
          <div className="space-y-3">
            <p role="alert" className="bg-danger-bg text-danger-text rounded-lg p-3 text-sm">
              {reloadMessage}
            </p>
            <button
              type="button"
              onClick={() => void fetchSettings()}
              disabled={saving}
              className="bg-accent text-accent-contrast focus-visible:ring-accent min-h-[44px] w-full rounded-lg px-4 py-2 text-sm font-medium focus-visible:ring-2 focus-visible:ring-offset-2"
            >
              {t.reloadSettings}
            </button>
          </div>
        )}
        {!loading && !voiceReloadReason && settings && (
          <>
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-text-default text-sm font-medium">{t.customModeLabel}</p>
                <p className="text-text-muted text-xs">{t.customModeDesc}</p>
              </div>
              <button
                type="button"
                role="switch"
                disabled={saving}
                aria-checked={form.draft.isCustomMode}
                aria-label={t.customModeLabel}
                onClick={form.toggleCustomMode}
                className="focus-visible:ring-accent relative inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-full p-2 transition-colors focus-visible:ring-2 focus-visible:outline-none"
              >
                <span
                  className={`relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors ${
                    form.draft.isCustomMode ? "bg-accent" : "bg-border-default"
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 translate-y-0.5 rounded-full bg-white shadow transition-transform ${
                      form.draft.isCustomMode ? "translate-x-5.5" : "translate-x-0.5"
                    }`}
                  />
                </span>
              </button>
            </div>

            {form.draft.isCustomMode ? (
              <SettingsVoicePlan
                preset={form.draft.voicePreset}
                onChange={form.setVoicePreset}
                platformKey={form.draft.platformKey}
                onKeyChange={form.setPlatformKey}
                hasKey={form.hasPlatformKey}
                canKeepKey={form.canKeepPlatformKey}
                status={settings.platform_status}
                replacesPlatform={!!settings.has_platform_key}
                disabled={saving}
              />
            ) : (
              <div className="bg-surface-alt space-y-1 rounded-xl p-3">
                <h3 className="text-text-default text-sm font-semibold">{t.managed}</h3>
                <p className="text-text-muted text-xs leading-relaxed">{t.managedDesc}</p>
              </div>
            )}

            {form.draft.voicePreset === "custom" && (
              <SettingsProviderFields
                disabled={saving || !form.draft.isCustomMode}
                requiredKeys={form.requiredKeys}
                changedLlm={form.changedLlm}
                settings={settings}
                sttProvider={form.draft.sttProvider}
                llmProvider={form.draft.llmProvider}
                llmModel={form.draft.llmModel}
                ttsProvider={form.draft.ttsProvider}
                sttKey={form.draft.sttKey}
                llmKey={form.draft.llmKey}
                ttsKey={form.draft.ttsKey}
                onSttProviderChange={form.setSttProvider}
                onLlmProviderChange={form.setLlmProvider}
                onLlmModelChange={form.setLlmModel}
                onTtsProviderChange={form.setTtsProvider}
                onSttKeyChange={form.setSttKey}
                onLlmKeyChange={form.setLlmKey}
                onTtsKeyChange={form.setTtsKey}
              />
            )}

            <button
              type="button"
              onClick={() => void form.handleSave()}
              disabled={saving}
              className="bg-accent text-accent-contrast hover:bg-accent-hover flex min-h-[44px] w-full items-center justify-center rounded-lg px-4 py-2.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? t.saving : t.save}
            </button>

            {form.saveSuccess && (
              <p role="status" className="text-success-text text-center text-sm">
                {t.saveSuccess}
              </p>
            )}
          </>
        )}
        <hr className="border-border-default" />
        <SettingsDiagnostics />

        {getAuthMode() === "oidc" && (
          <button
            type="button"
            onClick={() => void form.handleLogout()}
            className="border-border-default text-text-muted hover:text-text-default flex min-h-[44px] w-full items-center justify-center rounded-lg border px-4 py-2.5 text-sm font-medium transition-colors"
          >
            {t.logout}
          </button>
        )}
      </div>
    </dialog>
  );
}
