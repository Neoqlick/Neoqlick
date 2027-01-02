/**
 * A page's connection to a Swipe Live: the chat socket (comments, reactions, who watches, removals,
 * the end) and the media room, each with its own fate. An API deploy closes the socket and leaves
 * the video running; a media restart leaves the chat. Whatever is missing comes back with one new
 * ticket, and the Live is over for this page when the tries to have its video run out: while the
 * video works, a chat that does not come back is asked for again and again.
 */
import type { LiveMediaAccess, LiveMediaEvents, LiveMediaState } from './live-media';
import {
  isRecoverableLiveClose,
  LIVE_PROTOCOL,
  LIVE_RELOAD_CLOSE,
  LIVE_RETRY_WAITS_MS,
} from './swipe-live';
import { createRestartBackoff, isServiceRestart } from './ws-restart';

type TicketParts = { ticket: string; livekit?: LiveMediaAccess };
export type LiveTicketAnswer =
  | { ok: true; ticket: TicketParts }
  | { ok: false; reason: 'gone' | 'kicked' | 'error' | 'busy' | 'unavailable' };

/** Why the Live is over for this page. */
export type LiveEnd = 'ended' | 'kicked' | 'busy' | 'unavailable' | 'reload';

export type LiveConnectionOptions = {
  role: 'host' | 'viewer';
  /** The host's first ticket comes with the start; a viewer asks for theirs. */
  ticket?: TicketParts;
  askTicket: () => Promise<LiveTicketAnswer>;
  socketUrl: string;
  openMedia: (access: LiveMediaAccess, events: LiveMediaEvents) => { close: () => void };
  /** Everything the socket says but the end and a removal, which are `onEnd`. */
  onMessage: (message: Record<string, unknown>) => void;
  /** Whether the chat works. */
  onChat: (up: boolean) => void;
  onMedia: (state: LiveMediaState) => void;
  onEnd: (why: LiveEnd) => void;
  /**
   * Whether a removal from the media with no reason on a live chat is only the end of a turn on
   * camera, so that this page joins back as a viewer. Without it a removal is the end: the person
   * may be watching another Live now, and two pages that both went back would throw each other out.
   */
  rejoins?: () => boolean;
};

export type LiveConnection = {
  /** Sends a message on the socket; false when it is not open. */
  send: (message: Record<string, unknown>) => boolean;
  close: () => void;
};

/** A removal from the media room usually comes with its reason on the socket: it gets this long. */
const REASON_WAIT_MS = 2_000;
/** The video's tries start again only after it has worked this long, the chat's after both have. */
const STABLE_MS = 10_000;
/**
 * The server says something every 5 seconds. A socket silent this long is dead, although a phone that
 * lost its network for a while may never be told: the person would not count, nor get any comment.
 */
const CHAT_SILENCE_MS = 15_000;
const CHAT_CHECK_MS = 5_000;

export function connectLive(options: LiveConnectionOptions): LiveConnection {
  const restart = createRestartBackoff();
  const missing = new Set<'chat' | 'media'>(['chat', 'media']);
  let tries = 0;
  /** Tries for the chat alone, with the video working: they never end the Live. */
  let chatTries = 0;
  let over = false;
  /** The media played (or was sent) at least once: later trouble is a drop, not a refusal. */
  let joined = false;
  let asking = false;
  /** The media room is healing by itself: not missing, and not working either. */
  let healing = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** The try that waits is for the chat alone. */
  let retryIsChat = false;
  let reasonTimer: ReturnType<typeof setTimeout> | null = null;
  let stableTimer: ReturnType<typeof setTimeout> | null = null;
  let mediaStableTimer: ReturnType<typeof setTimeout> | null = null;
  let socket: WebSocket | null = null;
  let media: { close: () => void } | null = null;

  function close() {
    over = true;
    if (retryTimer) clearTimeout(retryTimer);
    if (reasonTimer) clearTimeout(reasonTimer);
    unstable();
    mediaUnstable();
    retryTimer = null;
    reasonTimer = null;
    const [ws, room] = [socket, media];
    socket = null;
    media = null;
    room?.close();
    ws?.close();
  }

  function unstable() {
    if (stableTimer) clearTimeout(stableTimer);
    stableTimer = null;
  }

  function mediaUnstable() {
    if (mediaStableTimer) clearTimeout(mediaStableTimer);
    mediaStableTimer = null;
  }

  function end(why: LiveEnd) {
    if (over) return;
    close();
    options.onEnd(why);
  }

  function lost(part: 'chat' | 'media') {
    if (over) return;
    missing.add(part);
    unstable();
    if (part === 'media') mediaUnstable();
    if (part === 'chat') options.onChat(false);
    else options.onMedia('reconnecting');
    // The video does not wait behind a try for the chat alone, whose waits grow with nobody missing it.
    if (part === 'media' && retryTimer && retryIsChat) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    retry();
  }

  function found(part: 'chat' | 'media') {
    missing.delete(part);
    // The video's tries are its own: a chat that is away for long must not add up its drops.
    if (part === 'media' && !mediaStableTimer) {
      mediaStableTimer = setTimeout(() => {
        mediaStableTimer = null;
        tries = 0;
      }, STABLE_MS);
    }
    if (missing.size > 0 || healing || stableTimer) return;
    stableTimer = setTimeout(() => {
      stableTimer = null;
      chatTries = 0;
    }, STABLE_MS);
  }

  /** One ticket at a time, for everything that is missing when it arrives. */
  function retry() {
    // A viewer just taken out of the media may be watching another Live: a ticket would take them
    // out of it, so nothing is asked for until the reason is known.
    if (over || asking || retryTimer || reasonTimer) return;
    const chatOnly = !missing.has('media') && !healing;
    let wait = restart.active ? restart.next() : null;
    retryIsChat = wait === null && chatOnly;
    if (retryIsChat) {
      wait = LIVE_RETRY_WAITS_MS[Math.min(chatTries++, LIVE_RETRY_WAITS_MS.length - 1)]!;
    } else {
      wait ??= LIVE_RETRY_WAITS_MS[tries++] ?? null;
    }
    if (wait === null) {
      end(joined ? 'ended' : 'unavailable');
      return;
    }
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void ask();
    }, wait);
  }

  async function ask() {
    asking = true;
    // A Server Action that never reached the server (the network, a deploy) rejects.
    const answer = await options
      .askTicket()
      .catch((): LiveTicketAnswer => ({ ok: false, reason: 'error' }));
    asking = false;
    if (over) return;
    if (answer.ok) {
      if (!reasonTimer) open(answer.ticket);
    } else if (answer.reason === 'kicked') {
      end('kicked');
    } else if (answer.reason === 'gone') {
      end('ended');
    } else if (answer.reason === 'error' || joined) {
      // Busy or unavailable in the middle of a Live is a restart of the media server: it passes.
      retry();
    } else {
      end(answer.reason);
    }
  }

  function open(ticket: TicketParts) {
    if (!ticket.livekit) {
      end('unavailable');
      return;
    }
    if (missing.has('chat')) openSocket(ticket.ticket);
    if (missing.has('media')) openMedia(ticket.livekit);
  }

  function openMedia(access: LiveMediaAccess) {
    media?.close();
    healing = false;
    media = options.openMedia(access, {
      onState: (state) => {
        if (over) return;
        healing = state === 'reconnecting';
        if (!healing) {
          joined = true;
          found('media');
        } else {
          unstable();
          mediaUnstable();
        }
        options.onMedia(state);
      },
      onLost: (why) => {
        if (over) return;
        media = null;
        healing = false;
        if (why === 'replaced') {
          end('ended');
        } else if (why === 'removed' && options.role === 'viewer') {
          // Removed by the host, blocked, or watching another Live now: never a reason to go back.
          // The exception is a guest whose turn has just ended and whom the API took off the air: a
          // plain ticket joins them back, and tells a real removal (kicked, or gone).
          if (retryTimer) clearTimeout(retryTimer);
          retryTimer = null;
          reasonTimer = setTimeout(() => {
            reasonTimer = null;
            const alive = socket?.readyState === WebSocket.OPEN && !missing.has('chat');
            if (alive && options.rejoins?.()) lost('media');
            else end('ended');
          }, REASON_WAIT_MS);
        } else {
          lost('media');
        }
      },
    });
  }

  function openSocket(ticket: string) {
    // One that is still opening when another ticket comes would fight the new one for the place.
    const old = socket;
    const ws = new WebSocket(options.socketUrl);
    socket = ws;
    old?.close();
    // From the start: one that never opens, or never answers, is as dead as one that went silent.
    let heardAt = Date.now();
    const check = setInterval(() => {
      if (socket !== ws) clearInterval(check);
      else if (Date.now() - heardAt > CHAT_SILENCE_MS) {
        clearInterval(check);
        socket = null;
        ws.close();
        lost('chat');
      }
    }, CHAT_CHECK_MS);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', ticket, v: LIVE_PROTOCOL }));
    ws.onmessage = (event) => {
      if (over || socket !== ws) return;
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      heardAt = Date.now();
      if (message.type === 'beat') return;
      if (message.type === 'ended') {
        end('ended');
        return;
      }
      if (message.type === 'kicked' || (message.type === 'error' && message.code === 'KICKED')) {
        end('kicked');
        return;
      }
      // A page from before the recording joining a recorded Live: it is to be loaded again.
      if (message.type === 'error' && message.code === 'RELOAD') {
        end('reload');
        return;
      }
      if (message.type === 'ready') {
        restart.reset();
        found('chat');
        options.onChat(true);
      }
      options.onMessage(message);
    };
    ws.onclose = (event) => {
      clearInterval(check);
      if (over || socket !== ws) return;
      socket = null;
      if (event.code === LIVE_RELOAD_CLOSE) {
        end('reload');
        return;
      }
      if (!isRecoverableLiveClose(event.code)) {
        end('ended');
        return;
      }
      if (isServiceRestart(event.code)) restart.begin();
      lost('chat');
    };
  }

  if (options.ticket) open(options.ticket);
  else void ask();

  return {
    send(message) {
      if (socket?.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify(message));
      return true;
    },
    close,
  };
}
