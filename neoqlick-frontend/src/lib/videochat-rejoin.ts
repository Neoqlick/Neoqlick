/**
 * The life of one room of Videochat as its page sees it (a 1:1 call, or a group's): a run. Whoever
 * makes a run owns a room, a token and a few timers, and stops it when the call ends, so that an
 * old room never shows its picture in a new call, nor keeps a token. When the room is lost the run
 * asks the socket for a new token (`media-token`), with waits between the tries, and joins again with
 * the answer. Pure: the page feeds it, a test drives it.
 */
import type { LiveMediaAccess } from './live-media';

/** The waits before each new token when a room is lost; after the last one the call is given up. */
export const REJOIN_WAITS_MS = [0, 2_000, 4_000, 8_000, 15_000] as const;
/** How long a `media-token` answer is waited for before it is asked for again. */
export const TOKEN_ANSWER_MS = 10_000;
/**
 * A room counts as healthy (and the tries start over) only after it has stayed up this long: one that
 * is up for an instant and lost again, as a publication that keeps failing, goes on with longer waits.
 */
export const HEALTHY_MS = 10_000;
/** A 1:1 call whose other person is not in the room after this long moves on to the next one. */
export const PAIR_JOIN_MS = 20_000;

export type RunDeps = {
  /** Asks the socket for a token; false when the socket is closed (it is asked again on return). */
  ask: () => boolean;
  /** Joins the room with a token. */
  join: (access: LiveMediaAccess) => void;
  /** No more tries: the page says so and moves on. */
  giveUp: () => void;
};

export type Run = {
  /** False once the run is stopped: whatever it is told after that is ignored. */
  readonly alive: boolean;
  /** It is waiting for a token (waiting to ask, or asked and not answered). */
  readonly wants: boolean;
  /** The room was lost (or could not be joined): a new token will be asked for. */
  lost: () => void;
  /** The room is joined: the tries start over once it has stayed up for `HEALTHY_MS`. */
  connected: () => void;
  /** The socket is back: a token that could not be asked for is asked for now. */
  socketBack: () => void;
  /** The server's answer. True when this run used it (only a run that wants one does). */
  token: (access: LiveMediaAccess) => boolean;
  /** `media-unavailable` for the token asked: tried again at the next wait. */
  unavailable: () => void;
  /** `media-denied`: the call is not the person's any more. */
  denied: () => void;
  /** The end: timers cleared, nothing more is asked or joined. */
  stop: () => void;
};

export function createRun(deps: RunDeps): Run {
  const state = { alive: true, wants: false, asked: false, attempt: 0 };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let healthy: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const unsteady = () => {
    clearTimeout(healthy);
    healthy = undefined;
  };

  /** Schedules the next try, or gives up when the waits are used up. */
  function retry() {
    clear();
    unsteady();
    if (!state.alive) return;
    const wait = REJOIN_WAITS_MS[state.attempt];
    state.attempt += 1;
    if (wait === undefined) {
      state.wants = false;
      state.asked = false;
      deps.giveUp();
      return;
    }
    state.wants = true;
    state.asked = false;
    timer = setTimeout(ask, wait);
  }

  function ask() {
    timer = undefined;
    if (!state.alive || !state.wants) return;
    state.asked = deps.ask();
    // Asked: the answer is waited for. Not asked (the socket is down): `socketBack` asks.
    if (state.asked) timer = setTimeout(retry, TOKEN_ANSWER_MS);
  }

  return {
    get alive() {
      return state.alive;
    },
    get wants() {
      return state.wants;
    },
    lost() {
      if (state.alive && !state.wants) retry();
    },
    connected() {
      // Told again while the time runs (`live` comes again after a healing): it is not restarted.
      if (healthy) return;
      healthy = setTimeout(() => {
        healthy = undefined;
        if (state.alive) state.attempt = 0;
      }, HEALTHY_MS);
    },
    socketBack() {
      if (!state.alive || !state.wants || state.asked) return;
      clear();
      ask();
    },
    token(access) {
      if (!state.alive || !state.wants) return false;
      state.wants = false;
      state.asked = false;
      clear();
      deps.join(access);
      return true;
    },
    unavailable() {
      if (state.alive && state.wants) retry();
    },
    denied() {
      if (!state.alive || !state.wants) return;
      state.wants = false;
      state.asked = false;
      clear();
      deps.giveUp();
    },
    stop() {
      unsteady();
      state.alive = false;
      state.wants = false;
      state.asked = false;
      clear();
    },
  };
}
