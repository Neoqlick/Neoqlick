import { describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { swipeMenu, type MenuState } from './app-menus';

const entered = { signedIn: true, entered: true } satisfies MenuState;
const ids = (items: { id: string }[]) => items.map((item) => item.id);
const drawer = (config: ReturnType<typeof swipeMenu>) =>
  config.sections.flatMap((section) => ids(section.items));

describe('swipeMenu: Flash, Now and Live are always on', () => {
  it('draws Flash, Now and Live for a member who entered, with no social field at all', () => {
    const config = swipeMenu('en', entered);
    expect(ids(config.tabs ?? [])).toEqual(['deck', 'now', 'live', 'create', 'matches']);
    expect(ids(config.main)).toEqual(['deck', 'now', 'live', 'create', 'matches']);
    expect(config.tabs?.map((tab) => tab.href)).toEqual([
      '/swipe/deck',
      '/swipe/now',
      '/swipe/live',
      '/swipe/create',
      '/swipe/matches',
    ]);
    // "My profile" stays in the drawer, which keeps every link.
    expect(drawer(config)).toEqual(['deck', 'now', 'live', 'create', 'matches', 'me']);
    expect('social' in entered).toBe(false);
  });

  it('shows nothing extra to a visitor or before the person has entered', () => {
    expect(swipeMenu('en', { signedIn: false }).tabs).toEqual([]);
    expect(swipeMenu('en', { signedIn: false }).main).toEqual([]);
    const before = swipeMenu('en', { signedIn: true });
    expect(ids(before.main)).toEqual(['deck']);
    expect(before.tabs).toEqual([]);
    expect(drawer(before)).toEqual(['deck', 'matches', 'me']);
  });

  it('has every label in English and Spanish', () => {
    const config = swipeMenu('en', entered);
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
