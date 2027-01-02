import { describe, expect, it, vi } from 'vitest';
import { VideochatMedia } from './videochat-media.service.js';

function make() {
  const rooms = { removeParticipant: vi.fn(async () => undefined) };
  const capacity = { release: vi.fn(async () => undefined) };
  const media = new VideochatMedia(
    {} as never,
    rooms as never,
    {} as never,
    capacity as never,
    {} as never,
    {} as never,
  );
  vi.spyOn(media, 'identityOf').mockReturnValue('p_x');
  return { media, rooms, capacity };
}

describe('VideochatMedia.leave', () => {
  it('removes the person and releases their seat', async () => {
    const { media, rooms, capacity } = make();
    await media.leave('vg_1', 'u');
    expect(rooms.removeParticipant).toHaveBeenCalledTimes(1);
    expect(capacity.release).toHaveBeenCalledTimes(1);
  });

  it('removes nobody who is back before the removal', async () => {
    const { media, rooms, capacity } = make();
    await media.leave('vg_1', 'u', new Date(), () => true);
    expect(rooms.removeParticipant).not.toHaveBeenCalled();
    expect(capacity.release).not.toHaveBeenCalled();
  });

  it('keeps the seat of somebody who came back during a slow removal', async () => {
    const { media, rooms, capacity } = make();
    let back = false;
    rooms.removeParticipant.mockImplementation(async () => {
      back = true;
    });
    await media.leave('vg_1', 'u', new Date(), () => back);
    expect(rooms.removeParticipant).toHaveBeenCalledTimes(1);
    expect(capacity.release).not.toHaveBeenCalled();
  });
});
