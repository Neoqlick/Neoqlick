import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const api = vi.hoisted(() => {
  const state = {
    fail: null as unknown,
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
