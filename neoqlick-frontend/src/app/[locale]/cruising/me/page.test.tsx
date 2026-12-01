import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const requireUser = vi.hoisted(() => vi.fn());
const getCruisingStatus = vi.hoisted(() => vi.fn());
const getMyTimer = vi.hoisted(() => vi.fn());
const getMyCruisingMedia = vi.hoisted(() => vi.fn());
const listAdultBlocks = vi.hoisted(() => vi.fn());
vi.mock('next-intl/server', () => ({
  getTranslations: async () => Object.assign((key: string) => key, { rich: (key: string) => key }),
}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/auth/session', () => ({ requireUser }));
vi.mock('@/lib/api/cruising', () => ({
  getCruisingStatus,
  getMyCruisingMedia,
}));
vi.mock('@/lib/api/cruising-safety', () => ({ getMyTimer }));
vi.mock('@/lib/account-links', () => ({ accountUrl: () => 'https://account.example/es/profile' }));
vi.mock('@/lib/webapp-request', () => ({ appPath: async (path: string) => path }));
vi.mock('../safety-actions', () => ({ endTimerFromOverviewAction: vi.fn() }));
vi.mock('../Gate', () => ({ CruisingGate: async () => null }));
vi.mock('@/components/cruising/TimerPanel', () => ({ RunningTimer: () => <p>running timer</p> }));
vi.mock('@/components/cruising/ProfileHeader', () => ({
  ProfileHeader: ({ children }: { children: React.ReactNode }) => <div data-card>{children}</div>,
}));
vi.mock('@/components/app/MeFragmentRedirect', () => ({
  MeFragmentRedirect: ({
    map,
    sections,
  }: {
    map: Record<string, { section: string }>;
    sections: string[];
  }) => (
    <i
      data-sections={sections.join()}
      data-timer={map.timer?.section}
      data-blocks={map['me-blocks']?.section}
    />
  ),
}));
vi.mock('@/lib/api/adult', () => ({ listAdultBlocks }));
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
    getMyTimer.mockResolvedValue(null);
    listAdultBlocks.mockReset();
    listAdultBlocks.mockResolvedValue([]);
    getMyCruisingMedia.mockReset();
    getMyCruisingMedia.mockResolvedValue({ items: [] });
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
    getCruisingStatus.mockResolvedValue(status({ profile: null }));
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

  it('hands the fragment redirect Cruising’s old anchors, the emails’ #timer and #me-blocks among them', async () => {
    const out = await render();
    expect(out).toContain('data-timer="safety"');
    expect(out).toContain('data-blocks="privacy"');
  });

  it('tells the fragment redirect only the sections the member can open', async () => {
    getMyTimer.mockResolvedValue(null);
    getCruisingStatus.mockResolvedValue(status({ profile: null }));
    expect(await render()).toContain('data-sections="profile,notifications,safety,privacy"');
  });

  it('puts my card first, with Edit and the link to see it, then what is missing, then the sections', async () => {
    const out = await render();
    const at = (text: string) => out.indexOf(text);
    expect(out).toMatch(/<div data-card="true">.*href="\/cruising\/me\/profile".*>edit</);
    expect(out).toMatch(/<div data-card="true">.*>seeIt</);
    expect(at('data-card')).toBeGreaterThan(-1);
    expect(at('data-card')).toBeLessThan(at('id="me-complete"'));
    expect(at('id="me-complete"')).toBeLessThan(at('id="me-sections"'));
  });

  it('shows no card without a username, and says what to do', async () => {
    getCruisingStatus.mockResolvedValue(status({ profile: null }));
    const out = await render();
    expect(out).not.toContain('data-card');
    expect(out).toContain('needUsername');
  });

  it('sends the missing username and country to the account, the rest to their section', async () => {
    getCruisingStatus.mockResolvedValue(status({ profile: { ...profile, bio: '' } }));
    const out = await render();
    const list = out.slice(out.indexOf('id="me-complete"'), out.indexOf('id="me-sections"'));
    // A photo, a bio, what I look for: Cruising's own sections.
    expect(list).toContain('href="/cruising/me/media"');
    expect(list).toContain('href="/cruising/me/profile"');
    // The country is the account's.
    expect(list).toMatch(/<a href="https:\/\/account\.example\/es\/profile"[^>]*>gaps\.country</);
    expect(list).not.toContain('gaps.verification');
  });

  it('shows no meter and no gaps without a name in Cruising: only the notice, with the account’s link', async () => {
    getCruisingStatus.mockResolvedValue(status({ profile: null }));
    const out = await render();
    expect(out).not.toContain('id="me-complete"');
    expect(out).not.toContain('<progress');
    expect(out).not.toContain('gaps.');
    expect(out).toContain('needUsername');
    // The sections it can open are still listed, and the profile's state does not say "nothing yet".
    expect(out).toContain('id="me-sections"');
    expect(out).toContain('states.profileNoName');
    expect(out).not.toContain('states.profileEmpty');
  });

  it('says "nothing yet" only for a member who has a name and has added nothing', async () => {
    const out = await render();
    expect(out).toContain('states.profileEmpty');
    expect(out).not.toContain('states.profileNoName');
  });

  it('counts the profile as complete with no badge, and then shows no completeness at all', async () => {
    getMyCruisingMedia.mockResolvedValueOnce({
      items: [{ id: 'p1', album: 'PUBLIC', status: 'LIVE', kind: 'PHOTO', cover: true }],
    });
    getCruisingStatus.mockResolvedValue(
      status({ profile: { ...profile, bio: 'Hi', country: 'ES', lookingFor: ['CHAT'] } }),
    );
    const out = await render();
    expect(out).not.toContain('id="me-complete"');
  });

  it('offers the Verified badge apart, never as something missing', async () => {
    const out = await render();
    expect(out).toContain('id="me-badge"');
    expect(out).toContain('badgeOffer');
    const missing = out.slice(out.indexOf('id="me-complete"'), out.indexOf('id="me-badge"'));
    expect(missing).not.toContain('verification');
    // The offer is not a step of the meter: 5 steps, none of them the badge.
    expect(out).toContain('max="5"');
  });

  it('does not offer the badge when it is verified or waiting for review', async () => {
    getCruisingStatus.mockResolvedValue(status({ verified: true }));
    expect(await render()).not.toContain('id="me-badge"');
    getCruisingStatus.mockResolvedValue(status({ verification: { status: 'PENDING' } }));
    expect(await render()).not.toContain('id="me-badge"');
    getCruisingStatus.mockResolvedValue(status({ verification: { status: 'REJECTED' } }));
    expect(await render()).toContain('id="me-badge"');
  });

  it('says the state of each section next to its link', async () => {
    getCruisingStatus.mockResolvedValue(
      status({
        emailAlerts: true,
        profile: { ...profile, bio: 'Hi', lookingFor: ['CHAT'] },
        verification: { status: 'PENDING' },
      }),
    );
    listAdultBlocks.mockResolvedValue([{ ref: 'a' }, { ref: 'b' }]);
    getMyTimer.mockResolvedValue({ endsAt: '2026-11-30T10:00:00Z' });
    const out = await render();
    expect(out).toContain('states.bio · states.lookingFor');
    expect(out).toContain('states.emailOn');
    expect(out).toContain('states.verification.PENDING');
    expect(out).toContain('states.timerOn');
    expect(out).toContain('states.blocked');
  });

  it('says emails are on when either the alerts or the favourites’ daily email is', async () => {
    for (const [emailAlerts, favoriteEmails, text] of [
      [false, false, 'states.emailOff'],
      [true, false, 'states.emailOn'],
      [false, true, 'states.emailOn'],
    ] as const) {
      getCruisingStatus.mockResolvedValue(status({ emailAlerts, favoriteEmails }));
      expect(await render(), `${emailAlerts} ${favoriteEmails}`).toContain(text);
    }
  });

  it('puts a running timer, or the note that it cannot be read, first in the content', async () => {
    getMyTimer.mockResolvedValue({ endsAt: '2026-11-30T10:00:00Z' });
    getCruisingStatus.mockResolvedValue(status({ profile: null }));
    const none = await render();
    expect(none.indexOf('id="timer"')).toBeGreaterThan(-1);
    expect(none.indexOf('id="timer"')).toBeLessThan(none.indexOf('needUsername'));
    getCruisingStatus.mockResolvedValue(status());
    const running = await render();
    expect(running.indexOf('id="timer"')).toBeLessThan(running.indexOf('id="me-complete"'));
    expect(running.indexOf('id="timer"')).toBeLessThan(running.indexOf('id="me-badge"'));
    getMyTimer.mockRejectedValue(new Error('503'));
    const broken = await render();
    expect(broken.indexOf('id="timer"')).toBeLessThan(broken.indexOf('id="me-complete"'));
  });

  it('says it could not read the blocked list instead of saying nobody is blocked', async () => {
    listAdultBlocks.mockRejectedValue(new Error('503'));
    const out = await render();
    expect(out).toContain('states.blockedUnknown');
    expect(out).not.toContain('states.blockedNone');
  });
});
