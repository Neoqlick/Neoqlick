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
  username: 'ana_88' as string | null,
  onboarded: true,
  profile: null as null | Record<string, unknown>,
  verification: { status: 'NONE', note: null } as Record<string, unknown>,
  peakAlerts: false,
  pushKey: 'KEY' as string | null,
  blocks: null as null | Array<Record<string, unknown>>,
  account: null as null | { birthYear: number | null },
  statsDown: false,
  required: [] as string[],
}));

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        `${namespace}.${key}${values ? `~${JSON.stringify(values)}` : ''}`,
      {
        rich: (key: string, tags: { link?: (chunks: ReactNode) => ReactNode }) => (
          <>
            {`${namespace}.${key} `}
            {tags.link?.('link')}
          </>
        ),
        raw: (key: string) => `${namespace}.${key}`,
      },
    ),
}));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT ${path}`);
  },
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock('@/lib/auth/session', () => ({
  requireUser: async (_locale: string, path: string) => {
    state.required.push(path);
    return { username: state.username };
  },
}));
vi.mock('@/lib/webapp-request', () => ({ appPath: async (path: string) => path }));
vi.mock('@/lib/account-links', () => ({
  accountUrl: (_locale: string, path = '') => `https://account.test${path}`,
}));
vi.mock('@/lib/api/auth', () => ({
  getAccountProfile: async () => {
    if (!state.account) throw new Error('down');
    return state.account;
  },
}));
vi.mock('@/lib/api/adult', () => ({
  listAdultBlocks: async () => {
    if (state.blocks === null) throw new Error('down');
    return state.blocks;
  },
}));
vi.mock('@/lib/api/videochat', async (original) => ({
  ...(await original<object>()),
  getVideochatStatus: async () => ({
    onboarded: state.onboarded,
    suspended: false,
    profile: state.profile,
    pushPublicKey: state.pushKey,
    peakAlerts: state.peakAlerts,
    verification: state.verification,
  }),
  getVideochatWeekStats: async () => {
    if (state.statsDown) throw new Error('down');
    const week = { chats: 1, likes: 2, contacts: 3 };
    return { week, previousWeek: week };
  },
}));
vi.mock('@/lib/api/notifications', () => ({
  getPushState: async () =>
    state.pushKey ? { publicKey: state.pushKey, pushOn: true, hasDevice: true } : null,
}));
vi.mock('../me-actions', () => {
  const named = (name: string) => Object.assign(async () => ({}), { actionName: name });
  const bound = (name: string) =>
    Object.defineProperty(named(name), 'bind', { value: () => named(`${name}.bound`) });
  return {
    profileSectionAction: named('profile'),
    searchSectionAction: named('search'),
    privacySectionAction: named('privacy'),
    notificationsSectionAction: named('notifications'),
    uploadVerificationAction: bound('verification'),
    unblockAction: bound('unblock'),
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
      <input type="checkbox" name={name} data-on={String(defaultChecked)} />
      {hint}
    </div>
  ),
  FormSelect: ({
    id,
    name,
    defaultValue,
    hint,
  }: {
    id: string;
    name: string;
    defaultValue: string;
    hint: string;
  }) => (
    <div>
      <select id={id} name={name} data-value={defaultValue} aria-label={name} />
      {hint}
    </div>
  ),
}));
vi.mock('@/components/app/ChipGroup', () => ({
  ChipGroup: ({
    name,
    max,
    options,
    more,
    defaultValues,
  }: {
    name: string;
    max: number;
    options: { value: string }[];
    more?: { options: { value: string }[] };
    defaultValues: string[];
  }) => (
    <fieldset
      data-chips={name}
      data-max={max}
      data-options={options.map((o) => o.value).join(',')}
      data-more={more?.options.map((o) => o.value).join(',')}
      data-chosen={defaultValues.join(',')}
    />
  ),
}));
vi.mock('@/components/app/LeaveGuard', () => ({
  LeaveGuard: ({ message }: { message: string }) => <span data-leave={message} />,
}));
vi.mock('@/components/app/MeFragmentRedirect', () => ({
  MeFragmentRedirect: ({ map }: { map: Record<string, unknown> }) => (
    <span data-redirect={Object.keys(map).join(',')} />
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
  PushToggle: ({ publicKey }: { publicKey: string }) => <div data-push={publicKey} />,
}));
vi.mock('@/components/videochat/InstallApp', () => ({ InstallApp: () => <div data-install /> }));
vi.mock('@/components/swipe/PhotoUpload', () => ({
  PhotoUpload: ({ label }: { label: string }) => <div data-upload={label} />,
}));

import VideochatMePage from './page';
import BlockedPage from './blocked/page';
import NotificationsPage from './notifications/page';
import PrivacyPage from './privacy/page';
import ProfilePage from './profile/page';
import SearchPage from './search/page';
import VerificationPage from './verification/page';
import VideochatSettingsRedirect from '../settings/page';

const strip = (html: string) =>
  html.replace(/_([a-zA-Z]+)_[0-9a-f]{6}/g, '$1').replaceAll('&quot;', '"');

/** Server Components are async: run them (they use no hooks here) until only elements are left. */
async function resolve(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(resolve));
  if (!isValidElement(node)) return node;
  const element = node as ReactElement<Record<string, ReactNode>>;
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
type Page = (props: { params: typeof params }) => Promise<ReactNode>;
const page = async (Component: Page) =>
  strip(renderMarkup((await resolve(await Component({ params }))) as ReactElement));
const home = () => page(VideochatMePage);

const profile = (extra: Record<string, unknown> = {}) => ({
  nickname: 'ana_88',
  gender: 'WOMAN',
  country: 'ES',
  language: 'es',
  seeking: ['MAN'],
  interests: ['music', 'spicy'],
  sameCountryOnly: false,
  sameLanguageOnly: false,
  ...extra,
});

beforeEach(() => {
  state.username = 'ana_88';
  state.onboarded = true;
  state.profile = profile();
  state.verification = { status: 'NONE', note: null };
  state.peakAlerts = false;
  state.pushKey = 'KEY';
  state.blocks = [];
  state.account = { birthYear: 1990 };
  state.statsDown = false;
  state.required.length = 0;
});

describe('Videochat, My profile: the home', () => {
  it('shows my card as the person I talk to sees it: name, gender, country, language and interests', async () => {
    state.verification = { status: 'APPROVED', note: null };
    const out = await home();
    expect(out.match(/<h1/g)).toHaveLength(1);
    const card = out.slice(out.indexOf('<article'), out.indexOf('</article>'));
    expect(card).toMatch(/<h2 id="videochat-me-card"[^>]*>ana_88/);
    expect(card).toContain('Videochat.genders.WOMAN');
    expect(card).toContain('🇪🇸 Spain');
    expect(card).toContain('Spanish');
    expect(card).toContain('Videochat.interests.music');
    expect(card).toContain('Videochat.interests.spicy');
    expect(card).toContain('Videochat.verified');
    expect(card).not.toContain('noName');
    expect(card).toMatch(/href="\/videochat\/me\/profile"[^>]*>Videochat\.me\.edit</);
  });

  it('says there is no name when it is hidden, and never shows the username there', async () => {
    state.profile = profile({ nickname: null });
    const out = await home();
    const card = out.slice(out.indexOf('<article'), out.indexOf('</article>'));
    expect(card).toMatch(/<h2[^>]*>Videochat\.me\.card\.noName</);
    expect(card).toContain('Videochat.me.card.noNameHint');
    expect(card).not.toContain('ana_88');
    expect(card).not.toContain('Videochat.verified');
  });

  it('says so when there is nothing else to see', async () => {
    state.profile = profile({ gender: null, country: null, language: null, interests: [] });
    expect(await home()).toContain('Videochat.me.card.nothing');
    state.profile = profile({ gender: null, country: null, language: 'fr', interests: [] });
    expect(await home()).not.toContain('Videochat.me.card.nothing');
  });

  it('has no “See it” link: the app has no page of a person', async () => {
    const out = await home();
    expect(out).not.toContain('seeIt');
    expect(out).not.toContain('href="/ana_88"');
  });

  it('asks what is missing in the order to do it, each step a link, the gender to the account', async () => {
    state.profile = profile({ gender: null, interests: [], language: null });
    const out = await home();
    expect(out).toContain('Videochat.me.completeValue~{"done":0,"total":3}');
    expect(out.match(/class="gap"/g)).toHaveLength(3);
    expect(out).toMatch(
      /href="https:\/\/account\.test\/profile"[^>]*>Videochat\.me\.gaps\.gender</,
    );
    expect(out).toMatch(
      /href="\/videochat\/me\/profile#videochat-interests"[^>]*>Videochat\.me\.gaps\.interests</,
    );
    expect(out).toMatch(
      /href="\/videochat\/me\/profile#videochat-language"[^>]*>Videochat\.me\.gaps\.language</,
    );
  });

  it('is gone once the profile is complete, and the badge is never missing', async () => {
    expect(await home()).not.toContain('Videochat.me.completeTitle');
  });

  it('lists the six sections with the state of each', async () => {
    state.profile = profile({ nickname: null, sameCountryOnly: true, sameLanguageOnly: true });
    state.peakAlerts = true;
    state.verification = { status: 'PENDING', note: null };
    state.blocks = [{ ref: 'a' }, { ref: 'b' }];
    let out = await home();
    for (const section of [
      'profile',
      'search',
      'privacy',
      'notifications',
      'verification',
      'blocked',
    ]) {
      expect(out, section).toMatch(
        new RegExp(
          `href="/videochat/me/${section}"[^>]*>Videochat\\.me\\.sections\\.${section}\\.title<`,
        ),
      );
    }
    expect(out).toContain(
      'Videochat.me.states.language~{"language":"Spanish"} · Videochat.me.states.interests~{"count":2}',
    );
    expect(out).toContain(
      'Videochat.genders.MAN · Videochat.me.states.sameCountry · Videochat.me.states.sameLanguage',
    );
    expect(out).toContain('Videochat.me.states.nameHidden');
    expect(out).toContain('Videochat.me.states.peakOn');
    expect(out).toContain('Videochat.me.states.verification.PENDING');
    expect(out).toContain('Videochat.me.states.blocked~{"count":2}');

    state.profile = profile({ language: null, interests: [], seeking: [] });
    state.peakAlerts = false;
    state.blocks = [];
    out = await home();
    expect(out).toContain('Videochat.me.states.profileEmpty');
    expect(out).toMatch(/<p class="state">Videochat\.me\.states\.everyone<\/p>/);
    expect(out).toContain('Videochat.me.states.nameShown');
    expect(out).toContain('Videochat.me.states.peakOff');
    expect(out).toContain('Videochat.me.states.blockedNone');

    state.pushKey = null;
    state.blocks = null;
    out = await home();
    expect(out).toContain('Videochat.me.states.pushUnavailable');
    expect(out).toContain('Videochat.me.states.blockedUnknown');
    expect(out).not.toContain('Videochat.me.states.blockedNone');
  });

  it('keeps the week, “Install the app”, the room, the account and the old anchors', async () => {
    const out = await home();
    expect(out).toContain('data-week');
    expect(out).toContain('data-install');
    expect(out).toMatch(/href="\/videochat\/room"[^>]*>Videochat\.me\.backToRoom/);
    expect(out).toContain('data-account-link');
    expect(out).toMatch(/data-redirect="[^"]*videochat-push/);
    // No anchor of the old page is on the home: the script moves them all.
    for (const id of ['videochat-push', 'videochat-verification', 'videochat-blocks']) {
      expect(out).not.toContain(`id="${id}"`);
    }
    state.statsDown = true;
    const without = await home();
    expect(without).not.toContain('data-week');
    expect(without).toContain('Videochat.me.sectionsTitle');
  });

  it('sends someone who has not entered to the room’s entry, and asks for the session first', async () => {
    state.profile = null;
    for (const Component of [
      VideochatMePage,
      ProfilePage,
      SearchPage,
      NotificationsPage,
      VerificationPage,
      BlockedPage,
    ]) {
      await expect(page(Component as Page)).rejects.toThrow('REDIRECT /en/videochat/room');
    }
    expect(state.required).toEqual([
      '/en/videochat/me',
      '/en/videochat/me/profile',
      '/en/videochat/me/search',
      '/en/videochat/me/notifications',
      '/en/videochat/me/verification',
      '/en/videochat/me/blocked',
    ]);
  });

  it('has no more gate than that: a member with the old rules opens it', async () => {
    state.onboarded = false;
    expect(await home()).toContain('Videochat.me.title');
    expect(await page(PrivacyPage as Page)).toContain('data-action="privacy"');
  });

  it('tells a member who has not accepted the current rules, with the way to the entry', async () => {
    state.onboarded = false;
    const out = await home();
    expect(out).toContain('Videochat.me.rulesNotice');
    expect(out).toMatch(/Videochat\.me\.rulesNotice <a href="\/videochat\/room"[^>]*>link</);
    // The notice is a polite status, not an error: the page works.
    expect(out).toMatch(/role="status">Videochat\.me\.rulesNotice/);
  });

  it('says nothing of the rules to a member who accepted them', async () => {
    state.onboarded = true;
    expect(await home()).not.toContain('Videochat.me.rulesNotice');
  });

  it('never carries an ad', async () => {
    expect(await home()).not.toMatch(/exoclick|data-zone|adzone/i);
  });
});

describe('Videochat, My profile: the sections', () => {
  it.each([
    ['Edit profile', ProfilePage, 'profile', ['name="language"', 'data-chips="interests"']],
    [
      'What I look for',
      SearchPage,
      'search',
      ['data-chips="seeking"', 'name="sameCountryOnly"', 'name="sameLanguageOnly"'],
    ],
    ['Privacy', PrivacyPage, 'privacy', ['name="showName"']],
    ['Notifications', NotificationsPage, 'notifications', ['name="peakAlerts"']],
  ] as const)(
    '%s has one form, its own Save, its own fields and the question on leaving',
    async (_name, Component, action, fields) => {
      const out = await page(Component as Page);
      expect(out.match(/<form/g)).toHaveLength(1);
      expect(out).toContain(`data-action="${action}"`);
      expect(out.match(/<button type="submit"/g)).toHaveLength(1);
      for (const field of fields) expect(out).toContain(field);
      const names = [...out.matchAll(/<(?:input|select)[^>]* name="([^"]+)"/g)].map((m) => m[1]);
      expect(names.filter((name) => name !== 'locale')).toEqual(
        fields.filter((f) => f.startsWith('name=')).map((f) => f.slice(6, -1)),
      );
      expect(out).toContain('name="locale"');
      expect(out).toContain('data-leave="Videochat.me.leave"');
    },
  );

  it.each([
    ['profile', ProfilePage],
    ['search', SearchPage],
    ['privacy', PrivacyPage],
    ['notifications', NotificationsPage],
    ['verification', VerificationPage],
    ['blocked', BlockedPage],
  ] as const)(
    '%s: one h1, the sub-navigation with it current, and the room',
    async (id, Component) => {
      const out = await page(Component as Page);
      expect(out.match(/<h1/g)).toHaveLength(1);
      expect(out).toContain('Videochat.me.navLabel');
      expect(out.match(/aria-current="page"/g)).toHaveLength(1);
      expect(out).toMatch(new RegExp(`href="/videochat/me/${id}"[^>]*aria-current="page"`));
      expect(out).toContain('href="/videochat/me"');
      expect(out).toMatch(/href="\/videochat\/room"[^>]*>Videochat\.me\.backToRoom/);
    },
  );

  it('Edit profile: what is saved, both groups of interests under one limit, and the language', async () => {
    const out = await page(ProfilePage as Page);
    expect(out).toContain('data-value="es"');
    expect(out).toContain('id="videochat-language"');
    expect(out).toContain('id="videochat-interests"');
    expect(out).toContain('data-max="5"');
    expect(out).toContain('data-chosen="music,spicy"');
    expect(out).toMatch(/data-options="chat,[^"]*fashion"/);
    expect(out).toMatch(/data-more="spicy,[^"]*nostrings"/);
    expect(out).toContain('Videochat.me.profile.languageHint');
  });

  it('Edit profile: the account’s facts as text with the account’s link, and no input for them', async () => {
    const out = await page(ProfilePage as Page);
    expect(out).toContain('<dd>ana_88</dd>');
    expect(out).toContain(
      `Videochat.me.shared.years~{"age":${new Date().getUTCFullYear() - 1990}}`,
    );
    expect(out).toContain('<dd>Videochat.genders.WOMAN</dd>');
    expect(out).toContain('<dd>Spain</dd>');
    expect(out).toContain('href="https://account.test/profile"');
    for (const name of ['gender', 'country', 'username', 'age', 'nickname']) {
      expect(out).not.toContain(`name="${name}"`);
    }
  });

  it('Edit profile: the username shows here even when it is hidden in calls', async () => {
    state.profile = profile({ nickname: null });
    expect(await page(ProfilePage as Page)).toContain('<dd>ana_88</dd>');
  });

  it('leaves the age row out when the account cannot be read, and says "not set" only for no age', async () => {
    state.account = null;
    expect(await page(ProfilePage as Page)).not.toContain('Videochat.me.shared.age');
    state.account = { birthYear: null };
    expect(await page(ProfilePage as Page)).toMatch(
      /Videochat\.me\.shared\.age<\/dt><dd>Videochat\.me\.shared\.none</,
    );
  });

  it('What I look for: the hints point to where the country and the language are given', async () => {
    state.profile = profile({ country: null, language: null, sameLanguageOnly: true });
    let out = await page(SearchPage as Page);
    expect(out).toContain('Videochat.me.search.needCountry');
    expect(out).toContain('href="https://account.test/profile"');
    expect(out).toContain('Videochat.me.search.needLanguage');
    expect(out).toContain('href="/videochat/me/profile#videochat-language"');
    expect(out).toContain('data-on="true" name="sameLanguageOnly"');
    state.profile = profile();
    out = await page(SearchPage as Page);
    expect(out).not.toMatch(/needCountry|needLanguage/);
    expect(out).toContain('data-max="3"');
    expect(out).toContain('data-chosen="MAN"');
    expect(out).toContain('Videochat.me.search.filtersHint');
  });

  it('Privacy: the switch as it is, what it means with the name, and that an open call keeps it', async () => {
    let out = await page(PrivacyPage as Page);
    expect(out).toContain('data-on="true" name="showName"');
    expect(out).toContain('Videochat.me.privacy.showNameHint~{"username":"ana_88"}');
    expect(out).toContain('Videochat.me.privacy.openCall');
    state.profile = profile({ nickname: null });
    out = await page(PrivacyPage as Page);
    expect(out).toContain('data-on="false" name="showName"');
    state.username = null;
    out = await page(PrivacyPage as Page);
    expect(out).toContain('Videochat.me.privacy.noUsername');
    expect(out).toContain('href="https://account.test/profile"');
  });

  it('Privacy, before entering: says what it will do and goes to the entry, with no form', async () => {
    state.profile = null;
    const out = await page(PrivacyPage as Page);
    expect(out).toContain('Videochat.me.privacy.beforeEntering');
    expect(out).toMatch(/href="\/videochat\/room"[^>]*>Videochat\.me\.privacy\.enter</);
    expect(out).not.toContain('<form');
    expect(out).not.toContain('Videochat.me.navLabel');
    expect(state.required).toEqual(['/en/videochat/me/privacy']);
  });

  it('Notifications: this device’s push and the peak alerts, or that there are none', async () => {
    state.peakAlerts = true;
    let out = await page(NotificationsPage as Page);
    expect(out).toContain('data-push="KEY"');
    expect(out).toContain('id="videochat-push"');
    expect(out).toContain('data-on="true" name="peakAlerts"');
    state.pushKey = null;
    out = await page(NotificationsPage as Page);
    expect(out).toContain('Videochat.me.notifications.unavailable');
    expect(out).not.toContain('data-push');
    expect(out).not.toContain('<form');
  });

  it.each([
    ['profile', ProfilePage],
    ['search', SearchPage],
    ['privacy', PrivacyPage],
    ['notifications', NotificationsPage],
    ['verification', VerificationPage],
    ['blocked', BlockedPage],
  ] as const)(
    '%s: the notice of the rules only for who has not accepted them',
    async (_id, Component) => {
      state.onboarded = false;
      expect(await page(Component as Page)).toMatch(
        /Videochat\.me\.rulesNotice <a href="\/videochat\/room"/,
      );
      state.onboarded = true;
      expect(await page(Component as Page)).not.toContain('Videochat.me.rulesNotice');
    },
  );

  it('Notifications: push and peak alerts say that they start after accepting the rules', async () => {
    state.onboarded = false;
    let out = await page(NotificationsPage as Page);
    expect(out.match(/Videochat\.me\.notifications\.afterAccepting/g)).toHaveLength(2);
    state.onboarded = true;
    out = await page(NotificationsPage as Page);
    expect(out).not.toContain('Videochat.me.notifications.afterAccepting');
  });

  it('Verification: the state, the note only when rejected, and the form only for none or rejected', async () => {
    for (const [status, shown] of [
      ['NONE', true],
      ['REJECTED', true],
      ['PENDING', false],
      ['APPROVED', false],
    ] as const) {
      state.verification = { status, note: 'the note' };
      const out = await page(VerificationPage as Page);
      expect(out, status).toContain(`Videochat.verification.status.${status}`);
      expect(out.includes('data-upload="Videochat.verification.pick"'), status).toBe(shown);
      expect(out.includes('the note'), status).toBe(status === 'REJECTED');
      expect(out.includes('/en/videochat/verification-photo'), status).toBe(status === 'PENDING');
    }
    state.verification = { status: 'NONE', note: null };
    state.profile = profile({ nickname: null });
    // A hidden name is still the account's: it is the one on the paper.
    expect(await page(VerificationPage as Page)).toContain(
      'Videochat.verification.lead~{"nickname":"ana_88"}',
    );
    state.username = null;
    const none = await page(VerificationPage as Page);
    expect(none).toContain('Videochat.verification.nicknameFirst');
    expect(none).not.toContain('data-upload');
  });

  it('Blocked: the list, that it is empty, or that it could not be read', async () => {
    state.blocks = [{ ref: 'a' }];
    expect(await page(BlockedPage as Page)).toContain('data-blocks="1"');
    state.blocks = [];
    expect(await page(BlockedPage as Page)).toContain('Videochat.blocks.empty');
    state.blocks = null;
    const out = await page(BlockedPage as Page);
    expect(out).toContain('Videochat.me.blocked.loadError');
    expect(out).not.toContain('Videochat.blocks.empty');
  });
});

describe('the old address', () => {
  it('goes to My profile, with no fragment of its own', async () => {
    await expect(VideochatSettingsRedirect({ params })).rejects.toThrow(
      /^REDIRECT \/en\/videochat\/me$/,
    );
  });
});
