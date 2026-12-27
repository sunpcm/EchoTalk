import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ConnectionState, ParticipantKind } from "livekit-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActiveConversation } from "./ActiveConversation";
import { stopRoomLocalTracks } from "./roomAudio";
import { useAppStore } from "@/store/appStore";
import { voiceZh } from "@/i18n/voice-zh";
import { zhCN } from "@/i18n/zh-CN";

// 会话展示元信息（本卡约定，与后续产品代码保持一致）
interface SessionPresentation {
  readonly sessionId: string;
  readonly sessionGen: number;
  readonly startedAt: string | null;
  readonly mode: string | null;
  readonly scenarioName: string | null;
}

type AppStoreWithSessionPresentation = ReturnType<typeof useAppStore.getState> & {
  sessionPresentation: SessionPresentation | null;
};

type Packet = { topic: string; payload: Uint8Array; from?: unknown };
const h = vi.hoisted(() => {
  const agent = { sid: "agent-1", identity: "teacher", kind: 0 };
  const localParticipant = { sid: "learner", performRpc: vi.fn() };
  return {
    voiceState: { state: "listening", audioTrack: null as unknown },
    teacherPresent: true,
    connectionState: "connected",
    agent,
    room: {
      name: "sess-a",
      state: "connected",
      remoteParticipants: new Map([[agent.identity, agent]]),
      localParticipant,
    },
    listeners: new Map<string, (packet: Packet) => void>(),
    teacher: [{ id: "q", text: "What is your name?", final: true, firstReceivedTime: 10 }],
  };
});

vi.mock("@livekit/components-react", () => ({
  useConnectionState: () => h.connectionState,
  useVoiceAssistant: () => ({
    ...h.voiceState,
    agent: h.teacherPresent ? h.agent : undefined,
    agentTranscriptions: h.teacher,
  }),
  useLocalParticipant: () => ({ localParticipant: h.room.localParticipant }),
  useTrackTranscription: () => ({ segments: [] }),
  useIsSpeaking: () => false,
  useRoomContext: () => h.room,
  useDataChannel: (topic: string, listener: (packet: Packet) => void) =>
    h.listeners.set(topic, listener),
  BarVisualizer: () => <div data-testid="bar-visualizer" />,
  VoiceAssistantControlBar: () => <div data-testid="control-bar" />,
}));

vi.mock("./ChatSubtitles", () => ({
  ChatSubtitles: () => <div data-testid="chat-subtitles" />,
}));
vi.mock("./roomAudio", () => ({
  stopRoomLocalTracks: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  getAuthSnapshot: vi.fn(() => ({
    state: "authenticated",
    principal: { issuer: "https://auth.example.com", subject: "stub-user" },
  })),
  getAuthRevision: vi.fn(() => 1),
  arePrincipalsEqual: vi.fn(
    (a: { issuer?: string; subject?: string }, b: { issuer?: string; subject?: string }) =>
      a === b || (a && b && a.issuer === b.issuer && a.subject === b.subject),
  ),
}));

const baseProps = {
  sessionId: "sess-a",
  sessionGen: 1,
  boundPrincipal: { issuer: "https://auth.example.com", subject: "stub-user" },
  authorizedRevision: 1,
};

function setPresentation(p: SessionPresentation | null): void {
  useAppStore.setState(
    (state) =>
      ({
        ...state,
        sessionPresentation: p,
      }) as AppStoreWithSessionPresentation,
  );
}

function renderActive(props = baseProps) {
  return render(<ActiveConversation {...props} />);
}

function advanceTime(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe("R2-11 ActiveConversation header & layout", () => {
  beforeEach(() => {
    useAppStore.getState().goHome();
    setPresentation(null);
    h.voiceState = { state: "listening", audioTrack: null };
    h.teacherPresent = true;
    vi.mocked(stopRoomLocalTracks).mockClear();
    h.connectionState = ConnectionState.Connected;
    h.agent.sid = "agent-1";
    h.agent.kind = ParticipantKind.AGENT;
    h.room.state = "connected";
    h.room.name = "sess-a";
    h.room.remoteParticipants.set(h.agent.identity, h.agent);
    h.room.localParticipant.performRpc
      .mockReset()
      .mockResolvedValue(
        JSON.stringify({ turn_id: "q", status: "ready", hints: ["My name is ..."] }),
      );
    h.listeners.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("thinking 使用独立文案，不再复用 connecting", () => {
    h.voiceState = { state: "thinking", audioTrack: null };
    renderActive();
    expect(screen.getByText("正在思考...")).toBeInTheDocument();
    expect(screen.queryByText(zhCN.conversation.connecting)).not.toBeInTheDocument();
  });

  it("外教迟到及初始化期间不引导开口，就绪撤销超时，随后掉线重新计时", () => {
    vi.useFakeTimers();
    useAppStore.setState({
      sessionId: baseProps.sessionId,
      sessionGen: baseProps.sessionGen,
      connectionState: "active",
      token: "fixture",
      wsUrl: "wss://fixture.invalid",
    });
    // A missing agent wins over any stale state carried by the hook.
    h.teacherPresent = false;
    const { rerender } = renderActive();
    const title = () => screen.getByRole("heading", { level: 1 });
    expect(title()).toHaveTextContent(zhCN.conversation.waitingForTeacher);
    expect(screen.getByRole("button", { name: zhCN.conversation.endButton })).toBeEnabled();
    advanceTime(12_000);
    h.teacherPresent = true;
    for (const state of ["connecting", "initializing", "idle", "unknown"]) {
      h.voiceState.state = state;
      rerender(<ActiveConversation {...baseProps} />);
      expect(title()).toHaveTextContent(zhCN.conversation.waitingForTeacher);
    }
    advanceTime(7_999);
    for (const state of ["speaking", "listening", "thinking"] as const) {
      h.voiceState.state = state;
      rerender(<ActiveConversation {...baseProps} />);
      expect(title()).toHaveTextContent(zhCN.conversation[state]);
      advanceTime(21_000);
      expect(useAppStore.getState().connectionState).toBe("active");
    }
    h.teacherPresent = false;
    h.voiceState.state = "connecting";
    rerender(<ActiveConversation {...baseProps} />);
    expect(title()).toHaveTextContent(zhCN.conversation.waitingForTeacher);
    advanceTime(19_999);
    expect(stopRoomLocalTracks).not.toHaveBeenCalled();
    advanceTime(1);
    expect(stopRoomLocalTracks).toHaveBeenCalledWith(h.room);
    expect(useAppStore.getState()._sessionState).toEqual({
      phase: "connection_failed",
      sessionId: baseProps.sessionId,
      reason: "teacher_timeout",
    });
    expect(h.room.localParticipant.performRpc).not.toHaveBeenCalled();
  });

  it("恢复同名房间重新计时，上一代和卸载后的超时不误停音轨", () => {
    vi.useFakeTimers();
    h.voiceState.state = "initializing";
    useAppStore.setState({
      sessionId: baseProps.sessionId,
      sessionGen: baseProps.sessionGen,
      connectionState: "active",
      token: "fixture",
      wsUrl: "wss://fixture.invalid",
    });
    const { rerender, unmount } = renderActive();
    advanceTime(15_000);
    act(() => {
      useAppStore.setState({ sessionGen: 2 });
    });
    rerender(<ActiveConversation {...baseProps} sessionGen={2} />);
    advanceTime(19_999);
    expect(stopRoomLocalTracks).not.toHaveBeenCalled();
    unmount();
    vi.mocked(stopRoomLocalTracks).mockClear();
    advanceTime(20_000);
    expect(stopRoomLocalTracks).not.toHaveBeenCalled();
    expect(useAppStore.getState().connectionState).toBe("active");
  });

  it("初次 Disconnected 仍展示连接中，不误标为失联", () => {
    h.connectionState = ConnectionState.Disconnected;

    renderActive();

    const connectionView = screen.getByTestId("connecting-view");
    expect(connectionView).toHaveAttribute("data-connection-state", ConnectionState.Connecting);
    expect(connectionView).toHaveTextContent(zhCN.conversation.connecting);
    expect(connectionView).not.toHaveTextContent(zhCN.conversation.connectionFailedTitle);
  });

  it("成功连接后失联才展示断连标题", () => {
    h.connectionState = ConnectionState.Disconnected;
    const { rerender } = renderActive();
    expect(screen.getByTestId("connecting-view")).toHaveAttribute(
      "data-connection-state",
      ConnectionState.Connecting,
    );

    h.connectionState = ConnectionState.Connected;
    rerender(<ActiveConversation {...baseProps} />);
    expect(screen.getByTestId("session-scenario")).toBeInTheDocument();

    h.connectionState = ConnectionState.Disconnected;
    rerender(<ActiveConversation {...baseProps} />);
    const connectionView = screen.getByTestId("connecting-view");
    expect(connectionView).toHaveAttribute("data-connection-state", ConnectionState.Disconnected);
    expect(connectionView).toHaveTextContent(zhCN.conversation.connectionFailedTitle);
  });

  it("startedAt 为 null 时显示不可用文案", () => {
    setPresentation({
      sessionId: "sess-a",
      sessionGen: 1,
      startedAt: null,
      mode: null,
      scenarioName: null,
    });
    renderActive();
    expect(screen.getByTestId("session-timer")).toHaveTextContent(
      zhCN.conversation.elapsedUnavailable,
    );
  });

  it("startedAt 非法时显示不可用文案", () => {
    setPresentation({
      sessionId: "sess-a",
      sessionGen: 1,
      startedAt: "not-a-date",
      mode: null,
      scenarioName: null,
    });
    renderActive();
    expect(screen.getByTestId("session-timer")).toHaveTextContent(
      zhCN.conversation.elapsedUnavailable,
    );
  });

  it("startedAt 为未来时显示不可用文案", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-15T10:00:00.000Z"));
    setPresentation({
      sessionId: "sess-a",
      sessionGen: 1,
      startedAt: "2026-11-15T10:00:01.000Z",
      mode: null,
      scenarioName: null,
    });
    renderActive();
    expect(screen.getByTestId("session-timer")).toHaveTextContent(
      zhCN.conversation.elapsedUnavailable,
    );
  });

  it("startedAt 合法时按墙钟显示 mm:ss 并每秒 tick", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-15T10:01:05.000Z"));
    setPresentation({
      sessionId: "sess-a",
      sessionGen: 1,
      startedAt: "2026-11-15T10:00:00.000Z",
      mode: "scenario",
      scenarioName: null,
    });
    renderActive();

    expect(screen.getByTestId("session-timer")).toHaveTextContent("01:05");

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId("session-timer")).toHaveTextContent("01:06");
  });

  it("startedAt 超过 1 小时按 hh:mm:ss 显示", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-15T12:00:00.000Z"));
    setPresentation({
      sessionId: "sess-a",
      sessionGen: 1,
      startedAt: "2026-11-15T10:00:00.000Z",
      mode: "scenario",
      scenarioName: null,
    });
    renderActive();
    expect(screen.getByTestId("session-timer")).toHaveTextContent("02:00:00");
  });

  it("卸载时清理计时器", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-15T10:01:05.000Z"));
    const clearSpy = vi.spyOn(globalThis, "clearInterval");
    setPresentation({
      sessionId: "sess-a",
      sessionGen: 1,
      startedAt: "2026-11-15T10:00:00.000Z",
      mode: "scenario",
      scenarioName: null,
    });
    const { unmount } = renderActive();
    expect(screen.getByTestId("session-timer")).toHaveTextContent("01:05");

    unmount();
    expect(clearSpy).toHaveBeenCalled();
  });

  it("场景名优先使用本次客户端所选名", () => {
    setPresentation({
      sessionId: "sess-a",
      sessionGen: 1,
      startedAt: "2026-11-15T10:00:00.000Z",
      mode: "scenario",
      scenarioName: "Travel Planning",
    });
    renderActive();
    expect(screen.getByTestId("session-scenario")).toHaveTextContent("Travel Planning");
  });

  it("恢复无场景详情回退服务器模式标签", () => {
    setPresentation({
      sessionId: "sess-a",
      sessionGen: 1,
      startedAt: "2026-11-15T10:00:00.000Z",
      mode: "free_talk",
      scenarioName: null,
    });
    renderActive();
    expect(screen.getByTestId("session-scenario")).toHaveTextContent(
      zhCN.activeSessions.modes.free_talk,
    );
  });

  it("无模式且无场景名回退 unknownMode", () => {
    setPresentation({
      sessionId: "sess-a",
      sessionGen: 1,
      startedAt: null,
      mode: null,
      scenarioName: null,
    });
    renderActive();
    expect(screen.getByTestId("session-scenario")).toHaveTextContent(
      zhCN.activeSessions.unknownMode,
    );
  });

  it("展示对象归属与当前会话不匹配时按无元信息处理", () => {
    setPresentation({
      sessionId: "other-session",
      sessionGen: 999,
      startedAt: "2026-11-15T10:00:00.000Z",
      mode: "scenario",
      scenarioName: "Travel Planning",
    });
    renderActive(baseProps);
    expect(screen.getByTestId("session-timer")).toHaveTextContent(
      zhCN.conversation.elapsedUnavailable,
    );
    expect(screen.getByTestId("session-scenario")).toHaveTextContent(
      zhCN.activeSessions.unknownMode,
    );
  });

  it("回答推荐保持单实例且 aria-expanded 控制一个内容区", async () => {
    setPresentation({
      sessionId: "sess-a",
      sessionGen: 1,
      startedAt: "2026-11-15T10:00:00.000Z",
      mode: "scenario",
      scenarioName: null,
    });
    renderActive();

    expect(screen.getAllByRole("region", { hidden: true })).toHaveLength(1);

    const toggle = screen.getByTestId("answer-recs-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByText("My name is ...")).toBeVisible();
  });

  it.each([false, true])(
    "宽屏=%s 首次需同意，缩放不触发请求，关闭可重用，会话换代重置",
    async (wide) => {
      const media = Object.assign(new EventTarget(), { matches: wide });
      vi.stubGlobal("matchMedia", () => media);
      const { rerender } = renderActive();
      const rpc = h.room.localParticipant.performRpc;
      const toggle = screen.getByTestId("answer-recs-toggle");
      const resize = async () => {
        media.matches = !media.matches;
        await act(async () => {
          media.dispatchEvent(new Event("change"));
        });
      };
      expect(toggle).toHaveAccessibleName(voiceZh.enableHints);
      expect(toggle).toHaveAccessibleDescription(voiceZh.hintCost);
      await resize();
      expect(rpc).not.toHaveBeenCalled();
      fireEvent.click(toggle);
      expect(await screen.findByText("My name is ...")).toBeVisible();
      await resize();
      expect(toggle).toHaveAccessibleName(voiceZh.disableHints);
      fireEvent.click(toggle);
      await resize();
      expect(screen.queryByText("My name is ...")).toBeNull();
      fireEvent.click(toggle);
      expect(screen.getByText("My name is ...")).toBeVisible();
      rerender(<ActiveConversation {...baseProps} sessionGen={2} />);
      expect(screen.getByTestId("answer-recs-toggle")).toHaveAttribute("aria-expanded", "false");
      await act(async () => {});
      expect(rpc).toHaveBeenCalledTimes(1);
    },
  );

  it("仅配对 Agent 的严格序号可触发非致命提醒，超时去重，切换后丢弃旧回调", () => {
    vi.useFakeTimers();
    useAppStore.setState({
      sessionId: "sess-a",
      sessionGen: 1,
      connectionState: "active",
      token: "fixture",
      wsUrl: "wss://fixture.invalid",
    });
    const { rerender, unmount } = renderActive();
    const topic = "echotalk.speech_limit.v2";
    const receive = h.listeners.get(topic)!;
    const bytes = (text: string) => Uint8Array.from(new TextEncoder().encode(text));
    const packet = { topic, from: h.agent, payload: bytes("agent-1:1") };
    const absent = () => expect(screen.queryByText(voiceZh.speechLimit)).toBeNull();
    act(() => {
      receive({ ...packet, from: undefined });
      receive({ ...packet, from: { ...h.agent } });
      receive({ ...packet, topic: "agent_error" });
      receive({ ...packet, topic: "echotalk.speech_limit.v1" });
      for (const text of ["7", ":1", "agent-1:1:1", "agent-10:1", "\uFEFFagent-1:1"]) {
        receive({ ...packet, payload: bytes(text) });
      }
      for (const text of ["", "0", "01", "+1", "1 ", "1\n", "1234567890", "{bad}"]) {
        receive({ ...packet, payload: bytes("agent-1:" + text) });
      }
      receive({ ...packet, payload: Uint8Array.of(255) });
      h.agent.kind = ParticipantKind.STANDARD;
      receive(packet);
      h.agent.kind = ParticipantKind.AGENT;
      h.room.remoteParticipants.clear();
      receive(packet);
      h.room.remoteParticipants.set(h.agent.identity, h.agent);
      h.room.name = "other";
      receive(packet);
      h.room.name = "sess-a";
      h.room.state = "reconnecting";
      receive(packet);
      h.room.state = "connected";
    });
    absent();
    act(() => receive(packet));
    expect(screen.getByText(voiceZh.speechLimit)).toBeVisible();
    expect(useAppStore.getState().connectionState).toBe("active");
    expect(h.room.localParticipant.performRpc).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(5000);
      receive(packet);
      vi.advanceTimersByTime(1000);
    });
    absent();
    act(() => receive(packet));
    absent();
    act(() => receive({ ...packet, payload: bytes("agent-1:2") }));
    expect(screen.getByText(voiceZh.speechLimit)).toBeVisible();
    h.agent.sid = "agent-2";
    rerender(<ActiveConversation {...baseProps} />);
    absent();
    const current = h.listeners.get(topic)!;
    const newPacket = { ...packet, payload: bytes("agent-2:1") };
    act(() => receive(newPacket));
    absent();
    act(() => current(newPacket));
    expect(screen.getByText(voiceZh.speechLimit)).toBeVisible();
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    // Even if LiveKit has already resolved the old identity to the new object,
    // the old sequence 7 must not suppress the real next sequence 2.
    act(() => current({ ...packet, payload: bytes("agent-1:7") }));
    absent();
    act(() => current({ ...packet, payload: bytes("agent-2:2") }));
    expect(screen.getByText(voiceZh.speechLimit)).toBeVisible();
    rerender(<ActiveConversation {...baseProps} authorizedRevision={2} />);
    act(() => h.listeners.get(topic)!(newPacket));
    absent();
    rerender(<ActiveConversation {...baseProps} sessionGen={2} />);
    absent();
    act(() => {
      current({ ...packet, payload: bytes("agent-2:3") });
      h.listeners.get(topic)!(newPacket);
    });
    absent();
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("DOM 顺序为状态卡、字幕、回答推荐，并且无音轨时不渲染可视化器", () => {
    setPresentation({
      sessionId: "sess-a",
      sessionGen: 1,
      startedAt: "2026-11-15T10:00:00.000Z",
      mode: "scenario",
      scenarioName: null,
    });
    renderActive();

    const status = screen.getByText(zhCN.conversation.listening);
    const subtitles = screen.getByTestId("chat-subtitles");
    const recommendations = screen.getByRole("region", { hidden: true });

    expect(screen.queryByTestId("bar-visualizer")).not.toBeInTheDocument();
    expect(status.compareDocumentPosition(subtitles) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(
      0,
    );
    expect(
      subtitles.compareDocumentPosition(recommendations) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });
});
