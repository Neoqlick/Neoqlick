import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const state = vi.hoisted(() => ({
  gate: null as unknown,
  webapp: 'swipe' as string | null,
  keepArchive: undefined as boolean | undefined,
}));
const getArchivePage = vi.hoisted(() => vi.fn());
const redirectToCompletion = vi.hoisted(() => vi.fn());

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => `T.${key}`,
}));
vi.mock('@/i18n/locale', () => ({ resolveCruisingLocale: (value: string) => value }));
vi.mock('@/lib/auth/session', () => ({ requireUser: async () => undefined }));
vi.mock('@/lib/account-complete', () => ({ redirectToCompletion }));
vi.mock('@/lib/api/swipe', () => ({
  getSwipeStatus: async () => ({ profile: { keepArchive: state.keepArchive } }),
}));
vi.mock('@/lib/api/swipe-highlights', () => ({ getArchivePage }));
vi.mock('@/lib/webapp-request', () => ({ requestWebapp: async () => state.webapp }));
vi.mock('../Gate', () => ({ SwipeGate: async () => state.gate }));
vi.mock('@/components/app/MeShell', () => ({
  MeShell: ({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) => (
    <main data-title={title} data-lead={lead}>
      {children}
    </main>
  ),
}));
vi.mock('@/components/swipe/ArchiveScreen', () => ({
  ArchiveScreen: (props: Record<string, unknown>) => (
    <div
      data-screen
      data-page={String(props.page)}
      data-total={String(props.totalPages)}
      data-paused={String(props.paused)}
      data-keep={String(props.keepArchive)}
      data-base={String(props.base)}
      data-select={String(props.startSelecting)}
      data-items={(props.items as { id: string }[]).map((item) => item.id).join(',')}
    />
  ),
}));

import SwipeArchivePage, { generateMetadata } from './page';

const render = async (search: Record<string, string> = {}) =>
  renderToStaticMarkup(
    (await SwipeArchivePage({
      params: Promise.resolve({ locale: 'en' }),
      searchParams: Promise.resolve(search),
    })) as ReactElement,
  );

const archive = (extra = {}) => ({
  items: [{ id: 'a' }, { id: 'b' }],
  page: 2,
  totalPages: 3,
  paused: false,
  pausedReason: null,
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  state.gate = null;
  state.webapp = 'swipe';
  state.keepArchive = undefined;
  getArchivePage.mockReset().mockResolvedValue(archive());
});

describe('the Archive page (/swipe/archive)', () => {
  it('reads the page asked for and hands the screen what the API answered', async () => {
    const out = await render({ page: '2' });
    expect(getArchivePage).toHaveBeenCalledWith(2);
    expect(out).toContain('data-title="T.title"');
    expect(out).toContain('data-items="a,b"');
    expect(out).toContain('data-page="2"');
    expect(out).toContain('data-total="3"');
    expect(out).toContain('data-base="/en"');
  });

  it('reads the first page for anything that is not a page number', async () => {
    await render({ page: 'x' });
    await render({ page: '-4' });
    await render();
    expect(getArchivePage.mock.calls).toEqual([[1], [1], [1]]);
  });

  it('hands over the paused state, so the screen says that saving is paused', async () => {
    getArchivePage.mockResolvedValue(archive({ paused: true, pausedReason: 'CAP' }));
    expect(await render()).toContain('data-paused="true"');
  });

  it('hands over the profile switch: on unless the API says it is off', async () => {
    expect(await render()).toContain('data-keep="true"');
    state.keepArchive = false;
    expect(await render()).toContain('data-keep="false"');
  });

  it('starts selecting only from ?select=1 (the profile’s New circle)', async () => {
    expect(await render({ select: '1' })).toContain('data-select="true"');
    expect(await render({ select: '0' })).toContain('data-select="false"');
    expect(await render()).toContain('data-select="false"');
  });

  it('is under /<locale>/swipe off the Swipe host', async () => {
    state.webapp = null;
    expect(await render()).toContain('data-base="/en/swipe"');
  });

  it('says it could not be loaded when the API fails, with no screen', async () => {
    getArchivePage.mockRejectedValue(new ApiError(503, { title: 'down' }));
    const out = await render();
    expect(out).toContain('T.loadError');
    expect(out).not.toContain('data-screen');
  });

  it('sends an incomplete account to complete it', async () => {
    getArchivePage.mockRejectedValue(new ApiError(409, { title: 'x', code: 'ACCOUNT_INCOMPLETE' }));
    await render();
    expect(redirectToCompletion).toHaveBeenCalledWith('en', 'swipe');
  });

  it('stops at the gate and asks the API nothing', async () => {
    state.gate = <p>GATE</p>;
    expect(await render()).toBe('<p>GATE</p>');
    expect(getArchivePage).not.toHaveBeenCalled();
  });

  it('is never indexed, and carries no ad', async () => {
    expect(await generateMetadata({ params: Promise.resolve({ locale: 'en' }) })).toMatchObject({
      robots: { index: false, follow: false },
    });
    expect(await render()).not.toMatch(/exoclick|adzone/i);
  });
});
