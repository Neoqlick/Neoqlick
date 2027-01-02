// @vitest-environment happy-dom
import { act, useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PreparedPhoto } from '@/lib/flash-composer/photo-io';

const draw = vi.hoisted(() => ({ covered: 0, canvas: true }));

vi.mock('next-intl', async () => (await import('./test-support')).intlMock);
vi.mock('@/components/swipe/PhotoCropper', () => ({ PhotoCropper: () => <div /> }));
vi.mock('@/lib/flash-composer/preview', () => ({ drawFrame: () => true, workingWidth: () => 360 }));
vi.mock('@/lib/flash-composer/overlay-canvas', async (original) => {
  const { halfEm } = await import('@/lib/flash-composer/test-elements');
  return {
    ...(await original<typeof import('@/lib/flash-composer/overlay-canvas')>()),
    createMeasurer: () => (draw.canvas ? halfEm : null),
    emojiMeasure: () => null,
    browserEnv: () => ({
      load: async () => true,
      draw: () => ({ covered: draw.covered, total: 1000, png: async () => new Blob(['x']) }),
    }),
  };
});

import { DEFAULT_TEXT_STYLE } from '@/lib/flash-composer/elements';
import { MAX_STROKES, UNDO_STEPS } from '@/lib/flash-composer/limits';
import { DEFAULT_BRUSH, type Brush, type Stroke } from '@/lib/flash-composer/strokes';
import { EditorStep } from './EditorStep';
import { click, key, mounted, NO_PLACES } from './test-support';
import { useElementHistory, type ElementsApi } from './useElementHistory';

const state = mounted();
const photo = { url: 'blob:x', image: {}, size: { width: 1080, height: 1920 } } as PreparedPhoto;
const T = (name: string) => `FlashComposer.${name}`;

const spies = {
  said: [] as string[],
  escape: { current: null as (() => boolean) | null },
  api: null as ElementsApi | null,
  brush: DEFAULT_BRUSH as Brush,
};

function Harness({ strokes = [] as readonly Stroke[], brush: first = DEFAULT_BRUSH as Brush }) {
  const elements = useElementHistory();
  const [brush, setBrush] = useState(first);
  useEffect(() => {
    spies.api = elements;
    spies.brush = brush;
  });
  const seeded = elements.strokes.length === 0 && strokes.length > 0 && !elements.canUndo;
  if (seeded) queueMicrotask(() => strokes.forEach((one) => elements.addStroke(one)));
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
      brush={brush}
      onBrush={setBrush}
      textStyle={DEFAULT_TEXT_STYLE}
      onTextStyle={() => {}}
      note={null}
      escapeRef={spies.escape}
      listMatches={async () => []}
      places={NO_PLACES}
    />
  );
}

const oldRect = HTMLElement.prototype.getBoundingClientRect;
beforeEach(() => {
  // The frame is 360 by 640 CSS px at the corner of the page.
  HTMLElement.prototype.getBoundingClientRect = function () {
    return {
      left: 0,
      top: 0,
      width: 360,
      height: 640,
      right: 360,
      bottom: 640,
      x: 0,
      y: 0,
    } as DOMRect;
  };
});
afterEach(() => {
  HTMLElement.prototype.getBoundingClientRect = oldRect;
});

async function show(
  props: Parameters<typeof Harness>[0] & { covered?: number; canvas?: boolean } = {},
) {
  spies.said.length = 0;
  spies.api = null;
  spies.escape.current = null;
  draw.covered = props.covered ?? 0;
  draw.canvas = props.canvas ?? true;
  await act(async () => state.root.render(<Harness {...props} />));
}
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 260))));
const named = (label: string) =>
  [...state.container.querySelectorAll<HTMLElement>('button')].find(
    (b) => b.getAttribute('aria-label') === label || b.textContent === label,
  )!;
const stage = () => state.container.querySelector<HTMLElement>('[class*="stage"]')!;
const strokes = () => spies.api!.strokes;

function pointer(
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'lostpointercapture',
  at: { x: number; y: number },
  who: { pointerId?: number; pointerType?: string; button?: number } = {},
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, {
    pointerId: who.pointerId ?? 1,
    pointerType: who.pointerType ?? 'touch',
    button: who.button ?? 0,
    clientX: at.x,
    clientY: at.y,
  });
  return act(async () => void stage().dispatchEvent(event));
}

/** One stroke by a pointer: down, a few moves, up. */
async function drag(points: { x: number; y: number }[], who?: Parameters<typeof pointer>[2]) {
  await pointer('pointerdown', points[0]!, who);
  for (const point of points.slice(1)) await pointer('pointermove', point, who);
  await pointer('pointerup', points.at(-1)!, who);
}
const LINE = [
  { x: 40, y: 100 },
  { x: 120, y: 160 },
  { x: 200, y: 140 },
  { x: 280, y: 300 },
];

async function open() {
  await click(named(T('editor.draw')));
}

describe('opening and closing drawing mode', () => {
  it('opens the tools in the dock and the strokes go to the frame, not to the filters', async () => {
    await show();
    expect(state.container.querySelector('[class*="drawTools"]')).toBeNull();
    await open();
    expect(state.container.querySelector('[class*="drawTools"]')).not.toBeNull();
    expect(stage().dataset.drawing).toBe('true');
    // The filter strip is replaced by the tools.
    expect(state.container.querySelector('[class*="filters"]')).toBeNull();
  });

  it('puts the focus on the first tool, and gives it back to the Draw button on Done', async () => {
    await show();
    await open();
    expect(document.activeElement?.textContent).toBe(T('draw.tools.pen'));
    await click(named(T('draw.done')));
    await act(async () => void (await new Promise((done) => setTimeout(done, 5))));
    expect(state.container.querySelector('[class*="drawTools"]')).toBeNull();
    expect(document.activeElement).toBe(named(T('editor.draw')));
  });

  it('closes on Escape with the strokes kept, and tells the composer it used the key', async () => {
    await show();
    await open();
    await drag(LINE);
    expect(strokes()).toHaveLength(1);
    let used = false;
    await act(async () => void (used = spies.escape.current!()));
    expect(used).toBe(true);
    expect(state.container.querySelector('[class*="drawTools"]')).toBeNull();
    expect(strokes()).toHaveLength(1);
  });

  it('leaves the text, emoji and time out of reach while drawing, and the top bar too', async () => {
    await show();
    await open();
    expect(state.container.querySelector('[class*="elements"]')?.hasAttribute('inert')).toBe(true);
    expect(state.container.querySelector('[class*="bar"]')?.hasAttribute('inert')).toBe(true);
    expect(stage().hasAttribute('inert')).toBe(false);
  });
});

describe('drawing a stroke', () => {
  it('keeps one stroke for a press, its moves and the release, as one step, and says so', async () => {
    await show();
    await open();
    await drag(LINE);
    expect(strokes()).toHaveLength(1);
    const [one] = strokes();
    expect(one).toMatchObject({ tool: 'pen', color: 'white', size: 'medium' });
    // Fractions of the 360 by 640 frame, simplified (the middle points are not all on a line).
    expect(one!.points[0]).toEqual([0.1111, 0.1563]);
    expect(one!.points.at(-1)).toEqual([0.7778, 0.4688]);
    expect(spies.said).toContain(T('editor.announce.stroke'));
    expect(spies.api!.canUndo).toBe(true);
    await click(named(T('editor.undo')));
    expect(strokes()).toHaveLength(0);
    expect(spies.said).toContain(T('editor.announce.undone'));
  });

  it('keeps a straight stroke as its two ends, and drops points that are too close to the last', async () => {
    await show();
    await open();
    const straight = Array.from({ length: 12 }, (_, n) => ({ x: 20 + n * 20, y: 100 + n * 10 }));
    // A few moves of under a pixel between two real ones are dropped too.
    await pointer('pointerdown', straight[0]!);
    for (const point of straight.slice(1)) {
      await pointer('pointermove', { x: point.x, y: point.y });
      await pointer('pointermove', { x: point.x + 0.2, y: point.y });
    }
    await pointer('pointerup', straight.at(-1)!);
    expect(strokes()).toHaveLength(1);
    expect(strokes()[0]!.points).toHaveLength(2);
  });

  it('draws the same with a mouse (the primary button), a finger and a pen', async () => {
    await show();
    await open();
    for (const pointerType of ['mouse', 'touch', 'pen']) {
      await drag(LINE, { pointerType, pointerId: 3 });
    }
    expect(strokes()).toHaveLength(3);
  });

  it('does not draw with the other buttons of a mouse', async () => {
    await show();
    await open();
    await drag(LINE, { pointerType: 'mouse', button: 2 });
    expect(strokes()).toHaveLength(0);
  });

  it('makes a tap a dot: a stroke of two equal points', async () => {
    await show();
    await open();
    await pointer('pointerdown', { x: 100, y: 100 });
    await pointer('pointerup', { x: 100, y: 100 });
    expect(strokes()).toHaveLength(1);
    expect(strokes()[0]!.points).toHaveLength(2);
    expect(strokes()[0]!.points[0]).toEqual(strokes()[0]!.points[1]);
  });

  it('draws nothing outside drawing mode: a press on the frame is for the elements and the filters', async () => {
    await show();
    await drag(LINE);
    expect(strokes()).toHaveLength(0);
  });

  it('uses the brush: a marker in coral, thick', async () => {
    await show({ brush: { tool: 'marker', color: 'coral', size: 'thick' } });
    await open();
    await drag(LINE);
    expect(strokes()[0]).toMatchObject({ tool: 'marker', color: 'coral', size: 'thick' });
  });
});

describe('palms, a second finger and a cancelled pointer', () => {
  it('ignores a second pointer while one stroke is open: it neither draws nor ends the stroke', async () => {
    await show();
    await open();
    await pointer('pointerdown', LINE[0]!, { pointerId: 1 });
    await pointer('pointermove', LINE[1]!, { pointerId: 1 });
    await pointer('pointerdown', { x: 300, y: 500 }, { pointerId: 2 });
    await pointer('pointermove', { x: 310, y: 520 }, { pointerId: 2 });
    await pointer('pointerup', { x: 310, y: 520 }, { pointerId: 2 });
    expect(strokes()).toHaveLength(0);
    await pointer('pointermove', LINE[3]!, { pointerId: 1 });
    await pointer('pointerup', LINE[3]!, { pointerId: 1 });
    expect(strokes()).toHaveLength(1);
    expect(strokes()[0]!.points.at(-1)).toEqual([0.7778, 0.4688]);
  });

  it('lets a pen take over from a finger: the finger’s stroke is dropped, the pen’s is kept', async () => {
    await show();
    await open();
    await pointer('pointerdown', LINE[0]!, { pointerId: 1, pointerType: 'touch' });
    await pointer('pointermove', LINE[1]!, { pointerId: 1, pointerType: 'touch' });
    await pointer('pointerdown', { x: 50, y: 400 }, { pointerId: 2, pointerType: 'pen' });
    await pointer('pointermove', { x: 150, y: 450 }, { pointerId: 2, pointerType: 'pen' });
    await pointer('pointerup', { x: 150, y: 450 }, { pointerId: 2, pointerType: 'pen' });
    // The finger lifts later: nothing more comes of it.
    await pointer('pointerup', LINE[1]!, { pointerId: 1, pointerType: 'touch' });
    expect(strokes()).toHaveLength(1);
    expect(strokes()[0]!.points[0]).toEqual([0.1389, 0.625]);
  });

  it('drops a stroke whose pointer is cancelled: nothing is added', async () => {
    await show();
    await open();
    await pointer('pointerdown', LINE[0]!);
    await pointer('pointermove', LINE[1]!);
    await pointer('pointercancel', LINE[1]!);
    expect(strokes()).toHaveLength(0);
    expect(spies.api!.canUndo).toBe(false);
    expect(spies.said).not.toContain(T('editor.announce.stroke'));
  });

  it('drops a stroke whose pointer capture is lost: nothing is added', async () => {
    await show();
    await open();
    await pointer('pointerdown', LINE[0]!);
    await pointer('pointermove', LINE[1]!);
    await pointer('lostpointercapture', LINE[1]!);
    await pointer('pointerup', LINE[1]!);
    expect(strokes()).toHaveLength(0);
    expect(spies.api!.canUndo).toBe(false);
  });

  it('keeps a stroke whose release closes it, though releasing the capture raises a lost capture at once', async () => {
    await show();
    await open();
    // Some engines raise it inside the call: by then the stroke must already be closed.
    stage().releasePointerCapture = () => {
      const lost = new Event('lostpointercapture', { bubbles: true });
      Object.assign(lost, { pointerId: 1, pointerType: 'touch', clientX: 0, clientY: 0 });
      stage().dispatchEvent(lost);
    };
    await drag(LINE);
    expect(strokes()).toHaveLength(1);
  });

  it('starts a new stroke when the same pointer presses again, and drops the stale one', async () => {
    await show();
    await open();
    await pointer('pointerdown', LINE[0]!);
    await pointer('pointermove', LINE[1]!);
    // The release never came. The same pointer presses again elsewhere.
    await pointer('pointerdown', { x: 50, y: 400 });
    await pointer('pointermove', { x: 150, y: 450 });
    await pointer('pointerup', { x: 150, y: 450 });
    expect(strokes()).toHaveLength(1);
    expect(strokes()[0]!.points[0]).toEqual([0.1389, 0.625]);
  });

  it('drops a stroke that is open when drawing mode ends', async () => {
    await show();
    await open();
    await pointer('pointerdown', LINE[0]!);
    await pointer('pointermove', LINE[1]!);
    await click(named(T('draw.done')));
    await pointer('pointerup', LINE[1]!);
    expect(strokes()).toHaveLength(0);
  });
});

describe('the meter and the limits', () => {
  it('lets the stroke that goes over be made, and blocks Next with the line', async () => {
    await show();
    await open();
    draw.covered = 340;
    await drag(LINE);
    expect(strokes()).toHaveLength(1);
    await settle();
    expect(state.container.querySelector('output[data-kind="over"]')).not.toBeNull();
    await click(named(T('draw.done')));
    expect(named(T('editor.next')).getAttribute('aria-disabled')).toBe('true');
  });

  it('starts no ink while the meter is full, says why, and still lets the eraser work', async () => {
    await show({
      strokes: [
        {
          id: 'a',
          ...DEFAULT_BRUSH,
          points: [
            [0, 0],
            [1, 1],
          ],
        },
      ],
      covered: 330,
    });
    // The strokes already there are what fills the meter.
    await settle();
    await open();
    await drag(LINE);
    expect(strokes()).toHaveLength(1);
    expect(spies.said).toContain(T('editor.announce.noRoom'));

    await click(named(T('draw.tools.eraser')));
    await drag(LINE);
    expect(strokes()).toHaveLength(2);
    expect(strokes()[1]).toMatchObject({ tool: 'eraser' });
    expect(spies.said).toContain(T('editor.announce.erased'));
  });

  it('starts no stroke at the limit of strokes, whatever the tool, and says to undo', async () => {
    const full = Array.from({ length: MAX_STROKES }, (_, n) => ({
      id: `s${n}`,
      ...DEFAULT_BRUSH,
      points: [
        [0.1, 0.1],
        [0.2, 0.2],
      ] as Stroke['points'],
    }));
    await show({ strokes: full.slice(0, 1) });
    await open();
    await act(async () => {
      for (const one of full.slice(1)) spies.api!.addStroke(one);
    });
    expect(strokes()).toHaveLength(MAX_STROKES);
    await drag(LINE);
    expect(strokes()).toHaveLength(MAX_STROKES);
    expect(spies.said).toContain(T('editor.announce.strokesLimit'));
    await click(named(T('draw.tools.eraser')));
    await drag(LINE);
    expect(strokes()).toHaveLength(MAX_STROKES);
    // Undo makes room again.
    await click(named(T('editor.undo')));
    await drag(LINE);
    expect(strokes()).toHaveLength(MAX_STROKES);
  });

  it('undoes up to 100 strokes with the one Undo button, not one more', async () => {
    await show();
    await open();
    await act(async () => {
      for (let n = 0; n < UNDO_STEPS + 5; n += 1) {
        spies.api!.addStroke({
          id: `s${n}`,
          ...DEFAULT_BRUSH,
          points: [
            [0, 0],
            [1, 1],
          ],
        });
      }
    });
    expect(strokes()).toHaveLength(UNDO_STEPS + 5);
    for (let n = 0; n < UNDO_STEPS; n += 1) await click(named(T('editor.undo')));
    expect(strokes()).toHaveLength(5);
    expect(named(T('editor.undo')).hasAttribute('disabled')).toBe(true);
  });
});

describe('Undo is one history with the text', () => {
  it('undoes a stroke and then the text that was added before it, in order', async () => {
    await show();
    await act(async () => {
      spies.api!.commit([
        {
          id: 't',
          kind: 'text',
          text: 'Hi',
          ...DEFAULT_TEXT_STYLE,
          x: 0.5,
          y: 0.5,
          scale: 1,
          rotation: 0,
        },
      ]);
    });
    await open();
    await drag(LINE);
    expect(spies.api!.elements).toHaveLength(1);
    await key(document.body, 'z', { ctrlKey: true });
    expect(strokes()).toHaveLength(0);
    expect(spies.api!.elements).toHaveLength(1);
    await key(document.body, 'z', { ctrlKey: true });
    expect(spies.api!.elements).toHaveLength(0);
  });
});

describe('what keyboard and screen reader users get', () => {
  it('says on screen and to a screen reader that drawing needs a pointer', async () => {
    await show();
    await open();
    expect(state.container.textContent).toContain(T('draw.hint'));
    const statement = [...state.container.querySelectorAll('p')].find(
      (p) => p.textContent === T('draw.statement'),
    )!;
    expect(statement.className).toContain('visually-hidden');
    // The tools are described by that statement.
    const tools = state.container.querySelector('fieldset[aria-describedby]')!;
    expect(tools.getAttribute('aria-describedby')).toBe(statement.id);
  });

  it('makes every tool, size and colour a real, named, pressed-or-not button', async () => {
    await show();
    await open();
    const panel = state.container.querySelector('[class*="drawTools"]')!;
    const buttons = [...panel.querySelectorAll('button')];
    // 4 tools, 12 colours, 3 sizes, Undo and Done.
    expect(buttons).toHaveLength(4 + 12 + 3 + 2);
    for (const button of buttons) {
      expect(button.getAttribute('type')).toBe('button');
      expect(
        button.getAttribute('aria-label') ?? button.textContent,
        'every button has a name',
      ).toBeTruthy();
    }
    expect(buttons.filter((b) => b.getAttribute('aria-pressed') === 'true')).toHaveLength(3);
  });

  it('hides the drawing canvas from assistive technology', async () => {
    await show({
      strokes: [
        {
          id: 'a',
          ...DEFAULT_BRUSH,
          points: [
            [0, 0],
            [1, 1],
          ],
        },
      ],
    });
    await settle();
    const canvas = state.container.querySelector('canvas[class*="drawing"]')!;
    expect(canvas.getAttribute('aria-hidden')).toBe('true');
  });

  it('hides the colours for the eraser and brings them back for the pen', async () => {
    await show();
    await open();
    expect(named(T('colors.white'))).toBeDefined();
    await click(named(T('draw.tools.eraser')));
    expect(spies.brush.tool).toBe('eraser');
    expect(state.container.querySelector('[aria-label="FlashComposer.colors.white"]')).toBeNull();
    await click(named(T('draw.tools.pen')));
    expect(named(T('colors.white'))).toBeDefined();
  });

  it('cannot open drawing where the browser has no 2D canvas, and says so', async () => {
    await show({ canvas: false });
    expect(named(T('editor.draw')).getAttribute('aria-disabled')).toBe('true');
    await open();
    expect(state.container.querySelector('[class*="drawTools"]')).toBeNull();
    expect(state.container.textContent).toContain(T('editor.noCanvas'));
  });
});
