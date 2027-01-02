// @vitest-environment happy-dom
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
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
import { DEFAULT_BRUSH } from '@/lib/flash-composer/strokes';
import { MAX_ELEMENTS, MAX_TEXT_BOXES } from '@/lib/flash-composer/limits';
import { EditorStep } from './EditorStep';
import { click, key, mounted, NO_PLACES } from './test-support';
import { useElementHistory } from './useElementHistory';

const state = mounted();
const photo = { url: 'blob:x', image: {}, size: { width: 1080, height: 1920 } } as PreparedPhoto;
const T = (name: string) => `FlashComposer.${name}`;

const spies = { next: vi.fn(), said: [] as string[] };

function Harness({
  initial = [] as Parameters<ReturnType<typeof useElementHistory>['commit']>[0],
}) {
  const elements = useElementHistory();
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
      onNext={spies.next}
      announce={(text) => spies.said.push(text)}
      elements={elements}
      brush={DEFAULT_BRUSH}
      onBrush={() => {}}
      textStyle={DEFAULT_TEXT_STYLE}
      onTextStyle={() => {}}
      note={null}
      escapeRef={{ current: null }}
      listMatches={async () => []}
      places={NO_PLACES}
    />
  );
}

async function show(initial?: Parameters<typeof Harness>[0]['initial']) {
  spies.next.mockReset();
  spies.said.length = 0;
  draw.covered = 0;
  draw.canvas = true;
  await act(async () => state.root.render(<Harness initial={initial} />));
}
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 260))));
const named = (label: string) =>
  [...state.container.querySelectorAll<HTMLElement>('button')].find(
    (b) => b.getAttribute('aria-label') === label || b.textContent === label,
  )!;
const elementButtons = () => [
  ...state.container.querySelectorAll<HTMLElement>('[data-element-id]'),
];
async function typeText(value: string) {
  await click(named(T('editor.addText')));
  const field = state.container.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      field,
      value,
    );
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click(named(T('text.done')));
}

describe('adding a text', () => {
  it('opens the layer, puts the typed text on the frame, selected, and says so', async () => {
    await show();
    await typeText('Hello');
    expect(state.container.querySelector('textarea')).toBeNull();
    expect(elementButtons().map((b) => b.getAttribute('aria-label'))).toEqual([
      `${T('editor.element.text')} {"text":"Hello"}`,
    ]);
    expect(elementButtons()[0]!.dataset.selected).toBe('true');
    expect(spies.said).toContain(T('editor.announce.textAdded'));
    expect(document.activeElement).toBe(elementButtons()[0]);
  });

  it('adds nothing for a text left empty or blank', async () => {
    await show();
    await typeText('   \n ');
    expect(elementButtons()).toHaveLength(0);
    expect(spies.said).toContain(T('editor.announce.nothingAdded'));
  });

  it('puts the layer over a frame that nobody can reach: the rest is inert while it is open', async () => {
    await show();
    await click(named(T('editor.addText')));
    expect(state.container.querySelector('[class*="stage"]')?.hasAttribute('inert')).toBe(true);
    expect(state.container.querySelector('[class*="dock"]')?.hasAttribute('inert')).toBe(true);
  });

  it('edits a text again from Enter on it, and deletes it when it is emptied', async () => {
    await show();
    await typeText('First');
    await key(elementButtons()[0]!, 'Enter');
    const field = state.container.querySelector('textarea')!;
    expect(field.value).toBe('First');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(named(T('text.done')));
    expect(elementButtons()).toHaveLength(0);
    expect(spies.said).toContain(T('editor.announce.deleted'));
    await click(named(T('editor.undo')));
    expect(elementButtons()).toHaveLength(1);
  });

  it('says why there is no eleventh text box', async () => {
    const texts = Array.from({ length: MAX_TEXT_BOXES }, (_, at) => ({
      id: `t${at}`,
      kind: 'text' as const,
      text: `n${at}`,
      font: 'display700' as const,
      color: 'white' as const,
      background: 'none' as const,
      align: 'center' as const,
      x: 0.5,
      y: 0.1 + at * 0.08,
      scale: 1,
      rotation: 0,
    }));
    await show(texts);
    await settle();
    await click(named(T('editor.addText')));
    expect(state.container.querySelector('textarea')).toBeNull();
    expect(spies.said).toContain(`${T('editor.textLimit')} {"max":${MAX_TEXT_BOXES}}`);
    expect(MAX_ELEMENTS).toBeGreaterThan(MAX_TEXT_BOXES);
  });
});

describe('adding an emoji', () => {
  it('opens the tray, adds the pick on the frame and closes the tray', async () => {
    await show();
    await click(named(T('editor.addSticker')));
    await click(
      [...state.container.querySelectorAll<HTMLElement>('fieldset button')].find((b) =>
        b.className.includes('emojiChoice'),
      )!,
    );
    expect(elementButtons()).toHaveLength(1);
    expect(elementButtons()[0]!.dataset.kind).toBe('emoji');
    expect(state.container.querySelector('[class*="tray"]')).toBeNull();
    expect(spies.said).toContain(T('editor.announce.emojiAdded'));
  });
});

describe('undo and delete', () => {
  it('undoes the last change with the button and with Ctrl or Cmd with Z', async () => {
    await show();
    await typeText('One');
    await typeText('Two');
    expect(elementButtons()).toHaveLength(2);
    await click(named(T('editor.undo')));
    expect(elementButtons()).toHaveLength(1);
    await key(document.body, 'z', { ctrlKey: true });
    expect(elementButtons()).toHaveLength(0);
    expect(named(T('editor.undo')).hasAttribute('disabled')).toBe(true);
  });

  it('deletes with the Delete key, moves the focus on, and the undo brings it back', async () => {
    await show();
    await typeText('One');
    await typeText('Two');
    await key(elementButtons()[0]!, 'Delete');
    expect(elementButtons()).toHaveLength(1);
    expect(document.activeElement).toBe(elementButtons()[0]);
    expect(spies.said).toContain(T('editor.announce.deleted'));
    await click(named(T('editor.undo')));
    expect(elementButtons()).toHaveLength(2);
  });

  it('moves a selected element with the arrows, as one undo step for a run of presses', async () => {
    await show();
    await typeText('One');
    const before = elementButtons()[0]!.style.left;
    await key(elementButtons()[0]!, 'ArrowRight');
    await key(elementButtons()[0]!, 'ArrowRight');
    expect(elementButtons()[0]!.style.left).not.toBe(before);
    await click(named(T('editor.undo')));
    expect(elementButtons()[0]!.style.left).toBe(before);
  });

  it('opens the Adjust panel for the selected element, and not without one', async () => {
    await show();
    expect(named(T('editor.adjust')).hasAttribute('disabled')).toBe(true);
    await typeText('One');
    await click(named(T('editor.adjust')));
    expect(state.container.querySelector('[class*="tray"]')?.getAttribute('aria-label')).toBe(
      T('adjust.title'),
    );
  });
});

describe('the meter', () => {
  it('blocks Next above the limit, says why, and lets it pass at exactly the limit', async () => {
    await show();
    await typeText('Big');
    draw.covered = 340;
    await typeText('More');
    await settle();
    const next = named(T('editor.next'));
    expect(next.getAttribute('aria-disabled')).toBe('true');
    await click(next);
    expect(spies.next).not.toHaveBeenCalled();
    expect(spies.said).toContain(T('editor.overlay.over'));
    expect(state.container.querySelector('output[data-kind="over"]')).not.toBeNull();

    // Undo is the way back from over the limit: exactly 33 % is allowed.
    draw.covered = 330;
    await click(named(T('editor.undo')));
    await settle();
    expect(state.container.querySelector('output[data-kind="over"]')).toBeNull();
    expect(named(T('editor.next')).hasAttribute('aria-disabled')).toBe(false);
    await click(named(T('editor.next')));
    expect(spies.next).toHaveBeenCalledTimes(1);
  });

  it('says aloud when the Flash is full and when it is over, once each, without a press', async () => {
    await show();
    await typeText('Big');
    draw.covered = 330;
    await typeText('Fill');
    await settle();
    expect(spies.said.filter((text) => text === T('editor.overlay.full'))).toHaveLength(1);
    // A move that makes it cover more: over, said once as well.
    draw.covered = 340;
    await key(elementButtons()[0]!, 'ArrowRight');
    await settle();
    expect(spies.said.filter((text) => text === T('editor.overlay.over'))).toHaveLength(1);
    expect(spies.said.filter((text) => text === T('editor.overlay.full'))).toHaveLength(1);
  });

  it('stops new text and stickers when full, but undo goes on', async () => {
    await show();
    await typeText('Big');
    draw.covered = 330;
    await typeText('Fill');
    await settle();
    await click(named(T('editor.addText')));
    expect(state.container.querySelector('textarea')).toBeNull();
    expect(spies.said).toContain(T('editor.meterFull'));
    // The tray still opens: a poll, a question, a slider and a mention draw nothing into the
    // overlay, so they need none of its room. Only the emoji and the time are turned off.
    await click(named(T('editor.addSticker')));
    expect(state.container.querySelector('[class*="tray"]')).not.toBeNull();
    expect(state.container.textContent).toContain(T('stickers.ask.poll'));
    expect(named(T('editor.undo')).hasAttribute('disabled')).toBe(false);
  });

  it('shows the share of the limit used, as a native meter for a screen reader', async () => {
    await show();
    await typeText('Hi');
    draw.covered = 165;
    await typeText('More');
    await settle();
    expect(state.container.querySelector('meter')?.getAttribute('value')).toBe('50');
  });
});

describe('a device with no 2D canvas', () => {
  it('turns the text and sticker tools off with a note, and leaves Next working', async () => {
    await show();
    draw.canvas = false;
    await act(async () => state.root.render(<Harness />));
    // The tools are decided when the editor mounts: mount it again without a canvas.
    await act(async () => state.root.render(null));
    await act(async () => state.root.render(<Harness />));
    expect(state.container.textContent).toContain(T('editor.noCanvas'));
    expect(named(T('editor.addText')).getAttribute('aria-disabled')).toBe('true');
    await click(named(T('editor.addText')));
    expect(state.container.querySelector('textarea')).toBeNull();
    await click(named(T('editor.next')));
    expect(spies.next).toHaveBeenCalled();
  });
});
