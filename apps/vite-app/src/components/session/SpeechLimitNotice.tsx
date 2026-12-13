import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useDataChannel, useRoomContext } from "@livekit/components-react";
import {
  ConnectionState,
  ParticipantKind,
  type Participant,
  type RemoteParticipant,
} from "livekit-client";
import { voiceZh } from "@/i18n/voice-zh";
import {
  arePrincipalsEqual,
  getAuthRevision,
  getAuthSnapshot,
  type AuthPrincipal,
} from "@/lib/auth";
import { useConversationStore } from "@/store/conversation";

const TOPIC = "echotalk.speech_limit.v2";
type Notice = { topic?: string; payload: Uint8Array; from?: Participant };

// LiveKit can resolve an old packet to a replacement Agent by identity.
// Require the sender's connection SID on the wire before touching the watermark.
function sequence(payload: Uint8Array, sid: string): number {
  if (!(payload instanceof Uint8Array) || payload.length > 138 || payload.length < 3) return 0;
  // Raw bytes, so BOMs, non-ASCII and leading zeros cannot be normalized away.
  const match = /^([A-Za-z0-9_-]{1,128}):([1-9][0-9]{0,8})$/.exec(String.fromCharCode(...payload));
  return match && match[1] === sid ? Number(match[2]) : 0;
}

export function SpeechLimitNotice({
  agent,
  sessionId,
  sessionGen,
  boundPrincipal,
  authorizedRevision,
}: {
  agent: RemoteParticipant;
  sessionId: string;
  sessionGen: number;
  boundPrincipal: AuthPrincipal | null;
  authorizedRevision: number | null;
}) {
  const room = useRoomContext();
  const { identity, sid } = agent;
  const [shown, setShown] = useState(0);
  const last = useRef(0);
  const activeRoom = useRef<typeof room | null>(null);
  useLayoutEffect(() => {
    activeRoom.current = room;
    last.current = 0;
    setShown(0);
    return () => {
      activeRoom.current = null;
    };
  }, [room, identity, sid]);
  const receive = useCallback(
    ({ from, topic, payload }: Notice) => {
      if (
        activeRoom.current !== room ||
        topic !== TOPIC ||
        !sid ||
        !identity ||
        agent.sid !== sid ||
        agent.identity !== identity ||
        from !== agent ||
        from.kind !== ParticipantKind.AGENT ||
        room.state !== ConnectionState.Connected ||
        room.name !== sessionId ||
        room.remoteParticipants.get(agent.identity) !== agent
      )
        return;
      const id = sequence(payload, sid);
      if (id <= last.current) return;

      const current = useConversationStore.getState();
      const auth = getAuthSnapshot();
      if (
        current.sessionId !== sessionId ||
        current.sessionGen !== sessionGen ||
        current.connectionState !== "active" ||
        !boundPrincipal ||
        authorizedRevision === null ||
        auth.state !== "authenticated" ||
        !arePrincipalsEqual(auth.principal, boundPrincipal) ||
        getAuthRevision() !== authorizedRevision
      )
        return;
      last.current = id;
      setShown(id);
    },
    [room, agent, identity, sid, sessionId, sessionGen, boundPrincipal, authorizedRevision],
  );
  useDataChannel(TOPIC, receive);

  useLayoutEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setShown(0), 6000);
    return () => clearTimeout(timer);
  }, [shown]);

  return shown ? (
    <p role="status" className="text-text-default mb-3 text-sm">
      {voiceZh.speechLimit}
    </p>
  ) : null;
}
