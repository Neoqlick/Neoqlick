import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ apps: [] as { app: string }[], fail: false }));
vi.mock('@/lib/api/auth', () => ({
  accountApps: async () => {
    if (api.fail) throw new Error('down');
    return { items: api.apps };
  },
}));
vi.mock('@/lib/portal-links', () => ({
  neoqlickAccountUrl: (locale: string, path = '') => `https://account.example/${locale}${path}`,
}));
vi.mock('@/lib/webapp-seo', () => ({
  webappUrl: (app: string, locale: string, path = '') => `https://${app}.example/${locale}${path}`,
}));

import { allMessagesHref, inboxAppUrl } from './inbox-links';

describe('the link to all messages', () => {
  beforeEach(() => {
    api.apps = [];
    api.fail = false;
  });

  it('is only for a person who entered both Swipe and Cruising', async () => {
    api.apps = [{ app: 'swipe' }, { app: 'cruising' }];
    expect(await allMessagesHref('es')).toBe('https://account.example/es/inbox');
    api.apps = [{ app: 'swipe' }, { app: 'videochat' }];
    expect(await allMessagesHref('es')).toBeNull();
    api.apps = [{ app: 'cruising' }];
    expect(await allMessagesHref('es')).toBeNull();
  });

  it('leaves the page without it when the list of apps fails', async () => {
    api.fail = true;
    expect(await allMessagesHref('es')).toBeNull();
  });
});

describe('the links into an app', () => {
  it('uses Cruising’s language, and English or Spanish for Swipe', () => {
    expect(inboxAppUrl('cruising', 'fr', '/messages/c1')).toBe(
      'https://cruising.example/fr/messages/c1',
    );
    expect(inboxAppUrl('swipe', 'fr', '/matches/m1')).toBe('https://swipe.example/en/matches/m1');
    expect(inboxAppUrl('swipe', 'es')).toBe('https://swipe.example/es');
  });
});
