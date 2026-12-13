import { useContext, useState, useSyncExternalStore } from "react";
import { DashboardProgress } from "@/data/dashboard-progress";
import { useConversationStore } from "@/store/conversation";
import type { StartupNotice } from "@/store/conversationRetry";
import { startupZh as t } from "@/i18n/startup-zh";
import { zhCN } from "@/i18n/zh-CN";
import { DocUploadCard } from "@/components/doc-chat/DocUploadCard";
import { PromptBuilder } from "@/components/doc-chat/PromptBuilder";

export function StartupRetry() {
  const notice = useConversationStore((state) => state.startupNotice);
  const idle = useConversationStore((state) => state.connectionState === "idle");
  if (!notice || !idle) return null;
  return <RetryOptions key={notice.generation} notice={notice} />;
}

function RetryOptions({ notice }: { notice: StartupNotice }) {
  const progress = useContext(DashboardProgress);
  const ends = useConversationStore((state) => state.sessionEnds);
  const retryBlocked = useSyncExternalStore(ends.subscribe, () =>
    useConversationStore.getState().isRetryBlocked(notice),
  );
  const repeat = useConversationStore((state) => state.repeatStartup);
  const [rawText, setRawText] = useState("");
  const [prompt, setPrompt] = useState("");
  const [mismatch, setMismatch] = useState(false);
  const disabled = notice.document && (!rawText || rawText.length > 50_000);
  const start = async (action: "new" | "retry") => {
    const doc = notice.document
      ? {
          content_type: "text/markdown",
          raw_text: rawText,
          prompt: prompt || zhCN.docChat.presets.freePrompt,
        }
      : undefined;
    if (
      !(await repeat(notice, action, doc)) &&
      doc &&
      !useConversationStore.getState().isRetryBlocked(notice)
    )
      setMismatch(true);
  };

  return (
    <section className="bg-surface text-text-default space-y-3 rounded-lg p-4 text-sm">
      <p role="status">{t[notice.outcome]}</p>
      {notice.outcome === "unknown" && <p>{t.explain}</p>}
      {notice.outcome === "unknown" && retryBlocked && <p role="status">{t.ending}</p>}
      {notice.document && (
        <>
          <p>{t.reselect}</p>
          <DocUploadCard value={rawText} onChange={setRawText} />
          <PromptBuilder value={prompt} onChange={setPrompt} />
          {mismatch && <p role="alert">{t.mismatch}</p>}
        </>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <a
          href="#active-sessions-title"
          className="text-accent py-3 underline"
          onClick={() => {
            if (useConversationStore.getState().canInspectStartup(notice))
              progress?.refreshActiveSessions();
          }}
        >
          {t.check}
        </a>
        {notice.outcome === "unknown" && (
          <button
            type="button"
            className="btn-primary min-h-[44px] px-4 disabled:opacity-50"
            disabled={disabled || retryBlocked}
            onClick={() => void start("retry")}
          >
            {t.retry}
          </button>
        )}
        <button
          type="button"
          className="btn-secondary min-h-[44px] px-4 disabled:opacity-50"
          disabled={disabled}
          onClick={() => void start("new")}
        >
          {t.fresh}
        </button>
      </div>
    </section>
  );
}
