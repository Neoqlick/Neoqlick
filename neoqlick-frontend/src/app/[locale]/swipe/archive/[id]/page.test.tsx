import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ gate: null as unknown, webapp: 'swipe' as string | null }));
const getArchivePage = vi.hoisted(() => vi.fn());
const redirectToCompletion = vi.hoisted(() => vi.fn());

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock('@/i18n/locale', () => ({ resolveCruisingLocale: (value: string) => value }));
vi.mock('@/lib/auth/session', () => ({ requireUser: async () => undefined }));
vi.mock('@/lib/account-complete', () => ({ redirectToCompletion }));
vi.mock('@/lib/api/swipe', () => ({
  getSwipeStatus: async () => ({ profile: { nickname: 'me', blurPhotos: false } }),
}));
vi.mock('@/lib/api/swipe-highlights', () => ({ getArchivePage }));
vi.mock('@/lib/api/swipe-social', () => ({
  getFlashTray: async () => ({
    mine: { photoId: 'my-photo', nickname: 'me', live: 0 },
    people: [],
  }),
}));
vi.mock('@/lib/webapp-request', () => ({ requestWebapp: async () => state.webapp }));
vi.mock('../../Gate', () => ({ SwipeGate: async () => state.gate }));
vi.mock('@/components/swipe/FlashViewer', () => ({ FlashViewer: () => null }));

import SwipeArchiveViewerPage, { viewport } from './page';

const id = (n: number) => `0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a${String(n).padStart(2, '0')}`;
const ended = (daysAgo: number) =>
  new Date(Date.now() - daysAgo * 24 * 3_600_000 + 3_600_000).toISOString();

const render = async (flashId: string, search: Record<string, string> = {}) =>
  (await SwipeArchiveViewerPage({
    params: Promise.resolve({ locale: 'en', id: flashId }),
    searchParams: Promise.resolve(search),
  })) as ReactElement<Record<string, any>>;

beforeEach(() => {
  vi.clearAllMocks();
  state.gate = null;
  state.webapp = 'swipe';
  getArchivePage.mockReset().mockResolvedValue({
    items: [1, 2, 3].map((n) => ({
      id: id(n),
      ref: `R${n}`,
      endedAt: ended(n),
      viewMode: 'WINDOW',
      audience: 'DECK',
      highlighted: false,
    })),
    page: 1,
    totalPages: 1,
    paused: false,
    pausedReason: null,
  });
});

describe('the archive viewer page (/swipe/archive/[id])', () => {
  it('plays the archive page’s Flashes in the grid’s order, from the one asked for, in the author’s mode', async () => {
    const { props } = await render(id(2));
    expect(props.people).toHaveLength(1);
    expect(props.people[0]).toMatchObject({
      mine: true,
      nickname: 'me',
      photoId: 'my-photo',
      source: { kind: 'archive' },
    });
    expect(props.people[0].flashes.map((flash: { id: string }) => flash.id)).toEqual([
      id(1),
      id(2),
      id(3),
    ]);
    expect(props.start).toEqual({ person: 0, flash: 1 });
    expect(props.people[0].flashes.every((flash: { once: boolean }) => !flash.once)).toBe(true);
  });

  it('keeps the ONCE flag of an old row, so the viewer offers no Highlight on it', async () => {
    getArchivePage.mockResolvedValue({
      items: [
        { id: id(1), ref: 'R1', endedAt: ended(1), viewMode: 'ONCE', audience: 'DECK' },
        { id: id(2), ref: 'R2', endedAt: ended(2), viewMode: 'WINDOW', audience: 'DECK' },
      ],
      page: 1,
      totalPages: 1,
      paused: false,
      pausedReason: null,
    });
    const { props } = await render(id(1));
    expect(props.people[0].flashes.map((flash: { once: boolean }) => flash.once)).toEqual([
      true,
      false,
    ]);
  });

  it('says how many days old each Flash is', async () => {
    const { props } = await render(id(1));
    expect(props.people[0].flashes.map((flash: { ageDays: number }) => flash.ageDays)).toEqual([
      1, 2, 3,
    ]);
  });

  it('reads the page the person came from, and goes back to it at the end', async () => {
    const { props } = await render(id(1), { page: '3' });
    expect(getArchivePage).toHaveBeenCalledWith(3);
    expect(props.backHref).toBe('/en/archive?page=3');
    expect((await render(id(1))).props.backHref).toBe('/en/archive');
  });

  it('with an id that is not on that page, plays that Flash alone: the API says 404 when it is not theirs', async () => {
    const { props } = await render(id(9));
    expect(props.people[0].flashes).toEqual([
      { id: id(9), once: false, seen: true, ageHours: null, ageDays: null, place: null },
    ]);
    expect(props.start).toEqual({ person: 0, flash: 0 });
  });

  it('is "not available" for an id that is not a UUID, asking nothing', async () => {
    const { props } = await render('nope');
    expect(props.people).toEqual([]);
    expect(getArchivePage).not.toHaveBeenCalled();
  });

  it('stops at the gate', async () => {
    state.gate = 'GATE';
    expect(await render(id(1))).toBe('GATE');
  });

  it('is drawn under the notch, like every viewer', () => {
    expect(viewport).toEqual({ viewportFit: 'cover' });
  });
});
