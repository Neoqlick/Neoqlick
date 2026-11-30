import { beforeEach, describe, expect, it, vi } from 'vitest';
import { settingsAction } from './actions';

const api = vi.hoisted(() => ({ saveVideochatSettings: vi.fn(), username: vi.fn() }));
vi.mock('@/lib/api/videochat', async (original) => ({
  ...(await original<object>()),
  saveVideochatSettings: api.saveVideochatSettings,
}));
vi.mock('@/lib/auth/session', () => ({
  getCurrentUser: async () => ({ id: 'u1', username: api.username() }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) => {
    return (key: string) => `${namespace}.${key}`;
  },
}));

function form(fields: Record<string, string> = {}): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries({ locale: 'es', ...fields })) data.set(key, value);
  return data;
}

beforeEach(() => {
  api.saveVideochatSettings.mockReset().mockResolvedValue({});
  api.username.mockReset().mockReturnValue('neo_q');
});

describe('the video chat settings', () => {
  it('shows the account username, never one typed here', async () => {
    await settingsAction({ status: 'idle' }, form({ showName: 'on', nickname: 'someone_else' }));
    expect(api.saveVideochatSettings).toHaveBeenCalledWith(
      expect.objectContaining({ nickname: 'neo_q' }),
    );
  });

  it('hides the name when the box is not ticked', async () => {
    await settingsAction({ status: 'idle' }, form());
    expect(api.saveVideochatSettings).toHaveBeenCalledWith(
      expect.objectContaining({ nickname: null }),
    );
  });

  it('sends no name for an account without a username yet', async () => {
    api.username.mockReturnValue(null);
    await settingsAction({ status: 'idle' }, form({ showName: 'on' }));
    expect(api.saveVideochatSettings).toHaveBeenCalledWith(
      expect.objectContaining({ nickname: null }),
    );
  });
});
