import { describe, expect, it } from 'vitest';
import {
  concatList,
  diskLevel,
  holdsRecording,
  joinTimeoutMs,
  mayRecord,
  needsAlert,
  orderPieces,
  parsePiece,
  shouldAskEgress,
  type AskFacts,
} from './swipe-live-recording.rules.js';

const GB = 1024 ** 3;
const NOW = new Date('2026-12-26T12:00:00.000Z');

function facts(over: Partial<AskFacts> = {}): AskFacts {
  return {
    liveOn: true,
    rowRecording: true,
    freeBytes: 100 * GB,
    lowGb: 30,
    room: {
      recorder: false,
      host: { joinedAtMs: NOW.getTime() - 60_000, camera: true, microphone: true },
    },
    sweep: false,
    now: NOW,
    askedAt: null,
    asks: 0,
    ...over,
  };
}

describe('mayRecord (R1 to R6)', () => {
  const base = { wanted: true, freeBytes: 100 * GB, lowGb: 30, writable: true };
  it('records only when asked, writable and with room on the disk', () => {
    expect(mayRecord(base)).toBe(true);
    expect(mayRecord({ ...base, wanted: false })).toBe(false);
    expect(mayRecord({ ...base, writable: false })).toBe(false);
    expect(mayRecord({ ...base, freeBytes: null })).toBe(false);
    expect(mayRecord({ ...base, freeBytes: 30 * GB })).toBe(false);
    expect(mayRecord({ ...base, freeBytes: 30 * GB + 1 })).toBe(true);
  });
});

describe('diskLevel and the alert', () => {
  it('nothing starts at or under DISK_LOW_GB and a recorder is stopped under 20 GB', () => {
    expect(diskLevel(31 * GB, 30)).toBe('ok');
    expect(diskLevel(30 * GB, 30)).toBe('no-start');
    expect(diskLevel(20 * GB, 30)).toBe('no-start');
    expect(diskLevel(20 * GB - 1, 30)).toBe('stop');
  });
  it('alerts the team under 60 GB', () => {
    expect(needsAlert(60 * GB)).toBe(false);
    expect(needsAlert(60 * GB - 1)).toBe(true);
  });
});

const alone = (joinedAgoMs: number) => ({
  recorder: false,
  host: { joinedAtMs: NOW.getTime() - joinedAgoMs, camera: true, microphone: false },
});

describe('shouldAskEgress (A1 to A9)', () => {
  it('A1 asks nothing for a Live that is not on or a row that is not recording', () => {
    expect(shouldAskEgress(facts({ liveOn: false }))).toBe('not-live');
    expect(shouldAskEgress(facts({ rowRecording: false }))).toBe('not-live');
  });
  it('A2 does not ask when a recorder is in the room', () => {
    const room = { ...facts().room, recorder: true };
    expect(shouldAskEgress(facts({ room }))).toBe('recorder-here');
  });
  it('A3 never asks at or under DISK_LOW_GB or with an unknown disk', () => {
    expect(shouldAskEgress(facts({ freeBytes: 30 * GB }))).toBe('disk');
    expect(shouldAskEgress(facts({ freeBytes: null }))).toBe('disk');
  });
  it('A4 needs the host in the room with a camera', () => {
    expect(shouldAskEgress(facts({ room: { recorder: false, host: null } }))).toBe(
      'host-not-on-air',
    );
    const noCamera = { joinedAtMs: 0, camera: false, microphone: true };
    expect(shouldAskEgress(facts({ room: { recorder: false, host: noCamera } }))).toBe(
      'host-not-on-air',
    );
  });
  it('A5 asks with both tracks', () => {
    expect(shouldAskEgress(facts())).toBe('ask');
  });
  it('A6 and A7 the camera alone counts only in the sweep, from the CURRENT session joining', () => {
    expect(shouldAskEgress(facts({ room: alone(60_000), sweep: false }))).toBe('waiting-for-sound');
    expect(shouldAskEgress(facts({ room: alone(29_999), sweep: true }))).toBe('waiting-for-sound');
    expect(shouldAskEgress(facts({ room: alone(30_000), sweep: true }))).toBe('ask');
    // A host who opened the Live on another phone: the session that counts is the new one, however
    // old the Live's phase is.
    expect(shouldAskEgress(facts({ room: alone(2_000), sweep: true }))).toBe('waiting-for-sound');
  });
  it('A8 waits 30 s between two asks and A9 gives up after 10', () => {
    expect(shouldAskEgress(facts({ askedAt: new Date(NOW.getTime() - 29_999) }))).toBe('waiting');
    expect(shouldAskEgress(facts({ askedAt: new Date(NOW.getTime() - 30_000) }))).toBe('ask');
    expect(shouldAskEgress(facts({ asks: 9 }))).toBe('ask');
    expect(shouldAskEgress(facts({ asks: 10 }))).toBe('too-many-asks');
  });
});

describe('holdsRecording', () => {
  it('holds for the three serious reasons about the Live itself, never for a comment', () => {
    for (const reason of ['MINOR', 'NON_CONSENSUAL', 'ILLEGAL'] as const) {
      expect(holdsRecording(reason, false)).toBe(true);
      expect(holdsRecording(reason, true)).toBe(false);
    }
    expect(holdsRecording('SPAM', false)).toBe(false);
  });
});

describe('the pieces to join', () => {
  it('accepts only <milliseconds>_<number>.ts', () => {
    expect(parsePiece('1766750400000_00003.ts')).toEqual({ ms: 1766750400000, n: 3 });
    for (const name of ['1766750400000.m3u8', 'x_1.ts', '1766750400000_1.ts.part', '17_1.ts']) {
      expect(parsePiece(name)).toBeNull();
    }
  });
  it('orders by milliseconds then number and marks the last of each egress', () => {
    const pieces = orderPieces([
      '1766750500000_00000.ts',
      '1766750400000_00010.ts',
      '1766750400000_00002.ts',
      'notes.txt',
      '1766750400000.m3u8',
    ]);
    expect(pieces).toEqual([
      { name: '1766750400000_00002.ts', lastOfEgress: false },
      { name: '1766750400000_00010.ts', lastOfEgress: true },
      { name: '1766750500000_00000.ts', lastOfEgress: true },
    ]);
  });
  it('gives 5 minutes and 1 more per GB, and quotes the list safely', () => {
    expect(joinTimeoutMs(0)).toBe(5 * 60_000);
    expect(joinTimeoutMs(2 * GB)).toBe(7 * 60_000);
    expect(concatList(["/a/it's.ts"])).toBe("file '/a/it'\\''s.ts'\n");
  });
});
