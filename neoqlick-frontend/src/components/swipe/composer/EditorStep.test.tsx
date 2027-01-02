// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlashFilter } from '@/lib/flash-composer/filters';
import type { PreparedPhoto } from '@/lib/flash-composer/photo-io';

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
      { rich: (key: string) => `${namespace}.${key}` },
    ),
}));
vi.mock('@/components/swipe/PhotoCropper', () => ({
  PhotoCropper: () => <div data-testid="cropper" />,
}));
vi.mock('@/lib/flash-composer/preview', () => ({
  drawFrame: () => true,
  workingWidth: () => 360,
}));
vi.mock('@/lib/flash-composer/overlay-canvas', async (original) => ({
  ...(await original<typeof import('@/lib/flash-composer/overlay-canvas')>()),
  createMeasurer: () => null,
  emojiMeasure: () => null,
}));

import { DEFAULT_TEXT_STYLE } from '@/lib/flash-composer/elements';
import { DEFAULT_BRUSH } from '@/lib/flash-composer/strokes';
import { EditorStep } from './EditorStep';
import { NO_PLACES } from './test-support';
import type { ElementsApi } from './useElementHistory';

const NO_ELEMENTS: ElementsApi = {
  elements: [],
  strokes: [],
  picture: { elements: [], strokes: [] },
  addStroke: () => {},
  canUndo: false,
  live: () => {},
  settle: () => {},
  commit: () => {},
  undo: () => {},
  reset: () => {},
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const photo = {
  url: 'blob:x',
  image: {},
  size: { width: 1080, height: 1920 },
} as unknown as PreparedPhoto;

function Editor(props: {
  filter: FlashFilter;
  onFilter: (f: FlashFilter) => void;
  say: (t: string) => void;
}) {
  return (
    <EditorStep
      photo={photo}
      view={{ zoom: 1, cx: 0.5, cy: 0.5 }}
      onView={() => {}}
      filter={props.filter}
      onFilter={props.onFilter}
      readable
      onRetake={() => {}}
      onClose={() => {}}
      onNext={() => {}}
      announce={props.say}
      elements={NO_ELEMENTS}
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

const picked: FlashFilter[] = [];
const said: string[] = [];
async function show(filter: FlashFilter) {
  await act(async () =>
    root.render(
      <Editor filter={filter} onFilter={(f) => picked.push(f)} say={(t) => said.push(t)} />,
    ),
  );
}
const stage = () => container.querySelector<HTMLElement>('[class*="stage"]')!;
const slider = () => container.querySelector<HTMLInputElement>('input[type=range]')!;

function stroke(from: [number, number], to: [number, number]) {
  const make = (type: string, [x, y]: [number, number]) =>
    new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
  return act(async () => {
    stage().dispatchEvent(make('pointerdown', from));
    stage().dispatchEvent(make('pointerup', to));
  });
}

beforeEach(() => {
  picked.length = 0;
  said.length = 0;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('changing the filter from the frame', () => {
  it('goes to the next filter on a swipe to the left and the one before on a swipe to the right', async () => {
    await show('WARM');
    await stroke([200, 300], [100, 305]);
    expect(picked).toEqual(['COOL']);
    await stroke([100, 300], [210, 296]);
    expect(picked).toEqual(['COOL', 'NONE']);
  });

  it('announces the name as the buttons do', async () => {
    await show('WARM');
    await stroke([200, 300], [100, 300]);
    expect(said).toEqual([
      'FlashComposer.editor.filterAnnounce {"filter":"FlashComposer.filters.COOL"}',
    ]);
  });

  it('ignores a short touch, a mostly vertical stroke, and the ends of the strip', async () => {
    await show('NONE');
    await stroke([200, 300], [190, 300]);
    await stroke([200, 300], [100, 420]);
    await stroke([100, 300], [200, 300]);
    expect(picked).toEqual([]);
    await show('NOIR');
    await stroke([200, 300], [100, 300]);
    expect(picked).toEqual([]);
  });

  it('is one slider for the keyboard and the screen reader, named and with the filter as its text', async () => {
    await show('MONO');
    expect(slider().getAttribute('aria-label')).toBe('FlashComposer.editor.stage');
    expect(slider().value).toBe('3');
    expect(slider().getAttribute('aria-valuetext')).toBe('FlashComposer.filters.MONO');
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(slider(), '4');
      slider().dispatchEvent(new Event('input', { bubbles: true }));
      slider().dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(picked).toEqual(['FADE']);
    expect(said).toHaveLength(1);
  });
});
