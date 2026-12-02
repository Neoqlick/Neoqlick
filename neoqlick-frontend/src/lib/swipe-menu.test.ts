import { describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { swipeMenu, type MenuState } from './app-menus';

const entered = { signedIn: true, entered: true } satisfies MenuState;
const ids = (items: { id: string }[]) => items.map((item) => item.id);
const drawer = (config: ReturnType<typeof swipeMenu>) =>
  config.sections.flatMap((section) => ids(section.items));

/** The menu as it was before Flash and Now existed (off equals today). */
function today(state: MenuState) {
  const items = [
    { id: 'deck', href: '/swipe/deck', label: 'Swipe.nav.deck' },
    { id: 'matches', href: '/swipe/matches', label: 'Swipe.nav.matches' },
    { id: 'me', href: '/swipe/me', label: 'Swipe.nav.me' },
  ];
  return {
    sections: state.signedIn ? [{ id: 'swipe', heading: 'Swipe.brand', items }] : [],
    main: state.signedIn ? (state.entered ? items : items.slice(0, 1)) : [],
  };
}

describe('swipeMenu with the social features', () => {
  const off: (MenuState['social'] | 'absent')[] = [
    'absent',
    {},
    { flash: false, now: false },
    { flash: undefined, now: undefined },
    { flash: 'true' as never, now: 1 as never },
  ];

  it.each(off)('off (%j) is exactly the menu of today, with no bottom bar', (social) => {
    for (const state of [
      { signedIn: false },
      { signedIn: true },
      { signedIn: true, entered: true },
    ] satisfies MenuState[]) {
      const config = swipeMenu('en', social === 'absent' ? state : { ...state, social });
      const baseline = swipeMenu('en', state);
      expect(config).toEqual(baseline);
      expect({ sections: config.sections, main: config.main }).toEqual(today(state));
      expect(config.tabs ?? []).toEqual([]);
    }
  });

  it('draws a tab only for the feature that is on, in the expected order', () => {
    const both = swipeMenu('en', { ...entered, social: { flash: true, now: true } });
    expect(ids(both.tabs ?? [])).toEqual(['deck', 'now', 'create', 'matches']);
    expect(ids(both.main)).toEqual(['deck', 'now', 'create', 'matches']);
    // "My profile" stays in the drawer, which keeps every link.
    expect(drawer(both)).toEqual(['deck', 'now', 'create', 'matches', 'me']);

    const flash = swipeMenu('en', { ...entered, social: { flash: true } });
    expect(ids(flash.tabs ?? [])).toEqual(['deck', 'create', 'matches']);
    expect(ids(flash.main)).toEqual(['deck', 'create', 'matches']);

    const now = swipeMenu('en', { ...entered, social: { now: true } });
    expect(ids(now.tabs ?? [])).toEqual(['deck', 'now', 'matches']);
    // Create is hidden, so "My profile" stays in the header.
    expect(ids(now.main)).toEqual(['deck', 'now', 'matches', 'me']);
  });

  it('shows the Live tab only when social.live is true', () => {
    const offConfig = swipeMenu('en', { ...entered, social: { flash: true, now: true } });
    expect(offConfig.tabs?.map((tab) => tab.href)).toEqual([
      '/swipe/deck',
      '/swipe/now',
      '/swipe/create',
      '/swipe/matches',
    ]);
    expect(JSON.stringify(offConfig)).not.toMatch(/live|notices/i);

    const onConfig = swipeMenu('en', {
      ...entered,
      social: { flash: true, now: true, live: true },
    });
    expect(onConfig.tabs?.map((tab) => tab.href)).toEqual([
      '/swipe/deck',
      '/swipe/now',
      '/swipe/live',
      '/swipe/create',
      '/swipe/matches',
    ]);
  });

  it('shows nothing extra to a visitor or before the person has entered', () => {
    const social = { flash: true, now: true, live: true };
    expect(swipeMenu('en', { signedIn: false, social }).tabs).toEqual([]);
    const before = swipeMenu('en', { signedIn: true, social });
    expect(ids(before.main)).toEqual(['deck']);
    expect(before.tabs).toEqual([]);
    expect(drawer(before)).toEqual(['deck', 'matches', 'me']);
  });

  it('has every label in English and Spanish', () => {
    const config = swipeMenu('en', {
      ...entered,
      social: { flash: true, now: true, live: true },
    });
    for (const catalogue of [en, es] as Record<string, unknown>[]) {
      for (const item of config.sections.flatMap((section) => section.items)) {
        const value = item.label
          .split('.')
          .reduce<unknown>(
            (node, key) => (node as Record<string, unknown> | undefined)?.[key],
            catalogue,
          );
        expect(typeof value, item.label).toBe('string');
      }
    }
    expect(Object.keys(en.SwipeTabs).toSorted()).toEqual(Object.keys(es.SwipeTabs).toSorted());
    expect(Object.keys(en.Swipe.nav).toSorted()).toEqual(Object.keys(es.Swipe.nav).toSorted());
  });
});

describe('Swipe’s menu has one entry for My profile, at the new address', () => {
  const states: MenuState[] = [
    { signedIn: true, entered: true },
    { signedIn: true, entered: true, social: { flash: true, now: true } },
    { signedIn: true, entered: false },
  ];
  it.each(states)('for %j', (state) => {
    const config = swipeMenu('en', state);
    const items = config.sections.flatMap((section) => section.items);
    expect(items.filter((item) => item.href === '/swipe/me')).toHaveLength(1);
    expect(items.find((item) => item.href === '/swipe/me')?.label).toBe('Swipe.nav.me');
    expect(JSON.stringify(config)).not.toContain('/swipe/photos');
  });
});
