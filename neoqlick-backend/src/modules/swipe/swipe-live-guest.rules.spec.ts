import { describe, expect, it } from 'vitest';
import {
  blockVictim,
  freeSlot,
  goHasPlace,
  goRefusal,
  guestGone,
  LIVE_GUEST_GONE_MS,
  LIVE_GUESTS_MAX,
  permissionRepair,
  seatKindOf,
  stageOpen,
  turnEnd,
  type GoFacts,
  type GuestCause,
} from './swipe-live-guest.rules.js';

describe('stageOpen (S1 to S4)', () => {
  const base = { hostV3: true, onSfu: true, onCamera: 0 };

  it('S1: open with a host of version 3, on the SFU, with fewer than 3 on camera', () => {
    expect(stageOpen(base)).toBe(true);
    expect(stageOpen({ ...base, onCamera: 2 })).toBe(true);
  });

  it('S2: closed for a host page of version 2 or older', () => {
    expect(stageOpen({ ...base, hostV3: false })).toBe(false);
  });

  it('S3: closed for a mesh Live', () => {
    expect(stageOpen({ ...base, onSfu: false })).toBe(false);
  });

  it('S4: closed with 3 on camera', () => {
    expect(stageOpen({ ...base, onCamera: LIVE_GUESTS_MAX })).toBe(false);
  });
});

describe('the going-on checks (G1 to G9)', () => {
  const ok: GoFacts = {
    offer: 'live',
    attendance: { connected: true, kicked: false },
    standingOk: true,
    blockedWithRoom: false,
    onAirOnSfu: true,
    alreadyGuest: false,
  };

  it('G9: everything holds', () => {
    expect(goRefusal(ok)).toBeNull();
  });

  it('G1: no offer, or one that ran out, says expired', () => {
    expect(goRefusal({ ...ok, offer: 'none' })).toBe('expired');
    expect(goRefusal({ ...ok, offer: 'expired' })).toBe('expired');
  });

  it('G2: a person with no row, not connected or kicked is refused', () => {
    expect(goRefusal({ ...ok, attendance: null })).toBe('refused');
    expect(goRefusal({ ...ok, attendance: { connected: false, kicked: false } })).toBe('refused');
    expect(goRefusal({ ...ok, attendance: { connected: true, kicked: true } })).toBe('refused');
  });

  it('G3 to G6: standing, a block, a Live that is not on the SFU and a second turn are refused', () => {
    expect(goRefusal({ ...ok, standingOk: false })).toBe('refused');
    expect(goRefusal({ ...ok, blockedWithRoom: true })).toBe('refused');
    expect(goRefusal({ ...ok, onAirOnSfu: false })).toBe('refused');
    expect(goRefusal({ ...ok, alreadyGuest: true })).toBe('refused');
  });

  it('checks the offer before everything else (the cheapest first, and the person is told it ran out)', () => {
    expect(goRefusal({ ...ok, offer: 'expired', standingOk: false, blockedWithRoom: true })).toBe(
      'expired',
    );
  });

  it('G7: 3 on camera is full, fewer have a place', () => {
    expect(goHasPlace(2)).toBe(true);
    expect(goHasPlace(3)).toBe(false);
  });

  it('gives the lowest free slot, closing up after somebody leaves, and none when all are taken', () => {
    expect(freeSlot([])).toBe(1);
    expect(freeSlot([1])).toBe(2);
    expect(freeSlot([1, 3])).toBe(2);
    expect(freeSlot([2, 3])).toBe(1);
    expect(freeSlot([1, 2, 3])).toBeNull();
  });
});

describe('the end of a turn (E1 to E8)', () => {
  const table: Record<
    GuestCause,
    { stays: boolean; seat: 'viewer' | 'release'; sfu: 'demote' | 'remove' | 'none' }
  > = {
    left: { stays: true, seat: 'viewer', sfu: 'demote' },
    off: { stays: true, seat: 'viewer', sfu: 'demote' },
    refused: { stays: true, seat: 'viewer', sfu: 'demote' },
    blocked: { stays: false, seat: 'release', sfu: 'remove' },
    standing: { stays: false, seat: 'release', sfu: 'remove' },
    removed: { stays: false, seat: 'release', sfu: 'remove' },
    gone: { stays: false, seat: 'release', sfu: 'none' },
    ended: { stays: false, seat: 'release', sfu: 'none' },
  };

  it.each(Object.entries(table))('%s', (cause, expected) => {
    const end = turnEnd(cause as GuestCause);
    expect(end.staysAsViewer).toBe(expected.stays);
    expect(end.seat).toBe(expected.seat);
    expect(end.sfu).toBe(expected.sfu);
  });

  it('a person who stays is told why (left, off, refused); one who is gone is told gone; the end tells nothing', () => {
    expect(turnEnd('left').why).toBe('left');
    expect(turnEnd('off').why).toBe('off');
    expect(turnEnd('refused').why).toBe('refused');
    expect(turnEnd('gone').why).toBe('gone');
    expect(turnEnd('ended').why).toBeNull();
    expect(turnEnd('blocked').why).toBeNull();
  });

  it('every cause but a refusal and the end says "<name> is off camera"', () => {
    for (const cause of ['left', 'off', 'blocked', 'standing', 'removed', 'gone'] as const) {
      expect(turnEnd(cause).line).toBe(true);
    }
    expect(turnEnd('refused').line).toBe(false);
    expect(turnEnd('ended').line).toBe(false);
  });

  it("the seat of a guest is a publisher's and a viewer's otherwise", () => {
    expect(seatKindOf(true)).toBe('LIVE_PUBLISHER');
    expect(seatKindOf(false)).toBe('LIVE_VIEWER');
  });
});

describe('time (T3, T4)', () => {
  const since = new Date('2026-12-24T10:00:00Z');

  it('is gone after 30 seconds and not before', () => {
    expect(guestGone(since, new Date(since.getTime() + LIVE_GUEST_GONE_MS - 1))).toBe(false);
    expect(guestGone(since, new Date(since.getTime() + LIVE_GUEST_GONE_MS))).toBe(true);
    expect(guestGone(null, new Date(since.getTime() + 1e9))).toBe(false);
  });
});

describe('the reconcile in both directions (R1, R2)', () => {
  it('R1: somebody who can publish and is no guest is demoted', () => {
    expect(permissionRepair({ canPublish: true, guest: false })).toBe('demote');
  });
  it('R2: a guest who cannot publish is repaired', () => {
    expect(permissionRepair({ canPublish: false, guest: true })).toBe('repair');
  });
  it('agrees otherwise', () => {
    expect(permissionRepair({ canPublish: true, guest: true })).toBeNull();
    expect(permissionRepair({ canPublish: false, guest: false })).toBeNull();
  });
});

describe('who leaves the Live when a block is made (B1 to B4)', () => {
  const guests = new Set(['g1', 'g2']);
  const victim = (blockerId: string, blockedId: string) =>
    blockVictim({ hostId: 'host', blockerId, blockedId, guestIds: guests });

  it('B1: the host and a guest, either way: the guest', () => {
    expect(victim('host', 'g1')).toEqual({ userId: 'g1', wasGuest: true });
    expect(victim('g1', 'host')).toEqual({ userId: 'g1', wasGuest: true });
  });

  it('B2: two guests: the one who was blocked', () => {
    expect(victim('g1', 'g2')).toEqual({ userId: 'g2', wasGuest: true });
    expect(victim('g2', 'g1')).toEqual({ userId: 'g1', wasGuest: true });
  });

  it('B3: a guest and a viewer, either way: the viewer', () => {
    expect(victim('g1', 'v1')).toEqual({ userId: 'v1', wasGuest: false });
    expect(victim('v1', 'g1')).toEqual({ userId: 'v1', wasGuest: false });
  });

  it('B4: nobody on camera in it: the stage changes nothing', () => {
    expect(victim('v1', 'v2')).toBeNull();
    expect(victim('host', 'v1')).toBeNull();
    expect(victim('v1', 'host')).toBeNull();
  });
});
