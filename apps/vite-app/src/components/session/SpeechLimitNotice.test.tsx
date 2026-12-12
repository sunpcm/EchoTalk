import React from "react";
import { act, render, screen } from "@testing-library/react";
import { RoomContext } from "@livekit/components-react";
import { ConnectionState, ParticipantKind, RemoteParticipant, Room } from "livekit-client";
import { afterEach, expect, it, vi } from "vitest";
import { voiceZh } from "@/i18n/voice-zh";
import { useAppStore } from "@/store/appStore";
import { SpeechLimitNotice } from "./SpeechLimitNotice";

const principal = { issuer: "https://auth.example.com", subject: "stub-user" };
vi.mock("@/lib/auth", () => ({
  getAuthSnapshot: () => ({ state: "authenticated", principal }),
  getAuthRevision: () => 1,
  arePrincipalsEqual: (a: unknown, b: unknown) => a === b,
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("通过真实 Room 和 useDataChannel 接收同名 Agent 的迟到包时，旧 SID 不更新当前序号", () => {
  vi.useFakeTimers();
  const room = new Room();
  room.state = ConnectionState.Connected;
  vi.spyOn(room, "name", "get").mockReturnValue("sess-a");
  useAppStore.setState({
    sessionId: "sess-a",
    sessionGen: 1,
    connectionState: "active",
    token: "fixture",
    wsUrl: "wss://fixture.invalid",
  });
  const agent = new RemoteParticipant(
    room.engine.client,
    "PA_new",
    "teacher",
    undefined,
    undefined,
    undefined,
    undefined,
    ParticipantKind.AGENT,
  );
  room.remoteParticipants.set(agent.identity, agent);
  const { unmount } = render(
    <RoomContext.Provider value={room}>
      <SpeechLimitNotice
        agent={agent}
        sessionId="sess-a"
        sessionGen={1}
        boundPrincipal={principal}
        authorizedRevision={1}
      />
    </RoomContext.Provider>,
  );
  const deliver = (sid: string, sequence: number) => {
    act(() => {
      Reflect.get(room, "handleDataPacket").call(
        room,
        {
          participantIdentity: "teacher",
          participantSid: sid,
          kind: 0,
          value: {
            case: "user",
            value: {
              topic: "echotalk.speech_limit.v2",
              payload: Uint8Array.from(new TextEncoder().encode(sid + ":" + sequence)),
            },
          },
        },
        0,
      );
    });
  };
  deliver("PA_new", 1);
  expect(screen.getByText(voiceZh.speechLimit)).toBeVisible();
  act(() => {
    vi.advanceTimersByTime(6000);
  });
  deliver("PA_old", 7);
  expect(screen.queryByText(voiceZh.speechLimit)).toBeNull();
  deliver("PA_new", 2);
  expect(screen.getByText(voiceZh.speechLimit)).toBeVisible();
  act(() => {
    vi.advanceTimersByTime(6000);
  });
  deliver("PA_new", 2);
  expect(screen.queryByText(voiceZh.speechLimit)).toBeNull();
  unmount();
});
