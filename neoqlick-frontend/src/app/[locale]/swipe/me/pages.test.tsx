import {
  cloneElement,
  isValidElement,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from 'react';
import { renderToStaticMarkup as renderMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  profile: null as null | Record<string, unknown>,
  verification: { status: 'NONE', note: null, hasPhoto: false } as Record<string, unknown>,
  canUpload: true,
  card: null as null | Record<string, unknown>,
  photos: null as null | Array<Record<string, unknown>>,
  blocks: null as null | Array<Record<string, unknown>>,
  pushKey: 'KEY' as string | null,
  gate: null as unknown,
  stats: vi.fn(async () => ({
    week: { views: 1, likes: 2, loves: 3, matches: 4 },
    previousWeek: { views: 0, likes: 0, loves: 0, matches: 0 },
  })),
  redirected: [] as string[],
  /** What the API answers for my hidden words: a page, or the status of a refusal (404 is an old API). */
  hidden: { items: [{ id: 'w1', word: 'red flag' }], next: null } as
    { items: Array<{ id: string; word: string }>; next: string | null } | number,
}));

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        `${namespace}.${key}${values ? `~${JSON.stringify(values)}` : ''}`,
      { rich: (key: string) => `${namespace}.${key}` },
    ),
}));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    state.redirected.push(path);
    throw new Error(`REDIRECT ${path}`);
  },
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock('@/lib/auth/session', () => ({ requireUser: async () => ({ username: 'ana_88' }) }));
vi.mock('@/lib/webapp-request', () => ({
  appPath: async (path: string) => path,
  requestWebapp: async () => 'swipe',
}));
vi.mock('@/lib/account-links', () => ({
  accountUrl: (_locale: string, path = '') => `https://account.test${path}`,
}));
vi.mock('@/lib/api/adult', () => ({
  getAdultVerification: async () => state.verification,
  listAdultBlocks: async () => {
    if (state.blocks === null) throw new Error('down');
    return state.blocks;
  },
}));
vi.mock('@/lib/api/swipe', async (original) => ({
  ...(await original<object>()),
  getSwipeStatus: async () => ({
    onboarded: true,
    suspended: false,
    canUpload: state.canUpload,
    verification: state.verification,
    profile: state.profile,
  }),
  getSwipeCard: async () => {
    if (!state.card) throw new Error('404');
    return state.card;
  },
  listMySwipePhotos: async () => {
    if (!state.photos) throw new Error('down');
    return state.photos;
  },
  getSwipeStats: state.stats,
  listHiddenWords: async () => {
    if (typeof state.hidden === 'number') throw new ApiError(state.hidden, {});
    return state.hidden;
  },
}));
vi.mock('@/components/swipe/HiddenWords', () => ({
  HiddenWords: ({
    locale,
    initial,
  }: {
    locale: string;
    initial: { items: Array<{ word: string }>; next: string | null } | null;
  }) => (
    <div
      data-hidden-words={initial?.items.map((item) => item.word).join(',') ?? 'unread'}
      data-locale={locale}
      data-next={String(initial?.next)}
    />
  ),
}));
vi.mock('@/lib/api/notifications', () => ({
  getPushState: async () =>
    state.pushKey ? { publicKey: state.pushKey, pushOn: true, hasDevice: true } : null,
}));
vi.mock('../Gate', () => ({ SwipeGate: async () => state.gate }));
vi.mock('../actions', () => {
  const named = (name: string) => Object.assign(async () => ({}), { actionName: name });
  const action = (name: string) => {
    const fn = named(name);
    Object.defineProperty(fn, 'bind', { value: () => named(`${name}.bound`) });
    return fn;
  };
  return {
    profileSectionAction: named('profile'),
    searchSectionAction: named('search'),
    privacySectionAction: named('privacy'),
    notificationsSectionAction: named('notifications'),
    uploadPhotoAction: action('upload'),
    uploadAlbumPhotoAction: action('upload-album'),
    sendVerificationAction: action('verification'),
    withdrawVerificationAction: action('withdraw'),
    unblockAction: action('unblock'),
  };
});
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ action, children }: { action: { actionName: string }; children: ReactNode }) => (
    <form data-action={action.actionName}>{children}</form>
  ),
  FormCheckbox: ({
    name,
    hint,
    className,
    defaultChecked,
  }: {
    name: string;
    hint?: ReactNode;
    className?: string;
    defaultChecked?: boolean;
  }) => (
    <div className={className}>
      <input type="checkbox" name={name} defaultChecked={defaultChecked} />
      {hint}
    </div>
  ),
  FormInput: ({ name }: { name: string }) => <input name={name} />,
  FormTextarea: ({ name }: { name: string }) => <textarea name={name} />,
}));
vi.mock('@/components/app/ChipGroup', () => ({
  ChipGroup: ({ name, max }: { name: string; max: number }) => (
    <fieldset data-chips={name} data-max={max} />
  ),
}));
vi.mock('@/components/app/LeaveGuard', () => ({
  LeaveGuard: ({ message }: { message: string }) => <span data-leave={message} />,
}));
vi.mock('@/components/app/MeFragmentRedirect', () => ({
  MeFragmentRedirect: ({ map }: { map: Record<string, unknown> }) => (
    <span data-redirect={Object.keys(map).length} />
  ),
}));
vi.mock('@/components/app/WeekStats', () => ({ WeekStats: () => <section data-week /> }));
vi.mock('@/components/account/AccountSettingsLink', () => ({
  AccountSettingsLink: () => <p data-account-link />,
}));
vi.mock('@/components/adult/AdultBlocksList', () => ({
  AdultBlocksList: ({ blocks }: { blocks: unknown[] }) => <ul data-blocks={blocks.length} />,
}));
vi.mock('@/components/ui/SubmitButton', () => ({
  SubmitButton: () => <button type="submit">save</button>,
}));
vi.mock('@/components/videochat/PushToggle', () => ({
  PushToggle: ({ serviceWorker }: { serviceWorker: string }) => <div data-push={serviceWorker} />,
}));
vi.mock('@/components/adult/VerificationActions', () => ({
  VerificationActions: ({ canSend, canWithdraw }: { canSend: boolean; canWithdraw: boolean }) => (
    <div data-send={String(canSend)} data-withdraw={String(canWithdraw)} />
  ),
}));
vi.mock('@/components/swipe/PhotoUpload', () => ({
  PhotoUpload: ({ label }: { label: string }) => <div data-upload={label} />,
}));
vi.mock('@/components/swipe/ProfileView', () => ({
  ProfileView: ({
    person,
    headingLevel,
    blur,
    children,
  }: {
    person: { nickname: string };
    headingLevel: number;
    blur: boolean;
    children: ReactNode;
  }) => (
    <article data-card={person.nickname} data-level={headingLevel} data-blur={String(blur)}>
      {children}
    </article>
  ),
}));
vi.mock('@/components/swipe/HighlightCircles', () => ({
  HighlightCircles: ({
    circles,
    mine,
    base,
  }: {
    circles: Array<{ id: string }>;
    mine: boolean;
    base: string;
  }) => (
    <section
      data-circles={circles.map((circle) => circle.id).join(',')}
      data-mine={String(mine)}
      data-base={base}
    />
  ),
}));
vi.mock('@/components/swipe/MyPhotos', () => ({
  MyPhotos: ({
    photos,
    album,
    canAdd,
    addNote,
  }: {
    photos: Array<{ id: string }>;
    album: boolean;
    canAdd: boolean;
    addNote: ReactNode;
  }) => (
    <div
      data-photos={photos.map((photo) => photo.id).join(',')}
      data-album={String(album)}
      data-can-add={String(canAdd)}
    >
      {canAdd ? null : addNote}
    </div>
  ),
}));

import { MyPhotos } from '@/components/swipe/MyPhotos';
import { ApiError } from '@/lib/api/errors';
import SwipeMePage from './page';
import SwipeMeBlockedPage from './blocked/page';
import SwipeMeNotificationsPage from './notifications/page';
import SwipeMePrivacyPage from './privacy/page';
import SwipeMeProfilePage from './profile/page';
import SwipeMeSearchPage from './search/page';
import SwipeMeVerificationPage from './verification/page';
import SwipePhotosRedirect from '../photos/page';

const strip = (html: string) =>
  html.replace(/_([a-zA-Z]+)_[0-9a-f]{6}/g, '$1').replaceAll('&quot;', '"');

/** Server Components are async: run them (they use no hooks here) until only elements are left. */
async function resolve(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(resolve));
  if (!isValidElement(node)) return node;
  const element = node as ReactElement<{ children?: ReactNode }>;
  if (typeof element.type === 'function') {
    const out = await (element.type as (props: unknown) => ReactNode | Promise<ReactNode>)(
      element.props,
    );
    return resolve(out);
  }
  const children = element.props.children;
  if (children === undefined) return element;
  const resolved = await resolve(children);
  return cloneElement(element, undefined, ...(Array.isArray(resolved) ? resolved : [resolved]));
}
const params = Promise.resolve({ locale: 'en' });

/** The key React gives the first element of this type in a tree (null when there is none). */
function keyOf(node: ReactNode, type: unknown): string | null | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = keyOf(child, type);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isValidElement<{ children?: ReactNode }>(node)) return undefined;
  if (node.type === type) return node.key;
  return keyOf(node.props.children, type);
}

async function home(tab?: string) {
  return strip(
    renderMarkup(await SwipeMePage({ params, searchParams: Promise.resolve(tab ? { tab } : {}) })),
  );
}
const page = async (Page: (props: { params: typeof params }) => Promise<ReactNode>) =>
  strip(renderMarkup((await resolve(await Page({ params }))) as ReactElement));

const profile = (extra: Record<string, unknown> = {}) => ({
  nickname: 'ana_88',
  gender: 'WOMAN',
  country: 'ES',
  seeking: ['MAN'],
  interests: ['music'],
  bio: 'Hola',
  ageMin: 25,
  ageMax: 40,
  sameCountry: false,
  emailAlerts: true,
  blurPhotos: false,
  ...extra,
});
const photo = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  ref: id,
  status: 'LIVE',
  rejectReason: null,
  width: 1,
  height: 1,
  inAlbum: false,
  createdAt: '2026-11-30T10:00:00Z',
  ...extra,
});

beforeEach(() => {
  state.profile = profile();
  state.verification = { status: 'NONE', note: null, hasPhoto: false };
  state.canUpload = true;
  state.card = { nickname: 'ana_88', age: 33, photos: [], interests: [], verified: false };
  state.photos = [photo('p1'), photo('p2', { inAlbum: true })];
  state.blocks = [];
  state.pushKey = 'KEY';
  state.gate = null;
  state.redirected.length = 0;
  state.stats.mockClear();
  state.hidden = { items: [{ id: 'w1', word: 'red flag' }], next: null };
});

describe('Swipe, My profile: the home', () => {
  it('gives each tab its own photos grid, so one tab’s open dialog never carries over', async () => {
    const tree = (tab?: string) =>
      SwipeMePage({ params, searchParams: Promise.resolve(tab ? { tab } : {}) });
    expect(keyOf(await tree(), MyPhotos)).toBe('photos');
    expect(keyOf(await tree('album'), MyPhotos)).toBe('album');
  });

  it('shows my card as others see it: ProfileView at level 2 with nothing blurred', async () => {
    const out = await home();
    expect(out.match(/<h1/g)).toHaveLength(1);
    expect(out).toContain('data-card="ana_88"');
    expect(out).toContain('data-level="2"');
    expect(out).toContain('data-blur="false"');
  });

  it('has Edit and "See it as others do" with the short address', async () => {
    const out = await home();
    expect(out).toMatch(/href="\/swipe\/me\/profile"[^>]*>Swipe\.me\.edit</);
    expect(out).toMatch(/href="\/ana_88"[^>]*>Swipe\.me\.seeIt</);
  });

  it.each(['ana.88', 'deck', 'Photos', 'me'])(
    'has no "See it" link for the username %s (a dot, or a page of the host)',
    async (nickname) => {
      state.profile = profile({ nickname });
      const out = await home();
      expect(out).not.toContain('Swipe.me.seeIt');
      expect(out).toContain('Swipe.me.edit');
    },
  );

  it('still works without the card (an API without it, or an error), with Edit in the sections', async () => {
    state.card = null;
    const out = await home();
    expect(out).not.toContain('data-card');
    expect(out).not.toContain('Swipe.me.seeIt');
    expect(out).toContain('Swipe.me.title');
    expect(out).toContain('href="/swipe/me/profile"');
    expect(out).toContain('data-photos="p1"');
  });

  it('asks what is missing in the order to do it, each step a link, the gender to the account', async () => {
    state.profile = profile({ bio: null, interests: [], gender: null });
    state.photos = [];
    const out = await home();
    expect(out).toContain('Swipe.me.completeTitle');
    expect(out).toContain('Swipe.me.completeValue~{"done":0,"total":4}');
    const gaps = [...out.matchAll(/class="gap"/g)];
    expect(gaps).toHaveLength(4);
    expect(out).toMatch(/href="\/swipe\/me#swipe-photos"[^>]*>Swipe\.me\.gaps\.photo</);
    expect(out).toMatch(/href="\/swipe\/me\/profile#swipe-bio"[^>]*>Swipe\.me\.gaps\.bio</);
    expect(out).toMatch(
      /href="\/swipe\/me\/profile#swipe-interests"[^>]*>Swipe\.me\.gaps\.interests</,
    );
    expect(out).toMatch(/href="https:\/\/account\.test\/profile"[^>]*>Swipe\.me\.gaps\.gender</);
  });

  it('is gone once the profile is complete, and the badge is never missing', async () => {
    const out = await home();
    expect(out).not.toContain('Swipe.me.completeTitle');
    state.verification = { status: 'NONE', note: null, hasPhoto: false };
    expect(await home()).not.toContain('verification.gap');
  });

  it('leaves the photo step out when the photos cannot be read, and says so', async () => {
    state.photos = null;
    state.profile = profile({ bio: null });
    const out = await home();
    expect(out).toContain('Swipe.me.photos.loadError');
    expect(out).toContain('Swipe.me.completeValue~{"done":2,"total":3}');
    expect(out).not.toContain('gaps.photo');
    expect(out).not.toContain('data-photos');
  });

  it('shows the public photos as the first tab and the album as the second, links with aria-current', async () => {
    const out = await home();
    expect(out).toContain('id="swipe-photos"');
    expect(out).not.toContain('id="swipe-album"');
    expect(out).toContain('data-photos="p1"');
    expect(out).toContain('data-album="false"');
    expect(out).toMatch(/href="\/swipe\/me"[^>]*aria-current="page"/);
    expect(out).toContain('href="/swipe/me?tab=album"');
    expect(out.match(/aria-current="page"/g)).toHaveLength(1);

    const album = await home('album');
    expect(album).toContain('id="swipe-album"');
    expect(album).not.toContain('id="swipe-photos"');
    expect(album).toContain('data-photos="p2"');
    expect(album).toContain('data-album="true"');
    expect(album).toMatch(/href="\/swipe\/me\?tab=album"[^>]*aria-current="page"/);
  });

  it('treats any other tab as the public photos', async () => {
    expect(await home('highlights')).toContain('data-photos="p1"');
  });

  it('does not offer a new photo past the limits, or without permission, and says why', async () => {
    state.photos = Array.from({ length: 10 }, (_, i) => photo(`p${i}`));
    let out = await home();
    expect(out).toContain('data-can-add="false"');
    expect(out).toContain('Swipe.me.photos.full');
    // Rejected ones do not count against the limit.
    state.photos = [...state.photos.slice(0, 9), photo('x', { status: 'REJECTED' })];
    expect(await home()).toContain('data-can-add="true"');

    state.photos = Array.from({ length: 5 }, (_, i) => photo(`a${i}`, { inAlbum: true }));
    out = await home('album');
    expect(out).toContain('data-can-add="false"');
    expect(out).toContain('Swipe.me.photos.albumFull');

    state.canUpload = false;
    out = await home();
    expect(out).toContain('data-can-add="false"');
    expect(out).toContain('Swipe.me.photos.cannotAdd');
  });

  it('shows the week only to someone with a live public photo', async () => {
    expect(await home()).toContain('data-week');
    state.photos = [photo('r', { status: 'REJECTED' }), photo('a', { inAlbum: true })];
    state.stats.mockClear();
    expect(await home()).not.toContain('data-week');
    expect(state.stats).not.toHaveBeenCalled();
  });

  it('lists the six sections with the state of each, and keeps the account link and the old anchors', async () => {
    state.profile = profile({ blurPhotos: true, emailAlerts: false });
    state.verification = { status: 'PENDING', note: null, hasPhoto: true };
    state.blocks = [{ ref: 'a' }, { ref: 'b' }];
    const out = await home();
    for (const section of [
      'profile',
      'search',
      'privacy',
      'notifications',
      'verification',
      'blocked',
    ]) {
      expect(out, section).toContain(`href="/swipe/me/${section}"`);
      expect(out, section).toContain(`Swipe.me.sections.${section}.title`);
    }
    expect(out).toContain('Swipe.me.states.blurOn');
    expect(out).toContain('Swipe.me.states.emailOff');
    expect(out).toContain('Swipe.me.states.verification.PENDING');
    expect(out).toContain('Swipe.me.states.blocked~{"count":2}');
    expect(out).toContain('data-account-link');
    expect(out).toContain('data-redirect="');
  });

  it('says the blocked list could not be read instead of "nobody"', async () => {
    state.blocks = null;
    const out = await home();
    expect(out).toContain('Swipe.me.states.blockedUnknown');
    expect(out).not.toContain('Swipe.me.states.blockedNone');
  });

  it('stops at the gate, and sends someone who has not entered to the deck', async () => {
    state.gate = <p data-gate />;
    expect(await home()).toBe('<p data-gate="true"></p>');
    state.gate = null;
    state.profile = null;
    await expect(home()).rejects.toThrow('REDIRECT /en/swipe/deck');
  });

  it('never carries an ad', async () => {
    expect(await home()).not.toMatch(/exoclick|data-zone|adzone/i);
  });

  it('has the Destacado circles of my card with the New circle, and a link to the archive', async () => {
    state.card = {
      nickname: 'ana_88',
      age: 33,
      photos: [],
      interests: [],
      verified: false,
      flashHighlights: [
        { id: 'h1', title: 'Trip', count: 2 },
        { id: 'h2', title: 'Beach', count: 1 },
      ],
    };
    const out = await home();
    expect(out).toContain('data-circles="h1,h2"');
    expect(out).toContain('data-mine="true"');
    // On the Swipe host the viewer is at /<locale>/highlight/<id>.
    expect(out).toContain('data-base="/en"');
    expect(out).toContain('href="/swipe/archive"');
    expect(out).toContain('Swipe.me.archiveLink');
    expect(out).toContain('href="/swipe/my-flashes"');
    expect(out).toContain('Swipe.me.myFlashesLink');
  });

  it('keeps the circles panel (New) when the card has none or could not be read', async () => {
    expect(await home()).toContain('data-circles=""');
    state.card = null;
    expect(await home()).toContain('data-circles=""');
  });
});

describe('Swipe, My profile: the sections', () => {
  it.each([
    ['Edit profile', SwipeMeProfilePage, 'profile', ['bio']],
    ['What I look for', SwipeMeSearchPage, 'search', ['ageMin', 'ageMax', 'sameCountry']],
    ['Privacy', SwipeMePrivacyPage, 'privacy', ['blurPhotos', 'keepArchive']],
    ['Notifications', SwipeMeNotificationsPage, 'notifications', ['emailAlerts']],
  ] as const)(
    '%s has one form, its own Save, and its own fields',
    async (_name, Page, action, names) => {
      const out = await page(Page as never);
      expect(out.match(/<form/g)).toHaveLength(1);
      expect(out).toContain(`data-action="${action}"`);
      expect(out.match(/<button type="submit"/g)).toHaveLength(1);
      for (const name of names) expect(out).toContain(`name="${name}"`);
      expect(out).toContain('name="locale"');
      expect(out).toContain('data-leave="Swipe.me.leave"');
    },
  );

  it('Privacy: "Save to archive" shows the saved choice (on unless the API says off) and tells the action it was shown', async () => {
    const checked = (out: string) => /<input[^>]*name="keepArchive"[^>]*checked/.test(out);
    state.profile = profile({ keepArchive: false });
    const off = await page(SwipeMePrivacyPage as never);
    expect(checked(off)).toBe(false);
    expect(off).toContain('name="keepArchiveShown"');
    state.profile = profile({ keepArchive: true });
    expect(checked(await page(SwipeMePrivacyPage as never))).toBe(true);
    // An API from before the switch sends none: the archive is on.
    state.profile = profile();
    expect(checked(await page(SwipeMePrivacyPage as never))).toBe(true);
    expect(await page(SwipeMePrivacyPage as never)).toContain('Swipe.me.privacy.keepArchiveHint');
  });

  it('Privacy: the hidden words are a section of their own, with the first page the API gave', async () => {
    state.hidden = { items: [{ id: 'w1', word: 'red flag' }], next: 'w1' };
    const out = await page(SwipeMePrivacyPage as never);
    expect(out).toContain('Swipe.me.hiddenWords.title');
    expect(out).toContain('data-hidden-words="red flag"');
    expect(out).toContain('data-next="w1"');
    expect(out).toContain('data-locale="en"');
    // It saves by itself: the section's own form is not the page's Save form.
    expect(out.match(/<form/g)).toHaveLength(1);
  });

  it('Privacy: with no words yet the section is there, with nothing in it but the line', async () => {
    state.hidden = { items: [], next: null };
    const out = await page(SwipeMePrivacyPage as never);
    expect(out).toContain('Swipe.me.hiddenWords.title');
    expect(out).toContain('data-hidden-words=""');
  });

  it('Privacy: an API without the route (404) shows no section, and the rest of the page stays', async () => {
    state.hidden = 404;
    const out = await page(SwipeMePrivacyPage as never);
    expect(out).not.toContain('Swipe.me.hiddenWords');
    expect(out).not.toContain('data-hidden-words');
    expect(out).toContain('Swipe.me.privacy.keepArchiveHint');
  });

  it('Privacy: an API that cannot be read says so in the section instead of hiding it', async () => {
    for (const status of [503, 500, 429]) {
      state.hidden = status;
      const out = await page(SwipeMePrivacyPage as never);
      // The section itself says that the words could not be read.
      expect(out).toContain('Swipe.me.hiddenWords.title');
      expect(out).toContain('data-hidden-words="unread"');
      expect(out).toContain('Swipe.me.privacy.keepArchiveHint');
    }
  });

  it('has one heading level 1 and the sub-navigation with the page current', async () => {
    const out = await page(SwipeMePrivacyPage as never);
    expect(out.match(/<h1/g)).toHaveLength(1);
    expect(out).toContain('Swipe.me.navLabel');
    expect(out).toMatch(/href="\/swipe\/me\/privacy"[^>]*aria-current="page"/);
    expect(out.match(/aria-current="page"/g)).toHaveLength(1);
    expect(out).toContain('href="/swipe/me"');
  });

  it('shows gender, age, country and username with a link to the account and no input for them', async () => {
    const out = await page(SwipeMeProfilePage as never);
    for (const field of ['username', 'age', 'gender', 'country']) {
      expect(out).toContain(`Swipe.me.shared.${field}`);
    }
    expect(out).toContain('Swipe.genders.WOMAN');
    expect(out).toContain('Swipe.me.shared.years~{"age":33}');
    expect(out).toContain('href="https://account.test/profile"');
    for (const name of ['gender', 'country', 'username', 'age', 'nickname']) {
      expect(out).not.toContain(`name="${name}"`);
    }
    expect(out).toContain('data-chips="interests"');
    expect(out).toContain('data-max="5"');
  });

  it('leaves the age row out when the card cannot be read, and says "not set" only for no age', async () => {
    state.card = null;
    const unread = await page(SwipeMeProfilePage as never);
    expect(unread).not.toContain('Swipe.me.shared.age');
    expect(unread).not.toContain('Swipe.me.shared.years');
    state.card = { nickname: 'ana_88', age: null, photos: [], interests: [], verified: false };
    const noAge = await page(SwipeMeProfilePage as never);
    expect(noAge).toContain('Swipe.me.shared.age');
    expect(noAge).toMatch(/Swipe\.me\.shared\.age<\/dt><dd>Swipe\.me\.shared\.none</);
  });

  it('What I look for: three genders as chips and the country hint pointing to the account', async () => {
    state.profile = profile({ country: null });
    const out = await page(SwipeMeSearchPage as never);
    expect(out).toContain('data-chips="seeking"');
    expect(out).toContain('data-max="3"');
    expect(out).toContain('Swipe.me.search.needCountry');
    state.profile = profile();
    expect(await page(SwipeMeSearchPage as never)).not.toContain('Swipe.me.search.needCountry');
  });

  it('Notifications: the push of this device is its own switch, only with a key', async () => {
    expect(await page(SwipeMeNotificationsPage as never)).toContain('data-push="/swipe-sw.js"');
    state.pushKey = null;
    expect(await page(SwipeMeNotificationsPage as never)).not.toContain('data-push');
    expect(await page(SwipeMeNotificationsPage as never)).toContain('name="emailAlerts"');
  });

  it('Verification: the badge is optional; the form shows only for none or rejected, the withdraw only for pending or approved', async () => {
    for (const [status, send, withdraw] of [
      ['NONE', true, false],
      ['REJECTED', true, false],
      ['PENDING', false, true],
      ['APPROVED', false, true],
    ] as const) {
      state.verification = { status, note: null, hasPhoto: status === 'PENDING' };
      const out = await page(SwipeMeVerificationPage as never);
      expect(out, status).toContain(`Verification.status.${status}`);
      expect(out, status).toContain(`data-send="${send}"`);
      expect(out, status).toContain(`data-withdraw="${withdraw}"`);
      // The person's own photo only while the API says they may see it.
      expect(out.includes('/en/swipe/img/verification'), status).toBe(status === 'PENDING');
    }
    state.verification = { status: 'APPROVED', note: null, hasPhoto: true };
    const granted = await page(SwipeMeVerificationPage as never);
    expect(granted).toContain('/en/swipe/img/verification');
    expect(granted).toContain('Verification.copyOpen');
  });

  it('Blocked: the list, or that it could not be read', async () => {
    state.blocks = [{ ref: 'a' }];
    expect(await page(SwipeMeBlockedPage as never)).toContain('data-blocks="1"');
    state.blocks = [];
    expect(await page(SwipeMeBlockedPage as never)).toContain('Swipe.blocks.empty');
    state.blocks = null;
    const out = await page(SwipeMeBlockedPage as never);
    expect(out).toContain('Swipe.me.blocked.loadError');
    expect(out).not.toContain('Swipe.blocks.empty');
  });

  it('each section waits at the gate, and goes to the deck without a profile', async () => {
    state.profile = null;
    for (const Page of [
      SwipeMeProfilePage,
      SwipeMeSearchPage,
      SwipeMePrivacyPage,
      SwipeMeNotificationsPage,
      SwipeMeVerificationPage,
      SwipeMeBlockedPage,
    ]) {
      await expect(Page({ params })).rejects.toThrow('REDIRECT /en/swipe/deck');
    }
  });
});

describe('the old page of photos', () => {
  it('redirects to My profile with no fragment, no query and the language kept', async () => {
    await expect(
      SwipePhotosRedirect({ params: Promise.resolve({ locale: 'es' }) }),
    ).rejects.toThrow('REDIRECT /es/swipe/me');
    expect(state.redirected).toEqual(['/es/swipe/me']);
    expect(state.redirected[0]).not.toMatch(/[#?]/);
  });
});
