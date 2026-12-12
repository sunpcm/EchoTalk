import { zhCN } from "@/i18n/zh-CN";
import type { UserSettingsResponse } from "@/lib/api";
import type { VoicePreset } from "./settingsPayload";

const t = zhCN.settings;
const presets = ["siliconflow", "openrouter", "custom"] as const;

interface SettingsVoicePlanProps {
  preset: VoicePreset;
  onChange: (value: VoicePreset) => void;
  disabled: boolean;
  hasKey: boolean;
  status: UserSettingsResponse["platform_status"];
  platformKey: string;
  onKeyChange: (value: string) => void;
  replacesPlatform: boolean;
}

export function SettingsVoicePlan({
  preset,
  onChange,
  disabled,
  hasKey,
  status,
  platformKey,
  onKeyChange,
  replacesPlatform,
}: SettingsVoicePlanProps) {
  const pending = !!platformKey.trim();
  const canKeepKey = hasKey && status === "verified";
  const verified = !disabled && !pending && canKeepKey;
  const failed = !disabled && !pending && hasKey && status === "error";

  function keyStatus() {
    if (disabled) return t.saving;
    if (pending) return t.pending;
    if (verified) return t.accountVerified;
    if (failed) return t.statusError;
    return hasKey ? t.savedUnverified : t.statusUnconfigured;
  }

  return (
    <section aria-labelledby="voice-plan-title" className="min-w-0 space-y-3">
      <h3 id="voice-plan-title" className="text-text-default text-sm font-semibold">
        {t.planTitle}
      </h3>
      <div role="radiogroup" aria-labelledby="voice-plan-title" className="grid gap-2">
        {presets.map((value) => {
          const active = value === preset;
          return (
            <label
              key={value}
              className={`has-[:focus-visible]:ring-accent relative flex min-h-[48px] min-w-0 items-center gap-3 rounded-xl border px-3 py-2 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-offset-2 ${
                active
                  ? "bg-accent-soft-bg border-accent text-accent-soft-text"
                  : "border-control-border bg-surface text-text-default"
              }`}
            >
              <input
                type="radio"
                name="voice-preset"
                value={value}
                checked={active}
                disabled={disabled}
                tabIndex={active ? 0 : -1}
                aria-label={t.plans[value]}
                aria-describedby={`voice-summary-${value}`}
                onChange={() => onChange(value)}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-wait"
              />
              <span
                aria-hidden="true"
                className={`size-4 shrink-0 rounded-full border ${active ? "border-accent border-[5px]" : "border-control-border"}`}
              />
              <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-2 gap-y-1 [overflow-wrap:anywhere]">
                <span className="text-sm font-semibold">{t.plans[value]}</span>
                <span id={`voice-summary-${value}`} className="text-xs">
                  {value === "custom" ? t.customSummary : t.singleSummary}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      {preset === "custom" ? (
        <p className="text-text-muted text-xs leading-relaxed">
          {t.customDesc}
          {replacesPlatform && <strong className="text-text-default">{t.switchToCustom}</strong>}
        </p>
      ) : (
        <div className="space-y-3">
          <p className="text-text-muted text-sm leading-relaxed">{t.singleDesc[preset]}</p>
          <p className="text-text-muted text-xs leading-relaxed">{t.billing}</p>
          <div className="bg-surface border-border-default space-y-2 rounded-xl border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="platform-key-input"
                className="text-text-default text-sm font-medium [overflow-wrap:anywhere]"
              >
                {t.plans[preset]} {t.platformKey}
              </label>
              <span
                id="platform-key-status"
                aria-live="polite"
                className={`rounded-full px-2 py-1 text-xs ${verified ? "bg-success-bg text-success-text" : failed ? "bg-danger-bg text-danger-text" : "bg-surface-alt text-text-muted"}`}
              >
                {keyStatus()}
              </span>
            </div>
            <input
              key={preset}
              id="platform-key-input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              disabled={disabled}
              required={!canKeepKey}
              aria-describedby="platform-key-status platform-key-hint platform-verification"
              value={platformKey}
              onChange={(event) => onKeyChange(event.target.value)}
              placeholder={canKeepKey ? t.apiKeyConfiguredPlaceholder : t.apiKeyPlaceholder}
              className="border-control-border bg-bg text-text-default focus:ring-accent min-h-[44px] w-full min-w-0 rounded-lg border px-3 py-2 text-base outline-none focus:ring-2"
            />
            <p className="text-text-muted text-xs leading-relaxed" id="platform-key-hint">
              {canKeepKey ? t.samePlatform : hasKey ? t.replacePlatform : t.platformRequired}
            </p>
            <p className="text-text-muted text-xs leading-relaxed" id="platform-verification">
              {t.verification}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
