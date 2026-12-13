import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  useConnectionState,
  useIsSpeaking,
  useLocalParticipant,
  useRoomContext,
  useVoiceAssistant,
  useTrackTranscription,
} from "@livekit/components-react";
import { ConnectionState, RpcError, Track, type Room } from "livekit-client";
import type { AnswerRecommendationsViewProps } from "./AnswerRecommendations";
import { performAnswerHintRpc } from "./answerHintRpc";

const PENDING_DELAYS = [350, 700, 1400];
const MAX_MANUAL_RETRIES = 1;
const MAX_EXTRA_TRANSPORT_RETRIES = 1;

function rpcFailure(error: unknown) {
  // A missing method or an invalid request cannot be fixed by resending it.
  if (!(error instanceof RpcError)) return "retryable";
  switch (error.code) {
    case RpcError.ErrorCode.CONNECTION_TIMEOUT:
    case RpcError.ErrorCode.RESPONSE_TIMEOUT:
    case RpcError.ErrorCode.SEND_FAILED:
      return "transport";
    default:
      return "terminal";
  }
}

type Segment = { id: string; text: string; final: boolean; firstReceivedTime: number };
type Turn = { turn_id: string; text: string };
type Reply = {
  status: "ready" | "none" | "unavailable" | "pending";
  hints: string[];
  retryable?: boolean;
  waitingForClose: boolean;
};
type Entry = {
  key: string;
  turn: Turn;
  status: Reply["status"] | "loading" | "idle";
  hints: string[];
  polls: number;
  retries: number;
  transportRetries: number;
  controller: AbortController;
  readinessRetried: boolean;
  failure?: "transport" | "retryable" | "terminal" | "notReady";
};

const waiting: AnswerRecommendationsViewProps = {
  scopeKey: null,
  status: "waiting",
  hints: [],
};

export function parseAnswerHints(payload: string, turnId: string): Reply {
  if (payload.length > 15_360) throw new Error("Oversized response");
  const value = JSON.parse(payload) as unknown;
  if (typeof value !== "object" || value === null) throw new Error("Invalid response");
  const { turn_id, status, hints, retryable, waiting_for_close } = value as Record<string, unknown>;
  if (
    turn_id !== turnId ||
    (retryable !== undefined && (status !== "unavailable" || typeof retryable !== "boolean")) ||
    (waiting_for_close !== undefined && (waiting_for_close !== true || retryable !== true)) ||
    !Array.isArray(hints) ||
    typeof status !== "string" ||
    !["ready", "none", "unavailable", "pending"].includes(status) ||
    (status === "ready"
      ? hints.length < 1 ||
        hints.length > 3 ||
        hints.some((hint: unknown) => typeof hint !== "string" || !hint.trim() || hint.length > 300)
      : hints.length !== 0)
  ) {
    throw new Error("Invalid response");
  }
  return {
    status: status as Reply["status"],
    hints: hints as string[],
    retryable,
    waitingForClose: waiting_for_close === true,
  };
}

function latestTurn(segments: Segment[]): Turn | null {
  const latest = segments.findLast((segment) => !segment.final || segment.text.trim());
  if (!latest?.final) return null;
  const text = latest.text.trim();
  if (!text || !latest.id || latest.id.length > 128 || text.length > 3000) return null;
  const turn = { turn_id: latest.id, text };
  // SDK limit applies to encoded JSON, not JS string length.
  if (new TextEncoder().encode(JSON.stringify(turn)).length > 15_360) return null;
  return turn;
}

// Room/participant objects and track SID prevent cached captions crossing connections.
const roomIds = new WeakMap<Room, number>();
let nextRoomId = 0;
function roomId(room: Room) {
  if (!roomIds.has(room)) roomIds.set(room, ++nextRoomId);
  return roomIds.get(room);
}

// The SDK transcription hook retains prior segments on track replacement.
// Track the committed buffer boundary rather than accepting those stale segments.
export function useAnswerHints(visible: boolean): AnswerRecommendationsViewProps {
  const room = useRoomContext();
  const connection = useConnectionState();
  const { agent, audioTrack, state, agentTranscriptions } = useVoiceAssistant();
  const { localParticipant, microphoneTrack } = useLocalParticipant();
  const speaking = useIsSpeaking(localParticipant);
  const micRef = useMemo(
    () =>
      microphoneTrack
        ? {
            participant: localParticipant,
            publication: microphoneTrack,
            source: Track.Source.Microphone,
          }
        : undefined,
    [localParticipant, microphoneTrack],
  );
  const { segments: userSegments } = useTrackTranscription(micRef);
  const roomScope = JSON.stringify([
    roomId(room),
    localParticipant.sid,
    agent?.identity,
    agent?.sid,
    audioTrack?.publication.trackSid,
    connection,
  ]);
  const boundary = useRef<{ scope: string; old: Set<Segment> } | null>(null);
  const priorSegments = useRef<Segment[]>([]);
  const [revision, refresh] = useState(0);
  useLayoutEffect(() => {
    if (boundary.current?.scope !== roomScope) {
      // Initial mount may already have captions; after a scope change,
      // only accept newly received segment objects.
      boundary.current = { scope: roomScope, old: new Set(priorSegments.current) };
      refresh((n) => n + 1);
    }
    priorSegments.current = agentTranscriptions;
  }, [roomScope, agentTranscriptions]);
  const scopedSegments =
    boundary.current?.scope === roomScope
      ? agentTranscriptions.filter((segment) => !boundary.current?.old.has(segment))
      : [];
  const turn = latestTurn(scopedSegments);
  const teacher = scopedSegments.findLast((segment) => !segment.final || segment.text.trim());
  const turnKey = turn ? JSON.stringify([roomScope, turn.turn_id, turn.text]) : null;
  const teacherId = teacher ? JSON.stringify([roomScope, teacher.id]) : null;
  const answered =
    !!teacher &&
    userSegments.some(
      (segment) => segment.text.trim() && segment.firstReceivedTime >= teacher.firstReceivedTime,
    );
  const [consumed, setConsumed] = useState<string | null>(null);
  const previousEligible = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!teacherId) return;
    if (
      speaking ||
      answered ||
      ((state === "thinking" || state === "speaking") && previousEligible.current === teacherId)
    ) {
      setConsumed(teacherId);
    } else if (state === "listening" && turnKey) {
      previousEligible.current = teacherId;
    }
  }, [teacherId, turnKey, speaking, answered, state]);

  const key =
    connection === ConnectionState.Connected &&
    agent?.identity &&
    state === "listening" &&
    !speaking &&
    !answered &&
    teacherId !== consumed
      ? turnKey
      : null;
  const current = useRef<Entry | null>(null);
  const committedVisible = useRef(false);
  useLayoutEffect(() => {
    committedVisible.current = visible;
    return () => {
      committedVisible.current = false;
    };
  }, [visible]);
  const turnId = turn?.turn_id;
  const turnText = turn?.text;
  useLayoutEffect(() => {
    if (!key || !turnId || !turnText) {
      current.current = null;
    } else if (current.current?.key !== key) {
      current.current = {
        key,
        turn: { turn_id: turnId, text: turnText },
        status: "idle",
        hints: [],
        polls: 0,
        retries: 0,
        transportRetries: 0,
        controller: new AbortController(),
        readinessRetried: false,
      };
    }
    // Invalidate during commit, before any old promise or timer can run.
    refresh((n) => n + 1);
    return () => {
      current.current?.controller.abort();
      current.current = null;
    };
  }, [key, turnId, turnText]);

  useEffect(() => {
    const entry = current.current;
    if (!visible || !entry || entry.key !== key || !agent?.identity) return;
    if (entry.status !== "idle" && entry.status !== "pending") return;

    const send = async () => {
      if (current.current !== entry || !committedVisible.current) return;
      entry.status = "loading";
      refresh((n) => n + 1);
      entry.failure = undefined;
      let received = false;
      try {
        const payload = await performAnswerHintRpc(
          room.localParticipant,
          agent.identity,
          JSON.stringify(entry.turn),
          entry.controller.signal,
        );
        if (current.current !== entry) return;
        received = true;
        const response = parseAnswerHints(payload, entry.turn.turn_id);
        // A previous stream is closing. No generation has started on this
        // turn. Share the bounded readiness polls, never poll a model failure.
        entry.status = response.waitingForClose ? "pending" : response.status;
        entry.hints = response.hints;
        if (entry.status === "unavailable") {
          // Older Agents omit retryable. Limit them locally to one manual retry.
          entry.failure = response.retryable === false ? "terminal" : "retryable";
        } else if (entry.status === "pending" && entry.polls >= PENDING_DELAYS.length) {
          entry.status = "unavailable";
          entry.failure = "notReady";
        }
      } catch (error) {
        if (current.current !== entry) return;
        entry.status = "unavailable";
        entry.hints = [];
        entry.failure = received ? "terminal" : rpcFailure(error);
      }
      refresh((n) => n + 1);
    };

    let cancelled = false;
    if (entry.status === "idle") {
      queueMicrotask(() => {
        if (!cancelled && entry.status === "idle") void send();
      });
      return () => {
        cancelled = true;
      };
    }
    const timer = setTimeout(() => {
      if (
        cancelled ||
        current.current !== entry ||
        !committedVisible.current ||
        entry.status !== "pending"
      )
        return;
      entry.polls += 1;
      void send();
    }, PENDING_DELAYS[entry.polls]);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key, visible, room, agent?.identity, revision]);

  const entry = current.current;
  if (!visible || !key || !entry || entry.key !== key) return waiting;
  const transportFailure = entry.failure === "transport";
  const extraTransport = transportFailure && entry.transportRetries < MAX_EXTRA_TRANSPORT_RETRIES;
  const notReady = entry.failure === "notReady";
  const canRetry =
    entry.status === "unavailable" &&
    entry.failure !== "terminal" &&
    (notReady ? !entry.readinessRetried : extraTransport || entry.retries < MAX_MANUAL_RETRIES);
  return {
    transportFailure,
    scopeKey: entry.status === "ready" ? key : null,
    status: ["idle", "pending", "loading"].includes(entry.status)
      ? "loading"
      : (entry.status as AnswerRecommendationsViewProps["status"]),
    hints: entry.hints,
    retry: canRetry
      ? () => {
          if (
            current.current !== entry ||
            !committedVisible.current ||
            entry.status !== "unavailable"
          )
            return;
          if (notReady) entry.readinessRetried = true;
          else if (extraTransport) entry.transportRetries += 1;
          else entry.retries += 1;
          entry.polls = 0;
          entry.status = "idle";
          refresh((n) => n + 1);
        }
      : undefined,
  };
}
