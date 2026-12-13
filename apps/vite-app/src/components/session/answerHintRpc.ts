import { LocalParticipant, RpcError, version } from "livekit-client";

const RESPONSE_TIMEOUT = 30_000;

// livekit-client 2.17.2 awaits publishRpcRequest inside an async Promise
// executor. A send rejection otherwise escapes performRpc and its timers are
// never armed. Intercept only this call, never mutate the Room or its prototype.
// Remove this version-specific adapter once the SDK propagates send failures.
function rpcReceiver(participant: LocalParticipant, onSendFailure: () => void): LocalParticipant {
  if (version !== "2.17.2" || !(participant instanceof LocalParticipant)) return participant;
  const publish: unknown = Reflect.get(participant, "publishRpcRequest");
  if (typeof publish !== "function") return participant;
  return Object.create(participant, {
    publishRpcRequest: {
      value: async (...args: unknown[]) => {
        try {
          await Reflect.apply(publish, participant, args);
        } catch {
          // The SDK still owns its normal bounded ack/response cleanup.
          onSendFailure();
        }
      },
    },
  }) as LocalParticipant;
}

export function performAnswerHintRpc(
  participant: LocalParticipant,
  destinationIdentity: string,
  payload: string,
  signal: AbortSignal,
): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: () => void;
  return new Promise<string>((resolve, reject) => {
    cancel = () => reject(signal.reason);
    if (signal.aborted) return cancel();
    signal.addEventListener("abort", cancel, { once: true });
    // Include the send itself. A timeout is ambiguous and never auto-retried.
    timer = setTimeout(
      () => reject(new RpcError(RpcError.ErrorCode.RESPONSE_TIMEOUT, "Timeout")),
      RESPONSE_TIMEOUT,
    );
    const receiver = rpcReceiver(participant, () => {
      reject(new RpcError(RpcError.ErrorCode.SEND_FAILED, "Send failed"));
    });
    receiver
      .performRpc({
        destinationIdentity,
        method: "echotalk.answer_hints.v1",
        payload,
        responseTimeout: RESPONSE_TIMEOUT,
      })
      .then(resolve, reject);
  }).finally(() => {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  });
}
