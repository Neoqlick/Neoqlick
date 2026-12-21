import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/account-links', () => ({
  accountUrl: (locale: string, path = '') => `https://account.example/${locale}${path}`,
}));
vi.mock('@/lib/webapp-seo', () => ({
  webappUrl: (app: string, locale: string, path = '') => `https://${app}.example/${locale}${path}`,
}));

import { inboxAppUrl, inboxPageUrl } from './inbox-links';

describe('the inbox link of an app’s messages page', () => {
  it('goes to the account host in the page’s language and names no app', () => {
    expect(inboxPageUrl('es')).toBe('https://account.example/es/inbox');
    expect(inboxPageUrl('es')).not.toMatch(/swipe|cruising/);
  });
});

describe('the inbox link from the app host', () => {
  it('is Chats, on the same host', () => {
    expect(inboxPageUrl('es', true)).toBe('/es/chats');
  });
});

describe('the links into an app', () => {
  it('uses the page’s language for both apps', () => {
    expect(inboxAppUrl('cruising', 'fr', '/messages/c1')).toBe(
      'https://cruising.example/fr/messages/c1',
    );
    expect(inboxAppUrl('swipe', 'fr', '/matches/m1')).toBe('https://swipe.example/fr/matches/m1');
    expect(inboxAppUrl('swipe', 'es')).toBe('https://swipe.example/es');
  });
});
