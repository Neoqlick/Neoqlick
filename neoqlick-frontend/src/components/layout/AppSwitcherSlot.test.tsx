import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@/lib/api/types';
import { AppSwitcherSlot } from './AppSwitcherSlot';

const mocks = vi.hoisted(() => ({
  apps: vi.fn(),
  unread: vi.fn(),
  webapp: vi.fn(),
  account: vi.fn(),
}));
vi.mock('@/lib/api/switcher', () => ({ appsOnce: mocks.apps, unreadOnce: mocks.unread }));
vi.mock('@/lib/webapp-request', () => ({
  requestWebapp: mocks.webapp,
  onAccountHost: mocks.account,
}));
vi.mock('@/lib/env', () => ({ env: { SITE_URL: 'https://neoqlick.com' } }));
vi.mock('@/lib/portal-links', () => ({
  portalUrl: (locale: string) => `https://neoqlick.com/${locale}`,
}));
vi.mock('./AppSwitcher', () => ({ AppSwitcher: () => null }));

const user = { name: 'Ana' } as AuthUser;
const unread = { total: 4, apps: { CRUISING: 1, SWIPE: 3, VIDEOCHAT: 0 } };

async function props(args: Partial<Parameters<typeof AppSwitcherSlot>[0]> = {}) {
  const element = await AppSwitcherSlot({
    variant: 'panel',
    current: 'cruising',
    locale: 'en',
    user,
    ...args,
  });
  return element.props as Record<string, unknown>;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.apps.mockResolvedValue({
    items: [
      { app: 'admin', count: 0 },
      { app: 'swipe', count: 0 },
      { app: 'cruising', count: 0 },
    ],
  });
  mocks.unread.mockResolvedValue(unread);
  mocks.webapp.mockResolvedValue('cruising');
  mocks.account.mockResolvedValue(false);
});

describe('the switcher’s server part', () => {
  it('reads nothing for a visitor and sends the plain list (no split, no counts, no polling)', async () => {
    const shown = await props({ user: null });
    expect(mocks.apps).not.toHaveBeenCalled();
    expect(mocks.unread).not.toHaveBeenCalled();
    expect(shown).toMatchObject({ split: null, counts: null, endpoint: null });
    expect(JSON.stringify(shown)).not.toMatch(/admin|Ana/);
  });

  it('reads the apps and the counts in parallel for a signed-in person', async () => {
    let release!: () => void;
    mocks.apps.mockReturnValue(new Promise((resolve) => (release = () => resolve({ items: [] }))));
    const pending = props();
    await Promise.resolve();
    // The counts are asked while the apps are still on their way.
    expect(mocks.unread).toHaveBeenCalledTimes(1);
    release();
    await pending;
  });

  it('splits by the apps entered, leaves the admin panel out and hands the counts on by app', async () => {
    const shown = await props();
    expect(shown.split).toEqual({ entered: ['cruising', 'swipe'], explore: ['videochat'] });
    expect(shown.counts).toEqual({ cruising: 1, swipe: 3, videochat: 0 });
    expect(JSON.stringify(shown)).not.toContain('admin');
  });

  it('keeps an app entered whatever its state (a suspension is the app’s to say, not the list’s)', async () => {
    mocks.apps.mockResolvedValue({ items: [{ app: 'videochat', count: 0 }] });
    expect((await props({ current: 'videochat' })).split).toEqual({
      entered: ['videochat'],
      explore: ['cruising', 'swipe'],
    });
  });

  it('shows the plain list, never an error, when the apps cannot be read', async () => {
    mocks.apps.mockRejectedValue(new Error('down'));
    expect(await props()).toMatchObject({ split: null, counts: null, endpoint: null });
  });

  it('shows the split without counts, never an error, when the counts cannot be read', async () => {
    mocks.unread.mockRejectedValue(new Error('down'));
    const shown = await props();
    expect(shown.split).toEqual({ entered: ['cruising', 'swipe'], explore: ['videochat'] });
    expect(shown.counts).toBeNull();
    expect(shown.endpoint).toBe('/en/api/notifications');
  });

  it('asks its own route handler on the app’s host, and the one under the app’s folder elsewhere', async () => {
    expect((await props()).endpoint).toBe('/en/api/notifications');
    mocks.webapp.mockResolvedValue(null);
    expect((await props({ locale: 'fr' })).endpoint).toBe('/fr/cruising/api/notifications');
  });

  it('does not ask where the person has not entered the page’s app (the handler would refuse)', async () => {
    expect((await props({ current: 'videochat' })).endpoint).toBeNull();
  });

  it('asks the account host’s handler on the account host, with no current app', async () => {
    mocks.account.mockResolvedValue(true);
    expect(await props({ current: null })).toMatchObject({
      current: null,
      endpoint: '/en/api/notifications',
    });
    mocks.account.mockResolvedValue(false);
    expect((await props({ current: null })).endpoint).toBe('/en/account/api/notifications');
  });

  it('links to each app’s home on its host, in the page’s language where the app speaks it, no query', async () => {
    const shown = await props({ locale: 'fr' });
    expect(shown.hrefs).toEqual({
      cruising: 'https://cruising.neoqlick.com/fr',
      swipe: 'https://swipe.neoqlick.com/en',
      videochat: 'https://videochat.neoqlick.com/en',
    });
    expect(shown.portalHref).toBe('https://neoqlick.com/fr');
    expect(JSON.stringify(shown.hrefs)).not.toMatch(/[?#]/);
  });

  it('passes the variant and placement on', async () => {
    expect(await props({ variant: 'list', fromWide: true, align: 'start' })).toMatchObject({
      variant: 'list',
      fromWide: true,
      align: 'start',
    });
  });
});
