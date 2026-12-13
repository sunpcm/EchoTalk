import { zhCN } from "./zh-CN";
import { formatTitle } from "@/utils/format";

const t = zhCN.activeSessions;
const titles = new Map([
  ["yesterdays_trip", "Yesterday’s Trip"],
  ["a_friends_routine", "A Friend’s Routine"],
  ["a_colleagues_schedule", "A Colleague’s Schedule"],
]);

export function getScenarioLabels(scenarioName: string) {
  const englishTitle = titles.get(scenarioName) ?? formatTitle(scenarioName);
  const hasLocalizedTitle = Object.prototype.hasOwnProperty.call(
    zhCN.dashboard.scenarioTitles,
    scenarioName,
  );

  return {
    englishTitle,
    hasLocalizedTitle,
    displayTitle: hasLocalizedTitle
      ? zhCN.dashboard.scenarioTitles[scenarioName as keyof typeof zhCN.dashboard.scenarioTitles]
      : englishTitle,
  };
}

export function resolveModeLabel(mode: string | null | undefined): string {
  if (mode && Object.prototype.hasOwnProperty.call(t.modes, mode)) {
    const label = t.modes[mode as keyof typeof t.modes];
    if (typeof label === "string" && label.length > 0) {
      return label;
    }
  }
  return t.unknownMode;
}

export function formatStartedAt(startedAt: string): string {
  try {
    const d = new Date(startedAt);
    if (isNaN(d.getTime())) return startedAt;
    return d.toLocaleString("zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return startedAt;
  }
}
