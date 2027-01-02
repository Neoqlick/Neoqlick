import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  connectLive,
  type LiveConnection,
  type LiveEnd,
  type LiveTicketAnswer,
} from './live-connection';
import type { LiveMediaEvents } from './live-media';
import { LIVE_RETRY_WAITS_MS } from './swipe-live';

class FakeSocket {
  static all: FakeSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  sent: unknown[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
    this.readyState = 3;
    // A browser says it later, to a page that no longer listens.
    this.onclose?.({ code: 1005 });
  }
  opens() {
    this.readyState = 1;
    this.onopen?.();
  }
  says(message: unknown) {
    this.onmessage?.({ data: typeof message === 'string' ? message : JSON.stringify(message) });
  }
  dies(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

type FakeRoom = { token: string; events: LiveMediaEvents; closed: boolean };
let rooms: FakeRoom[];
let ends: LiveEnd[];
let chat: boolean[];
let media: string[];
let messages: unknown[];
let connection: LiveConnection;
const askTicket = vi.fn<() => Promise<LiveTicketAnswer>>();

const ticket = (n: number) => ({
  ticket: `ticket-${n}`,
  livekit: { url: 'wss://rtc.test', token: `media-${n}` },
});

/** Whether the page has just left the camera (see `rejoins`). */
let rejoins = false;

function connect(role: 'host' | 'viewer' = 'viewer', first = role === 'host') {
  connection = connectLive({
    role,
    ticket: first ? ticket(0) : undefined,
    askTicket,
    socketUrl: 'wss://swipe.test/ws',
    openMedia: (access, events) => {
      const room: FakeRoom = { token: access.token, events, closed: false };
      rooms.push(room);
      return { close: () => void (room.closed = true) };
    },
    onMessage: (message) => messages.push(message),
    onChat: (up) => chat.push(up),
    onMedia: (state) => media.push(state),
    onEnd: (why) => ends.push(why),
    rejoins: () => rejoins,
  });
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const socket = (n: number) => FakeSocket.all[n]!;
/** Time goes by with a server that answers: it says something every 5 seconds. */
async function advanceHeard(ms: number) {
  for (let left = ms; left > 0; left -= 5_000) {
    FakeSocket.all.at(-1)!.says({ type: 'beat' });
    await advance(Math.min(left, 5_000));
  }
}

/** A page that watches: the chat is in and the video plays. */
async function onAir(role: 'host' | 'viewer' = 'viewer') {
  connect(role);
  await advance(0);
  socket(0).opens();
  socket(0).says({ type: 'ready' });
  rooms[0]!.events.onState('live');
}

beforeEach(() => {
  rejoins = false;
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeSocket);
  FakeSocket.all = [];
  rooms = [];
  ends = [];
  chat = [];
  media = [];
  messages = [];
  let n = 0;
  askTicket.mockReset().mockImplementation(async () => ({ ok: true, ticket: ticket(++n) }));
});

afterEach(() => {
  connection.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the connection to a Live', () => {
  it('opens the chat and the media of one ticket', async () => {
    await onAir();
    expect(askTicket).toHaveBeenCalledTimes(1);
    expect(socket(0).url).toBe('wss://swipe.test/ws');
    expect(socket(0).sent).toEqual([{ type: 'auth', ticket: 'ticket-1', v: 5 }]);
    expect(rooms.map((room) => room.token)).toEqual(['media-1']);
    expect(chat).toEqual([true]);
    expect(media).toEqual(['live']);
  });

  it('a host uses the ticket of the start', async () => {
    await onAir('host');
    expect(askTicket).not.toHaveBeenCalled();
    expect(rooms[0]!.token).toBe('media-0');
  });

  it('sends only on an open socket, and passes on what it does not know', async () => {
    connect();
    await advance(0);
    expect(connection.send({ type: 'comment' })).toBe(false);
    socket(0).opens();
    expect(connection.send({ type: 'comment' })).toBe(true);
    socket(0).says('not JSON');
    socket(0).says({ type: 'comment', text: 'hi' });
    expect(messages).toEqual([{ type: 'comment', text: 'hi' }]);
  });

  it('a lost chat comes back alone: the video goes on', async () => {
    await onAir();
    socket(0).dies(1006);
    expect(chat).toEqual([true, false]);
    await advance(LIVE_RETRY_WAITS_MS[0]);
    expect(FakeSocket.all).toHaveLength(2);
    expect(rooms).toHaveLength(1);
    expect(rooms[0]!.closed).toBe(false);
  });

  it('a chat that went silent without closing is opened again, and the video goes on', async () => {
    await onAir();
    socket(0).says({ type: 'beat' });
    expect(messages).toEqual([{ type: 'ready' }]);
    for (let i = 0; i < 6; i += 1) {
      await advance(5_000);
      socket(0).says({ type: 'beat' });
    }
    expect(askTicket).toHaveBeenCalledTimes(1);
    await advance(20_000);
    expect(socket(0).closed).toBe(true);
    expect(chat).toEqual([true, false]);
    await advance(LIVE_RETRY_WAITS_MS[0]);
    expect(askTicket).toHaveBeenCalledTimes(2);
    expect(FakeSocket.all).toHaveLength(2);
    expect(rooms).toHaveLength(1);
    expect(rooms[0]!.closed).toBe(false);
  });

  it('a chat that never said a word is as silent as one that stopped', async () => {
    await onAir();
    await advance(20_000);
    expect(socket(0).closed).toBe(true);
    expect(chat).toEqual([true, false]);
    await advance(LIVE_RETRY_WAITS_MS[0]);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('a socket that never opens is given up, and another one is tried', async () => {
    connect();
    await advance(0);
    rooms[0]!.events.onState('live');
    await advance(20_000 + LIVE_RETRY_WAITS_MS[0]);
    expect(socket(0).closed).toBe(true);
    expect(FakeSocket.all).toHaveLength(2);
    expect(rooms).toHaveLength(1);
  });

  it('a chat that does not come back is tried for ever: the video works', async () => {
    await onAir();
    askTicket.mockRejectedValue(new Error('offline'));
    socket(0).dies(1006);
    await advance(10 * 60_000);
    expect(ends).toEqual([]);
    expect(rooms[0]!.closed).toBe(false);
    // The waits grow to 20 seconds and stay there.
    const tried = askTicket.mock.calls.length;
    await advance(60_000);
    expect(askTicket.mock.calls.length - tried).toBe(3);
    askTicket.mockResolvedValue({ ok: true, ticket: ticket(9) });
    await advance(20_000);
    socket(1).opens();
    socket(1).says({ type: 'ready' });
    expect(chat).toEqual([true, false, true]);
  });

  it('a restart of the API longer than its time does not end a Live whose video works', async () => {
    await onAir();
    askTicket.mockRejectedValue(new Error('offline'));
    socket(0).dies(1012);
    await advance(10 * 60_000);
    expect(ends).toEqual([]);
  });

  it('with the chat away for long, a video that comes back each time never ends it', async () => {
    await onAir();
    const back = () => askTicket.mockResolvedValue({ ok: true, ticket: ticket(9) });
    const away = () => askTicket.mockRejectedValue(new Error('offline'));
    away();
    socket(0).dies(1006);
    for (let i = 0; i < 10; i += 1) {
      await advance(60_000);
      back();
      rooms.at(-1)!.events.onLost('dropped');
      await advance(LIVE_RETRY_WAITS_MS[0]);
      away();
      rooms.at(-1)!.events.onState('live');
      FakeSocket.all.at(-1)!.dies(1006);
    }
    expect(rooms).toHaveLength(11);
    expect(ends).toEqual([]);
  });

  it('nor does one that heals by itself now and then', async () => {
    await onAir();
    askTicket.mockRejectedValue(new Error('offline'));
    socket(0).dies(1006);
    for (let i = 0; i < 20; i += 1) {
      await advance(60_000);
      rooms[0]!.events.onState('reconnecting');
      await advance(8_000);
      rooms[0]!.events.onState('live');
    }
    expect(ends).toEqual([]);
  });

  it('a video lost at the end of a restart has its own tries after it', async () => {
    await onAir();
    askTicket.mockRejectedValue(new Error('offline'));
    socket(0).dies(1012);
    await advance(2 * 60_000 + 50_000);
    rooms[0]!.events.onLost('dropped');
    const all = LIVE_RETRY_WAITS_MS.reduce((sum, wait) => sum + wait, 0);
    await advance(all);
    expect(ends).toEqual([]);
    await advance(60_000);
    expect(ends).toEqual(['ended']);
  });

  it('a viewer taken out of the media asks for no ticket until the reason is known', async () => {
    await onAir();
    rejoins = true;
    askTicket.mockRejectedValueOnce(new Error('offline'));
    socket(0).dies(1006);
    await advance(LIVE_RETRY_WAITS_MS[0]);
    expect(askTicket).toHaveBeenCalledTimes(2);
    await advance(1_000);
    rooms[0]!.events.onLost('removed');
    await advance(60_000);
    expect(askTicket).toHaveBeenCalledTimes(2);
    expect(ends).toEqual(['ended']);
  });

  it('nor when the chat is lost while the reason is awaited', async () => {
    await onAir();
    rejoins = true;
    rooms[0]!.events.onLost('removed');
    await advance(200);
    socket(0).dies(1006);
    await advance(5_000);
    expect(askTicket).toHaveBeenCalledTimes(1);
    expect(ends).toEqual(['ended']);
  });

  it('and a ticket that was on its way then opens nothing', async () => {
    await onAir();
    let answer!: (value: LiveTicketAnswer) => void;
    askTicket.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    socket(0).dies(1006);
    await advance(LIVE_RETRY_WAITS_MS[0]);
    rooms[0]!.events.onLost('removed');
    answer({ ok: true, ticket: ticket(9) });
    await advance(2_000);
    expect(FakeSocket.all).toHaveLength(1);
    expect(rooms).toHaveLength(1);
    expect(ends).toEqual(['ended']);
  });

  it('a video lost while the chat waits for its try has all its tries, from the first wait', async () => {
    await onAir();
    askTicket.mockRejectedValue(new Error('offline'));
    socket(0).dies(1006);
    await advance(5 * 60_000 + 1);
    const tried = askTicket.mock.calls.length;
    rooms[0]!.events.onLost('dropped');
    await advance(LIVE_RETRY_WAITS_MS[0]);
    expect(askTicket).toHaveBeenCalledTimes(tried + 1);
    const rest = LIVE_RETRY_WAITS_MS.slice(1).reduce((sum, wait) => sum + wait, 0);
    await advance(rest - 1);
    expect(ends).toEqual([]);
    await advance(1);
    expect(ends).toEqual(['ended']);
  });

  it('a lost video comes back alone: the chat goes on', async () => {
    await onAir();
    rooms[0]!.events.onLost('dropped');
    expect(media).toEqual(['live', 'reconnecting']);
    await advance(LIVE_RETRY_WAITS_MS[0]);
    expect(rooms.map((room) => room.token)).toEqual(['media-1', 'media-2']);
    expect(FakeSocket.all).toHaveLength(1);
    expect(socket(0).closed).toBe(false);
  });

  it('what is lost together comes back with one ticket', async () => {
    await onAir();
    socket(0).dies(1006);
    rooms[0]!.events.onLost('dropped');
    await advance(LIVE_RETRY_WAITS_MS[0]);
    expect(askTicket).toHaveBeenCalledTimes(2);
    expect(FakeSocket.all).toHaveLength(2);
    expect(rooms).toHaveLength(2);
  });

  it('a room that heals by itself asks for nothing', async () => {
    await onAir();
    rooms[0]!.events.onState('reconnecting');
    rooms[0]!.events.onState('live');
    await advanceHeard(120_000);
    expect(askTicket).toHaveBeenCalledTimes(1);
    expect(ends).toEqual([]);
  });

  it('gives up when the tries run out, and starts counting again once all is back', async () => {
    await onAir();
    askTicket.mockResolvedValueOnce({ ok: false, reason: 'error' });
    socket(0).dies(1006);
    rooms[0]!.events.onLost('dropped');
    await advance(LIVE_RETRY_WAITS_MS[0] + LIVE_RETRY_WAITS_MS[1]);
    socket(1).opens();
    socket(1).says({ type: 'ready' });
    rooms[1]!.events.onState('live');
    expect(askTicket).toHaveBeenCalledTimes(3);
    await advance(10_000);

    askTicket.mockRejectedValue(new Error('offline'));
    socket(1).dies(1006);
    rooms[1]!.events.onLost('dropped');
    const all = LIVE_RETRY_WAITS_MS.reduce((sum, wait) => sum + wait, 0);
    await advance(all - 1);
    expect(ends).toEqual([]);
    await advance(1);
    expect(ends).toEqual(['ended']);
    expect(askTicket).toHaveBeenCalledTimes(3 + LIVE_RETRY_WAITS_MS.length);
  });

  it('a connection that opens and drops each time does not try for ever', async () => {
    await onAir();
    for (const wait of LIVE_RETRY_WAITS_MS) {
      rooms.at(-1)!.events.onLost('dropped');
      await advance(wait);
      rooms.at(-1)!.events.onState('live');
    }
    expect(ends).toEqual([]);
    rooms.at(-1)!.events.onLost('dropped');
    expect(ends).toEqual(['ended']);
  });

  it('the time a room spends healing is not time that worked', async () => {
    await onAir();
    for (const wait of LIVE_RETRY_WAITS_MS) {
      rooms.at(-1)!.events.onState('reconnecting');
      await advance(12_000);
      rooms.at(-1)!.events.onLost('dropped');
      await advance(wait);
      rooms.at(-1)!.events.onState('live');
    }
    rooms.at(-1)!.events.onLost('dropped');
    expect(ends).toEqual(['ended']);
  });

  it('a chat that returns while the media heals does not start that time either', async () => {
    await onAir();
    for (const wait of LIVE_RETRY_WAITS_MS) {
      rooms[0]!.events.onState('reconnecting');
      FakeSocket.all.at(-1)!.dies(1006);
      await advance(wait);
      FakeSocket.all.at(-1)!.says({ type: 'ready' });
      await advance(12_000);
    }
    expect(ends).toEqual([]);
    FakeSocket.all.at(-1)!.dies(1006);
    expect(ends).toEqual(['ended']);
  });

  it('a chat still opening when the next ticket comes gives its place, and nothing is left', async () => {
    connect();
    await advance(0);
    rooms[0]!.events.onLost('dropped');
    await advance(LIVE_RETRY_WAITS_MS[0]);
    expect(FakeSocket.all).toHaveLength(2);
    expect(socket(0).closed).toBe(true);
    expect(socket(1).closed).toBe(false);
    expect(chat).toEqual([]);
    connection.close();
    expect(FakeSocket.all.every((ws) => ws.closed)).toBe(true);
  });

  it('a Live whose media never opened says so when it gives up', async () => {
    connect();
    await advance(0);
    for (const wait of LIVE_RETRY_WAITS_MS) {
      rooms.at(-1)!.events.onLost('dropped');
      await advance(wait);
    }
    rooms.at(-1)!.events.onLost('dropped');
    expect(ends).toEqual(['unavailable']);
  });

  it.each([
    ['gone', 'ended'],
    ['kicked', 'kicked'],
    ['busy', 'busy'],
    ['unavailable', 'unavailable'],
  ] as const)('a first ticket refused as %s ends as %s', async (reason, end) => {
    askTicket.mockResolvedValue({ ok: false, reason });
    connect();
    await advance(0);
    expect(ends).toEqual([end]);
  });

  it.each(['busy', 'unavailable'] as const)(
    'in the middle of a Live, %s is a media server that starts again: it tries again',
    async (reason) => {
      await onAir();
      askTicket.mockResolvedValueOnce({ ok: false, reason });
      rooms[0]!.events.onLost('dropped');
      await advance(LIVE_RETRY_WAITS_MS[0]);
      expect(ends).toEqual([]);
      await advance(LIVE_RETRY_WAITS_MS[1]);
      expect(rooms).toHaveLength(2);
    },
  );

  it('a ticket without media is an API without a media server', async () => {
    askTicket.mockResolvedValue({ ok: true, ticket: { ticket: 'chat only' } });
    connect();
    await advance(0);
    expect(ends).toEqual(['unavailable']);
    expect(FakeSocket.all).toHaveLength(0);
  });

  it.each([
    [{ type: 'ended' }, 'ended'],
    [{ type: 'kicked' }, 'kicked'],
    [{ type: 'error', code: 'KICKED' }, 'kicked'],
    // A page from before the recording, in a Live that is recorded: it is to be loaded again.
    [{ type: 'error', code: 'RELOAD' }, 'reload'],
  ] as const)('the message %j is the end, told once', async (message, end) => {
    await onAir();
    socket(0).says(message);
    socket(0).says({ type: 'ended' });
    rooms[0]!.events.onLost('dropped');
    await advance(60_000);
    expect(ends).toEqual([end]);
    expect(rooms[0]!.closed).toBe(true);
    expect(socket(0).closed).toBe(true);
    expect(askTicket).toHaveBeenCalledTimes(1);
  });

  it('a final close code ends it without another try', async () => {
    await onAir();
    socket(0).dies(4003);
    await advance(60_000);
    expect(ends).toEqual(['ended']);
    expect(askTicket).toHaveBeenCalledTimes(1);
  });

  it('the close that follows RELOAD is the same end, with no other try and not told twice', async () => {
    await onAir();
    socket(0).says({ type: 'error', code: 'RELOAD' });
    socket(0).dies(4010);
    await advance(60_000);
    expect(ends).toEqual(['reload']);
    expect(askTicket).toHaveBeenCalledTimes(1);
  });

  it('a close of 4010 alone, with the message lost, is the reload too and never a retry', async () => {
    await onAir();
    socket(0).dies(4010);
    await advance(60_000);
    expect(ends).toEqual(['reload']);
    expect(askTicket).toHaveBeenCalledTimes(1);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('opened somewhere else, this page is over at once', async () => {
    await onAir('host');
    rooms[0]!.events.onLost('replaced');
    expect(ends).toEqual(['ended']);
  });

  it('a viewer taken out of the media waits for the reason, and never goes back', async () => {
    await onAir();
    rooms[0]!.events.onLost('removed');
    await advance(500);
    expect(ends).toEqual([]);
    socket(0).says({ type: 'kicked' });
    expect(ends).toEqual(['kicked']);
  });

  it('a viewer taken out of the media with no reason is out all the same, with the chat alive', async () => {
    await onAir();
    rooms[0]!.events.onLost('removed');
    await advance(60_000);
    expect(ends).toEqual(['ended']);
    expect(askTicket).toHaveBeenCalledTimes(1);
  });

  it('a guest taken out of the media just after their turn joins back with a plain ticket', async () => {
    await onAir();
    rejoins = true;
    rooms[0]!.events.onLost('removed');
    await advance(2_000);
    // The API took a guest off the air after their turn: no word of a removal, so no end.
    expect(ends).toEqual([]);
    expect(askTicket).toHaveBeenCalledTimes(1);
    await advance(LIVE_RETRY_WAITS_MS[0]);
    expect(askTicket).toHaveBeenCalledTimes(2);
    expect(ends).toEqual([]);
  });

  it('a real removal is told by the ticket that follows: kicked, or gone for a block', async () => {
    await onAir();
    rejoins = true;
    askTicket.mockResolvedValue({ ok: false, reason: 'kicked' });
    rooms[0]!.events.onLost('removed');
    await advance(2_000 + LIVE_RETRY_WAITS_MS[0]);
    expect(ends).toEqual(['kicked']);
  });

  it('a viewer taken out of the media with the chat down is out all the same', async () => {
    await onAir();
    rejoins = true;
    socket(0).close();
    rooms[0]!.events.onLost('removed');
    await advance(2_000);
    expect(ends).toEqual(['ended']);
  });

  it('a host taken out of the media asks the API whether the Live goes on', async () => {
    await onAir('host');
    askTicket.mockResolvedValue({ ok: false, reason: 'gone' });
    rooms[0]!.events.onLost('removed');
    await advance(LIVE_RETRY_WAITS_MS[0]);
    expect(ends).toEqual(['ended']);
  });

  it('closing it from the page is silent, also with a ticket on its way', async () => {
    connect();
    connection.close();
    await advance(60_000);
    expect(FakeSocket.all).toHaveLength(0);
    expect(rooms).toHaveLength(0);
    expect(ends).toEqual([]);
    expect(chat).toEqual([]);
  });
});
