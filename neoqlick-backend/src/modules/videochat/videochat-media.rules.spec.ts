import { describe, expect, it } from 'vitest';
import {
  BOOT_GRACE_MS,
  callIdOfRoom,
  checkMediaToken,
  contactCallPath,
  decideDrop,
  decideFinished,
  decideJoin,
  decideJoinCheck,
  decideJoinWindow,
  decideLeft,
  decideOrphans,
  DROP_CHECKS,
  groupIdOfRoom,
  groupInviteFits,
  groupRoom,
  isStaleEvent,
  NEW_ROOM_GRACE_MS,
  pairRoom,
  pathOf,
} from './videochat-media.rules.js';

const ID = '11111111-1111-4111-8111-111111111111';

describe('rooms and paths', () => {
  it('names a room by its prefix and the shared id, and reads it back', () => {
    expect(pairRoom(ID)).toBe(`vc_${ID}`);
    expect(groupRoom(ID)).toBe(`vg_${ID}`);
    expect(callIdOfRoom(`vc_${ID}`)).toBe(ID);
    expect(groupIdOfRoom(`vg_${ID}`)).toBe(ID);
    expect(callIdOfRoom(`vg_${ID}`)).toBeNull();
    expect(callIdOfRoom('vc_not-an-id')).toBeNull();
    expect(callIdOfRoom(`ac_${ID}`)).toBeNull();
    expect(groupIdOfRoom(ID)).toBeNull();
  });

  it('puts a page on the SFU path only when it announced it', () => {
    expect(pathOf('sfu')).toBe('sfu');
    expect(pathOf(undefined)).toBe('relay');
  });

  it('decides a contact call by the two paths', () => {
    expect(contactCallPath('sfu', 'sfu')).toBe('sfu');
    expect(contactCallPath('relay', 'relay')).toBe('relay');
    expect(contactCallPath('sfu', 'relay')).toBe('upgrade-caller');
    expect(contactCallPath('relay', 'sfu')).toBe('older-caller');
  });

  it('lets an invitee join only a group of their own path', () => {
    expect(groupInviteFits('sfu', 'sfu')).toBe(true);
    expect(groupInviteFits('relay', 'relay')).toBe(true);
    expect(groupInviteFits('sfu', 'relay')).toBe(false);
    expect(groupInviteFits('relay', 'sfu')).toBe(false);
  });
});

describe('a participant_joined', () => {
  const base = { revoked: false, msSinceBoot: 10 * 60_000 };

  it('confirms an identity the API issued', () => {
    expect(decideJoin({ ...base, membership: 'member' })).toBe('confirm');
  });

  it('removes an identity it did not issue for that room', () => {
    expect(decideJoin({ ...base, membership: 'not-member' })).toBe('remove');
  });

  it('removes a revoked identity, member or not, and also right after a boot', () => {
    expect(decideJoin({ ...base, membership: 'member', revoked: true })).toBe('remove');
    expect(decideJoin({ membership: 'no-memory', revoked: true, msSinceBoot: 1 })).toBe('remove');
  });

  it('leaves a room with no memory alone in the 45 s after a boot, and removes strangers after', () => {
    expect(decideJoin({ membership: 'no-memory', revoked: false, msSinceBoot: 1_000 })).toBe(
      'ignore',
    );
    expect(
      decideJoin({ membership: 'no-memory', revoked: false, msSinceBoot: BOOT_GRACE_MS }),
    ).toBe('remove');
  });
});

describe('the order of events', () => {
  it('ignores an event older than the newest of that identity and handles an equal one', () => {
    expect(isStaleEvent(undefined, 100)).toBe(false);
    expect(isStaleEvent(100, 99)).toBe(true);
    expect(isStaleEvent(100, 100)).toBe(false);
    expect(isStaleEvent(100, 101)).toBe(false);
  });
});

describe('a participant_left', () => {
  const base = {
    replaced: false,
    stale: false,
    known: true,
    state: 'active' as const,
    restoring: false,
  };

  it('starts the 20 s timer of a known member of a running call', () => {
    expect(decideLeft(base)).toBe('arm');
  });

  it.each([
    ['a session a newer one replaced', { replaced: true }],
    ['an event older than the newest', { stale: true }],
    ['an identity that is not a member', { known: false }],
    ['a pairing still pending', { state: 'pending' as const }],
    ['a pairing that ended', { state: 'ended' as const }],
    ['a room being made again after a loss', { restoring: true }],
  ])('does nothing for %s', (_name, change) => {
    expect(decideLeft({ ...base, ...change })).toBe('ignore');
  });
});

describe('a room_finished', () => {
  it('ignores the API’s own deleteRoom', () => {
    expect(decideFinished({ ownDelete: true, state: 'active' })).toBe('ignore');
  });

  it('puts a running call in restoring when it was not ours', () => {
    expect(decideFinished({ ownDelete: false, state: 'active' })).toBe('restore');
  });

  it('ignores a call that is not running', () => {
    expect(decideFinished({ ownDelete: false, state: 'ended' })).toBe('ignore');
    expect(decideFinished({ ownDelete: false, state: 'pending' })).toBe('ignore');
  });
});

describe('the end of the 20 s drop timer', () => {
  const base = {
    state: 'active' as const,
    restoring: false,
    present: false as boolean | 'unknown',
    checks: 1,
  };

  it('ends the call when the SFU says the person is not there', () => {
    expect(decideDrop(base)).toBe('end');
  });

  it('does nothing when the person is back', () => {
    expect(decideDrop({ ...base, present: true })).toBe('stop');
  });

  it('asks again while the SFU cannot be asked, then ends', () => {
    expect(decideDrop({ ...base, present: 'unknown' })).toBe('ask-again');
    expect(decideDrop({ ...base, present: 'unknown', checks: DROP_CHECKS })).toBe('end');
  });

  it('does nothing for a call that ended or is being made again', () => {
    expect(decideDrop({ ...base, state: 'ended' })).toBe('stop');
    expect(decideDrop({ ...base, restoring: true })).toBe('stop');
  });
});

describe('the 30 s join window', () => {
  it('ends the pairing when fewer than two joined (neither, or only one)', () => {
    expect(decideJoinWindow({ state: 'active', joined: 0, people: 2 })).toBe('end');
    expect(decideJoinWindow({ state: 'active', joined: 1, people: 2 })).toBe('end');
  });

  it('does nothing when both joined or the call is not running', () => {
    expect(decideJoinWindow({ state: 'active', joined: 2, people: 2 })).toBe('stop');
    expect(decideJoinWindow({ state: 'ended', joined: 0, people: 2 })).toBe('stop');
  });
});

describe('a media-token request', () => {
  const ok = { inCall: true, ending: false, standingOk: true, blocked: false, revoked: false };

  it('is issued when every check holds', () => {
    expect(checkMediaToken(ok)).toBeNull();
  });

  it('names the first check that fails, in the order of the architecture', () => {
    expect(checkMediaToken({ ...ok, inCall: false })).toBe('not-in-call');
    expect(checkMediaToken({ ...ok, ending: true })).toBe('ending');
    expect(checkMediaToken({ ...ok, standingOk: false })).toBe('standing');
    expect(checkMediaToken({ ...ok, blocked: true })).toBe('blocked');
    expect(checkMediaToken({ ...ok, revoked: true })).toBe('revoked');
    // Several failing: the earlier one wins.
    expect(
      checkMediaToken({
        inCall: false,
        ending: true,
        standingOk: false,
        blocked: true,
        revoked: true,
      }),
    ).toBe('not-in-call');
    expect(checkMediaToken({ ...ok, standingOk: false, blocked: true, revoked: true })).toBe(
      'standing',
    );
  });
});

describe('rooms nobody owns', () => {
  const bootedAt = 1_000_000;
  const later = new Date(bootedAt + 5 * 60_000);
  const old = new Date(later.getTime() - 5 * 60_000);
  const rooms = [
    { name: `vc_${ID}`, createdAt: old },
    { name: `vg_${ID}`, createdAt: old },
    { name: 'some-live-id', createdAt: old },
    { name: `ac_${ID}`, createdAt: old },
  ];

  it('deletes the vc_ and vg_ rooms no pairing or group owns, and only those', () => {
    expect(
      decideOrphans({
        rooms,
        owned: new Set(),
        restoring: new Set(),
        now: later,
        bootedAt,
      }),
    ).toEqual([`vc_${ID}`, `vg_${ID}`]);
  });

  it('keeps a room a pairing owns, and one a call waiting for its second person owns', () => {
    expect(
      decideOrphans({
        rooms,
        owned: new Set([`vc_${ID}`]),
        restoring: new Set([`vg_${ID}`]),
        now: later,
        bootedAt,
      }),
    ).toEqual([]);
  });

  it('deletes nothing in the 45 s after a boot, and something right after', () => {
    const input = { rooms, owned: new Set<string>(), restoring: new Set<string>(), bootedAt };
    expect(decideOrphans({ ...input, now: new Date(bootedAt + BOOT_GRACE_MS - 1) })).toEqual([]);
    expect(
      decideOrphans({
        ...input,
        rooms: [{ name: `vc_${ID}`, createdAt: new Date(bootedAt - 60_000) }],
        now: new Date(bootedAt + BOOT_GRACE_MS),
      }),
    ).toEqual([`vc_${ID}`]);
  });

  it('never deletes a room made a moment ago', () => {
    expect(
      decideOrphans({
        rooms: [{ name: `vg_${ID}`, createdAt: new Date(later.getTime() - NEW_ROOM_GRACE_MS + 1) }],
        owned: new Set(),
        restoring: new Set(),
        now: later,
        bootedAt,
      }),
    ).toEqual([]);
  });
});

describe('decideJoinCheck', () => {
  const base = { state: 'active', joined: 1, present: 2, people: 2, checks: 1 } as const;
  it('goes on when the SFU lists everybody', () => {
    expect(decideJoinCheck(base)).toBe('stop');
  });
  it('ends when the SFU lists fewer people than the pairing has', () => {
    expect(decideJoinCheck({ ...base, present: 1 })).toBe('end');
    expect(decideJoinCheck({ ...base, present: 0 })).toBe('end');
  });
  it('asks again when it cannot be asked, and ends after the last check', () => {
    expect(decideJoinCheck({ ...base, present: 'unknown' })).toBe('ask-again');
    expect(decideJoinCheck({ ...base, present: 'unknown', checks: DROP_CHECKS })).toBe('end');
  });
  it('does nothing for a pairing that is not active or whose people all joined', () => {
    expect(decideJoinCheck({ ...base, state: 'ended', present: 0 })).toBe('stop');
    expect(decideJoinCheck({ ...base, joined: 2, present: 0 })).toBe('stop');
  });
});
