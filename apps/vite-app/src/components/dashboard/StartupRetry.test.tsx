import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useConversationStore } from "@/store/conversation";
import { StartupRetry } from "./StartupRetry";
import { startupZh as t } from "@/i18n/startup-zh";
import { zhCN } from "@/i18n/zh-CN";

const initial = useConversationStore.getState();
afterEach(() => {
  cleanup();
  useConversationStore.setState(initial);
});

describe("startup choices", () => {
  it.each(["unknown", "closed", "conflict"] as const)(
    "offers only valid actions for %s",
    (outcome) => {
      const notice = { generation: 1, document: false, outcome };
      const repeatStartup = vi.fn().mockResolvedValue(true);
      useConversationStore.setState({ startupNotice: notice, repeatStartup });
      render(<StartupRetry />);
      expect(screen.getByRole("link", { name: t.check })).toHaveAttribute(
        "href",
        "#active-sessions-title",
      );
      expect(repeatStartup).not.toHaveBeenCalled();
      const retry = screen.queryByRole("button", { name: t.retry });
      if (outcome === "unknown") {
        fireEvent.click(retry!);
        expect(repeatStartup).toHaveBeenLastCalledWith(notice, "retry", undefined);
      } else expect(retry).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: t.fresh }));
      expect(repeatStartup).toHaveBeenLastCalledWith(notice, "new", undefined);
    },
  );

  it("requires reselection with the same default prompt and shows a safe mismatch", async () => {
    const notice = { generation: 1, document: true, outcome: "unknown" as const };
    const repeatStartup = vi.fn().mockResolvedValue(false);
    useConversationStore.setState({ startupNotice: notice, repeatStartup });
    render(<StartupRetry />);
    const retry = screen.getByRole("button", { name: t.retry });
    expect(retry).toBeDisabled();
    const [document, prompt] = screen.getAllByRole("textbox");
    expect(document).toHaveValue("");
    expect(prompt).toHaveValue("");
    fireEvent.change(document, { target: { value: "selected" } });
    fireEvent.click(retry);
    expect(await screen.findByText(t.mismatch)).toBeVisible();
    expect(repeatStartup).toHaveBeenCalledWith(notice, "retry", {
      raw_text: "selected",
      content_type: "text/markdown",
      prompt: zhCN.docChat.presets.freePrompt,
    });
  });
});
