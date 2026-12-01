/** 本机口语难度偏好；已认证账号使用独立的 issuer/subject 作用域。 */
import type { components } from "./api.generated";

export type SpeakingDifficulty = NonNullable<
  components["schemas"]["SessionCreate"]["speaking_difficulty"]
>;
export const SPEAKING_DIFFICULTIES = [
  "basic",
  "intermediate",
  "advanced",
] as const satisfies readonly SpeakingDifficulty[];
export const DEFAULT_SPEAKING_DIFFICULTY: SpeakingDifficulty = "basic";

const storagePrefix = "echotalk.speaking-difficulty:";
const memory = new Map<string, SpeakingDifficulty>();

export function isSpeakingDifficulty(value: unknown): value is SpeakingDifficulty {
  return value === "basic" || value === "intermediate" || value === "advanced";
}

export function readSpeakingDifficulty(principalKey: string | null): SpeakingDifficulty {
  const key = storagePrefix + (principalKey ?? "device");
  const cached = memory.get(key);
  if (cached !== undefined) return cached;
  try {
    const value = window.localStorage.getItem(key);
    if (isSpeakingDifficulty(value)) return value;
  } catch {
    // 隐私模式或系统限制时仍可在当前运行期使用。
  }
  return DEFAULT_SPEAKING_DIFFICULTY;
}

export function writeSpeakingDifficulty(
  principalKey: string | null,
  difficulty: SpeakingDifficulty,
): void {
  const key = storagePrefix + (principalKey ?? "device");
  try {
    window.localStorage.setItem(key, difficulty);
    memory.delete(key);
  } catch {
    // 仍保留本次运行期的选择，不阻断课程启动。
    memory.set(key, difficulty);
  }
}
