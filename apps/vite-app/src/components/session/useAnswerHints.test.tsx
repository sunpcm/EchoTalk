import React from "react";
import { Room, RpcError } from "livekit-client";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnswerRecommendations } from "./AnswerRecommendations";
import { parseAnswerHints } from "./useAnswerHints";
import { voiceZh } from "@/i18n/voice-zh";
import { zhCN } from "@/i18n/zh-CN";

const h = vi.hoisted(() => {
  const performRpc = vi.fn();
  const localParticipant = { sid: "local", performRpc };
  return {
    performRpc,
    localParticipant,
    room: { localParticipant } as { localParticipant: typeof localParticipant } | Room,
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
  useLocalParticipant: () => ({ localParticipant: h.room.localParticipant }),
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

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const advance = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };
  const unavailable = (retryable: boolean, closing = false) =>
    JSON.stringify({
      turn_id: "one",
      status: "unavailable",
      hints: [],
      retryable,
      ...(closing ? { waiting_for_close: true } : {}),
    });

  it.each([false, true])(
    "preserves the sole model retry after cleanup, retry succeeds=%s",
    async (success) => {
      vi.useFakeTimers();
      h.performRpc
        .mockResolvedValueOnce(unavailable(true, true))
        .mockResolvedValueOnce(unavailable(true))
        .mockResolvedValueOnce(success ? result("one") : unavailable(false));
      const { rerender } = render(<AnswerRecommendations visible />);
      await advance(0);
      expect(screen.getByText(t.loading)).toBeVisible();
      rerender(<AnswerRecommendations visible={false} />);
      await advance(1000);
      expect(h.performRpc).toHaveBeenCalledTimes(1);
      rerender(<AnswerRecommendations visible />);
      await advance(350);
      expect(screen.getByText(t.unavailable)).toBeVisible();
      await advance(60_000);
      expect(h.performRpc).toHaveBeenCalledTimes(2);
      fireEvent.click(screen.getByRole("button", { name: t.retry }));
      await advance(0);
      expect(screen.getByText(success ? "I usually read novels." : t.unavailable)).toBeVisible();
      expect(screen.queryByRole("button", { name: t.retry })).toBeNull();
      expect(h.performRpc).toHaveBeenCalledTimes(3);
    },
  );

  it("bounds cleanup polls and keeps the retry after manual readiness recovery", async () => {
    vi.useFakeTimers();
    h.performRpc.mockResolvedValue(unavailable(true, true));
    render(<AnswerRecommendations visible />);
    for (const ms of [0, 350, 700, 1400, 60_000]) await advance(ms);
    expect(h.performRpc).toHaveBeenCalledTimes(4);
    h.performRpc.mockResolvedValueOnce(unavailable(true)).mockResolvedValueOnce(unavailable(false));
    fireEvent.click(screen.getByRole("button", { name: t.retry }));
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: t.retry }));
    await advance(0);
    expect(screen.queryByRole("button", { name: t.retry })).toBeNull();
    expect(h.performRpc).toHaveBeenCalledTimes(6);
  });

  it("recovers from a hung send even across close/reopen and ignores a late old result", async () => {
    vi.useFakeTimers();
    const old = deferred();
    h.performRpc.mockReturnValueOnce(old.promise).mockResolvedValueOnce(result("one"));
    const { rerender } = render(<AnswerRecommendations visible />);
    await advance(0);
    rerender(<AnswerRecommendations visible={false} />);
    await advance(29_999);
    rerender(<AnswerRecommendations visible />);
    expect(screen.getByText(t.loading)).toBeVisible();
    await advance(1);
    expect(screen.getByText(voiceZh.transportError)).toBeVisible();
    await advance(122_000);
    expect(h.performRpc).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: t.retry }));
    await advance(0);
    await act(async () => old.resolve(result("one", "ready", ["Late old result."])));
    expect(screen.getByText("I usually read novels.")).toBeVisible();
    expect(screen.queryByText("Late old result.")).toBeNull();
    expect(h.performRpc).toHaveBeenCalledTimes(2);
  });

  it("clears a hung request on SID change and unmount without new calls for a stale caption", async () => {
    vi.useFakeTimers();
    const old = deferred();
    h.performRpc.mockReturnValueOnce(old.promise).mockReturnValueOnce(deferred().promise);
    const { rerender, unmount } = render(<AnswerRecommendations visible />);
    await advance(0);
    h.agent = { ...h.agent, sid: "replacement" };
    rerender(<AnswerRecommendations visible />);
    await advance(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(screen.getByText(t.waiting)).toBeVisible();
    expect(h.performRpc).toHaveBeenCalledTimes(1);
    h.teacher = [segment("two", "How are you?")];
    rerender(<AnswerRecommendations visible />);
    await advance(0);
    await act(async () => old.resolve(result("one")));
    expect(screen.getByText(t.loading)).toBeVisible();
    expect(h.performRpc).toHaveBeenCalledTimes(2);
    unmount();
    await advance(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("handles the installed SDK rejecting sendDataPacket without patching the real participant", async () => {
    vi.useFakeTimers();
    const room = new Room();
    h.room = room;
    const local = room.localParticipant;
    const original = local.performRpc;
    const publish = Reflect.get(local, "publishRpcRequest");
    const send = vi
      .spyOn(room.engine, "sendDataPacket")
      .mockRejectedValueOnce(new Error("private send failure"))
      .mockResolvedValueOnce(undefined);
    const { unmount } = render(<AnswerRecommendations visible />);
    await advance(0);
    expect(screen.getByText(voiceZh.transportError)).toBeVisible();
    expect(screen.queryByText("private send failure")).toBeNull();
    await advance(122_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(local.performRpc).toBe(original);
    expect(Reflect.get(local, "publishRpcRequest")).toBe(publish);
    fireEvent.click(screen.getByRole("button", { name: t.retry }));
    await advance(0);
    const packet = send.mock.calls[1][0].value;
    if (packet.case !== "rpcRequest") throw new Error("Expected RPC request");
    const id = packet.value.id;
    act(() => {
      Reflect.get(local, "handleIncomingRpcAck").call(local, id);
      Reflect.get(local, "handleIncomingRpcResponse").call(local, id, result("one"), null);
    });
    await advance(0);
    expect(screen.getByText("I usually read novels.")).toBeVisible();
    expect(send).toHaveBeenCalledTimes(2);
    unmount();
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

  it("allows only one manual retry after a model failure, even across close/reopen", async () => {
    h.performRpc.mockResolvedValue(result("one", "unavailable"));
    const { rerender } = render(<AnswerRecommendations visible />);
    fireEvent.click(await screen.findByRole("button", { name: t.retry }));
    expect(await screen.findByText(t.unavailable)).toBeVisible();
    expect(screen.queryByRole("button", { name: t.retry })).toBeNull();
    rerender(<AnswerRecommendations visible={false} />);
    rerender(<AnswerRecommendations visible />);
    expect(screen.queryByRole("button", { name: t.retry })).toBeNull();
    expect(h.performRpc).toHaveBeenCalledTimes(2);
  });

  it("honors a terminal server reply after a missed RPC result", async () => {
    h.performRpc
      .mockRejectedValueOnce(new RpcError(RpcError.ErrorCode.RESPONSE_TIMEOUT, "lost reply"))
      .mockResolvedValueOnce(
        JSON.stringify({ turn_id: "one", status: "unavailable", hints: [], retryable: false }),
      );
    render(<AnswerRecommendations visible />);
    expect(await screen.findByText(voiceZh.transportError)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: t.retry }));
    expect(await screen.findByText(t.unavailable)).toBeVisible();
    expect(screen.queryByRole("button", { name: t.retry })).toBeNull();
    expect(h.performRpc).toHaveBeenCalledTimes(2);
  });

  it("allows a bounded extra transport attempt without spending the model retry", async () => {
    h.performRpc
      .mockRejectedValueOnce(new RpcError(RpcError.ErrorCode.SEND_FAILED, "offline"))
      .mockResolvedValueOnce(
        JSON.stringify({ turn_id: "one", status: "unavailable", hints: [], retryable: true }),
      )
      .mockResolvedValueOnce(result("one"));
    render(<AnswerRecommendations visible />);
    expect(await screen.findByText(voiceZh.transportError)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: t.retry }));
    expect(await screen.findByText(t.unavailable)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: t.retry }));
    expect(await screen.findByText("I usually read novels.")).toBeVisible();
    expect(h.performRpc).toHaveBeenCalledTimes(3);
  });

  it("bounds repeated transport failures and does not retry malformed replies", async () => {
    h.performRpc.mockRejectedValue(new RpcError(RpcError.ErrorCode.CONNECTION_TIMEOUT, "offline"));
    const { rerender } = render(<AnswerRecommendations visible />);
    for (let i = 0; i < 2; i++) {
      fireEvent.click(await screen.findByRole("button", { name: t.retry }));
    }
    expect(await screen.findByText(voiceZh.transportError)).toBeVisible();
    expect(screen.queryByRole("button", { name: t.retry })).toBeNull();
    expect(h.performRpc).toHaveBeenCalledTimes(3);
    h.teacher = [segment("two", "What else?")];
    h.performRpc.mockResolvedValueOnce("{");
    rerender(<AnswerRecommendations visible />);
    expect(await screen.findByText(t.unavailable)).toBeVisible();
    expect(screen.queryByRole("button", { name: t.retry })).toBeNull();
  });

  it("does not offer a retry for unsupported RPC or show error payloads", async () => {
    h.performRpc.mockRejectedValue(
      new RpcError(RpcError.ErrorCode.UNSUPPORTED_METHOD, "private detail"),
    );
    render(<AnswerRecommendations visible />);
    expect(await screen.findByText(t.unavailable)).toBeVisible();
    expect(screen.queryByRole("button", { name: t.retry })).toBeNull();
    expect(screen.queryByText("private detail")).toBeNull();
    expect(h.performRpc).toHaveBeenCalledTimes(1);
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
      JSON.stringify({
        turn_id: "one",
        status: "unavailable",
        hints: [],
        retryable: false,
        waiting_for_close: true,
      }),
      JSON.stringify({
        turn_id: "one",
        status: "unavailable",
        hints: [],
        retryable: true,
        waiting_for_close: "yes",
      }),
      JSON.stringify({ turn_id: "one", status: "unavailable", hints: [], retryable: "yes" }),
      JSON.stringify({ turn_id: "one", status: "none", hints: [], retryable: true }),
      "{",
    ])
      expect(() => parseAnswerHints(payload, "one")).toThrow();
  });
});
