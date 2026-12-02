import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  photos: vi.fn(async (_status: string): Promise<unknown[]> => []),
}));

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
vi.mock('@/i18n/locale', () => ({ resolveLocale: (locale: string) => locale }));
vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string) =>
      `${namespace}.${key}`,
}));
vi.mock('@/lib/api/swipe', async (original) => ({
  ...(await original<object>()),
  getAdminSwipeOverview: async () => ({
    members: 1,
    uploaders: 1,
    pendingVerifications: 2,
    livePhotos: 3,
    openReports: 4,
    openTakedowns: 5,
    matches: 6,
    suspended: 0,
  }),
  listAdminSwipePhotos: api.photos,
  listAdminSwipeReports: async () => [],
  listAdminSwipeTakedowns: async () => [],
  listAdminSwipeSuspensions: async () => [],
}));
vi.mock('./actions', () => ({
  liftAction: vi.fn(),
  photoAction: Object.assign(vi.fn(), { bind: () => vi.fn() }),
  reportAction: vi.fn(),
  reportExtraAction: vi.fn(),
  takedownAction: vi.fn(),
  takedownOpenCaseAction: vi.fn(),
}));
vi.mock('@/lib/api/swipe-social', () => ({
  getAdminSocialHealth: async () => null,
}));
vi.mock('@/components/adult/AdultVerificationQueue', () => ({
  AdultVerificationQueue: () => <div data-queue="verifications" />,
}));
vi.mock('@/components/adult/ReviewSuspensions', () => ({ ReviewSuspensions: () => null }));
vi.mock('@/components/adult/AlsoReported', () => ({ AlsoReported: () => null }));
vi.mock('@/components/app/PageHeader', () => ({ PageHeader: () => null }));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ children }: { children: React.ReactNode }) => <form>{children}</form>,
  FormCheckbox: () => null,
  FormInput: () => null,
  FormSelect: () => null,
  FormTextarea: () => null,
}));
vi.mock('@/components/ui/SubmitButton', () => ({
  SubmitButton: ({ value, children }: { value?: string; children: React.ReactNode }) => (
    <button value={value}>{children}</button>
  ),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import AdminSwipePage from './page';

const render = async (tab?: string) =>
  renderToStaticMarkup(
    await AdminSwipePage({
      params: Promise.resolve({ locale: 'en' }),
      searchParams: Promise.resolve({ tab }),
    } as never),
  );

const photo = (status: string, extra: object = {}) => ({
  id: 'p1',
  ref: 'REF1',
  status,
  rejectReason: 'Breaks the rules',
  width: 1,
  height: 1,
  inAlbum: false,
  createdAt: '2026-12-01T00:00:00Z',
  reviewedAt: '2026-12-01T10:00:00Z',
  reviewedBy: null,
  owner: { id: 'u1', name: 'Ana', email: 'ana@example.com', nickname: 'ana', reports: 0 },
  ...extra,
});

beforeEach(() => api.photos.mockClear());

describe('the Swipe panel: photos are not approved before they are published', () => {
  it('has no queue of photos and no counter of them; the queue tab is the verifications', async () => {
    const out = await render();
    expect(api.photos).not.toHaveBeenCalled();
    expect(out).toContain('data-queue="verifications"');
    expect(out).not.toContain('pendingPhotos');
    expect(out).toContain('AdminSwipe.stats.pendingVerifications');
    expect(out).toContain('AdminSwipe.tabs.queue');
  });

  it('has the tabs live, hidden and rejected', async () => {
    const out = await render();
    for (const tab of ['live', 'history', 'rejected']) {
      expect(out).toContain(`/admin/swipe?tab=${tab}`);
    }
  });

  it.each([
    ['live', 'LIVE'],
    ['history', 'HIDDEN'],
    ['rejected', 'REJECTED'],
  ])('the %s tab lists the %s photos', async (tab, status) => {
    await render(tab);
    expect(api.photos).toHaveBeenCalledWith(status);
    expect(api.photos).toHaveBeenCalledTimes(1);
  });

  it('shows a rejected photo with no image: its file is gone', async () => {
    api.photos.mockResolvedValueOnce([photo('REJECTED')]);
    const out = await render('rejected');
    expect(out).toContain('REF1');
    expect(out).toContain('Breaks the rules');
    expect(out).not.toContain('<img');
    expect(out).not.toContain('value="approve"');
  });

  it('lets a live photo be hidden and a hidden one be published or removed', async () => {
    api.photos.mockResolvedValueOnce([photo('LIVE')]);
    let out = await render('live');
    expect(out).toContain('src="/en/admin/swipe/img/photo/p1"');
    expect(out).toContain('value="hide"');
    api.photos.mockResolvedValueOnce([photo('HIDDEN')]);
    out = await render('history');
    expect(out).toContain('value="approve"');
    expect(out).toContain('value="reject"');
  });
});
