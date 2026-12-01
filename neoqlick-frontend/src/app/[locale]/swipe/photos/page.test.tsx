import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Verification = { status: string; note: string | null; hasPhoto: boolean };
const state = vi.hoisted(() => ({
  canUpload: true,
  nickname: 'ana' as string | null,
  verification: { status: 'NONE', note: null, hasPhoto: false } as Verification,
  photos: [] as Array<Record<string, unknown>>,
  stats: vi.fn(async () => null),
}));

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) =>
    Object.assign((key: string) => `${namespace}.${key}`, {
      rich: (key: string) => `${namespace}.${key}`,
    }),
}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/auth/session', () => ({ requireUser: async () => ({ username: 'ana' }) }));
vi.mock('@/lib/webapp-request', () => ({ appPath: async (path: string) => path }));
vi.mock('@/lib/account-links', () => ({ accountUrl: () => '/account' }));
vi.mock('@/lib/api/adult', () => ({ listAdultBlocks: async () => [] }));
vi.mock('@/lib/api/swipe', async (original) => ({
  ...(await original<object>()),
  getSwipeStatus: async () => ({
    canUpload: state.canUpload,
    verification: state.verification,
    profile: {
      nickname: state.nickname,
      gender: null,
      country: null,
      seeking: [],
      interests: [],
      bio: null,
      ageMin: 18,
      ageMax: 99,
      sameCountry: false,
      blurPhotos: false,
      emailAlerts: true,
    },
  }),
  listMySwipePhotos: async () => state.photos,
  getSwipeStats: state.stats,
  getSwipePushKey: async () => {
    throw new Error('no push');
  },
}));
vi.mock('../Gate', () => ({ SwipeGate: async () => null }));
vi.mock('../actions', () => {
  const action = Object.assign(vi.fn(), { bind: () => vi.fn() });
  return {
    deletePhotoAction: action,
    movePhotoAction: action,
    uploadAlbumPhotoAction: action,
    profileAction: action,
    swipePushSubscribeAction: action,
    swipePushUnsubscribeAction: action,
    uploadPhotoAction: action,
    unblockAction: action,
    uploadVerificationAction: action,
  };
});
vi.mock('@/components/swipe/PhotoUpload', () => ({
  PhotoUpload: ({ label, sentLabel }: { label: string; sentLabel: string }) => (
    <div data-upload={label} data-sent={sentLabel} />
  ),
}));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ children }: { children: React.ReactNode }) => <form>{children}</form>,
  FormCheckbox: () => null,
  FormCheckboxGroup: () => null,
  FormInput: () => null,
  FormSelect: () => null,
  FormTextarea: () => null,
}));
vi.mock('@/components/ui/SubmitButton', () => ({ SubmitButton: () => null }));
vi.mock('@/components/ui/PageHeader', () => ({ PageHeader: () => null }));
vi.mock('@/components/app/WeekStats', () => ({ WeekStats: () => null }));
vi.mock('@/components/adult/AdultBlocksList', () => ({ AdultBlocksList: () => null }));
vi.mock('@/components/videochat/PushToggle', () => ({ PushToggle: () => null }));
vi.mock('@/components/account/AccountSettingsLink', () => ({ AccountSettingsLink: () => null }));

import SwipePhotosPage from './page';

const render = async () =>
  renderToStaticMarkup(
    await SwipePhotosPage({ params: Promise.resolve({ locale: 'en' }) } as never),
  );

const uploads = (out: string) => [...out.matchAll(/data-upload="([^"]+)"/g)].map((m) => m[1]);

beforeEach(() => {
  state.stats.mockClear();
  state.canUpload = true;
  state.nickname = 'ana';
  state.verification = { status: 'NONE', note: null, hasPhoto: false };
  state.photos = [];
});

describe('Swipe, My profile: photos are published at once', () => {
  it('has the upload forms for someone who is not verified, with no "verify first"', async () => {
    const out = await render();
    expect(uploads(out)).toEqual(
      expect.arrayContaining(['Swipe.photos.pick', 'Swipe.album.pick', 'Swipe.verification.pick']),
    );
    expect(out).not.toContain('verifyFirst');
    expect(out).not.toContain('Swipe.upload.cannotAdd');
    // A photo says it is live, a verification says it waits for the team.
    expect(out).toContain('data-sent="Swipe.upload.sent"');
    expect(out).toContain('data-sent="Swipe.upload.sentToTeam"');
  });

  it('puts the optional verification after the photos and the album, with what it gives', async () => {
    const out = await render();
    const order = ['swipe-photos', 'swipe-album', 'swipe-verification', 'swipe-blocks'].map((id) =>
      out.indexOf(`aria-labelledby="${id}"`),
    );
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(out).toContain('Swipe.verification.title');
    expect(out).toContain('Swipe.verification.gives');
  });

  it.each(['NONE', 'PENDING', 'REJECTED', 'APPROVED'])(
    'keeps the photo forms whatever the verification is (%s)',
    async (status) => {
      state.verification = { status, note: null, hasPhoto: status !== 'NONE' };
      const out = await render();
      expect(out).toContain(`Swipe.verification.status.${status}`);
      expect(uploads(out)).toEqual(expect.arrayContaining(['Swipe.photos.pick']));
    },
  );

  it('offers the verification form again only when it is none or rejected, and shows the note', async () => {
    state.verification = { status: 'REJECTED', note: 'The paper is not readable', hasPhoto: true };
    let out = await render();
    expect(uploads(out)).toContain('Swipe.verification.pick');
    expect(out).toContain('The paper is not readable');
    for (const status of ['PENDING', 'APPROVED']) {
      state.verification = { status, note: null, hasPhoto: true };
      out = await render();
      expect(uploads(out)).not.toContain('Swipe.verification.pick');
    }
  });

  it('an API from before the change (canUpload false for the unverified): its neutral message, no form', async () => {
    state.canUpload = false;
    const out = await render();
    expect(uploads(out)).not.toContain('Swipe.photos.pick');
    expect(uploads(out)).not.toContain('Swipe.album.pick');
    expect(out).toContain('Swipe.upload.cannotAdd');
    expect(out).not.toContain('verifyFirst');
  });

  it('without a username the person is told to choose it, not that they cannot add photos', async () => {
    state.canUpload = false;
    state.nickname = null;
    const out = await render();
    expect(out).toContain('Swipe.photos.nicknameFirst');
    expect(out).not.toContain('Swipe.upload.cannotAdd');
  });

  it('still shows an old PENDING photo as it did and counts it', async () => {
    state.photos = [
      {
        id: 'p1',
        ref: 'AAA',
        status: 'PENDING',
        rejectReason: null,
        width: 1,
        height: 1,
        inAlbum: false,
        createdAt: '2026-12-01T00:00:00Z',
      },
    ];
    const out = await render();
    expect(out).toContain('Swipe.photos.status.PENDING');
    expect(out).toContain('src="/en/swipe/img/p1"');
  });
});

describe('Swipe, My profile: the week figures', () => {
  const live = (inAlbum: boolean) => ({
    id: 'p1',
    ref: 'AAA',
    status: 'LIVE',
    rejectReason: null,
    width: 1,
    height: 1,
    inAlbum,
    createdAt: '2026-12-01T00:00:00Z',
  });

  it('are asked for once there is a LIVE photo, however the person got to upload', async () => {
    state.canUpload = false;
    state.photos = [live(false)];
    await render();
    expect(state.stats).toHaveBeenCalledTimes(1);
  });

  it('are not asked for with no photo on view, although canUpload is true', async () => {
    state.canUpload = true;
    state.photos = [live(true)];
    await render();
    expect(state.stats).not.toHaveBeenCalled();
  });
});
