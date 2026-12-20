import { renderToStaticMarkup } from 'react-dom/server';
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
vi.mock('@/lib/api/adult', () => ({ listReviewSuspensions: api.load }));
vi.mock('@/app/[locale]/admin/adult/actions', () => ({
  keepReviewAction: vi.fn(),
  shareReviewAction: vi.fn(),
}));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ children }: { children: React.ReactNode }) => <form>{children}</form>,
}));
vi.mock('@/components/ui/SubmitButton', () => ({
  SubmitButton: ({ children }: { children: React.ReactNode }) => <button>{children}</button>,
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import { ReviewSuspensions } from './ReviewSuspensions';

const render = async () =>
  renderToStaticMarkup(
    (await ReviewSuspensions({ locale: 'en', retryHref: '/admin/swipe?tab=suspended' })) ?? <></>,
  );

beforeEach(() => {
  api.fail = null;
  api.items = [];
  api.redirect.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('"Review for all 18+ apps" queue', () => {
  it('shows nothing only when the API answered an empty list', async () => {
    expect(await render()).toBe('');
  });

  it('shows an error panel with a retry when the API fails, instead of disappearing', async () => {
    api.fail = new ApiError(500, { title: 'Boom' });
    const html = await render();
    expect(html).toContain('Admin.loadError.message');
    expect(html).toContain('href="/admin/swipe?tab=suspended"');
  });

  it('translates a reason code and shows a reason an admin typed as it is', async () => {
    const base = {
      app: 'SWIPE',
      userId: 'u',
      name: 'Ana',
      email: 'a@example.com',
      appName: null,
      reportReason: 'MINOR',
      suspendedAt: '2026-12-01T10:00:00.000Z',
      until: null,
    };
    api.items = [
      { ...base, userId: 'u1', reason: 'ADULT_UNCONFIRMED' },
      { ...base, userId: 'u2', reason: 'Typed by the team' },
    ];
    const html = await render();
    expect(html).toContain('AdultReasons.ADULT_UNCONFIRMED');
    expect(html).toContain('Typed by the team');
    expect(html).not.toMatch(/>ADULT_UNCONFIRMED</);
  });

  it('sends a 401 to the sign-in page', async () => {
    api.fail = new ApiError(401, { title: 'Unauthorized' });
    await expect(render()).rejects.toThrow('REDIRECT /en/login');
  });
});
