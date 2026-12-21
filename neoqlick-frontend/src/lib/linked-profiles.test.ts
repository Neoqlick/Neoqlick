import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/webapp-seo', () => ({
  webappOrigin: (app: string) => `https://${app}.example`,
  webappUrl: (app: string, locale: string, path = '') => `https://${app}.example/${locale}${path}`,
}));

import {
  LINKS_TEXT_VERSION,
  linkFormSchema,
  linkResultFor,
  linkState,
  parseLinkResult,
  visibleAlsoOn,
  type AdultLinks,
} from './linked-profiles';
import { alsoOnUrl } from './linked-profiles-links';

const links = (
  cruising: Partial<AdultLinks['apps'][number]>,
  swipe: Partial<AdultLinks['apps'][number]>,
): AdultLinks => ({
  textVersion: LINKS_TEXT_VERSION,
  apps: [
    { app: 'CRUISING', entered: true, enabled: false, shown: false, ...cruising },
    { app: 'SWIPE', entered: true, enabled: false, shown: false, ...swipe },
  ],
});

describe('the text version', () => {
  it("is the API's, which is deployed together with this website", () => {
    const api = readFileSync(
      new URL('../../../neoqlick-backend/src/modules/adult/adult-links.rules.ts', import.meta.url),
      'utf8',
    );
    expect(api).toContain(`export const LINKS_TEXT_VERSION = '${LINKS_TEXT_VERSION}';`);
  });
});

describe('the state each switch says', () => {
  it('is "not entered" without a profile there, and off otherwise', () => {
    expect(linkState(links({ entered: false }, {}), 'cruising')).toBe('notEntered');
    expect(linkState(links({}, {}), 'cruising')).toBe('off');
    expect(linkState(links({}, {}), 'swipe')).toBe('off');
  });

  it('asks for the other switch when only this one is on', () => {
    const only = links({ enabled: true }, {});
    expect(linkState(only, 'cruising')).toBe('waitingOther');
    // The other app's own switch is off: it says off, not "waiting".
    expect(linkState(only, 'swipe')).toBe('off');
  });

  it('says "not shown yet" when both are on but a profile cannot be opened, and "shown" otherwise', () => {
    expect(linkState(links({ enabled: true }, { enabled: true }), 'cruising')).toBe('hidden');
    const both = links({ enabled: true, shown: true }, { enabled: true, shown: true });
    expect(linkState(both, 'cruising')).toBe('shown');
    expect(linkState(both, 'swipe')).toBe('shown');
  });

  it('lets a person who left an app still turn its switch off', () => {
    expect(linkState(links({ entered: false, enabled: true }, {}), 'cruising')).toBe(
      'waitingOther',
    );
  });
});

describe('the rows of a profile page', () => {
  it('shows only the other app, once, and only when the API sent it', () => {
    expect(visibleAlsoOn(undefined, 'cruising')).toEqual([]);
    expect(visibleAlsoOn([], 'cruising')).toEqual([]);
    expect(visibleAlsoOn([{ app: 'SWIPE', nickname: 'ana_88' }], 'cruising')).toEqual([
      { app: 'swipe', nickname: 'ana_88' },
    ]);
    expect(visibleAlsoOn([{ app: 'CRUISING', nickname: 'ana_88' }], 'cruising')).toEqual([]);
    expect(
      visibleAlsoOn(
        [
          { app: 'CRUISING', nickname: 'ana_88' },
          { app: 'CRUISING', nickname: 'ana_89' },
        ],
        'swipe',
      ),
    ).toEqual([{ app: 'cruising', nickname: 'ana_88' }]);
  });

  it('drops a name that cannot be an address', () => {
    for (const nickname of ['', 'a', 'a b', '../x', 'ana?x=1', 'x'.repeat(21)]) {
      expect(visibleAlsoOn([{ app: 'SWIPE', nickname }], 'cruising'), nickname).toEqual([]);
    }
  });
});

describe('the address of the other profile', () => {
  it('is the short address on the other host: no language, no query', () => {
    expect(alsoOnUrl('swipe', 'Ana_88', 'fr')).toBe('https://swipe.example/ana_88');
    expect(alsoOnUrl('cruising', 'ana_88', 'de')).toBe('https://cruising.example/ana_88');
  });

  it('is the long address, in the viewer’s language, for a name that equals a page', () => {
    expect(alsoOnUrl('cruising', 'map', 'fr')).toBe('https://cruising.example/fr/members/map');
    expect(alsoOnUrl('swipe', 'deck', 'fr')).toBe('https://swipe.example/fr/people/deck');
    expect(alsoOnUrl('swipe', 'deck', 'es')).toBe('https://swipe.example/es/people/deck');
  });
});

describe('the other profile from the app host', () => {
  it('is its page there, in the page’s language, whatever the name', () => {
    expect(alsoOnUrl('swipe', 'Ana_88', 'fr', true)).toBe('/fr/swipe/people/ana_88');
    expect(alsoOnUrl('cruising', 'map', 'de', true)).toBe('/de/cruising/members/map');
  });
});

describe('what a switch posts', () => {
  it('needs the version of the text to turn on, and nothing to turn off', () => {
    expect(linkFormSchema.safeParse({ app: 'swipe', enabled: true, textVersion: '' }).success).toBe(
      false,
    );
    expect(
      linkFormSchema.safeParse({ app: 'swipe', enabled: true, textVersion: LINKS_TEXT_VERSION })
        .success,
    ).toBe(true);
    expect(
      linkFormSchema.safeParse({ app: 'swipe', enabled: false, textVersion: '' }).success,
    ).toBe(true);
  });

  it('refuses Videochat and anything that is not an app', () => {
    for (const app of ['videochat', 'CRUISING', '', 'admin']) {
      expect(
        linkFormSchema.safeParse({ app, enabled: false, textVersion: LINKS_TEXT_VERSION }).success,
        app,
      ).toBe(false);
    }
  });
});

describe('what the page is shown again with', () => {
  it('has one word per refusal of a turn-on, and "error" for anything else', () => {
    expect(linkResultFor({ status: 409, code: 'LINKS_TEXT_CHANGED' })).toBe('textChanged');
    expect(linkResultFor({ status: 409, code: 'NOT_ENTERED' })).toBe('notEntered');
    expect(linkResultFor({ status: 409, code: 'LINKS_UNAVAILABLE' })).toBe('unavailable');
    expect(linkResultFor({ status: 409 })).toBe('error');
    expect(linkResultFor({ status: 500, code: 'NOT_ENTERED' })).toBe('error');
    expect(linkResultFor(null)).toBe('error');
  });

  it('reads only those words from the address', () => {
    expect(parseLinkResult('saved')).toBe('saved');
    expect(parseLinkResult(['textChanged', 'saved'])).toBe('textChanged');
    for (const value of [undefined, '', 'swipe', 'cruising', '<b>']) {
      expect(parseLinkResult(value), String(value)).toBeNull();
    }
  });
});
