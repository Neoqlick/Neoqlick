import { expect, test, type Page } from '@playwright/test';
import { accountUrl, neoqlickUrl } from './helpers';

/*
 * The CSS of a page is the same whether the page was loaded whole or reached by a client-side
 * navigation. The stylesheets are grouped per route (`cssChunking: 'graph'`), so a page reached
 * from another one must bring its own with it: one computed style of the shared `Button` and of
 * `Page` after a few navigations inside a host (and back) is compared with the same page loaded
 * fresh.
 */

type Look = Record<string, string> | null;
type Snapshot = { button: Look; page: Look };

/** The computed styles that a missing or misplaced stylesheet changes. */
async function look(page: Page): Promise<Snapshot> {
  // Ready is what the page says it is, not a quiet network: a client-side navigation fires no
  // `load`, and `networkidle` never comes while anything on the page (a prefetch, a poll) keeps a
  // request open. Every stylesheet the page links is parsed (a link has no `sheet` until then)
  // and the fonts are in.
  await page.waitForFunction(() =>
    [...document.querySelectorAll('link[rel="stylesheet"]')].every(
      (link) => (link as HTMLLinkElement).sheet !== null,
    ),
  );
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate(() => {
    const pick = (el: Element | null, names: string[]): Record<string, string> | null => {
      if (!el) return null;
      const style = getComputedStyle(el);
      return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name)]));
    };
    return {
      button: pick(
        [...document.querySelectorAll('main a, main button')].find((el) =>
          [...el.classList].some((name) => name.endsWith('_button')),
        ) ?? null,
        [
          'padding-top',
          'padding-left',
          'border-radius',
          'background-color',
          'color',
          'font-weight',
          'font-size',
          'min-height',
          'display',
        ],
      ),
      page: pick(document.querySelector('[data-page]'), [
        'max-width',
        'padding-left',
        'margin-left',
        'display',
        'width',
      ]),
    };
  });
}

type Journey = { name: string; start: string; via: string[] };

const JOURNEYS: Journey[] = [
  {
    name: 'Cruising: home, places, rules, and back',
    start: `${neoqlickUrl('cruising')}/es`,
    via: ['/es/places', '/es/rules'],
  },
  {
    name: 'Account: sign in, sign up, and back',
    start: `${accountUrl()}/es/login`,
    via: ['/es/register'],
  },
  {
    name: 'Videochat: landing, rules, and back',
    start: `${neoqlickUrl('videochat')}/es`,
    via: ['/es/rules'],
  },
];

for (const journey of JOURNEYS) {
  test(journey.name, async ({ page, browser }) => {
    const origin = new URL(journey.start).origin;
    await page.goto(journey.start);
    // Set once: it survives a client-side navigation and is lost in a full load.
    await page.evaluate(() => ((window as unknown as { __kept: boolean }).__kept = true));

    const reached: { url: string; snapshot: Snapshot }[] = [
      { url: journey.start, snapshot: await look(page) },
    ];
    for (const path of journey.via) {
      await page.locator(`a[href$="${path}"]:visible`).first().click();
      await page.waitForURL(`${origin}${path}`);
      reached.push({ url: `${origin}${path}`, snapshot: await look(page) });
    }
    // Back to where it started, and the last page seen again.
    for (const _ of journey.via) await page.goBack();
    await page.waitForURL(journey.start);
    reached.push({ url: journey.start, snapshot: await look(page) });

    expect(
      await page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept),
      'the pages were reached by client-side navigation',
    ).toBe(true);

    // The same pages loaded whole, in a page of their own.
    const fresh = await (await browser.newContext()).newPage();
    for (const { url, snapshot } of reached) {
      await fresh.goto(url);
      const whole = await look(fresh);
      expect(snapshot.button, `Button on ${url}`).toEqual(whole.button);
      expect(snapshot.page, `Page on ${url}`).toEqual(whole.page);
    }
    // The comparison has something to compare: at least one page carries each.
    expect(reached.some(({ snapshot }) => snapshot.button !== null)).toBe(true);
    expect(reached.some(({ snapshot }) => snapshot.page !== null)).toBe(true);
    await fresh.context().close();
  });
}
