import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ gate: null as unknown }));
const listLiveRecordings = vi.hoisted(() => vi.fn());

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string, values?: { count?: number }) =>
    values?.count === undefined ? `T.${key}` : `T.${key}:${values.count}`,
}));
vi.mock('@/i18n/locale', () => ({ resolveCruisingLocale: (value: string) => value }));
vi.mock('@/lib/auth/session', () => ({ requireUser: async () => undefined }));
vi.mock('@/lib/api/swipe', () => ({ getSwipeStatus: async () => ({ onboarded: true }) }));
vi.mock('@/lib/api/swipe-recordings', () => ({ listLiveRecordings }));
vi.mock('../Gate', () => ({ SwipeGate: async () => state.gate }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, prefetch: _p, ...rest }: Record<string, unknown>) => (
    <a href={href as string} {...rest}>
      {children as ReactNode}
    </a>
  ),
}));
vi.mock('@/components/app/MeShell', () => ({
  MeShell: ({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) => (
    <main data-title={title} data-lead={lead}>
      {children}
    </main>
  ),
}));

import SwipeRecordingsPage, { generateMetadata } from './page';

const render = async (search: Record<string, string> = {}) =>
  renderToStaticMarkup(
    (await SwipeRecordingsPage({
      params: Promise.resolve({ locale: 'en' }),
      searchParams: Promise.resolve(search),
    })) as ReactElement,
  );

const A = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const B = '1c2f6d3f-4b5e-4f70-9bac-1d2e3f4a5b6c';
const soon = new Date(Date.now() + 3.2 * 86_400_000).toISOString();

beforeEach(() => {
  state.gate = null;
  listLiveRecordings.mockReset().mockResolvedValue({ items: [], next: null });
});

describe('the host’s recordings', () => {
  it('is private: never indexed, and says in one line that a recording is deleted after 30 days', async () => {
    expect(await generateMetadata({ params: Promise.resolve({ locale: 'en' }) })).toMatchObject({
      title: 'T.title',
      robots: { index: false, follow: false },
    });
    const html = await render();
    expect(html).toContain('data-title="T.title"');
    expect(html).toContain('data-lead="T.lead"');
    expect(html).toContain('T.empty');
  });

  it('has one "Open" button for each recording, to its own page', async () => {
    listLiveRecordings.mockResolvedValue({
      items: [
        {
          id: A,
          liveId: 'l1',
          title: 'Night Live',
          startedAt: '2026-12-20T20:00:00.000Z',
          durationS: 3723,
          sizeBytes: 5,
          ready: true,
          expiresAt: soon,
        },
        {
          id: B,
          liveId: 'l2',
          title: '',
          startedAt: '2026-12-26T20:00:00.000Z',
          durationS: null,
          sizeBytes: null,
          ready: false,
          expiresAt: null,
        },
      ],
      next: null,
    });
    const html = await render();
    expect(html).toContain(`href="/swipe/recordings/${A}"`);
    // Nothing to open yet while it is being prepared.
    expect(html).not.toContain(`href="/swipe/recordings/${B}"`);
    expect(html.match(/T\.open/g)).toHaveLength(1);
    // The first has its length and its days left; the second is being prepared and has none yet.
    expect(html).toContain('Night Live');
    expect(html).toContain('1:02:03');
    expect(html).toContain('T.daysLeft:4');
    expect(html).toContain('T.untitled');
    expect(html).toContain('T.preparing');
    expect(html.match(/T\.daysLeft/g)).toHaveLength(1);
  });

  it('offers a next page only when there is one, and asks for it by its cursor', async () => {
    listLiveRecordings.mockResolvedValue({
      items: [
        {
          id: A,
          liveId: 'l1',
          title: 'x',
          startedAt: '2026-12-20T20:00:00.000Z',
          durationS: 5,
          sizeBytes: 5,
          ready: true,
          expiresAt: soon,
        },
      ],
      next: B,
    });
    expect(await render()).toContain(`href="/swipe/recordings?after=${B}"`);
    await render({ after: B });
    expect(listLiveRecordings).toHaveBeenLastCalledWith(B);
    await render({ after: 'not a cursor' });
    expect(listLiveRecordings).toHaveBeenLastCalledWith(undefined);
  });

  it('says that they could not be loaded, and shows nothing else', async () => {
    listLiveRecordings.mockRejectedValue(new Error('down'));
    const html = await render();
    expect(html).toContain('T.loadError');
    expect(html).not.toContain('T.empty');
  });

  it('shows the gate and nothing of the recordings to someone who may not be in Swipe', async () => {
    state.gate = <p>gate</p>;
    const out = await SwipeRecordingsPage({
      params: Promise.resolve({ locale: 'en' }),
      searchParams: Promise.resolve({}),
    });
    expect(renderToStaticMarkup(out as ReactElement)).toBe('<p>gate</p>');
    expect(listLiveRecordings).not.toHaveBeenCalled();
  });
});
