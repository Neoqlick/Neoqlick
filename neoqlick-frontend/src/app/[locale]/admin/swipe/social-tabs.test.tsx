import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const api = vi.hoisted(() => {
  const state = {
    fail: null as unknown,
    schedules: [] as unknown[],
    scheduleFail: null as unknown,
    scheduleNext: null as string | null,
    scheduleAfter: undefined as string | undefined,
    items: [] as unknown[],
    redirect: vi.fn((to: string) => {
      throw new Error(`REDIRECT ${to}`);
    }),
    load: async (): Promise<unknown[]> => {
      if (state.fail) throw state.fail;
      return state.items;
    },
  };
  return state;
});

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string) =>
      `${namespace}.${key}`,
}));
vi.mock('next/navigation', () => ({ redirect: api.redirect }));
vi.mock('@/lib/api/swipe-social', () => ({
  listAdminFlashes: api.load,
  listAdminAppeals: api.load,
  listAdminHeldCases: api.load,
  listAdminLives: api.load,
  listAdminLiveSchedules: async (after?: string) => {
    api.scheduleAfter = after;
    if (api.scheduleFail) throw api.scheduleFail;
    return { items: api.schedules, next: api.scheduleNext };
  },
  listAdminNow: api.load,
  listAdminNowCities: api.load,
  listAdminSocialStats: api.load,
}));
vi.mock('./actions', () => {
  const action = Object.assign(vi.fn(), { bind: () => vi.fn() });
  return {
    addNowCityAction: action,
    appealDecisionAction: action,
    flashModAction: action,
    highlightModAction: action,
    heldCaseAction: action,
    liveModAction: action,
    liveScheduleRemoveAction: action,
    nowModAction: action,
  };
});
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ children }: { children: React.ReactNode }) => <form>{children}</form>,
  FormCheckbox: () => null,
  FormInput: () => null,
  FormSelect: () => null,
  FormTextarea: () => null,
}));
vi.mock('@/components/ui/SubmitButton', () => ({
  SubmitButton: ({
    value,
    confirm,
    children,
  }: {
    value?: string;
    confirm?: string;
    children: React.ReactNode;
  }) => (
    <button value={value} data-confirm={confirm}>
      {children}
    </button>
  ),
}));
vi.mock('@/components/ui/Tabs', () => ({ Tabs: () => null }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import {
  AdminAppealsTab,
  AdminFlashesTab,
  AdminHeldCasesTab,
  AdminLivesTab,
  AdminNowTab,
  AdminSocialStatsTab,
} from './social-tabs';

const render = async (element: Promise<ReactElement>) => renderToStaticMarkup(await element);

const TABS: Array<[string, () => Promise<ReactElement>, string, string]> = [
  [
    'flashes',
    () => AdminFlashesTab({ locale: 'en', bucket: 'hidden' }),
    'AdminSwipe.flashes.empty',
    '/admin/swipe?tab=flashes&amp;bucket=hidden',
  ],
  [
    'appeals',
    () => AdminAppealsTab({ locale: 'en' }),
    'AdminSwipe.appeals.empty',
    '/admin/swipe?tab=appeals',
  ],
  [
    'held cases',
    () => AdminHeldCasesTab({ locale: 'en' }),
    'AdminSwipe.heldCases.empty',
    '/admin/swipe?tab=heldCases',
  ],
  ['now', () => AdminNowTab({ locale: 'en' }), 'AdminSwipe.now.empty', '/admin/swipe?tab=now'],
  [
    'lives',
    () => AdminLivesTab({ locale: 'en' }),
    'AdminSwipe.lives.empty',
    '/admin/swipe?tab=lives',
  ],
  [
    'stats',
    () => AdminSocialStatsTab({ locale: 'en' }),
    'AdminSwipe.social.statsEmpty',
    '/admin/swipe?tab=social',
  ],
];

beforeEach(() => {
  api.fail = null;
  api.items = [];
  api.redirect.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('the Flash queue marks a Flash in a Destacado', () => {
  const flash = (highlights?: unknown) => ({
    id: 'f1',
    ref: 'FL1',
    status: 'EXPIRED',
    hiddenCause: null,
    viewMode: 'WINDOW',
    audience: 'DECK',
    createdAt: '2026-12-01T00:00:00Z',
    targetAt: null,
    daysLeft: null,
    preserve: false,
    preserveNote: null,
    hasFile: false,
    highlights,
    owner: { id: 'u1', name: 'Ana', email: 'a@example.com', nickname: 'ana' },
  });

  it('shows the mark, the name and Hide', async () => {
    api.items = [flash([{ id: 'h1', title: 'Summer', hiddenByTeam: false }])];
    const html = await render(AdminFlashesTab({ locale: 'en', bucket: 'hidden' }));
    expect(html).toContain('data-testid="highlight-marks"');
    expect(html).toContain('Summer');
    expect(html).toContain('value="hide"');
  });

  it('shows no mark for a Flash in no Destacado', async () => {
    api.items = [flash([]), flash(undefined)];
    const html = await render(AdminFlashesTab({ locale: 'en', bucket: 'hidden' }));
    expect(html).not.toContain('highlight-marks');
  });
});

describe('the Flash card shows what the stickers say', () => {
  const at = '11111111-1111-4111-8111-111111111111';
  const flash = (extra: object) => ({
    id: 'f1',
    ref: 'FL1',
    status: 'HELD',
    hiddenCause: null,
    viewMode: 'WINDOW',
    audience: 'DECK',
    createdAt: '2026-12-01T00:00:00Z',
    targetAt: null,
    daysLeft: null,
    preserve: false,
    preserveNote: null,
    hasFile: false,
    owner: { id: 'u1', name: 'Ana', email: 'a@example.com', nickname: 'ana' },
    ...extra,
  });
  const card = async (extra: object) => {
    api.items = [flash(extra)];
    return render(AdminFlashesTab({ locale: 'en', bucket: 'held' }));
  };

  it('a poll, a question, a slider, a mention, the place and the alt text', async () => {
    const html = await card({
      altText: 'A quiet street',
      place: { name: 'Café Luna', kind: 'cafe' },
      stickers: [
        { id: at, type: 'POLL', prompt: 'Tea or coffee?', options: ['Tea', 'Coffee'] },
        { id: at, type: 'QUESTION', prompt: 'Ask me anything' },
        { id: at, type: 'SLIDER', prompt: 'How much', emoji: '😍' },
        { id: at, type: 'MENTION', nickname: 'ben_x' },
      ],
    });
    expect(html).toContain('data-testid="sticker-marks"');
    for (const text of [
      'Tea or coffee?',
      'Ask me anything',
      'How much',
      '😍',
      'ben_x',
      'Café Luna',
      'A quiet street',
    ]) {
      expect(html).toContain(text);
    }
  });

  it('has no section for a Flash that says nothing (ended, or without stickers)', async () => {
    expect(await card({ stickers: [], place: null, altText: null })).not.toContain('sticker-marks');
    expect(await card({})).not.toContain('sticker-marks');
  });
});

describe('the held case shows the stickers it kept, and never a mention', () => {
  const held = (stickers: unknown) => ({
    id: 'h1',
    kind: 'FLASH',
    flashRef: 'FL1',
    category: 'MINOR',
    authorNickname: 'ana',
    hasFile: false,
    fileKeepUntil: null,
    preserve: false,
    preserveNote: null,
    openedAt: '2026-12-01T00:00:00Z',
    decidedAt: null,
    decision: null,
    stickers,
  });

  it('shows the prompts, options and emoji', async () => {
    api.items = [
      held([
        { id: 'a', type: 'POLL', prompt: 'Tea or coffee?', options: ['Tea', 'Coffee'] },
        { id: 'b', type: 'SLIDER', prompt: 'How much', emoji: '😍' },
      ]),
    ];
    const html = await render(AdminHeldCasesTab({ locale: 'en' }));
    expect(html).toContain('sticker-marks');
    expect(html).toContain('Tea or coffee?');
    expect(html).toContain('😍');
  });

  it('drops a mention even if the API sent one, and draws nothing when only that is left', async () => {
    api.items = [held([{ id: 'c', type: 'MENTION', nickname: 'ben_x' }])];
    const html = await render(AdminHeldCasesTab({ locale: 'en' }));
    expect(html).not.toContain('ben_x');
    expect(html).not.toContain('sticker-marks');
  });

  it('draws nothing for a held case without stickers (old API, or none)', async () => {
    api.items = [held(undefined), held([])];
    expect(await render(AdminHeldCasesTab({ locale: 'en' }))).not.toContain('sticker-marks');
  });
});

describe.each(TABS)('the %s queue', (_name, tab, empty, retry) => {
  it('says it is empty only when the API answered an empty list', async () => {
    const html = await render(tab());
    expect(html).toContain(empty);
    expect(html).not.toContain('Admin.loadError.message');
  });

  it('shows an error panel with a retry when the API fails, never "nothing to review"', async () => {
    api.fail = new ApiError(500, { title: 'Boom' });
    const html = await render(tab());
    expect(html).toContain('role="alert"');
    expect(html).toContain('Admin.loadError.message');
    expect(html).toContain(`href="${retry}"`);
    expect(html).not.toContain(empty);
  });

  it('shows the error panel when the API is unreachable (503)', async () => {
    api.fail = new ApiError(503, { title: 'API unreachable' });
    const html = await render(tab());
    expect(html).toContain('Admin.loadError.message');
    expect(html).not.toContain(empty);
  });

  it('sends a 401 to the sign-in page', async () => {
    api.fail = new ApiError(401, { title: 'Unauthorized' });
    await expect(tab()).rejects.toThrow('REDIRECT /en/login');
    expect(api.redirect).toHaveBeenCalledWith('/en/login');
  });
});

describe('a Live with no title', () => {
  const live = (title: string) => ({
    id: 'l1',
    host: { id: 'h', nickname: 'Host', email: 'h@x.test' },
    audience: 'DECK',
    viewerCount: 1,
    peakViewers: 2,
    reviewedAt: null as string | null,
    reviewHoldsUntil: null as string | null,
    title,
    startedAt: '2026-12-03T10:00:00.000Z',
  });

  it('is told "No title" in the team\'s Lives line, and a title is shown as it is', async () => {
    api.items = [live('')];
    expect(await render(AdminLivesTab({ locale: 'en' }))).toContain('AdminSwipe.noTitle');
    api.items = [live('Late night')];
    const html = await render(AdminLivesTab({ locale: 'en' }));
    expect(html).toContain('Late night');
    expect(html).not.toContain('AdminSwipe.noTitle');
  });

  it('says whether the review still holds, and it can always be reviewed again', async () => {
    const reviewed = (minutes: number) => ({
      ...live('Late night'),
      reviewedAt: '2026-12-03T10:00:00.000Z',
      reviewHoldsUntil: new Date(Date.now() + minutes * 60_000).toISOString(),
    });
    for (const [item, badge, button] of [
      [live('Late night'), 'unreviewedBadge', 'markReviewed'],
      [reviewed(5), 'reviewedUntil', 'reviewAgain'],
      [reviewed(-5), 'reviewExpired', 'reviewAgain'],
    ] as const) {
      api.items = [item];
      const html = await render(AdminLivesTab({ locale: 'en' }));
      expect(html).toContain(`AdminSwipe.lives.${badge}`);
      expect(html).toMatch(
        new RegExp(`<button value="reviewed">AdminSwipe\\.lives\\.${button}</button>`),
      );
    }
  });
});

describe('irreversible decisions ask first, naming the action', () => {
  it('ending a Live and ending a Now', async () => {
    api.items = [
      {
        id: 'l1',
        host: { id: 'h', nickname: 'Host', email: 'h@x.test' },
        audience: 'DECK',
        viewerCount: 1,
        peakViewers: 2,
        reviewedAt: null,
        title: 'Hello',
        startedAt: '2026-12-03T10:00:00.000Z',
      },
    ];
    expect(await render(AdminLivesTab({ locale: 'en' }))).toMatch(
      /<button value="end" data-confirm="AdminSwipe\.confirm\.endLive">/,
    );
    api.items = [
      {
        id: 'n1',
        userId: 'u',
        nickname: 'Nick',
        cityName: 'Madrid',
        countryCode: 'ES',
        intention: 'CHAT',
        line: null,
        reviewedAt: null,
        startedAt: '2026-12-03T10:00:00.000Z',
        expiresAt: '2026-12-03T11:00:00.000Z',
      },
    ];
    expect(await render(AdminNowTab({ locale: 'en' }))).toMatch(
      /<button value="end" data-confirm="AdminSwipe\.confirm\.endNow">/,
    );
  });
});

describe('no feature switch', () => {
  it('lists a Now city with its name and no stage control', async () => {
    api.items = [
      { id: 'c1', countryCode: 'ES', name: 'Madrid', createdAt: '2026-12-03T10:00:00Z' },
    ];
    const html = await render(AdminNowTab({ locale: 'en' }));
    expect(html).toContain('Madrid (ES)');
    expect(html).not.toMatch(/stage|launch|killed|invite/i);
  });
});

describe('the scheduled Lives in the team’s Lives screen', () => {
  const schedule = {
    id: 's1',
    title: 'Late show',
    startsAt: '2027-01-01T20:00:00.000Z',
    host: { id: 'h1', nickname: 'Host', email: 'h@x.test' },
  };
  afterEach(() => {
    api.schedules = [];
    api.scheduleFail = null;
    api.scheduleNext = null;
    api.items = [];
  });

  it('goes on to the next page when there is one, and asks for the page it is given', async () => {
    api.schedules = [schedule];
    expect(await render(AdminLivesTab({ locale: 'en' }))).not.toContain('moreSchedules');
    api.scheduleNext = '2027-01-01T20:00:00.000Z_s1';
    const html = await render(AdminLivesTab({ locale: 'en', after: 'x_1' }));
    expect(api.scheduleAfter).toBe('x_1');
    expect(html).toContain('after=2027-01-01T20%3A00%3A00.000Z_s1');
  });

  it('has no section without any, and no error panel from an API that does not know them', async () => {
    expect(await render(AdminLivesTab({ locale: 'en' }))).not.toContain(
      'AdminSwipe.lives.scheduled',
    );
    api.scheduleFail = new ApiError(404);
    const html = await render(AdminLivesTab({ locale: 'en' }));
    expect(html).not.toContain('AdminSwipe.lives.scheduled');
    expect(html).toContain('AdminSwipe.lives.empty');
    expect(html).not.toContain('tab=lives');
  });

  it('says any other failure of the schedules as the tab says its own, not as "none"', async () => {
    for (const fail of [new ApiError(500), new ApiError(503), new TypeError('fetch failed')]) {
      api.scheduleFail = fail;
      expect(await render(AdminLivesTab({ locale: 'en' }))).toContain('tab=lives');
    }
  });

  it('lists each with its host, title and time, and removes it only after asking', async () => {
    api.schedules = [schedule, { ...schedule, id: 's2', title: '' }];
    const html = await render(AdminLivesTab({ locale: 'en' }));
    expect(html).toContain('AdminSwipe.lives.scheduled');
    expect(html).toContain('Late show');
    expect(html).toContain('h@x.test');
    expect(html).toContain('AdminSwipe.noTitle');
    expect(html.match(/data-confirm="AdminSwipe\.confirm\.removeSchedule"/g)).toHaveLength(2);
  });
});
