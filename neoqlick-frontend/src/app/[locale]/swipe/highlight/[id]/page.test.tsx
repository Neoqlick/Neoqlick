import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const state = vi.hoisted(() => ({
  gate: null as unknown,
  webapp: 'swipe' as string | null,
  myNickname: 'me' as string | null,
}));
const getHighlight = vi.hoisted(() => vi.fn());
const redirectToCompletion = vi.hoisted(() => vi.fn());

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock('@/i18n/locale', () => ({ resolveCruisingLocale: (value: string) => value }));
vi.mock('@/lib/auth/session', () => ({ requireUser: async () => undefined }));
vi.mock('@/lib/account-complete', () => ({ redirectToCompletion }));
vi.mock('@/lib/api/swipe', () => ({
  getSwipeStatus: async () => ({ profile: { nickname: state.myNickname, blurPhotos: true } }),
}));
vi.mock('@/lib/api/swipe-highlights', () => ({ getHighlight }));
vi.mock('@/lib/webapp-request', () => ({ requestWebapp: async () => state.webapp }));
vi.mock('../../Gate', () => ({ SwipeGate: async () => state.gate }));
vi.mock('@/components/swipe/FlashViewer', () => ({ FlashViewer: () => null }));

import SwipeHighlightPage, { generateMetadata, viewport } from './page';

const H = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const F1 = '1c2f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5c';
const F2 = '2d3f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5d';

const render = async (id: string) =>
  (await SwipeHighlightPage({
    params: Promise.resolve({ locale: 'en', id }),
  })) as ReactElement<Record<string, any>>;

beforeEach(() => {
  vi.clearAllMocks();
  state.gate = null;
  state.webapp = 'swipe';
  state.myNickname = 'me';
  getHighlight.mockReset().mockResolvedValue({
    id: H,
    title: 'Trip',
    nickname: 'ana_88',
    items: [
      { id: F1, ref: 'F-one', ageDays: 3 },
      { id: F2, ref: 'F-two', ageDays: 5 },
    ],
  });
});

describe('the Destacado’s viewer page (/swipe/highlight/[id])', () => {
  it('plays the Flashes this viewer may see, in the author’s order, with no card and nothing opened', async () => {
    const { props } = await render(H);
    expect(getHighlight).toHaveBeenCalledWith(H);
    expect(props.people).toHaveLength(1);
    expect(props.people[0]).toMatchObject({
      nickname: 'ana_88',
      mine: false,
      fromMatch: false,
      matchId: null,
      source: { kind: 'highlight', highlightId: H },
    });
    expect(props.people[0].flashes).toEqual([
      { id: F1, once: false, seen: true, ageHours: null, ageDays: 3, ref: 'F-one', place: null },
      { id: F2, once: false, seen: true, ageHours: null, ageDays: 5, ref: 'F-two', place: null },
    ]);
    expect(props.start).toEqual({ person: 0, flash: 0 });
    expect(props.blur).toBe(true);
  });

  it('carries each item’s Location sticker to the viewer, and nothing for an API from before it', async () => {
    const place = {
      key: 'N1',
      name: 'Cafe',
      kind: 'cafe',
      x: 0.5,
      y: 0.7,
      w: 0.3,
      h: 0.05,
      rot: 0,
    };
    getHighlight.mockResolvedValue({
      id: H,
      title: 'Trip',
      nickname: 'ana_88',
      items: [
        { id: F1, ref: 'F-one', ageDays: 3, place },
        { id: F2, ref: 'F-two', ageDays: 5 },
      ],
    });
    const { props } = await render(H);
    expect(props.people[0].flashes.map((flash: { place: unknown }) => flash.place)).toEqual([
      { key: 'N1', name: 'Cafe', kind: 'cafe', x: 0.5, y: 0.7, w: 0.3, h: 0.05, rot: 0 },
      null,
    ]);
  });

  it('leaves the address alone while it plays: it is the Destacado’s, not a Flash’s', async () => {
    expect((await render(H)).props.followAddress).toBe(false);
  });

  it('goes back to the person’s page at the end, on the Swipe host and elsewhere', async () => {
    expect((await render(H)).props.backHref).toBe('/en/people/ana_88');
    state.webapp = null;
    const elsewhere = await render(H);
    expect(elsewhere.props.backHref).toBe('/en/swipe/people/ana_88');
    expect(elsewhere.props.base).toBe('/en/swipe');
  });

  it('goes back to my own profile when it is my own Destacado', async () => {
    state.myNickname = 'ana_88';
    expect((await render(H)).props.backHref).toBe('/en/me');
  });

  it('flags the viewer as the author only for their own Destacado (nothing to report or block)', async () => {
    expect((await render(H)).props.people[0].source).toEqual({
      kind: 'highlight',
      highlightId: H,
      own: false,
    });
    state.myNickname = 'ana_88';
    expect((await render(H)).props.people[0].source.own).toBe(true);
  });

  it('is "not available" for a Destacado that is gone, hidden or empty for this viewer: the one 404', async () => {
    getHighlight.mockRejectedValue(new ApiError(404, { title: 'Not Found' }));
    const { props } = await render(H);
    expect(props.people).toEqual([]);
    expect(redirectToCompletion).not.toHaveBeenCalled();
  });

  it('asks the API nothing for an id that is not a UUID, and is "not available" too', async () => {
    const { props } = await render('nope');
    expect(getHighlight).not.toHaveBeenCalled();
    expect(props.people).toEqual([]);
  });

  it('sends an account without a username or age to complete it', async () => {
    getHighlight.mockRejectedValue(new ApiError(409, { title: 'x', code: 'ACCOUNT_INCOMPLETE' }));
    redirectToCompletion.mockImplementation(() => {
      throw new Error('REDIRECT');
    });
    await expect(render(H)).rejects.toThrow('REDIRECT');
  });

  it('lets a real failure through, so it is reported and not mistaken for "gone"', async () => {
    getHighlight.mockRejectedValue(new ApiError(500, { title: 'boom' }));
    await expect(render(H)).rejects.toThrow();
  });

  it('stops at the gate (the rules to accept, a suspension)', async () => {
    state.gate = 'GATE';
    expect(await render(H)).toBe('GATE');
    expect(getHighlight).not.toHaveBeenCalled();
  });

  it('is private: never indexed, drawn under the notch, and carries no ad', async () => {
    expect(await generateMetadata({ params: Promise.resolve({ locale: 'en' }) })).toMatchObject({
      robots: { index: false, follow: false },
    });
    expect(viewport).toEqual({ viewportFit: 'cover' });
  });
});
