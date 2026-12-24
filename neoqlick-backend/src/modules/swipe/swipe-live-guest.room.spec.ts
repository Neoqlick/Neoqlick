import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveStageMemory } from './swipe-live-guest.room.js';
import {
  LIVE_GUEST_ASKS_SHOWN,
  LIVE_GUEST_DECLINE_SILENCE_MS,
  LIVE_GUEST_INVITE_MS,
  LIVE_GUEST_OFFER_MS,
} from './swipe-live-guest.rules.js';

function setup() {
  const expired: string[] = [];
  const memory = new LiveStageMemory((userId) => expired.push(userId));
  return { memory, expired };
}

describe('LiveStageMemory (M1 to M10)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-24T10:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('M1, M2: a request is one, however many times it is made, and keeps its place in line', () => {
    const { memory } = setup();
    expect(memory.ask('a', Date.now())).toBe('asked');
    expect(memory.ask('b', Date.now())).toBe('asked');
    expect(memory.ask('a', Date.now())).toBe('already');
    expect(memory.asks().asks).toEqual(['a', 'b']);
    expect(memory.stateOf('a', false)).toBe('asking');
  });

  it('M1: a request waits until it is answered, however long that takes', () => {
    const { memory } = setup();
    memory.ask('a', Date.now());
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(memory.stateOf('a', false)).toBe('asking');
  });

  it('M3: a person who was invited and asks (or joins) gets the offer at once', () => {
    const { memory } = setup();
    expect(memory.invite('a', Date.now())).toBe('invited');
    expect(memory.stateOf('a', false)).toBe('invited');
    expect(memory.ask('a', Date.now())).toBe('offer');
    expect(memory.stateOf('a', false)).toBe('offered');
    expect(memory.asks().invited).toEqual([]);
  });

  it('M4: the host invites a person who had asked: the offer, and the request is gone', () => {
    const { memory } = setup();
    memory.ask('a', Date.now());
    expect(memory.invite('a', Date.now())).toBe('offer');
    expect(memory.stateOf('a', false)).toBe('offered');
    expect(memory.asks().asks).toEqual([]);
  });

  it('M5, M8: an invitation lasts 60 seconds, then the person is told', () => {
    const { memory, expired } = setup();
    memory.invite('a', Date.now());
    vi.advanceTimersByTime(LIVE_GUEST_INVITE_MS - 1);
    expect(memory.stateOf('a', false)).toBe('invited');
    expect(expired).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(memory.stateOf('a', false)).toBe('viewer');
    expect(expired).toEqual(['a']);
  });

  it('M6, M8: accepting makes an offer of 2 minutes; the offer is used once and runs out', () => {
    const { memory, expired } = setup();
    memory.ask('a', Date.now());
    expect(memory.accept('a', Date.now())).toBe(true);
    expect(memory.offerOf('a', Date.now())).toBe('live');
    expect(memory.takeOffer('a')).toBe(true);
    expect(memory.offerOf('a', Date.now())).toBe('none');
    expect(memory.takeOffer('a')).toBe(false);

    memory.ask('b', Date.now());
    memory.accept('b', Date.now());
    vi.advanceTimersByTime(LIVE_GUEST_OFFER_MS);
    expect(expired).toEqual(['b']);
    expect(memory.offerOf('b', Date.now())).toBe('none');
  });

  it('accepts only a request that is there', () => {
    const { memory } = setup();
    expect(memory.accept('nobody', Date.now())).toBe(false);
    expect(memory.decline('nobody', Date.now())).toBe(false);
  });

  it("M7: after a decline the same person's ask is dropped for 60 seconds, then counts again", () => {
    const { memory } = setup();
    memory.ask('a', Date.now());
    expect(memory.decline('a', Date.now())).toBe(true);
    expect(memory.stateOf('a', false)).toBe('viewer');
    expect(memory.ask('a', Date.now())).toBe('silenced');
    expect(memory.asks().asks).toEqual([]);
    vi.advanceTimersByTime(LIVE_GUEST_DECLINE_SILENCE_MS);
    expect(memory.ask('a', Date.now())).toBe('asked');
  });

  it("M7: the host's own invitation is not held back by the silence", () => {
    const { memory } = setup();
    memory.ask('a', Date.now());
    memory.decline('a', Date.now());
    expect(memory.invite('a', Date.now())).toBe('invited');
  });

  it('a person takes the request back, or says "Not now" to an invitation', () => {
    const { memory } = setup();
    memory.ask('a', Date.now());
    expect(memory.unask('a')).toBe('unasked');
    memory.invite('b', Date.now());
    expect(memory.unask('b')).toBe('refused-invitation');
    expect(memory.unask('c')).toBe('none');
    expect(memory.stateOf('b', false)).toBe('viewer');
  });

  it('M9: a person who leaves the room loses their request, invitation and offer, not the silence', () => {
    const { memory, expired } = setup();
    memory.ask('a', Date.now());
    memory.leave('a');
    expect(memory.asks().asks).toEqual([]);

    memory.invite('b', Date.now());
    memory.leave('b');
    expect(memory.asks().invited).toEqual([]);
    vi.advanceTimersByTime(LIVE_GUEST_INVITE_MS * 2);
    expect(expired).toEqual([]);

    memory.ask('c', Date.now());
    memory.accept('c', Date.now());
    memory.leave('c');
    expect(memory.offerOf('c', Date.now())).toBe('none');

    memory.ask('d', Date.now());
    memory.decline('d', Date.now());
    memory.leave('d');
    expect(memory.ask('d', Date.now())).toBe('silenced');
  });

  it("M10: the host's list is cut to the oldest 20 and counts the rest", () => {
    const { memory } = setup();
    for (let i = 0; i < LIVE_GUEST_ASKS_SHOWN + 5; i += 1) memory.ask(`u${i}`, Date.now());
    const { asks, more } = memory.asks();
    expect(asks).toHaveLength(LIVE_GUEST_ASKS_SHOWN);
    expect(asks[0]).toBe('u0');
    expect(more).toBe(5);
  });

  it('a guest has no request; a person who is an offer holder asks nothing more', () => {
    const { memory } = setup();
    expect(memory.stateOf('a', true)).toBe('guest');
    memory.ask('b', Date.now());
    memory.accept('b', Date.now());
    expect(memory.ask('b', Date.now())).toBe('already');
  });

  it("names a person by their socket's id, and by one of its own when they have none", () => {
    const { memory } = setup();
    memory.bind('a', 'socket-a');
    expect(memory.viewerIdOf('a')).toBe('socket-a');
    expect(memory.userOf('socket-a')).toBe('a');
    const made = memory.viewerIdOf('b');
    expect(made).toMatch(/^[0-9a-f-]{36}$/);
    expect(memory.userOf(made)).toBe('b');
    expect(memory.viewerIdOf('b')).toBe(made);
  });

  it('clearing the room leaves no timer behind', () => {
    const { memory, expired } = setup();
    memory.invite('a', Date.now());
    memory.ask('b', Date.now());
    memory.accept('b', Date.now());
    memory.clear();
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(expired).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
