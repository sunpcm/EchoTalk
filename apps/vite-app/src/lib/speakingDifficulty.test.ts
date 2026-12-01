import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPrincipalKey } from "./auth";
import { readSpeakingDifficulty, writeSpeakingDifficulty } from "./speakingDifficulty";

describe("local speaking difficulty", () => {
  const first = getPrincipalKey({ issuer: "issuer-a", subject: "user" });
  const second = getPrincipalKey({ issuer: "issuer-b", subject: "user" });
  const third = getPrincipalKey({ issuer: "issuer-a", subject: "other" });

  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("defaults to basic and isolates issuer, subject and anonymous device scopes", () => {
    expect(readSpeakingDifficulty(first)).toBe("basic");
    writeSpeakingDifficulty(first, "advanced");
    expect(readSpeakingDifficulty(first)).toBe("advanced");
    expect(readSpeakingDifficulty(second)).toBe("basic");
    expect(readSpeakingDifficulty(third)).toBe("basic");
    expect(readSpeakingDifficulty(null)).toBe("basic");
    writeSpeakingDifficulty(second, "intermediate");
    writeSpeakingDifficulty(null, "intermediate");
    expect(readSpeakingDifficulty(first)).toBe("advanced");
    expect(readSpeakingDifficulty(second)).toBe("intermediate");
    expect(readSpeakingDifficulty(null)).toBe("intermediate");
  });

  it("falls back to basic for invalid persisted values", () => {
    writeSpeakingDifficulty(first, "advanced");
    const key = window.localStorage.key(0)!;
    window.localStorage.setItem(key, "invalid");
    expect(readSpeakingDifficulty(first)).toBe("basic");
  });

  it("remembers a current runtime choice even if storage writes fail", () => {
    const key = getPrincipalKey({ issuer: "storage-failure", subject: "user" });
    writeSpeakingDifficulty(key, "basic");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage unavailable");
    });
    writeSpeakingDifficulty(key, "advanced");
    expect(readSpeakingDifficulty(key)).toBe("advanced");
    expect(readSpeakingDifficulty(second)).toBe("basic");
  });
});
