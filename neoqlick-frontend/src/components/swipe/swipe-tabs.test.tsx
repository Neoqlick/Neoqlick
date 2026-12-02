import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { APP_NAMESPACES, BASE_CLIENT_NAMESPACES } from '@/i18n/client-namespaces';
import { AppFrame } from '@/components/layout/AppFrame';
import {
  cruisingMenu,
  isCurrentPath,
  socialFlags,
  swipeMenu,
  videochatMenu,
  type AppMenuItem,
} from '@/lib/app-menus';
import en from '@/messages/en.json';
import es from '@/messages/es.json';

const css = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const bar = css('./SwipeTabBar.module.css');
const frame = css('../layout/AppFrame.module.css');

describe('the bottom bar styles', () => {
  it('keeps a focused control clear of the bar, under 64rem and only where the bar is drawn', () => {
    const rule =
      /@media \(max-width: 63\.999rem\) and \(min-height: 20\.001rem\) \{[\s\S]*?scroll-padding-bottom: calc\(\s*3\.5rem \+ 1px \+ env\(safe-area-inset-bottom, 0px\) \+ var\(--space-4\)\s*\)/;
    expect(frame).toMatch(rule);
    // Only when the frame has the bar and the page does not hide it (the chat).
    expect(frame).toContain(':global(html):has(.withTabbar):not(:has([data-tabbar-hidden])) {');
  });

  it('hides on focus only on touch screens and only for text-like fields', () => {
    expect(bar).toContain('@media (hover: none) and (pointer: coarse)');
    const focus = bar.slice(bar.indexOf('@media (hover: none)'), bar.indexOf('@media (max-height'));
    expect(focus).toContain('textarea:focus');
    // Hidden, not removed, and back after a delay: a tap on a button under the bar is not lost.
    expect(focus).toContain('visibility: hidden');
    expect(bar).toContain('transition: visibility 0s linear 0.3s');
    expect(focus).not.toContain('select');
    expect(focus).not.toMatch(/checkbox|submit/);
  });

  it('is in the flow in a very short window, keeps the focus ring inside and is not printed', () => {
    expect(bar).toMatch(/@media \(max-height: 20rem\) \{\s*\.bar \{\s*position: static;/);
    expect(bar).toMatch(/\.link:focus-visible \{\s*outline-offset: -3px;/);
    // Nothing is reserved in a window that short: the room's media query has a minimum height.
    expect(frame).not.toMatch(/@media \(max-height: 20rem\)/);
  });

  it('never nests :has( in a selector (browsers drop the whole rule)', () => {
    for (const source of [frame, bar]) {
      // What comes before each `{`, inside media queries too (their own preludes are skipped).
      const selectors = [...source.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{/g)]
        .map((match) => (match[1] ?? '').trim())
        .filter((part) => part && !part.startsWith('@'));
      expect(selectors.some((selector) => selector.includes(':has('))).toBe(true);
      expect(selectors.length).toBeGreaterThan(5);
      for (const selector of selectors) {
        // Walk the brackets: inside a :has( argument, another :has( is invalid.
        const open: boolean[] = [];
        for (let i = 0; i < selector.length; i++) {
          if (selector.startsWith(':has(', i)) {
            expect(open.includes(true), selector).toBe(false);
            open.push(true);
            i += 4;
          } else if (selector[i] === '(') open.push(false);
          else if (selector[i] === ')') open.pop();
        }
      }
    }
  });
});

describe('the frame', () => {
  it('has no extra class and no bar without one', () => {
    const html = renderToStaticMarkup(
      <AppFrame header={<header />} footer={<footer />}>
        <p>x</p>
      </AppFrame>,
    );
    expect(html).not.toContain('withTabbar');
    expect(html).not.toContain('<nav');
    const withBar = renderToStaticMarkup(
      <AppFrame header={<header />} footer={<footer />} tabbar={<nav />}>
        <p>x</p>
      </AppFrame>,
    );
    expect(withBar).toContain('withTabbar');
    expect(withBar.indexOf('<footer')).toBeLessThan(withBar.indexOf('<nav'));
  });
});

describe('the current tab', () => {
  const tabs = swipeMenu('en', {
    signedIn: true,
    entered: true,
    social: { flash: true, now: true },
  }).tabs!;

  it('is the one page the path names, on the main host and on the app host', () => {
    for (const [path, current] of [
      ['/swipe/now', 'now'],
      ['/swipe/matches/abc', 'matches'],
      ['/now', 'now'],
      ['/create', 'create'],
      ['/deck', 'deck'],
    ] as const) {
      const marked = tabs.filter((tab) => isCurrentPath(path, tab.href, 'swipe')).map((t) => t.id);
      expect(marked, path).toEqual([current]);
    }
    expect(tabs.map((tab) => isCurrentPath('/swipe/me', tab.href, 'swipe'))).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
});

describe('prefetch in the drawer', () => {
  const entered = { signedIn: true, entered: true, social: { flash: true, now: true } };
  const all = (items: AppMenuItem[]) => items.map((item) => [item.id, item.prefetch]);

  it('is off only on Now and Create', () => {
    const items = swipeMenu('en', entered).sections.flatMap((section) => section.items);
    expect(all(items)).toEqual([
      ['deck', undefined],
      ['now', false],
      ['create', false],
      ['matches', undefined],
      ['me', undefined],
    ]);
  });

  it('is absent on every other link of every app', () => {
    for (const config of [
      cruisingMenu('en', { signedIn: true, entered: true }),
      videochatMenu('en', { signedIn: true, entered: true }),
      swipeMenu('en', { signedIn: true, entered: true }),
    ]) {
      for (const item of [
        ...config.sections.flatMap((s) => s.items),
        ...config.main,
        ...config.footer,
      ]) {
        expect('prefetch' in item, item.id).toBe(false);
      }
    }
  });
});

describe('the social flags', () => {
  it('are off for a missing field, null, a failed call and anything but true', () => {
    for (const value of [undefined, null, {}, 'x', 1, { flash: 'true', now: 1, live: 'yes' }, []]) {
      expect(socialFlags(value)).toEqual({ flash: false, now: false, live: false });
    }
    expect(socialFlags({ flash: true })).toEqual({ flash: true, now: false, live: false });
    expect(socialFlags({ flash: true, now: true })).toEqual({
      flash: true,
      now: true,
      live: false,
    });
    expect(socialFlags({ flash: true, now: true, live: true })).toEqual({
      flash: true,
      now: true,
      live: true,
    });
  });

  it('keep the new strings out of the namespaces the client receives', () => {
    expect(Object.keys(en.SwipeTabs)).toEqual(['now', 'create', 'label', 'live']);
    expect(Object.keys(es.SwipeTabs)).toEqual(['now', 'create', 'label', 'live']);
    expect(BASE_CLIENT_NAMESPACES as readonly string[]).not.toContain('SwipeTabs');
    expect(APP_NAMESPACES.swipe as readonly string[]).not.toContain('SwipeTabs');
  });
});
