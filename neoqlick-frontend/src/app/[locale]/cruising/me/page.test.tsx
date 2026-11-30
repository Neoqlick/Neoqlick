import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const requireUser = vi.hoisted(() => vi.fn());
const getCruisingStatus = vi.hoisted(() => vi.fn());
const getMyTimer = vi.hoisted(() => vi.fn());
vi.mock('next-intl/server', () => ({
  getTranslations: async () => Object.assign((key: string) => key, { rich: (key: string) => key }),
}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/auth/session', () => ({ requireUser }));
vi.mock('@/lib/api/cruising', () => ({
  getCruisingStatus,
  getMyCruisingMedia: async () => ({ items: [] }),
}));
vi.mock('@/lib/api/cruising-safety', () => ({ getMyTimer }));
vi.mock('@/lib/account-links', () => ({ accountUrl: () => 'https://account.example/es/profile' }));
vi.mock('@/lib/webapp-request', () => ({ appPath: async (path: string) => path }));
vi.mock('../safety-actions', () => ({ endTimerFromOverviewAction: vi.fn() }));
vi.mock('../Gate', () => ({ CruisingGate: async () => null }));
vi.mock('@/components/cruising/TimerPanel', () => ({ RunningTimer: () => <p>running timer</p> }));
vi.mock('@/components/cruising/ProfileHeader', () => ({ ProfileHeader: () => <p>header</p> }));
vi.mock('@/components/cruising/MeFragmentRedirect', () => ({
  MeFragmentRedirect: ({ sections }: { sections: string[] }) => (
    <i data-sections={sections.join()} />
  ),
}));
vi.mock('@/components/cruising/FocusOnMount', () => ({
  FocusOnMount: ({ children }: { children: React.ReactNode }) => <div data-focus>{children}</div>,
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import CruisingMePage from './page';

const profile = {
  nickname: 'ana',
  bio: '',
  country: null,
  lookingFor: [],
  badges: [],
  showAge: true,
};
const status = (over: object = {}) => ({
  allowed: true,
  suspended: false,
  verified: false,
  verification: { status: 'NONE' },
  profile,
  ...over,
});
/** The page's frame is an async server component: it is called to get its markup. */
const render = async (query: { timerEnded?: string } = {}) => {
  const page = (await CruisingMePage({
    params: Promise.resolve({ locale: 'es' }),
    searchParams: Promise.resolve(query),
  })) as {
    type: (props: unknown) => Promise<React.ReactElement>;
    props: unknown;
  };
  return renderToStaticMarkup(await page.type(page.props));
};

describe('Cruising /me, the overview', () => {
  beforeEach(() => {
    getMyTimer.mockReset();
    getCruisingStatus.mockResolvedValue(status());
  });

  it('shows a running safety timer under the old #timer anchor, in the HTML itself', async () => {
    getMyTimer.mockResolvedValue({ endsAt: '2026-11-30T10:00:00Z' });
    const out = await render();
    expect(out).toMatch(/<section id="timer"[^>]*>/);
    expect(out).toContain('running timer');
  });

  it('shows no #timer element without a running timer (the fragment then moves on)', async () => {
    getMyTimer.mockResolvedValue(null);
    expect(await render()).not.toContain('id="timer"');
  });

  it('links to every section, for people without JavaScript', async () => {
    getMyTimer.mockResolvedValue(null);
    const out = await render();
    for (const section of [
      'profile',
      'media',
      'verification',
      'notifications',
      'safety',
      'privacy',
    ]) {
      expect(out).toContain(`href="/cruising/me/${section}"`);
    }
    // What the profile misses leads to the page where it is added.
    expect(out).toContain('href="/cruising/me/media"');
  });

  it('offers only the sections that need no username before there is one', async () => {
    getMyTimer.mockResolvedValue(null);
    getCruisingStatus.mockResolvedValue(status({ profile: { ...profile, nickname: null } }));
    const out = await render();
    expect(out).not.toContain('href="/cruising/me/media"');
    expect(out).toContain('href="/cruising/me/safety"');
    expect(out).toContain('needUsername');
  });

  it('shows a running timer to a member who has no username yet', async () => {
    getMyTimer.mockResolvedValue({ endsAt: '2026-11-30T10:00:00Z' });
    getCruisingStatus.mockResolvedValue(status({ profile: null }));
    const out = await render();
    expect(out).toMatch(/<section id="timer"[^>]*>/);
    expect(out).toContain('running timer');
  });

  it('says so, with the way to the timer, when it cannot be read', async () => {
    getMyTimer.mockRejectedValue(new Error('503'));
    const out = await render();
    expect(out).toMatch(/<section id="timer"[^>]*>/);
    expect(out).toContain('loadError');
    expect(out).toContain('href="/cruising/me/safety#timer"');
    expect(out).not.toContain('running timer');
  });

  it('confirms an ended timer with a status message that takes focus', async () => {
    getMyTimer.mockResolvedValue(null);
    const out = await render({ timerEnded: '1' });
    expect(out).toMatch(/<div data-focus="true">.*role="status".*ended/);
    expect(await render()).not.toContain('data-focus');
  });

  it('does not call a timer over while one runs, or when it cannot be read', async () => {
    getMyTimer.mockResolvedValue({ endsAt: '2026-11-30T10:00:00Z' });
    expect(await render({ timerEnded: '1' })).not.toContain('data-focus');
    getMyTimer.mockRejectedValue(new Error('503'));
    expect(await render({ timerEnded: '1' })).not.toContain('data-focus');
  });

  it('tells the fragment redirect only the sections the member can open', async () => {
    getMyTimer.mockResolvedValue(null);
    getCruisingStatus.mockResolvedValue(status({ profile: { ...profile, nickname: null } }));
    expect(await render()).toContain('data-sections="profile,notifications,safety,privacy"');
  });
});
