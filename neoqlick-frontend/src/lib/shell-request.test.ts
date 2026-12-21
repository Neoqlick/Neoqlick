import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ value: '' }));
const inbox = vi.hoisted(() => vi.fn());
vi.mock('@/lib/request-host', () => ({ requestHost: async () => host.value }));
vi.mock('@/lib/api/inbox', () => ({ getInbox: inbox }));
vi.mock('@/lib/webapp-seo', () => ({
  webappUrl: (app: string, locale: string, path = '') =>
    `https://${app}.neoqlick.com/${locale}${path}`,
}));

import { appPageUrl, chatsUnreadOnce, onShellHost } from './shell-request';

beforeEach(() => vi.stubEnv('SITE_URL', 'https://neoqlick.com'));

describe('a link to a page of an app', () => {
  it('stays on the app host, and is absolute on its app’s host from any other', async () => {
    host.value = 'app.neoqlick.com';
    expect(await onShellHost()).toBe(true);
    expect(await appPageUrl('cruising', 'es', '/me/safety#timer')).toBe(
      '/es/cruising/me/safety#timer',
    );
    for (const other of ['swipe.neoqlick.com', 'neoqlick.com', 'app.x.neoqlick.com']) {
      host.value = other;
      expect(await onShellHost(), other).toBe(false);
      expect(await appPageUrl('cruising', 'es', '/me/safety#timer'), other).toBe(
        'https://cruising.neoqlick.com/es/me/safety#timer',
      );
    }
  });
});

describe('the count of the bar', () => {
  it('asks for the unread conversations of every app, at most one page', async () => {
    inbox.mockResolvedValue({ items: [{}, {}], nextCursor: null });
    expect(await chatsUnreadOnce()).toBe(2);
    expect(inbox).toHaveBeenCalledWith({ app: null, unread: true, cursor: null }, 50);
  });
});
