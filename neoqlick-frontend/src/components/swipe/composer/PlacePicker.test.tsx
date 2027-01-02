// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaceItem } from '@/lib/swipe-places';

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
      {
        rich: (key: string, values: { link: (chunks: ReactNode) => ReactNode }) => (
          <>
            {`${namespace}.${key} `}
            {values.link('osm')}
          </>
        ),
      },
    ),
  useLocale: () => 'en',
}));

import { PlacePicker, type PlaceLookups, type PlacesAnswer } from './PlacePicker';
import { click, mounted } from './test-support';
import type { PlacePosition } from './usePlacePosition';

const state = mounted();
const ITEM = (n: number, extra: Partial<PlaceItem> = {}): PlaceItem => ({
  token: `tok${n}`,
  name: `Place ${n}`,
  kind: 'cafe',
  area: 'Madrid',
  ...extra,
});
const READY: PlacePosition = { phase: 'ready', position: { lat: 40.417, lon: -3.704 } };

let nearby: ReturnType<typeof vi.fn>;
let search: ReturnType<typeof vi.fn>;
const lookups = (): PlaceLookups => ({
  nearby: nearby as PlaceLookups['nearby'],
  search: search as PlaceLookups['search'],
});
const calls = { onPick: vi.fn(), onLabel: vi.fn(), onClose: vi.fn() };

beforeEach(() => {
  vi.useFakeTimers();
  nearby = vi.fn(async (): Promise<PlacesAnswer> => ({ ok: true, items: [ITEM(1), ITEM(2)] }));
  search = vi.fn(async (): Promise<PlacesAnswer> => ({ ok: true, items: [ITEM(9)] }));
  for (const fn of Object.values(calls)) fn.mockReset();
});
afterEach(() => vi.useRealTimers());

const open = (position: PlacePosition = READY) =>
  act(async () =>
    state.root.render(<PlacePicker position={position} lookups={lookups()} {...calls} />),
  );
const input = () => state.container.querySelector<HTMLInputElement>('input')!;
const type = async (value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(input(), value);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const items = () =>
  [...state.container.querySelectorAll<HTMLButtonElement>('ul button')].map((b) => b.textContent);

describe('the place sheet', () => {
  it('lists the places near the position, as text, with their kind and area', async () => {
    await open();
    expect(nearby).toHaveBeenCalledWith({ lat: 40.417, lon: -3.704 });
    expect(items()).toEqual([
      'Place 1FlashComposer.place.kinds.cafe · Madrid',
      'Place 2FlashComposer.place.kinds.cafe · Madrid',
    ]);
  });

  it('asks for nothing before the browser gave a position, and says it while it waits or when it did not', async () => {
    await open({ phase: 'asking' });
    expect(nearby).not.toHaveBeenCalled();
    expect(state.container.textContent).toContain('FlashComposer.place.looking');
    await open({ phase: 'off' });
    expect(nearby).not.toHaveBeenCalled();
    expect(state.container.textContent).toContain('FlashComposer.place.off');
    // The search still works with no position.
    await type('Cafe Mad');
    await wait(400);
    expect(search).toHaveBeenCalledWith('Cafe Mad', null);
  });

  it('waits 400 ms after the last key before it searches, and not for under three characters', async () => {
    await open();
    await type('ca');
    await wait(1000);
    expect(search).not.toHaveBeenCalled();
    await type('caf');
    await wait(399);
    expect(search).not.toHaveBeenCalled();
    await type('cafe');
    await wait(399);
    expect(search).not.toHaveBeenCalled();
    await wait(1);
    expect(search).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledWith('cafe', { lat: 40.417, lon: -3.704 });
    expect(items()[0]).toContain('Place 9');
  });

  it('gives the moment the list arrived as the token’s start, not the moment of the tap', async () => {
    vi.setSystemTime(new Date('2027-01-02T10:00:00Z'));
    await open();
    const arrived = Date.now();
    vi.setSystemTime(new Date('2027-01-02T10:20:00Z'));
    await click(state.container.querySelector('ul button')!);
    expect(calls.onPick).toHaveBeenCalledWith(ITEM(1), arrived);
  });

  it('has one search in flight at a time, then asks for the newest text only', async () => {
    const resolvers: Array<(answer: PlacesAnswer) => void> = [];
    search.mockImplementation(() => new Promise((resolve) => resolvers.push(resolve)));
    await open();
    await type('cafe');
    await wait(400);
    await type('cafes');
    await wait(400);
    await type('cafes sol');
    await wait(400);
    // The first is still away: the others wait, none is sent.
    expect(search).toHaveBeenCalledTimes(1);
    await act(async () => resolvers[0]!({ ok: true, items: [ITEM(5)] }));
    // Now the newest text goes, and the one in between never does.
    expect(search).toHaveBeenCalledTimes(2);
    expect(search.mock.calls.map((call) => call[0])).toEqual(['cafe', 'cafes sol']);
    await act(async () => resolvers[1]!({ ok: true, items: [ITEM(6)] }));
    expect(items()[0]).toContain('Place 6');
  });

  it('does not send again the text whose answer came before its pause ended', async () => {
    const resolvers: Array<(answer: PlacesAnswer) => void> = [];
    search.mockImplementation(() => new Promise((resolve) => resolvers.push(resolve)));
    await open();
    await type('cafe');
    await wait(400);
    await type('cafes');
    await wait(300);
    // The first answer returns while the pause for "cafes" is still running: "cafes" goes at once.
    await act(async () => resolvers[0]!({ ok: true, items: [ITEM(5)] }));
    expect(search.mock.calls.map((call) => call[0])).toEqual(['cafe', 'cafes']);
    await act(async () => resolvers[1]!({ ok: true, items: [ITEM(6)] }));
    await wait(400);
    // The timer finds its text already sent: no third request.
    expect(search).toHaveBeenCalledTimes(2);
  });

  it('answers A, B, A typed quickly with the answer to A, asking once for it', async () => {
    const resolvers: Array<(answer: PlacesAnswer) => void> = [];
    search.mockImplementation(() => new Promise((resolve) => resolvers.push(resolve)));
    await open();
    await type('cafe');
    await wait(400);
    await type('bars');
    await wait(100);
    await type('cafe');
    // The answer to the first "cafe" is what the person wants again: nothing else is asked.
    await act(async () => resolvers[0]!({ ok: true, items: [ITEM(5)] }));
    await wait(1000);
    expect(search.mock.calls.map((call) => call[0])).toEqual(['cafe']);
    expect(items()[0]).toContain('Place 5');
  });

  it('asks again for A when B was sent in between (A, B, A with B in flight)', async () => {
    const resolvers: Array<(answer: PlacesAnswer) => void> = [];
    search.mockImplementation(() => new Promise((resolve) => resolvers.push(resolve)));
    await open();
    await type('cafe');
    await wait(400);
    await type('bars');
    await act(async () => resolvers[0]!({ ok: true, items: [ITEM(5)] }));
    expect(search.mock.calls.map((call) => call[0])).toEqual(['cafe', 'bars']);
    await type('cafe');
    await act(async () => resolvers[1]!({ ok: true, items: [ITEM(6)] }));
    expect(search.mock.calls.map((call) => call[0])).toEqual(['cafe', 'bars', 'cafe']);
    await act(async () => resolvers[2]!({ ok: true, items: [ITEM(7)] }));
    expect(items()[0]).toContain('Place 7');
  });

  it('shows that it is looking or searching, in words, while a list loads', async () => {
    nearby.mockImplementation(() => new Promise(() => {}));
    await open();
    expect(state.container.querySelector('output')!.parentElement!.textContent).toContain(
      'FlashComposer.place.looking',
    );
    await type('cafe');
    expect(state.container.textContent).toContain('FlashComposer.place.searching');
    expect(state.container.querySelector('.visually-hidden output')).toBeNull();
  });

  it('shows only the answer to the newest question', async () => {
    let first: (answer: PlacesAnswer) => void = () => {};
    search.mockImplementationOnce(() => new Promise((resolve) => (first = resolve)));
    await open();
    await type('cafe');
    await wait(400);
    await type('cafes');
    await wait(400);
    await act(async () => first({ ok: true, items: [ITEM(1, { name: 'Stale' })] }));
    expect(state.container.textContent).not.toContain('Stale');
    expect(items()[0]).toContain('Place 9');
  });

  it('says it is unavailable when a lookup fails, and the label is still there', async () => {
    search.mockResolvedValue({ ok: false, why: 'unavailable' });
    await open();
    await type('Home');
    await wait(400);
    expect(state.container.textContent).toContain('FlashComposer.place.unavailable');
    const label = [...state.container.querySelectorAll('button')].find((b) =>
      b.textContent?.startsWith('FlashComposer.place.useLabel'),
    )!;
    await click(label);
    expect(calls.onLabel).toHaveBeenCalledWith('Home');
  });

  it('picks a place with one tap, and offers the typed text as a label only when there is some', async () => {
    await open();
    expect(
      [...state.container.querySelectorAll('button')].some((b) =>
        b.textContent?.includes('useLabel'),
      ),
    ).toBe(false);
    await click(state.container.querySelector('ul button')!);
    // The second argument is when the list arrived: a token lives from then, not from the tap.
    expect(calls.onPick).toHaveBeenCalledWith(ITEM(1), expect.any(Number));
    await type('  ');
    expect(
      [...state.container.querySelectorAll('button')].some((b) =>
        b.textContent?.includes('useLabel'),
      ),
    ).toBe(false);
  });

  it('draws a name as text, never as markup', async () => {
    nearby.mockResolvedValue({
      ok: true,
      items: [ITEM(1, { name: '<img src=x onerror=alert(1)>' })],
    });
    await open();
    expect(state.container.querySelector('ul img')).toBeNull();
    expect(state.container.querySelector('ul')!.textContent).toContain('<img src=x');
  });

  it('hides a kind it has no word for', async () => {
    nearby.mockResolvedValue({ ok: true, items: [ITEM(1, { kind: 'embassy', area: null })] });
    await open();
    expect(items()).toEqual(['Place 1']);
  });

  it('says there is nothing when nothing is found', async () => {
    nearby.mockResolvedValue({ ok: true, items: [] });
    await open();
    expect(state.container.textContent).toContain('FlashComposer.place.empty');
  });

  it('has a labelled search, a focused title, a close button and the OpenStreetMap credit as a safe link', async () => {
    await open();
    const label = state.container.querySelector(`label[for="${input().id}"]`);
    expect(label).not.toBeNull();
    expect(document.activeElement).toBe(state.container.querySelector('h2'));
    await click(
      [...state.container.querySelectorAll('button')].find(
        (b) => b.textContent === 'FlashComposer.stickers.close',
      )!,
    );
    expect(calls.onClose).toHaveBeenCalled();
    const link = state.container.querySelector<HTMLAnchorElement>(
      'a[href*="openstreetmap.org/copyright"]',
    )!;
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener noreferrer');
  });

  it('puts no button edge to edge', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync(
      `${process.cwd()}/src/components/swipe/composer/PlacePicker.module.css`,
      'utf8',
    );
    expect(css).not.toMatch(/^\s*width:\s*100%/m);
  });
});
