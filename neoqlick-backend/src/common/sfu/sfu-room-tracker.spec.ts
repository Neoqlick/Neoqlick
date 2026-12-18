import { describe, expect, it } from 'vitest';
import { SfuRoomGoneTracker } from './sfu-room-tracker.js';

const T0 = new Date('2026-12-18T10:00:00Z');
const at = (s: number) => new Date(T0.getTime() + s * 1000);

describe('SfuRoomGoneTracker', () => {
  it('starts the clock when a room is first missing and keeps it', () => {
    const t = new SfuRoomGoneTracker();
    t.observe(['a', 'b'], new Set(['a']), at(0));
    t.observe(['a', 'b'], new Set(['a']), at(40));
    expect(t.goneFor('b', 30_000, at(40))).toBe(true);
    expect(t.goneFor('b', 30_000, at(30))).toBe(false);
    expect(t.goneFor('a', 0, at(40))).toBe(false);
  });

  it('is gone for more than the limit only past it, measured from the first sighting', () => {
    const t = new SfuRoomGoneTracker();
    t.observe(['b'], new Set(), at(0));
    expect(t.goneFor('b', 60_000, at(60))).toBe(false);
    expect(t.goneFor('b', 60_000, at(61))).toBe(true);
    expect(t.goneFor('never-seen', 60_000, at(1000))).toBe(false);
  });

  it('forgets a room that came back, so a later loss starts a new clock', () => {
    const t = new SfuRoomGoneTracker();
    t.observe(['b'], new Set(), at(0));
    t.observe(['b'], new Set(['b']), at(30));
    expect(t.goneFor('b', 0, at(31))).toBe(false);
    t.observe(['b'], new Set(), at(100));
    expect(t.goneFor('b', 10_000, at(105))).toBe(false);
    expect(t.goneFor('b', 10_000, at(111))).toBe(true);
  });

  it('drops a room that is no longer expected', () => {
    const t = new SfuRoomGoneTracker();
    t.observe(['b'], new Set(), at(0));
    t.observe([], new Set(), at(10));
    expect(t.goneFor('b', 0, at(1000))).toBe(false);
  });
});

describe('SfuRoomGoneTracker.since', () => {
  it('tells when a room was first found gone, and null while it is there', () => {
    const t = new SfuRoomGoneTracker();
    expect(t.since('a')).toBeNull();
    t.observe(['a'], new Set(), at(5));
    t.observe(['a'], new Set(), at(50));
    expect(t.since('a')).toEqual(at(5));
    t.observe(['a'], new Set(['a']), at(60));
    expect(t.since('a')).toBeNull();
  });
});
