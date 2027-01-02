import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const state = vi.hoisted(() => ({ gate: null as unknown }));
const getLiveRecording = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string, values?: { count?: number }) =>
    values?.count === undefined ? `T.${key}` : `T.${key}:${values.count}`,
}));
vi.mock('@/i18n/locale', () => ({ resolveCruisingLocale: (value: string) => value }));
vi.mock('@/lib/auth/session', () => ({ requireUser: async () => undefined }));
vi.mock('@/lib/api/swipe', () => ({ getSwipeStatus: async () => ({ onboarded: true }) }));
vi.mock('@/lib/api/swipe-recordings', () => ({ getLiveRecording }));
vi.mock('../../Gate', () => ({ SwipeGate: async () => state.gate }));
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
vi.mock('@/components/swipe/RecordingActions', () => ({
  RecordingActions: ({ id }: { id: string }) => <div data-actions={id} />,
}));

import SwipeRecordingPage, { metadata } from './page';

const ID = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const open = async (id = ID) =>
  renderToStaticMarkup(
    (await SwipeRecordingPage({ params: Promise.resolve({ locale: 'en', id }) })) as ReactElement,
  );
const recording = (extra = {}) => ({
  id: ID,
  liveId: 'l1',
  title: 'Night Live',
  startedAt: '2026-12-20T20:00:00.000Z',
  durationS: 65,
  sizeBytes: 9,
  ready: true,
  expiresAt: new Date(Date.now() + 10 * 86_400_000).toISOString(),
  ...extra,
});

beforeEach(() => {
  state.gate = null;
  getLiveRecording.mockReset().mockResolvedValue(recording());
});

describe('one recording', () => {
  it('is private: never indexed', () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it('has the native player on the website’s own route, and the two buttons', async () => {
    const html = await open();
    const video = /<video[^>]*>/.exec(html)![0];
    expect(video).toContain(`src="/en/swipe/recording/${ID}"`);
    expect(video).toContain('controls');
    expect(video).toContain('playsInline');
    expect(video).toContain('preload="metadata"');
    // Never an address of the API, a token or a signed link.
    expect(video).not.toMatch(/token|signature|api\.|http/i);
    expect(html).toContain(`data-actions="${ID}"`);
    expect(html).toContain('data-title="Night Live"');
    expect(html).toContain('1:05');
    expect(html).toContain('T.daysLeft:10');
  });

  it('shows no player and no buttons while the file is being prepared', async () => {
    getLiveRecording.mockResolvedValue(
      recording({ ready: false, durationS: null, expiresAt: null }),
    );
    const html = await open();
    expect(html).toContain('T.preparing');
    expect(html).not.toContain('<video');
    expect(html).not.toContain('data-actions');
  });

  it('is a 404 for a recording that is not the person’s, or is gone, and for an id that is not one', async () => {
    getLiveRecording.mockRejectedValue(new ApiError(404, {}));
    await expect(open()).rejects.toThrow('NEXT_NOT_FOUND');
    getLiveRecording.mockClear();
    await expect(open('nope')).rejects.toThrow('NEXT_NOT_FOUND');
    expect(getLiveRecording).not.toHaveBeenCalled();
  });

  it('lets any other error through', async () => {
    getLiveRecording.mockRejectedValue(new ApiError(500, {}));
    await expect(open()).rejects.toThrow();
  });

  it('has the way back to the list', async () => {
    expect(await open()).toContain('href="/swipe/recordings"');
  });
});
