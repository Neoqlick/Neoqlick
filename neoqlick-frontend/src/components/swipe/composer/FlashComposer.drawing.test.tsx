// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverlayResult } from '@/lib/flash-composer/overlay';
import type { UploadResult } from '@/lib/flash-composer/upload';

const spy = vi.hoisted(() => ({
  sends: [] as { form: FormData; resolve: (result: UploadResult) => void }[],
  overlay: {
    kind: 'ok',
    blob: new Blob(['png'], { type: 'image/png' }),
  } as unknown as OverlayResult,
  rendered: 0,
  strokes: [] as readonly unknown[],
}));

vi.mock('next-intl', async () => (await import('./test-support')).intlMock);
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('./CameraStep', () => ({
  CameraStep: ({ onPicked }: { onPicked: (file: File) => void }) => (
    <button
      type="button"
      onClick={() => onPicked(new File(['x'], 'a.jpg', { type: 'image/jpeg' }))}
    >
      pick
    </button>
  ),
}));
vi.mock('./EditorStep', async () => {
  const { textBox, emojiBox } = await import('@/lib/flash-composer/test-elements');
  return {
    EditorStep: ({
      onNext,
      onRetake,
      elements,
      note,
      announce,
    }: {
      onNext: () => void;
      onRetake: () => void;
      elements: {
        elements: readonly unknown[];
        strokes: readonly unknown[];
        commit: (next: readonly unknown[]) => void;
        addStroke: (stroke: unknown) => void;
      };
      note: { kind: string } | null;
      announce: (text: string) => void;
    }) => (
      <>
        <button type="button" onClick={onNext}>
          next
        </button>
        <button type="button" onClick={onRetake}>
          retake
        </button>
        <button
          type="button"
          onClick={() => elements.commit([...elements.elements, textBox({ text: 'Hello world' })])}
        >
          add text
        </button>
        <button
          type="button"
          onClick={() =>
            elements.addStroke({
              id: `s${elements.strokes.length}`,
              tool: 'pen',
              color: 'white',
              size: 'medium',
              points: [
                [0.1, 0.1],
                [0.9, 0.9],
              ],
            })
          }
        >
          add stroke
        </button>
        <button type="button" onClick={() => announce('The same words')}>
          say
        </button>
        <output data-testid="strokes">{elements.strokes.length}</output>
        <button
          type="button"
          onClick={() => elements.commit([...elements.elements, emojiBox({ id: 'e2' })])}
        >
          add emoji
        </button>
        <output data-testid="count">{elements.elements.length}</output>
        <output data-testid="note">{note?.kind ?? ''}</output>
      </>
    ),
  };
});
vi.mock('@/lib/flash-composer/photo-io', () => ({
  PhotoError: class extends Error {},
  readbackWorks: () => true,
  adoptPhoto: async () => ({}),
  preparePhoto: async () => ({
    blob: new Blob(['x']),
    url: 'blob:p',
    image: {},
    size: { width: 1080, height: 1920 },
  }),
  releasePhoto: () => {},
}));
vi.mock('@/lib/flash-composer/overlay-canvas', async (original) => ({
  ...(await original<typeof import('@/lib/flash-composer/overlay-canvas')>()),
  readFamilies: () => ({ display: 'x', body: 'x', mono: 'x' }),
  createMeasurer: () => ({ width: () => 1, vertical: () => ({ ascent: 1, descent: 1 }) }),
  canDrawOverlay: () => true,
  browserEnv: () => ({}),
}));
vi.mock('@/lib/flash-composer/overlay', async (original) => ({
  ...(await original<typeof import('@/lib/flash-composer/overlay')>()),
  renderOverlay: async (_elements: unknown, _env: unknown, strokes: readonly unknown[]) => {
    spy.rendered += 1;
    spy.strokes = strokes;
    return spy.overlay;
  },
}));
vi.mock('@/lib/flash-composer/upload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/flash-composer/upload')>()),
  sendFlash: (_path: string, form: FormData) => {
    let resolve!: (result: UploadResult) => void;
    const done = new Promise<UploadResult>((r) => (resolve = r));
    spy.sends.push({ form, resolve });
    return { done, cancel: () => resolve({ kind: 'aborted' }) };
  },
}));
vi.mock('@/lib/flash-composer/history', () => ({
  unwind: (_depth: number, _env: unknown, then: () => void) => then(),
}));

import { FlashComposer } from './FlashComposer';
import { NO_PLACES } from './test-support';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const back = vi.fn();

const button = (label: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent === label)!;
const press = (label: string) => act(async () => button(label).click());
const alt = () => container.querySelector<HTMLTextAreaElement>('textarea')!;
const strokesCount = () => container.querySelector('[data-testid="strokes"]')!.textContent;
const note = () => container.querySelector('[data-testid="note"]')!.textContent;
const submit = () => button('FlashComposer.share.submit');
/** The description is in the Options sheet: opens it (it stays open until `closeSheet`). */
const openOptions = () =>
  act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="FlashComposer.share.options"]')!
      .click(),
  );
const closeSheet = () =>
  act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        'dialog dialog[open] button[aria-label="FlashComposer.close"]',
      )!
      .click(),
  );

async function toEditor() {
  await act(async () =>
    root.render(
      <FlashComposer
        uploadPath="/es/swipe/api/flash"
        deckHref="/es/swipe/deck"
        viewerBase="/es/swipe/flash"
        completeHref="/es/swipe/deck"
        listMine={async () => []}
        listMatches={async () => []}
        places={NO_PLACES}
      />,
    ),
  );
  await press('pick');
  await act(async () => {});
}

beforeEach(() => {
  spy.sends = [];
  spy.rendered = 0;
  spy.strokes = [];
  spy.overlay = {
    kind: 'ok',
    blob: new Blob(['png'], { type: 'image/png' }),
  } as unknown as OverlayResult;
  back.mockReset();
  // Back from Share goes to the editor: the entry below carries the editor's index.
  vi.spyOn(window.history, 'back').mockImplementation(() => {
    back();
    window.history.replaceState({ flash: 1 }, '');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    value: function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    },
    configurable: true,
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    value: function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    },
    configurable: true,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  delete (HTMLDialogElement.prototype as { showModal?: unknown }).showModal;
  delete (HTMLDialogElement.prototype as { close?: unknown }).close;
});

describe('what goes to the API with a drawing', () => {
  it('sends an overlay for strokes alone, with the strokes drawn, and no texts', async () => {
    await toEditor();
    await press('add stroke');
    await press('next');
    await act(async () => submit().click());
    expect(spy.rendered).toBe(1);
    expect(spy.strokes).toHaveLength(1);
    const form = spy.sends[0]!.form;
    expect((form.get('overlay') as Blob).type).toBe('image/png');
    expect(form.has('texts')).toBe(false);
    expect(form.has('altText')).toBe(false);
  });

  it('draws the strokes and the elements in one overlay, and the text still pre-fills the description', async () => {
    await toEditor();
    await press('add stroke');
    await press('add text');
    await press('next');
    await openOptions();
    expect(alt().value).toBe('Hello world');
    await closeSheet();
    await act(async () => submit().click());
    expect(spy.rendered).toBe(1);
    expect(spy.strokes).toHaveLength(1);
    expect(JSON.parse(spy.sends[0]!.form.get('texts') as string)).toEqual(['Hello world']);
  });

  it('sends nothing of a drawing when there is none', async () => {
    await toEditor();
    await press('next');
    await act(async () => submit().click());
    expect(spy.rendered).toBe(0);
    expect(spy.sends[0]!.form.has('overlay')).toBe(false);
  });
});

describe('a refused publish keeps the strokes', () => {
  it.each(['over', 'tooBig', 'failed'] as const)(
    'with %s from the overlay: nothing is sent, back in the editor, the strokes are there',
    async (kind) => {
      spy.overlay = (kind === 'tooBig'
        ? { kind, bytes: 4_000_000 }
        : { kind }) as unknown as OverlayResult;
      await toEditor();
      await press('add stroke');
      await press('add stroke');
      await press('next');
      await act(async () => submit().click());
      expect(spy.sends).toHaveLength(0);
      expect(back).toHaveBeenCalledTimes(1);
      expect(strokesCount()).toBe('2');
      expect(note()).toBe(kind);
    },
  );

  it('with a refusal by the API: the strokes stay and the overlay is drawn again at the next try', async () => {
    await toEditor();
    await press('add stroke');
    await press('next');
    await act(async () => submit().click());
    await act(async () =>
      spy.sends[0]!.resolve({
        kind: 'refused',
        status: 400,
        code: 'OVERLAY_INVALID',
        retryAfter: undefined,
      }),
    );
    await act(async () => window.history.back());
    expect(strokesCount()).toBe('1');
    await press('next');
    await act(async () => submit().click());
    expect(spy.rendered).toBe(2);
    expect(spy.strokes).toHaveLength(1);
  });
});

describe('leaving with strokes', () => {
  const asking = () =>
    container.querySelector('dialog[aria-labelledby="flash-discard-title"]')!.hasAttribute('open');

  it('asks before Retake when the strokes are the only edit, and keeps them on Keep editing', async () => {
    await toEditor();
    await press('add stroke');
    await press('retake');
    expect(asking()).toBe(true);
    await press('FlashComposer.discard.keep');
    expect(asking()).toBe(false);
    expect(strokesCount()).toBe('1');
  });

  it('drops the strokes with a discarded photo, so the next one starts clean', async () => {
    await toEditor();
    await press('add stroke');
    await press('retake');
    await press('FlashComposer.discard.discard');
    await press('pick');
    await act(async () => {});
    expect(strokesCount()).toBe('0');
  });
});

describe('what is announced', () => {
  const region = () => container.querySelector('output[aria-live]')!;

  it('says the same words again when they come again: each announcement is a new node', async () => {
    await toEditor();
    await press('say');
    expect(region().textContent).toBe('The same words');
    const first = region().querySelector('span');
    const changes: MutationRecord[] = [];
    const watch = new MutationObserver((records) => changes.push(...records));
    watch.observe(region(), { childList: true, subtree: true, characterData: true });
    await press('say');
    // Take what the observer has not delivered yet.
    changes.push(...watch.takeRecords());
    watch.disconnect();
    expect(region().textContent).toBe('The same words');
    expect(region().querySelector('span')).not.toBe(first);
    expect(changes.some((record) => record.addedNodes.length > 0)).toBe(true);
  });

  it('starts a new step with an empty live region', async () => {
    await toEditor();
    await press('say');
    await press('next');
    expect(region().textContent).toBe('');
  });
});
