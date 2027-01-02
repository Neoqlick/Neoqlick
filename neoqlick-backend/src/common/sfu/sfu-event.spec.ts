import { describe, expect, it } from 'vitest';
import { isRecorderEvent, toSfuEvent } from './sfu-event.js';

const parsed = (participant: Record<string, unknown> | undefined) =>
  toSfuEvent({
    id: 'EV_1',
    event: 'participant_joined',
    createdAt: 1_000n,
    room: { name: 'room', sid: 'RM_1', creationTime: 900n },
    participant,
  } as unknown as Parameters<typeof toSfuEvent>[0]);

describe('toSfuEvent: the permission to publish', () => {
  it('says whether the participant could publish when the event was sent', () => {
    expect(parsed({ identity: 'v_a', permission: { canPublish: true } }).canPublish).toBe(true);
    expect(parsed({ identity: 'v_a', permission: { canPublish: false } }).canPublish).toBe(false);
  });

  it('is false when the event carries no permission', () => {
    expect(parsed({ identity: 'v_a' }).canPublish).toBe(false);
    expect(parsed(undefined).canPublish).toBe(false);
  });
});

describe('toSfuEvent: the recorder', () => {
  it('carries the kind of the participant, EGRESS being 2', () => {
    expect(parsed({ identity: 'EG_x', kind: 2 }).participantKind).toBe(2);
    expect(parsed({ identity: 'v_a', kind: 0 }).participantKind).toBe(0);
    expect(isRecorderEvent(parsed({ identity: 'EG_x', kind: 2 }))).toBe(true);
    expect(isRecorderEvent(parsed({ identity: 'v_a', kind: 0 }))).toBe(false);
  });

  it('takes the room of an egress event from its info, which has no room', () => {
    const event = toSfuEvent({
      id: 'EV_2',
      event: 'egress_ended',
      createdAt: 1_000n,
      egressInfo: { roomName: 'the-room' },
    } as unknown as Parameters<typeof toSfuEvent>[0]);
    expect(event.kind).toBe('egress_ended');
    expect(event.room).toBe('the-room');
  });
});
