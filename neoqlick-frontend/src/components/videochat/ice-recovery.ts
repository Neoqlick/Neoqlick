/**
 * Transient ICE disconnect tolerance and one-shot ICE restart decisions for a 1:1 Videochat call.
 * Keeps short Wi-Fi / mobile handoffs alive instead of dropping straight to the next stranger.
 */

/** Wait this long in `disconnected` before attempting an ICE restart (many handoffs self-heal). */
export const ICE_DISCONNECTED_GRACE_MS = 4_000;
/** Give up on an ICE restart that does not reach `connected` within this window. */
export const ICE_RESTART_TIMEOUT_MS = 8_000;
/**
 * Extra wait for the side that does not restart: it learns of a resume one hop before the initiator
 * does, so it waits a little longer than the initiator's window before moving on.
 */
export const ICE_RESTART_WAIT_MARGIN_MS = 2_000;
/** At most one ICE restart per peer connection before moving on to the next person. */
export const ICE_RESTART_MAX = 1;

export type IceRecoveryAction =
  | { kind: 'connected' }
  | { kind: 'wait'; delayMs: number }
  | { kind: 'restart'; delayMs: number }
  | { kind: 'give-up' }
  | { kind: 'ignore' };

/**
 * Decides what to do when `RTCPeerConnection.connectionState` changes. Only the initiator
 * restarts ICE (two restart offers at once collide); the other side waits for that offer and
 * gives up after the same window the initiator has to get the restart through.
 */
export function decideIceRecovery(
  state: RTCPeerConnectionState,
  restartsUsed: number,
  initiator: boolean,
): IceRecoveryAction {
  if (state === 'connected') return { kind: 'connected' };
  if (state === 'disconnected') {
    if (!initiator) {
      return { kind: 'wait', delayMs: ICE_DISCONNECTED_GRACE_MS + ICE_RESTART_TIMEOUT_MS };
    }
    if (restartsUsed >= ICE_RESTART_MAX) {
      return { kind: 'wait', delayMs: ICE_DISCONNECTED_GRACE_MS };
    }
    return { kind: 'restart', delayMs: ICE_DISCONNECTED_GRACE_MS };
  }
  if (state === 'failed') {
    if (!initiator) return { kind: 'wait', delayMs: ICE_RESTART_TIMEOUT_MS };
    if (restartsUsed >= ICE_RESTART_MAX) return { kind: 'give-up' };
    return { kind: 'restart', delayMs: 0 };
  }
  return { kind: 'ignore' };
}
