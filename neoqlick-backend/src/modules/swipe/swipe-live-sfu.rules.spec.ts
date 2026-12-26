import { describe, expect, it } from 'vitest';
import {
  decideSfuEvent,
  isHostIdentity,
  isSfuRoomName,
  SFU_PHASE_GRACE_MS,
  sfuTimeout,
  type SfuAttendanceState,
  type SfuStreamState,
} from './swipe-live-sfu.rules.js';
import type { SfuEvent } from '../../common/sfu/sfu-event.js';

const ROOM = '11111111-1111-4111-8111-111111111111';
const T0 = new Date('2026-12-04T10:00:00Z');
const at = (seconds: number): Date => new Date(T0.getTime() + seconds * 1000);

const stream = (over: Partial<SfuStreamState> = {}): SfuStreamState => ({
  status: 'LIVE',
  sfuRoom: ROOM,
  sfuSid: 'RM_1',
  sfuSidAt: at(0),
  hostIdentity: 'h_host',
  phase: 'ON_AIR',
  phaseAt: at(0),
  eventAt: null,
  ...over,
});
const viewer = (over: Partial<SfuAttendanceState> = {}): SfuAttendanceState => ({
  kickedAt: null,
  eventAt: null,
  ...over,
});
const event = (over: Partial<SfuEvent>): SfuEvent => ({
  id: 'EV_1',
  kind: 'participant_joined',
  room: ROOM,
  sid: 'RM_1',
  roomCreatedAt: at(0),
  identity: 'v_a',
  replaced: false,
  at: at(10),
  ...over,
});

describe('decideSfuEvent (case table W1 to W25)', () => {
  it('W1: no row, or a row without sfuRoom, is ignored', () => {
    expect(decideSfuEvent(null, null, true, event({}))).toEqual({ ignored: 'no-room' });
    expect(decideSfuEvent(stream({ sfuRoom: null }), null, true, event({}))).toEqual({
      ignored: 'no-room',
    });
  });

  it('W2: an event of an older room than the stored sid is ignored', () => {
    const d = decideSfuEvent(
      stream({ sfuSid: 'RM_2', sfuSidAt: at(100) }),
      viewer(),
      true,
      event({ sid: 'RM_1', roomCreatedAt: at(0) }),
    );
    expect(d).toEqual({ ignored: 'older-room' });
  });

  it('W3: a newer room is adopted and everyone is marked disconnected', () => {
    const d = decideSfuEvent(
      stream({ sfuSid: 'RM_1', sfuSidAt: at(0) }),
      viewer(),
      true,
      event({ sid: 'RM_2', roomCreatedAt: at(100), at: at(101) }),
    );
    expect(d.adopt).toEqual({ sid: 'RM_2', at: at(100), reset: true });
    expect(d.attendance).toEqual({ connected: true });
  });

  it('W3: the first sid is adopted without a reset', () => {
    const d = decideSfuEvent(
      stream({ sfuSid: null, sfuSidAt: null }),
      null,
      true,
      event({ kind: 'room_started', identity: null }),
    );
    expect(d.adopt).toEqual({ sid: 'RM_1', at: at(0), reset: false });
  });

  it('W4: a late join to an ended row removes the identity', () => {
    expect(decideSfuEvent(stream({ status: 'ENDED' }), viewer(), true, event({}))).toEqual({
      removeIdentity: true,
    });
  });

  it('W5: a room started for an ended row is deleted', () => {
    const d = decideSfuEvent(
      stream({ status: 'ENDED_BY_TEAM' }),
      null,
      true,
      event({ kind: 'room_started', identity: null }),
    );
    expect(d).toEqual({ deleteRoom: true });
  });

  it('W6: anything else for an ended row is a no-op', () => {
    for (const kind of ['participant_left', 'track_published', 'room_finished'] as const) {
      expect(decideSfuEvent(stream({ status: 'ENDED' }), viewer(), true, event({ kind }))).toEqual({
        ignored: 'ended',
      });
    }
  });

  it('W7: an event older than the last applied is ignored (participant, host and room level)', () => {
    expect(
      decideSfuEvent(
        stream(),
        viewer({ eventAt: at(20) }),
        true,
        event({ kind: 'participant_left', at: at(10) }),
      ),
    ).toEqual({ ignored: 'stale' });
    expect(
      decideSfuEvent(
        stream({ eventAt: at(20) }),
        null,
        true,
        event({ kind: 'participant_left', identity: 'h_host', at: at(10) }),
      ),
    ).toEqual({ ignored: 'stale' });
    expect(
      decideSfuEvent(
        stream({ eventAt: at(20) }),
        null,
        true,
        event({ kind: 'room_finished', identity: null, at: at(10) }),
      ),
    ).toEqual({ ignored: 'stale' });
  });

  it('W7: an event in the same second as the last applied is applied, not lost', () => {
    const d = decideSfuEvent(
      stream(),
      viewer({ eventAt: at(10) }),
      true,
      event({ kind: 'participant_left', at: at(10) }),
    );
    expect(d.attendance).toEqual({ connected: false });
  });

  it('W8: the host joining while HOST_AWAY goes back ON_AIR', () => {
    const d = decideSfuEvent(
      stream({ phase: 'HOST_AWAY' }),
      null,
      false,
      event({ identity: 'h_host' }),
    );
    expect(d.phase).toBe('ON_AIR');
    expect(d.removeIdentity).toBeUndefined();
  });

  it('W9: the host joining while STARTING or ON_AIR changes no phase', () => {
    for (const phase of ['STARTING', 'ON_AIR'] as const) {
      const d = decideSfuEvent(stream({ phase }), null, false, event({ identity: 'h_host' }));
      expect(d.phase).toBeUndefined();
      expect(d.removeIdentity).toBeUndefined();
    }
  });

  it('W10: another host identity (a replaced token) is removed', () => {
    const d = decideSfuEvent(stream(), null, false, event({ identity: 'h_old' }));
    expect(d.removeIdentity).toBe(true);
    expect(d.attendance).toBeUndefined();
  });

  it('W11: an unknown identity (overwritten by a second token) is removed', () => {
    expect(decideSfuEvent(stream(), null, true, event({ identity: 'v_zzz' })).removeIdentity).toBe(
      true,
    );
  });

  it('W12: a kicked identity is removed again', () => {
    const d = decideSfuEvent(stream(), viewer({ kickedAt: at(5) }), true, event({}));
    expect(d.removeIdentity).toBe(true);
    expect(d.attendance).toBeUndefined();
  });

  it('W13: someone no longer allowed (standing, block with the host) is removed', () => {
    const d = decideSfuEvent(stream(), viewer(), false, event({}));
    expect(d.removeIdentity).toBe(true);
    expect(d.attendance).toBeUndefined();
  });

  it('W14: an allowed viewer becomes connected', () => {
    const d = decideSfuEvent(stream(), viewer(), true, event({}));
    expect(d).toEqual({ attendance: { connected: true }, stampIdentity: true });
  });

  it('W15: the host leaving from STARTING or ON_AIR goes HOST_AWAY', () => {
    for (const phase of ['STARTING', 'ON_AIR'] as const) {
      const d = decideSfuEvent(
        stream({ phase }),
        null,
        true,
        event({ kind: 'participant_left', identity: 'h_host' }),
      );
      expect(d.phase).toBe('HOST_AWAY');
    }
  });

  it('W16: the host leaving while HOST_AWAY changes nothing', () => {
    const d = decideSfuEvent(
      stream({ phase: 'HOST_AWAY' }),
      null,
      true,
      event({ kind: 'participant_left', identity: 'h_host' }),
    );
    expect(d.phase).toBeUndefined();
  });

  it('W17: a viewer leaving is marked disconnected', () => {
    const d = decideSfuEvent(stream(), viewer(), true, event({ kind: 'participant_left' }));
    expect(d.attendance).toEqual({ connected: false });
  });

  it('W18: an unknown identity leaving is a no-op', () => {
    expect(decideSfuEvent(stream(), null, true, event({ kind: 'participant_left' }))).toEqual({
      ignored: 'noop',
    });
  });

  it('W19: the host publishing from STARTING or HOST_AWAY goes ON_AIR', () => {
    for (const phase of ['STARTING', 'HOST_AWAY'] as const) {
      const d = decideSfuEvent(
        stream({ phase }),
        null,
        true,
        event({ kind: 'track_published', identity: 'h_host' }),
      );
      expect(d.phase).toBe('ON_AIR');
    }
  });

  it('W20: the host publishing while ON_AIR changes no phase', () => {
    const d = decideSfuEvent(
      stream(),
      null,
      true,
      event({ kind: 'track_published', identity: 'h_host' }),
    );
    expect(d.phase).toBeUndefined();
  });

  it("W19 and W20: only the host's own published track says the Live is on air with a picture", () => {
    for (const phase of ['STARTING', 'HOST_AWAY', 'ON_AIR'] as const) {
      const host = decideSfuEvent(
        stream({ phase }),
        null,
        true,
        event({ kind: 'track_published', identity: 'h_host' }),
      );
      expect(host.hostTrack).toBe(true);
    }
    // Not the host's track, not a join of the host, not a room event.
    expect(
      decideSfuEvent(stream(), viewer(), true, event({ kind: 'track_published' })).hostTrack,
    ).toBeUndefined();
    for (const kind of ['participant_joined', 'room_started', 'room_finished'] as const) {
      expect(
        decideSfuEvent(
          stream({ phase: 'HOST_AWAY' }),
          null,
          true,
          event({ kind, identity: 'h_host' }),
        ).hostTrack,
      ).toBeUndefined();
    }
  });

  it('W21: a track of a non-host who is no guest is a stray; the phase does not change', () => {
    for (const attendance of [viewer(), null]) {
      const d = decideSfuEvent(
        stream({ phase: 'STARTING' }),
        attendance,
        true,
        event({ kind: 'track_published' }),
      );
      expect(d).toEqual({ stray: true });
    }
  });

  it('W29: a viewer who joins able to publish is a stray; a viewer who cannot is not', () => {
    const joined = (canPublish: boolean) =>
      decideSfuEvent(stream(), viewer(), true, event({ kind: 'participant_joined', canPublish }));
    expect(joined(true)).toMatchObject({ attendance: { connected: true }, stray: true });
    expect(joined(false)).not.toHaveProperty('stray');
    const guest = decideSfuEvent(
      stream(),
      viewer({ role: 'GUEST' }),
      true,
      event({ kind: 'participant_joined', canPublish: true }),
    );
    expect(guest).not.toHaveProperty('stray');
  });

  it('W30: the host joining says so, for the permission on the host to be repaired', () => {
    const d = decideSfuEvent(
      stream(),
      null,
      true,
      event({ kind: 'participant_joined', identity: 'h_host' }),
    );
    expect(d).toMatchObject({ hostJoined: true });
  });

  it('W22: room_finished while LIVE sends the host away and disconnects everyone', () => {
    const d = decideSfuEvent(
      stream(),
      null,
      true,
      event({ kind: 'room_finished', identity: null }),
    );
    expect(d.phase).toBe('HOST_AWAY');
    expect(d.disconnectAll).toBe(true);
  });

  it('W23: room_started adopts the sid only', () => {
    const d = decideSfuEvent(
      stream({ sfuSid: null, sfuSidAt: null, phase: 'STARTING' }),
      null,
      true,
      event({ kind: 'room_started', identity: null }),
    );
    expect(d.phase).toBeUndefined();
    expect(d.adopt?.sid).toBe('RM_1');
  });

  it('W24: other events (egress, track_unpublished) are no-ops', () => {
    expect(decideSfuEvent(stream(), null, true, event({ kind: 'other', identity: null }))).toEqual({
      ignored: 'unhandled',
    });
  });
});

const left = (over: Partial<SfuEvent>) =>
  event({ kind: 'participant_left', replaced: true, ...over });

describe('a replaced session (W25)', () => {
  it('of the host or of a viewer changes nothing: the newer session is in the room', () => {
    expect(decideSfuEvent(stream(), null, true, left({ identity: 'h_host' }))).toEqual({
      ignored: 'noop',
    });
    expect(decideSfuEvent(stream(), viewer(), true, left({}))).toEqual({ ignored: 'noop' });
  });

  it('still adopts the room it came from when it is the first word of it', () => {
    const d = decideSfuEvent(stream({ sfuSid: null, sfuSidAt: null }), viewer(), true, left({}));
    expect(d).toEqual({ adopt: { sid: 'RM_1', at: at(0), reset: false } });
  });
});

describe('sfuTimeout (T1 to T3)', () => {
  it('T1: STARTING without a host track for 60 s ends host-never-connected', () => {
    expect(sfuTimeout({ phase: 'STARTING', phaseAt: at(0) }, at(60))).toBe('host-never-connected');
    expect(sfuTimeout({ phase: 'STARTING', phaseAt: at(0) }, at(59))).toBeNull();
  });

  it('T2: HOST_AWAY for 60 s ends host-left', () => {
    expect(sfuTimeout({ phase: 'HOST_AWAY', phaseAt: at(0) }, at(60))).toBe('host-left');
    expect(SFU_PHASE_GRACE_MS).toBe(60_000);
  });

  it('T3: ON_AIR never times out, and a row without a phase (the mesh) neither', () => {
    expect(sfuTimeout({ phase: 'ON_AIR', phaseAt: at(0) }, at(100_000))).toBeNull();
    expect(sfuTimeout({ phase: null, phaseAt: null }, at(100_000))).toBeNull();
  });
});

describe('identities', () => {
  it('tell the host from a viewer', () => {
    expect(isHostIdentity('h_AAAAAAAAAAAAAAAA')).toBe(true);
    expect(isHostIdentity('v_AAAAAAAAAAAAAAAA')).toBe(false);
  });

  it('only a UUID is one of our rooms', () => {
    expect(isSfuRoomName(ROOM)).toBe(true);
    expect(isSfuRoomName('test-room')).toBe(false);
  });
});

describe('decideSfuEvent: a guest on camera (W26 to W28)', () => {
  const guest = viewer({ role: 'GUEST' });

  it('W26: a guest joining is connected and told to the guest service', () => {
    const d = decideSfuEvent(stream(), guest, true, event({ kind: 'participant_joined' }));
    expect(d).toMatchObject({ attendance: { connected: true }, guestMedia: 'joined' });
  });

  it('W26: a plain viewer joining tells the guest service nothing', () => {
    const d = decideSfuEvent(stream(), viewer(), true, event({ kind: 'participant_joined' }));
    expect(d).not.toHaveProperty('guestMedia');
  });

  it('W27: a guest leaving is not connected and is told, a replaced session changes nothing', () => {
    const gone = decideSfuEvent(stream(), guest, true, event({ kind: 'participant_left' }));
    expect(gone).toMatchObject({ attendance: { connected: false }, guestMedia: 'left' });
    const replaced = decideSfuEvent(
      stream(),
      guest,
      true,
      event({ kind: 'participant_left', replaced: true }),
    );
    expect(replaced).toEqual({ ignored: 'noop' });
  });

  it("W28: a guest publishing is never the host's track: no phase, no start", () => {
    const d = decideSfuEvent(
      stream({ phase: 'HOST_AWAY' }),
      guest,
      true,
      event({ kind: 'track_published', identity: 'v_a' }),
    );
    expect(d).toEqual({ ignored: 'noop' });
  });

  it('a guest who is blocked or kicked is removed on joining, whatever the row says', () => {
    expect(
      decideSfuEvent(stream(), guest, false, event({ kind: 'participant_joined' })),
    ).toMatchObject({
      removeIdentity: true,
    });
  });
});

const recorder = (over: Partial<SfuEvent> = {}) =>
  event({ identity: 'EG_abc', participantKind: 2, ...over });

describe('decideSfuEvent: the recorder and the recording (W31 to W33)', () => {
  it('W31: a recorder of any kind of event writes nothing and is never a stray', () => {
    for (const kind of ['participant_joined', 'participant_left', 'track_published'] as const) {
      const d = decideSfuEvent(stream(), null, true, recorder({ kind }));
      expect(d).toEqual({ recorder: true, syncRecording: true });
    }
  });

  it('W31: a recorder is not told apart by its name: only by its kind', () => {
    const d = decideSfuEvent(stream(), null, false, event({ identity: 'EG_abc' }));
    expect(d.recorder).toBeUndefined();
  });

  it('W32: the end of an egress syncs the recording and writes nothing', () => {
    const d = decideSfuEvent(stream(), null, true, event({ kind: 'egress_ended', identity: null }));
    expect(d).toEqual({ syncRecording: true });
  });

  it('W33: the host joining and the room starting sync the recording; a viewer does not', () => {
    const host = decideSfuEvent(stream(), null, true, event({ identity: 'h_host' }));
    expect(host.syncRecording).toBe(true);
    const started = decideSfuEvent(stream(), null, true, event({ kind: 'room_started' }));
    expect(started.syncRecording).toBe(true);
    const viewerJoin = decideSfuEvent(stream(), viewer(), true, event({ identity: 'v_a' }));
    expect(viewerJoin.syncRecording).toBeUndefined();
  });

  it('W4: an event ignored as stale or older does not sync', () => {
    const d = decideSfuEvent(
      stream({ eventAt: at(50) }),
      null,
      true,
      event({ identity: 'h_host', at: at(10) }),
    );
    expect(d.ignored).toBe('stale');
    expect(d.syncRecording).toBeUndefined();
  });
});
