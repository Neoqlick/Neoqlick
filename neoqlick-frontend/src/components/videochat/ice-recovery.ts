/**
 * Transient ICE disconnect tolerance and one-shot ICE restart decisions for a 1:1 Videochat call.
 * Keeps short Wi-Fi / mobile handoffs alive instead of dropping straight to the next stranger.
 */

/** Wait this long in `disconnected` before attempting an ICE restart (many handoffs self-heal). */
export const ICE_DISCONNECTED_GRACE_MS = 4_000;
/** Non-initiator waits slightly before sending an ICE restart offer so the initiator avoids glare. */
export const ICE_NON_INITIATOR_DELAY_MS = 1_500;
/** Give up on an ICE restart that does not reach `connected` within this window. */
export const ICE_RESTART_TIMEOUT_MS = 8_000;
/** At most one ICE restart per peer connection before moving on to the next person. */
export const ICE_RESTART_MAX = 1;

export type IceRecoveryAction =
  | { kind: 'connected' }
  | { kind: 'wait'; delayMs: number }
  | { kind: 'restart'; delayMs: number }
  | { kind: 'give-up' }
  | { kind: 'ignore' };

/**
 * Decides what to do when `RTCPeerConnection.connectionState` changes.
 */
export function decideIceRecovery(
  state: RTCPeerConnectionState,
  restartsUsed: number,
  initiator: boolean,
): IceRecoveryAction {
  if (state === 'connected') return { kind: 'connected' };
  if (state === 'disconnected') {
    if (restartsUsed >= ICE_RESTART_MAX) {
      return { kind: 'wait', delayMs: ICE_DISCONNECTED_GRACE_MS };
    }
    return {
      kind: 'restart',
      delayMs: ICE_DISCONNECTED_GRACE_MS + (initiator ? 0 : ICE_NON_INITIATOR_DELAY_MS),
    };
  }
  if (state === 'failed') {
    if (restartsUsed >= ICE_RESTART_MAX) return { kind: 'give-up' };
    return {
      kind: 'restart',
      delayMs: initiator ? 0 : ICE_NON_INITIATOR_DELAY_MS,
    };
  }
  return { kind: 'ignore' };
}
