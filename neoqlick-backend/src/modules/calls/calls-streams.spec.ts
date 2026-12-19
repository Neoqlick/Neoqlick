import { describe, expect, it } from 'vitest';
import { CallsStreams, MAX_STREAMS_PER_ACCOUNT, frame } from './calls-streams.js';

const sink = () => {
  const out = { chunks: [] as string[], ended: false, fail: false };
  return {
    out,
    sink: {
      write: (chunk: string) => {
        if (out.fail) throw new Error('gone');
        out.chunks.push(chunk);
      },
      end: () => {
        out.ended = true;
      },
    },
  };
};

describe('the call streams', () => {
  it('writes an event as one server-sent frame', () => {
    expect(frame({ event: 'call.accepted', data: { id: 'c' } })).toBe(
      'event: call.accepted\ndata: {"id":"c"}\n\n',
    );
  });

  it('sends to one account in one app only', () => {
    const hub = new CallsStreams();
    const swipe = sink();
    const cruising = sink();
    const other = sink();
    hub.open('u', 'SWIPE', undefined, swipe.sink);
    hub.open('u', 'CRUISING', undefined, cruising.sink);
    hub.open('v', 'SWIPE', undefined, other.sink);
    hub.send('u', 'SWIPE', { event: 'call.accepted', data: { id: 'c' } });
    expect(swipe.out.chunks).toHaveLength(1);
    expect(cruising.out.chunks).toHaveLength(0);
    expect(other.out.chunks).toHaveLength(0);
  });

  it('refuses the sixth stream of an account with a 429, and frees a slot when one closes', () => {
    const hub = new CallsStreams();
    const handles = Array.from({ length: MAX_STREAMS_PER_ACCOUNT }, () =>
      hub.open('u', 'SWIPE', undefined, sink().sink),
    );
    expect(() => hub.open('u', 'SWIPE', undefined, sink().sink)).toThrow(
      expect.objectContaining({ status: 429 }),
    );
    hub.release(handles[0]!);
    expect(() => hub.open('u', 'SWIPE', undefined, sink().sink)).not.toThrow();
    expect(hub.count('u')).toBe(MAX_STREAMS_PER_ACCOUNT);
  });

  it("closes a person's streams by app, by session and all at once, and sends them nothing after", () => {
    const hub = new CallsStreams();
    const a = sink();
    const b = sink();
    const c = sink();
    hub.open('u', 'SWIPE', 's1', a.sink);
    hub.open('u', 'CRUISING', 's2', b.sink);
    hub.open('u', 'SWIPE', 's2', c.sink);
    hub.closeFor('u', ['SWIPE']);
    expect([a.out.ended, b.out.ended, c.out.ended]).toEqual([true, false, true]);
    hub.send('u', 'SWIPE', { event: 'call.accepted', data: { id: 'c' } });
    expect(a.out.chunks).toHaveLength(0);
    hub.closeSession('u', 's2');
    expect(b.out.ended).toBe(true);
    expect(hub.count('u')).toBe(0);
  });

  it('closes a stream whose write fails, and keeps the others', () => {
    const hub = new CallsStreams();
    const bad = sink();
    const good = sink();
    hub.open('u', 'SWIPE', undefined, bad.sink);
    hub.open('u', 'SWIPE', undefined, good.sink);
    bad.out.fail = true;
    hub.send('u', 'SWIPE', { event: 'call.accepted', data: { id: 'c' } });
    expect(bad.out.ended).toBe(true);
    expect(good.out.chunks).toHaveLength(1);
    expect(hub.count('u')).toBe(1);
  });

  it('keeps every stream alive with a comment line', () => {
    const hub = new CallsStreams();
    const a = sink();
    hub.open('u', 'SWIPE', undefined, a.sink);
    hub.keepAlive();
    expect(a.out.chunks[0]).toMatch(/^: /);
  });
});
