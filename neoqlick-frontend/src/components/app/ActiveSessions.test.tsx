import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';

const sessions = vi.hoisted(() => ({ clients: [] as (string | null)[] }));
vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string) =>
      `${namespace}.${key}`,
}));
vi.mock('@/lib/api/auth', () => ({
  listSessions: async () =>
    sessions.clients.map((client, index) => ({
      id: String(index),
      current: index === 0,
      client,
      userAgent: null,
      ip: null,
      lastActiveAt: '2026-12-21T10:00:00.000Z',
    })),
}));
vi.mock('@/lib/auth/actions', () => ({
  revokeAllSessionsAction: async () => ({}),
  revokeDeviceAction: async () => ({}),
  revokeOtherSessionsAction: async () => ({}),
  revokeSessionAction: async () => ({}),
}));
vi.mock('./ActionForm', () => ({ ActionForm: () => null }));

import { ActiveSessions } from './ActiveSessions';

describe('the sessions list', () => {
  it('names each session by its host: the account, an app, or Neoqlick for the app host', async () => {
    sessions.clients = [null, 'swipe', 'app'];
    const html = renderToStaticMarkup(await ActiveSessions({ locale: 'en' }));
    const rows = html.split('<li').slice(1);
    expect(rows[0]).toContain('AccountSite.clients.account');
    expect(rows[1]).toContain('AppSwitcher.apps.swipe.name');
    expect(rows[2]).toContain('AccountSite.clients.app');
    expect(en.AccountSite.clients.app).toBe('Neoqlick');
  });
});
