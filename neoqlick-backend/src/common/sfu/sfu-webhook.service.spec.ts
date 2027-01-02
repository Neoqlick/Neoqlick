import { describe, expect, it, vi } from 'vitest';
import type { WebhookEvent } from 'livekit-server-sdk';
import { SfuWebhookService } from './sfu-webhook.service.js';
import { sfuRoomKind } from './sfu-event.js';
import type { LiveKitReceiver } from './sfu.providers.js';

const NOW = new Date('2026-12-18T10:00:00Z');
const LIVE_ROOM = '11111111-1111-4111-8111-111111111111';

const wire = (room: string, over: Partial<WebhookEvent> = {}) =>
  ({
    event: 'participant_joined',
    id: 'EV_1',
    createdAt: 1_000n,
    room: { name: room, sid: 'RM_1', creationTime: 900n },
    participant: { identity: 'p_a' },
    ...over,
  }) as unknown as WebhookEvent;

function setup(configured = true) {
  const receiver = { receive: vi.fn() };
  const service = new SfuWebhookService(
    configured ? (receiver as unknown as LiveKitReceiver) : null,
  );
  const handlers = { LIVE: vi.fn(async () => undefined), CALL: vi.fn(async () => undefined) };
  service.register('LIVE', handlers.LIVE);
  return { service, receiver, handlers };
}

const status = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return (error as { getStatus?: () => number }).getStatus?.();
  }
  return null;
};

describe('SfuWebhookService', () => {
  it('names the kind of a room by its prefix, a bare id being a Live', () => {
    expect(sfuRoomKind('vc_abc')).toBe('VIDEOCHAT_PAIR');
    expect(sfuRoomKind('vg_abc')).toBe('VIDEOCHAT_GROUP');
    expect(sfuRoomKind('ac_abc')).toBe('CALL');
    expect(sfuRoomKind(LIVE_ROOM)).toBe('LIVE');
  });

  it('an unsigned or tampered call is 401 and no handler runs', async () => {
    const t = setup();
    t.receiver.receive.mockRejectedValue(new Error('invalid authorization header'));
    expect(await status(t.service.handle('{}', 'nope', NOW))).toBe(401);
    expect(t.handlers.LIVE).not.toHaveBeenCalled();
  });

  it('an event without an id is 401', async () => {
    const t = setup();
    t.receiver.receive.mockResolvedValue(wire(LIVE_ROOM, { id: '' }));
    expect(await status(t.service.handle('{}', 'x', NOW))).toBe(401);
    expect(t.handlers.LIVE).not.toHaveBeenCalled();
  });

  it('without the SFU configured it is 503 LIVE_UNAVAILABLE, as before', async () => {
    const t = setup(false);
    expect(await status(t.service.handle('{}', 'x', NOW))).toBe(503);
  });

  it('hands the raw body and the header to the receiver', async () => {
    const t = setup();
    t.receiver.receive.mockResolvedValue(wire(LIVE_ROOM));
    await t.service.handle('{"a":1}', 'Bearer x', NOW);
    expect(t.receiver.receive).toHaveBeenCalledWith('{"a":1}', 'Bearer x');
  });

  it('gives a Live room to the Live handler with the event reduced and the time', async () => {
    const t = setup();
    t.receiver.receive.mockResolvedValue(wire(LIVE_ROOM));
    await t.service.handle('{}', 'x', NOW);
    expect(t.handlers.LIVE).toHaveBeenCalledWith(
      {
        id: 'EV_1',
        kind: 'participant_joined',
        room: LIVE_ROOM,
        sid: 'RM_1',
        roomCreatedAt: new Date(900_000),
        identity: 'p_a',
        replaced: false,
        canPublish: false,
        participantKind: 0,
        at: new Date(1_000_000),
      },
      NOW,
    );
  });

  it('never gives a vc_, vg_ or ac_ room to the Live handler, and ignores it while nobody owns it', async () => {
    const t = setup();
    for (const room of ['vc_x', 'vg_x', 'ac_x']) {
      t.receiver.receive.mockResolvedValue(wire(room));
      await expect(t.service.handle('{}', 'x', NOW)).resolves.toBeUndefined();
    }
    expect(t.handlers.LIVE).not.toHaveBeenCalled();
  });

  it('dispatches a call room to the feature that registered for it', async () => {
    const t = setup();
    t.service.register('CALL', t.handlers.CALL);
    t.receiver.receive.mockResolvedValue(wire('ac_x'));
    await t.service.handle('{}', 'x', NOW);
    expect(t.handlers.CALL).toHaveBeenCalledTimes(1);
    expect(t.handlers.LIVE).not.toHaveBeenCalled();
  });
});
