import type { Page } from "@playwright/test";

export async function stubLiveKitModule(page: Page): Promise<void> {
  await page.route("**/@livekit_components-react.js*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: `
let attached = false;
export function LiveKitRoom({connect, onConnected, children}) {
  if (connect && !attached) {
    attached = true;
    queueMicrotask(() => onConnected?.());
  }
  return children;
}
export function RoomAudioRenderer() { return null; }
export function useConnectionState() {
  return "connected";
}

const localParticipant = { sid: "local-sid", identity: "fixture-user", performRpc: async (params) => {
  (window.__answerHintRpcs ??= []).push(params);
  const turn = JSON.parse(params.payload);
  if (turn.turn_id === "delayed") return await new Promise((resolve) => { window.__resolveHint = resolve; });
  if (turn.turn_id === "invitation") return JSON.stringify({ turn_id: turn.turn_id, status: "ready", hints: ["I enjoy reading short stories."] });
  return JSON.stringify({ turn_id: turn.turn_id, status: "ready", hints: ["My name is ... and I'm learning English.", "I'm ... Nice to meet you!", "You can call me ..."] });
}};
const room = { localParticipant };
const agent = { sid: "agent-sid", identity: "fixture-agent" };
const timestamp = Date.now();
export function useIsSpeaking() { return window.__fixtureSpeaking ?? false; }

export function useVoiceAssistant() {
  return {
    agent,
    state: "listening",
    audioTrack: null,
    agentTranscriptions: window.__fixtureTeacher ?? [
      {
        id: "fixture-question",
        text: "What is your name?",
        final: true,
        firstReceivedTime: timestamp,
      },
    ],
  };
}

export function useRoomContext() {
  return room;
}

export function useDataChannel() {}

export function useLocalParticipant() {
  return { localParticipant, microphoneTrack: null };
}

export function useTrackTranscription() {
  return { segments: [] };
}

export function BarVisualizer() {
  return null;
}

export function VoiceAssistantControlBar() {
  return null;
}
`,
    });
  });
}
