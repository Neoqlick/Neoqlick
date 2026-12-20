import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/lib/api/cruising-osm', () => ({ getOsmVenue: api.get }));
vi.mock('@/lib/admin-load', () => ({
  loadAdmin: async (_locale: string, call: Promise<unknown>) => ({ ok: true, data: await call }),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
vi.mock('@/i18n/navigation', () => ({ Link: () => null }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));

import AdminOsmVenuePage from './page';

const ask = (id: string) => AdminOsmVenuePage({ params: Promise.resolve({ locale: 'en', id }) });

describe('the address of the venue page', () => {
  beforeEach(() => api.get.mockReset().mockResolvedValue(null));

  it.each(['x', '../../admin', '123', '00000000-0000-4000-8000-00000000000g', ''])(
    'is a 404 for %j, without asking the API',
    async (id) => {
      await expect(ask(id)).rejects.toThrow('NOT_FOUND');
      expect(api.get).not.toHaveBeenCalled();
    },
  );

  it('asks the API for a real id, and is a 404 when there is none', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    await expect(ask(id)).rejects.toThrow('NOT_FOUND');
    expect(api.get).toHaveBeenCalledWith(id);
  });
});
