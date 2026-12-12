import type { DocContext, SessionGoalBindingInput } from "@/lib/api";
import type { SpeakingDifficulty } from "@/lib/speakingDifficulty";
import {
  matchesOrigin,
  type StartupOrigin,
  type LifecyclePorts,
} from "./conversationStartupLifecycle";

export interface StartupSelection {
  readonly scenarioName: string | null;
  readonly goalBinding: SessionGoalBindingInput | null;
}

export interface StartupIntent {
  readonly mode: string;
  readonly selection: StartupSelection;
  readonly difficulty?: SpeakingDifficulty;
  readonly key: string;
  readonly origin: StartupOrigin;
  readonly documentHash?: Promise<string | null>;
  sessionId?: string;
}

export interface StartupNotice {
  readonly generation: number;
  readonly document: boolean;
  readonly outcome: "unknown" | "closed" | "conflict";
}

// 摘要与请求并行计算。返回值及其回调不捕获文档，Web 首次启动无需等待摘要。
export function fingerprint(doc: DocContext): Promise<string | null> {
  try {
    const input = JSON.stringify([doc.content_type, doc.prompt, doc.raw_text]);
    return crypto.subtle.digest("SHA-256", new TextEncoder().encode(input)).then(
      (digest) => Array.from(new Uint8Array(digest)).join(","),
      () => null,
    );
  } catch {
    return Promise.resolve(null);
  }
}

const RETRY_WINDOW = 5 * 60_000;

/** 每个切片只保留最近一次已发出的创建。公开状态仅含提示，不含原参数和键。 */
export function createStartupHistory(auth: LifecyclePorts["auth"], hideNotice: () => void) {
  let last: StartupIntent | null = null;
  let notice: StartupNotice | null = null;
  let expires = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;

  function clear() {
    last = null;
    notice = null;
    clearTimeout(timer);
    unsubscribe?.();
    unsubscribe = undefined;
  }
  function active() {
    return last && Date.now() < expires && matchesOrigin(auth, last.origin) ? last : null;
  }
  function remember(intent: StartupIntent, generation: number) {
    // Replaying the same intent must not renew its deadline or auth subscription.
    if (last === intent && notice) {
      notice = { ...notice, generation };
      return;
    }
    clear();
    last = intent;
    notice = { generation, document: !!intent.documentHash, outcome: "unknown" };
    expires = Date.now() + RETRY_WINDOW;
    const expire = () => {
      if (last !== intent) return;
      clear();
      hideNotice();
    };
    timer = setTimeout(expire, RETRY_WINDOW);
    const off = auth.subscribeAuthSnapshot((snap) => {
      if (!matchesOrigin(auth, intent.origin, snap)) expire();
    });
    if (last === intent) unsubscribe = off;
    else off();
  }

  return {
    clear,
    remember,
    isCurrent: (intent: StartupIntent) => active() === intent,
    mark(outcome: StartupNotice["outcome"]) {
      if (notice) notice = { ...notice, outcome };
    },
    notice: () => (active() ? notice : null),
    lookup(expected: StartupNotice) {
      return notice === expected ? active() : null;
    },
  };
}
