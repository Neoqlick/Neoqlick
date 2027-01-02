// @vitest-environment happy-dom
import { act, useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PreparedPhoto } from '@/lib/flash-composer/photo-io';

const env = vi.hoisted(() => ({ loaded: [] as unknown[][] }));

vi.mock('next-intl', async () => (await import('./test-support')).intlMock);
vi.mock('@/components/swipe/PhotoCropper', () => ({ PhotoCropper: () => <div /> }));
vi.mock('@/lib/flash-composer/preview', () => ({ drawFrame: () => true, workingWidth: () => 360 }));
vi.mock('@/lib/flash-composer/overlay-canvas', async (original) => {
  const { halfEm } = await import('@/lib/flash-composer/test-elements');
  return {
    ...(await original<typeof import('@/lib/flash-composer/overlay-canvas')>()),
    createMeasurer: () => halfEm,
    emojiMeasure: () => null,
    browserEnv: () => ({
      load: async (elements: unknown[]) => {
        env.loaded.push(elements);
        return true;
      },
      draw: () => ({ covered: 0, total: 1000, png: async () => new Blob(['x']) }),
    }),
  };
});

import { DEFAULT_TEXT_STYLE, type FlashElement } from '@/lib/flash-composer/elements';
import { DEFAULT_BRUSH } from '@/lib/flash-composer/strokes';
import { EditorStep } from './EditorStep';
import { click, mounted, NO_PLACES } from './test-support';
import { useElementHistory } from './useElementHistory';

const state = mounted();
const hit = { token: 'tok1', name: 'Cafe Sol', kind: 'cafe', area: 'Madrid' };
const other = { token: 'tok2', name: 'Bar Luna', kind: 'bar', area: null };
const lookups = {
  nearby: vi.fn(async () => ({ ok: true as const, items: [hit, other] })),
  search: NO_PLACES.search,
};
const getCurrentPosition = vi.fn(
  (ok: (p: { coords: { latitude: number; longitude: number } }) => void) => {
    ok({ coords: { latitude: 40.41683, longitude: -3.70379 } });
  },
);
const photo = { url: 'blob:x', image: {}, size: { width: 1080, height: 1920 } } as PreparedPhoto;
const T = (name: string) => `FlashComposer.${name}`;
const spies = {
  said: [] as string[],
  current: [] as readonly FlashElement[],
  escape: { current: null as (() => boolean) | null },
};
let matches: () => Promise<string[] | null> = async () => [];

function Harness({ initial = [] as FlashElement[] }) {
  const elements = useElementHistory();
  useEffect(() => {
    spies.current = elements.elements;
  });
  const seeded = elements.elements.length === 0 && initial.length > 0 && !elements.canUndo;
  if (seeded) queueMicrotask(() => elements.commit(initial));
  return (
    <EditorStep
      photo={photo}
      view={{ zoom: 1, cx: 0.5, cy: 0.5 }}
      onView={() => {}}
      filter="NONE"
      onFilter={() => {}}
      readable
      onRetake={() => {}}
      onClose={() => {}}
      onNext={() => {}}
      announce={(text) => spies.said.push(text)}
      elements={elements}
      brush={DEFAULT_BRUSH}
      onBrush={() => {}}
      textStyle={DEFAULT_TEXT_STYLE}
      onTextStyle={() => {}}
      note={null}
      escapeRef={spies.escape}
      listMatches={() => matches()}
      places={lookups}
    />
  );
}

async function show(initial?: FlashElement[]) {
  spies.said.length = 0;
  env.loaded.length = 0;
  matches = async () => [];
  await act(async () => state.root.render(<Harness initial={initial} />));
}
const named = (label: string) =>
  [...state.container.querySelectorAll<HTMLElement>('button')].find(
    (b) => b.getAttribute('aria-label') === label || b.textContent === label,
  )!;
const elementButtons = () => [
  ...state.container.querySelectorAll<HTMLElement>('[data-element-id]'),
];
const names = () => elementButtons().map((button) => button.getAttribute('aria-label'));
const placeTab = () => named(T('stickers.tabs.place'));
const openPlace = async () => {
  await click(named(T('editor.addSticker')));
  await click(placeTab());
};
const pick = (name: string) =>
  [...state.container.querySelectorAll<HTMLElement>('ul button')].find((b) =>
    b.textContent?.startsWith(name),
  )!;

beforeEach(() => {
  getCurrentPosition.mockClear();
  lookups.nearby.mockClear();
  Object.defineProperty(navigator, 'geolocation', {
    value: { getCurrentPosition },
    configurable: true,
  });
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
});

describe('the Location sticker in the editor', () => {
  it('asks the browser for nothing on load or on opening the tray, only on the tap on Location', async () => {
    await show();
    await click(named(T('editor.addSticker')));
    expect(getCurrentPosition).not.toHaveBeenCalled();
    await click(placeTab());
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
  });

  it('looks up the places with the position rounded to three decimals, and nothing finer', async () => {
    await show();
    await openPlace();
    expect(lookups.nearby).toHaveBeenCalledWith({ lat: 40.417, lon: -3.704 });
    expect(JSON.stringify(lookups.nearby.mock.calls)).not.toMatch(/40\.4168|3\.7037/);
  });

  it('puts a place on the photo with one tap, closes the sheet and says so', async () => {
    await show();
    await openPlace();
    await click(pick('Cafe Sol'));
    expect(state.container.querySelector('section[aria-labelledby$="-title"]')).toBeNull();
    expect(names()).toEqual([
      `${T('editor.element.place')} ${JSON.stringify({ name: 'Cafe Sol' })}`,
    ]);
    expect(spies.said.at(-1)).toContain('placeAdded');
  });

  it('keeps one place per Flash: a second pick replaces the first where it was', async () => {
    await show();
    await openPlace();
    await click(pick('Cafe Sol'));
    await openPlace();
    await click(pick('Bar Luna'));
    expect(names()).toHaveLength(1);
    expect(names()[0]).toContain('Bar Luna');
  });

  it('asks again on a new opening: the position is not kept between sheets', async () => {
    await show();
    await openPlace();
    await click(named(T('stickers.close')));
    await openPlace();
    expect(getCurrentPosition).toHaveBeenCalledTimes(2);
  });

  it('is never the sticker of a refused position: the search and the label still work', async () => {
    getCurrentPosition.mockImplementationOnce(((_: unknown, fail: () => void) => fail()) as never);
    await show();
    await openPlace();
    expect(lookups.nearby).not.toHaveBeenCalled();
    expect(state.container.textContent).toContain('place.off');
  });

  it('keeps the time the list arrived as the token’s start, not the time of the tap', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2027-01-02T10:00:00Z'));
      await show();
      await openPlace();
      const arrived = Date.now();
      vi.setSystemTime(new Date('2027-01-02T10:20:00Z'));
      await click(pick('Cafe Sol'));
      const placed = spies.current.find((element) => element.kind === 'place');
      expect(placed?.kind === 'place' && placed.choice).toEqual({
        kind: 'token',
        token: 'tok1',
        issuedAt: arrived,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('disables the sticker button of a full picture that has no place, and announces the limit', async () => {
    const full = Array.from({ length: 30 }, (_, at) => ({
      id: `t${at}`,
      kind: 'emoji' as const,
      glyph: '🔥',
      x: 0.1 + at * 0.02,
      y: 0.1,
      scale: 1,
      rotation: 0,
    }));
    await show(full as unknown as FlashElement[]);
    const add = named(T('editor.addSticker'));
    expect(add.getAttribute('aria-disabled')).toBe('true');
    await click(add);
    expect(getCurrentPosition).not.toHaveBeenCalled();
    expect(spies.said.at(-1)).toContain('editor.elementsLimit');
  });

  it('lets the place of a full picture be replaced', async () => {
    const emoji = Array.from({ length: 29 }, (_, at) => ({
      id: `t${at}`,
      kind: 'emoji' as const,
      glyph: '🔥',
      x: 0.1 + at * 0.02,
      y: 0.1,
      scale: 1,
      rotation: 0,
    }));
    const placed = {
      id: 'pl',
      kind: 'place' as const,
      choice: { kind: 'label' as const, text: 'Home' },
      name: 'Home',
      x: 0.5,
      y: 0.78,
      scale: 1,
      rotation: 0,
    };
    await show([...emoji, placed] as unknown as FlashElement[]);
    const add = named(T('editor.addSticker'));
    expect(add.getAttribute('aria-disabled')).toBeNull();
    // Full, with a place: the button goes straight to Location, to put another in its spot.
    await click(add);
    await click(pick('Cafe Sol'));
    expect(names().filter((name) => name?.includes('editor.element.place'))).toHaveLength(1);
    expect(names().join()).toContain('Cafe Sol');
  });

  it('gives the focus back to the sticker button when Location is closed on a full picture', async () => {
    vi.useFakeTimers();
    try {
      const emoji = Array.from({ length: 29 }, (_, at) => ({
        id: `t${at}`,
        kind: 'emoji' as const,
        glyph: '🔥',
        x: 0.1 + at * 0.02,
        y: 0.1,
        scale: 1,
        rotation: 0,
      }));
      const placed = {
        id: 'pl',
        kind: 'place' as const,
        choice: { kind: 'label' as const, text: 'Home' },
        name: 'Home',
        x: 0.5,
        y: 0.78,
        scale: 1,
        rotation: 0,
      };
      await show([...emoji, placed] as unknown as FlashElement[]);
      const add = named(T('editor.addSticker'));
      add.focus();
      await click(add);
      expect(state.container.querySelector('input[type="search"]')).not.toBeNull();
      await act(async () => {
        spies.escape.current?.();
      });
      await act(async () => {
        vi.advanceTimersByTime(10);
      });
      expect(document.activeElement).toBe(named(T('editor.addSticker')));
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes on Escape and forgets the position', async () => {
    await show();
    await openPlace();
    await act(async () => {
      spies.escape.current?.();
    });
    expect(state.container.querySelector('input[type="search"]')).toBeNull();
  });
});
