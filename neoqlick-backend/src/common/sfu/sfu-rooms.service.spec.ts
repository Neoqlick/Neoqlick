import { describe, expect, it, vi } from 'vitest';
import { SfuRoomsService } from './sfu-rooms.service.js';
import type { LiveKitRooms } from './sfu.providers.js';

function setup() {
  const rooms = {
    createRoom: vi.fn(async () => ({ sid: 'RM_1' })),
    deleteRoom: vi.fn(async () => undefined),
    removeParticipant: vi.fn(async () => undefined),
    listRooms: vi.fn(async () => []),
    listParticipants: vi.fn(async () => []),
  };
  return { rooms, service: new SfuRoomsService(rooms as unknown as LiveKitRooms) };
}

describe('SfuRoomsService', () => {
  it('passes the room rules to the SFU and lets a creation failure through', async () => {
    const t = setup();
    const options = { name: 'ac_1', emptyTimeout: 30, departureTimeout: 20, maxParticipants: 2 };
    await t.service.createRoom(options);
    expect(t.rooms.createRoom).toHaveBeenCalledWith(options);
    t.rooms.createRoom.mockRejectedValue(new Error('down'));
    await expect(t.service.createRoom(options)).rejects.toThrow('down');
  });

  it('deleting a room and removing a person never throw, so cleanup paths go on', async () => {
    const t = setup();
    t.rooms.deleteRoom.mockRejectedValue(new Error('down'));
    t.rooms.removeParticipant.mockRejectedValue(new Error('not found'));
    await expect(t.service.deleteRoom('ac_1')).resolves.toBeUndefined();
    await expect(t.service.removeParticipant('ac_1', 'p_a')).resolves.toBeUndefined();
  });

  it('removes a person with the revocation time in seconds', async () => {
    const t = setup();
    await t.service.removeParticipant('ac_1', 'p_a', new Date(1_700_000_000_000));
    expect(t.rooms.removeParticipant).toHaveBeenCalledWith('ac_1', 'p_a', {
      revokeTokenTs: 1_700_000_000n,
    });
  });

  it('lists rooms and participants, and reports a failed list', async () => {
    const t = setup();
    await t.service.listRooms();
    await t.service.listParticipants('ac_1');
    expect(t.rooms.listParticipants).toHaveBeenCalledWith('ac_1');
    t.rooms.listRooms.mockRejectedValue(new Error('down'));
    await expect(t.service.listRooms()).rejects.toThrow('down');
  });

  it('without the SFU it is not available, deletes and removes nothing and refuses the rest', async () => {
    const service = new SfuRoomsService(null);
    expect(service.available).toBe(false);
    await expect(service.deleteRoom('r')).resolves.toBeUndefined();
    await expect(service.removeParticipant('r', 'i')).resolves.toBeUndefined();
    await expect(
      service.createRoom({ name: 'r', emptyTimeout: 1, departureTimeout: 1, maxParticipants: 2 }),
    ).rejects.toThrow('not configured');
    await expect(service.listRooms()).rejects.toThrow('not configured');
  });
});

describe('SfuRoomsService.updateParticipant', () => {
  const change = { permission: { canPublish: true }, name: 'Ana', metadata: '{"slot":1}' };

  it('passes the whole change on and says it worked', async () => {
    const rooms = { updateParticipant: vi.fn(async () => ({})) };
    const service = new SfuRoomsService(rooms as unknown as LiveKitRooms);
    expect(await service.updateParticipant('r', 'v_a', change)).toBe(true);
    expect(rooms.updateParticipant).toHaveBeenCalledWith('r', 'v_a', change);
  });

  it('never throws: a person who is not there is false, so the caller can go on', async () => {
    const rooms = {
      updateParticipant: vi.fn(async () => {
        throw new Error('not found');
      }),
    };
    expect(
      await new SfuRoomsService(rooms as unknown as LiveKitRooms).updateParticipant(
        'r',
        'v_a',
        change,
      ),
    ).toBe(false);
  });

  it('is false when the SFU is not configured', async () => {
    expect(
      await new SfuRoomsService(null as unknown as LiveKitRooms).updateParticipant(
        'r',
        'v_a',
        change,
      ),
    ).toBe(false);
  });
});
