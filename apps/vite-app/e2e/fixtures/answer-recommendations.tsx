import React, { useState, useEffect } from "react";
import ReactDOM from "react-dom/client";
import { AnswerRecommendationsView } from "../../src/components/session/AnswerRecommendations";
import "../../src/styles.css";

document.documentElement.setAttribute("data-theme", "warm");

export interface TranscriptionSegment {
  id: string;
  text: string;
  final: boolean;
  firstReceivedTime?: number;
}

export interface FixtureVoiceState {
  agentTranscriptions: TranscriptionSegment[];
  hints: string[];
  state: "disconnected" | "connecting" | "listening" | "thinking" | "speaking";
}

declare global {
  interface Window {
    __echotalkVoiceAssistantData?: FixtureVoiceState;
    __updateVoiceAssistantData?: (data: Partial<FixtureVoiceState>) => void;
    __clipboardWrites?: string[];
  }
}

if (!window.__clipboardWrites) {
  window.__clipboardWrites = [];
}

const defaultState: FixtureVoiceState = {
  agentTranscriptions: [
    {
      id: "seg-1",
      text: "What is your name?",
      final: true,
      firstReceivedTime: Date.now(),
    },
  ],
  state: "listening",
  hints: [
    "My name is ... and I'm learning English.",
    "I'm ... Nice to meet you!",
    "You can call me ... I'm from China.",
  ],
};

window.__echotalkVoiceAssistantData = defaultState;

function FixtureApp() {
  const [data, setData] = useState(defaultState);

  useEffect(() => {
    window.__updateVoiceAssistantData = (data: Partial<FixtureVoiceState>) => {
      window.__echotalkVoiceAssistantData = {
        ...(window.__echotalkVoiceAssistantData || defaultState),
        ...data,
      };
      setData(window.__echotalkVoiceAssistantData);
    };
    const onUpdate = (event: Event) => setData((event as CustomEvent<FixtureVoiceState>).detail);
    window.addEventListener("voice-assistant-update", onUpdate);
    return () => window.removeEventListener("voice-assistant-update", onUpdate);
  }, []);

  const segment = data.agentTranscriptions.at(-1);
  const text = segment?.text.trim();
  const ready = segment?.final && text && data.state === "listening";

  return (
    <div className="space-y-3">
      <div
        data-testid="fixture-disclaimer"
        className="rounded-md bg-amber-50 px-2 py-1 text-[11px] [overflow-wrap:anywhere] break-words text-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
      >
        [E2E 夹具桩] 挂载真实 AnswerRecommendationsView，注入合成提示与 clipboard 桩。
      </div>
      <div data-testid="fixture-component-container">
        <AnswerRecommendationsView
          scopeKey={ready ? JSON.stringify([segment.id, text]) : null}
          status={ready ? "ready" : "waiting"}
          hints={ready ? data.hints : []}
        />
      </div>
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  ReactDOM.createRoot(rootEl).render(<FixtureApp />);
}
