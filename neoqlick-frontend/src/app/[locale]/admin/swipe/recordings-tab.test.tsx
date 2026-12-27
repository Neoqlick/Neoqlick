import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const api = vi.hoisted(() => ({
  list: vi.fn(),
  release: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string) =>
      `${namespace}.${key}`,
}));
vi.mock('@/lib/api/swipe-recordings', () => ({
  listAdminLiveRecordings: () => api.list(),
}));
vi.mock('./actions', () => ({
  recordingModAction: Object.assign(vi.fn(), { bind: () => vi.fn() }),
}));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ children }: { children: React.ReactNode }) => <form>{children}</form>,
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

import { AdminRecordingsTab } from './recordings-tab';

const ID = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const show = async () =>
  renderToStaticMarkup((await AdminRecordingsTab({ locale: 'en' })) as ReactElement);
const item = (extra = {}) => ({
  id: ID,
  liveId: 'l1',
  title: 'Night Live',
  status: 'READY',
  heldAt: '2026-12-25T10:00:00.000Z',
  deleted: false,
  durationS: 3723,
  sizeBytes: 5,
  endedAt: '2026-12-24T10:00:00.000Z',
  ...extra,
});

beforeEach(() => {
  api.list.mockReset().mockResolvedValue([]);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('the team’s held recordings', () => {
  it('says there are none, with nothing to open', async () => {
    const html = await show();
    expect(html).toContain('AdminSwipe.recordings.empty');
    expect(html).toContain('AdminSwipe.recordings.lead');
    expect(html).not.toContain('<article');
  });

  it('opens each in a new tab through the website’s admin route, and can release or delete it, asking first', async () => {
    api.list.mockResolvedValue([item()]);
    const html = await show();
    expect(html).toContain(`href="/en/admin/swipe/img/recording/${ID}"`);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noreferrer"');
    expect(html).toContain('1:02:03');
    expect(html).toMatch(/value="release"[^>]*data-confirm="AdminSwipe.confirm.releaseRecording"/);
    expect(html).toMatch(/value="delete"[^>]*data-confirm="AdminSwipe.confirm.deleteRecording"/);
  });

  it('opens a ready one even when its host deleted it: that is what the hold keeps', async () => {
    api.list.mockResolvedValue([item({ deleted: true })]);
    const html = await show();
    expect(html).toContain(`/admin/swipe/img/recording/${ID}`);
    expect(html).toContain('AdminSwipe.recordings.deleted');
  });

  it('offers no way to open one whose file is not ready', async () => {
    api.list.mockResolvedValue([item({ status: 'JOINING' })]);
    expect(await show()).not.toContain('/admin/swipe/img/recording/');
  });

  it('says that it could not load, and not that there are none', async () => {
    api.list.mockImplementation(async () => {
      throw new ApiError(500, {});
    });
    const html = await show();
    expect(html).toContain('href="/admin/swipe?tab=recordings"');
    expect(html).not.toContain('AdminSwipe.recordings.empty');
  });
});
