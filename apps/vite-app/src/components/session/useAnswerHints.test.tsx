import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AnswerRecommendations } from "./AnswerRecommendations";
import { parseAnswerHints } from "./useAnswerHints";
import { zhCN } from "@/i18n/zh-CN";

const h = vi.hoisted(() => {
  const performRpc = vi.fn();
  const localParticipant = { sid: "local", performRpc };
  return {
    performRpc,
    localParticipant,
    room: { localParticipant },
    agent: { sid: "first-agent", identity: "paired-agent" },
    connection: "connected",
    state: "listening",
    speaking: false,
    teacher: [] as Array<{ id: string; text: string; final: boolean; firstReceivedTime: number }>,
    student: [] as Array<{ id: string; text: string; final: boolean; firstReceivedTime: number }>,
  };
});
vi.mock("@livekit/components-react", () => ({
  useRoomContext: () => h.room,
  useConnectionState: () => h.connection,
  useVoiceAssistant: () => ({ agent: h.agent, state: h.state, agentTranscriptions: h.teacher }),
  useLocalParticipant: () => ({ localParticipant: h.localParticipant }),
  useIsSpeaking: () => h.speaking,
  useTrackTranscription: () => ({ segments: h.student }),
}));

const t = zhCN.answerRecommendations;
const segment = (id: string, text: string, final = true, firstReceivedTime = 10) => ({
  id,
  text,
  final,
  firstReceivedTime,
});
const result = (
  id: string,
  status = "ready",
  hints = status === "ready" ? ["I usually read novels."] : [],
) => JSON.stringify({ turn_id: id, status, hints });
function deferred() {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>((res) => {
    resolve = res;
  });
  return { resolve, promise };
}

describe("answer hints actual room RPC", () => {
  beforeEach(() => {
    h.performRpc.mockReset();
    h.room = { localParticipant: h.localParticipant };
    h.agent = { sid: "first-agent", identity: "paired-agent" };
    h.connection = "connected";
    h.state = "listening";
    h.teacher = [segment("one", "Tell me about your favorite book")];
    h.student = [];
    h.speaking = false;
  });

  it("only requests when visible, uses paired identity and exact final caption, caches on collapse", async () => {
    h.performRpc.mockResolvedValue(result("one"));
    const { rerender } = render(<AnswerRecommendations visible={false} />);
    await act(async () => {});
    expect(h.performRpc).not.toHaveBeenCalled();
    rerender(<AnswerRecommendations visible />);
    expect(await screen.findByText("I usually read novels.")).toBeVisible();
    expect(h.performRpc).toHaveBeenCalledExactlyOnceWith({
      destinationIdentity: "paired-agent",
      method: "echotalk.answer_hints.v1",
      payload: JSON.stringify({ turn_id: "one", text: "Tell me about your favorite book" }),
      responseTimeout: 30000,
    });
    rerender(<AnswerRecommendations visible={false} />);
    expect(screen.queryByText("I usually read novels.")).not.toBeInTheDocument();
    rerender(<AnswerRecommendations visible />);
    expect(await screen.findByText("I usually read novels.")).toBeVisible();
    expect(h.performRpc).toHaveBeenCalledTimes(1);
  });

  it("does not resurrect previous tips after speech starts, accepts a new teacher turn", async () => {
    const request = deferred();
    h.performRpc
      .mockReturnValueOnce(request.promise)
      .mockResolvedValueOnce(result("two", "ready", ["Try another book."]));
    const { rerender } = render(<AnswerRecommendations visible />);
    await waitFor(() => expect(h.performRpc).toHaveBeenCalledTimes(1));
    h.speaking = true;
    rerender(<AnswerRecommendations visible />);
    await act(async () => request.resolve(result("one")));
    h.speaking = false;
    rerender(<AnswerRecommendations visible />);
    expect(screen.getByText(t.waiting)).toBeVisible();
    expect(h.performRpc).toHaveBeenCalledTimes(1);
    h.teacher = [...h.teacher, segment("two", "Tell me another title", true, 20)];
    rerender(<AnswerRecommendations visible />);
    expect(await screen.findByText("Try another book.")).toBeVisible();
  });

  it("invalidates on new interim caption, even if empty, and on later student transcript", async () => {
    h.performRpc
      .mockResolvedValueOnce(result("one"))
      .mockResolvedValueOnce(result("two", "ready", ["A new title."]));
    const { rerender } = render(<AnswerRecommendations visible />);
    expect(await screen.findByText("I usually read novels.")).toBeVisible();
    h.teacher = [...h.teacher, segment("two", "", false, 20)];
    rerender(<AnswerRecommendations visible />);
    expect(screen.getByText(t.waiting)).toBeVisible();
    expect(h.performRpc).toHaveBeenCalledTimes(1);
    h.teacher = [h.teacher[0], segment("two", "Share another title", true, 20)];
    rerender(<AnswerRecommendations visible />);
    expect(await screen.findByText("A new title.")).toBeVisible();
    h.student = [segment("student", "My answer", false, 21)];
    rerender(<AnswerRecommendations visible />);
    expect(screen.getByText(t.waiting)).toBeVisible();
  });

  it("discards late replies on Agent change and reconnection; does not send retained captions to new Agent", async () => {
    const request = deferred();
    h.performRpc.mockReturnValueOnce(request.promise).mockResolvedValueOnce(result("two", "none"));
    const { rerender } = render(<AnswerRecommendations visible />);
    await waitFor(() => expect(h.performRpc).toHaveBeenCalledTimes(1));
    h.agent = { sid: "second-agent", identity: "new-agent" };
    rerender(<AnswerRecommendations visible />);
    await act(async () => request.resolve(result("one")));
    expect(screen.getByText(t.waiting)).toBeVisible();
    expect(h.performRpc).toHaveBeenCalledTimes(1);
    h.teacher = [...h.teacher, segment("two", "Good job.", true, 20)];
    rerender(<AnswerRecommendations visible />);
    expect(await screen.findByText(t.none)).toBeVisible();
    expect(h.performRpc.mock.calls[1][0].destinationIdentity).toBe("new-agent");
    h.connection = "reconnecting";
    rerender(<AnswerRecommendations visible />);
    h.connection = "connected";
    rerender(<AnswerRecommendations visible />);
    expect(screen.getByText(t.waiting)).toBeVisible();
    expect(h.performRpc).toHaveBeenCalledTimes(2);
  });

  it("retries explicitly after transport failure, with no fallback", async () => {
    h.performRpc
      .mockRejectedValueOnce(new Error("RPC failed"))
      .mockResolvedValueOnce(result("one", "none"));
    render(<AnswerRecommendations visible />);
    fireEvent.click(await screen.findByRole("button", { name: t.retry }));
    expect(await screen.findByText(t.none)).toBeVisible();
    expect(h.performRpc).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("I usually read novels.")).not.toBeInTheDocument();
  });

  it("bounds pending polls and does not poll while hidden", async () => {
    h.performRpc.mockResolvedValue(result("one", "pending"));
    const { rerender } = render(<AnswerRecommendations visible />);
    await waitFor(() => expect(h.performRpc).toHaveBeenCalledTimes(1));
    rerender(<AnswerRecommendations visible={false} />);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 450)));
    expect(h.performRpc).toHaveBeenCalledTimes(1);
    rerender(<AnswerRecommendations visible />);
    expect(await screen.findByText(t.unavailable, {}, { timeout: 4000 })).toBeVisible();
    expect(h.performRpc).toHaveBeenCalledTimes(4);
  }, 6000);

  it("rejects oversized ids, text and non-final turns without RPC", async () => {
    h.teacher = [segment("x".repeat(129), "Hello")];
    const { rerender } = render(<AnswerRecommendations visible />);
    h.teacher = [segment("one", "a".repeat(3001))];
    rerender(<AnswerRecommendations visible />);
    h.teacher = [segment("one", "Hello", false)];
    rerender(<AnswerRecommendations visible />);
    await act(async () => {});
    expect(h.performRpc).not.toHaveBeenCalled();
  });
});

describe("RPC response validation", () => {
  it("validates turn correlation, status and bounded content", () => {
    expect(parseAnswerHints(result("one"), "one").status).toBe("ready");
    for (const payload of [
      result("two"),
      result("one", "ready", []),
      result("one", "ready", [" "]),
      result("one", "ready", ["x".repeat(301)]),
      result("one", "none", ["surprise"]),
      result("one", "ready", ["a", "b", "c", "d"]),
      result("one", "unexpected"),
      "{",
    ])
      expect(() => parseAnswerHints(payload, "one")).toThrow();
  });
});
