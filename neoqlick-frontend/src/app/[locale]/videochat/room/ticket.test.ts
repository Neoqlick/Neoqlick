import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const api = vi.hoisted(() => ({ ticket: vi.fn<() => Promise<unknown>>() }));
vi.mock('@/lib/api/videochat', () => ({ createVideochatTicket: api.ticket }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));

import { ticketAction } from './actions';

describe('the ticket of the room', () => {
  beforeEach(() => {
    api.ticket.mockReset();
  });

  it.each([
    // The rules changed while the room was open: loaded again, the page shows them.
    [409, 'signed-out'],
    [401, 'signed-out'],
    [403, 'suspended'],
    [500, 'error'],
    // A 503 with no code (the API itself is down) is the generic error, retried as before.
    [503, 'error'],
  ])('a %s is told as %s', async (status, reason) => {
    api.ticket.mockRejectedValueOnce(new ApiError(status));
    expect(await ticketAction()).toEqual({ ok: false, reason });
  });

  it('a 503 VIDEOCHAT_UNAVAILABLE is told as unavailable, not as a generic error', async () => {
    api.ticket.mockRejectedValueOnce(
      new ApiError(503, {
        detail: 'Video chat is not available right now',
        code: 'VIDEOCHAT_UNAVAILABLE',
      }),
    );
    expect(await ticketAction()).toEqual({ ok: false, reason: 'unavailable' });
  });
});
