import { describe, expect, it } from 'vitest';
import { toSfuEvent } from './sfu-event.js';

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
