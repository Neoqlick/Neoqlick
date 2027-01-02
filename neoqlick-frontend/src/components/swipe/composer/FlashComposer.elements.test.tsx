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
    }: {
      onNext: () => void;
      onRetake: () => void;
      elements: { elements: readonly unknown[]; commit: (next: readonly unknown[]) => void };
      note: { kind: string } | null;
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
  renderOverlay: async () => {
    spy.rendered += 1;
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
const count = () => container.querySelector('[data-testid="count"]')!.textContent;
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

describe('what goes to the API with the elements', () => {
  it('sends the overlay as a PNG and the texts as one JSON array, and fills the description', async () => {
    await toEditor();
    await press('add text');
    await press('add emoji');
    await press('next');
    await openOptions();
    expect(alt().value).toBe('Hello world');
    await closeSheet();
    await act(async () => submit().click());
    expect(spy.rendered).toBe(1);
    const form = spy.sends[0]!.form;
    expect((form.get('overlay') as Blob).type).toBe('image/png');
    expect(JSON.parse(form.get('texts') as string)).toEqual(['Hello world']);
    expect(form.get('altText')).toBe('Hello world');
  });

  it('sends no overlay and no texts for a Flash with none, and draws nothing', async () => {
    await toEditor();
    await press('next');
    await act(async () => submit().click());
    expect(spy.rendered).toBe(0);
    expect([...spy.sends[0]!.form.keys()].sort()).toEqual(['audience', 'crop', 'file', 'viewMode']);
  });

  it('sends the overlay but no texts when there are only emoji', async () => {
    await toEditor();
    await press('add emoji');
    await press('next');
    await act(async () => submit().click());
    const form = spy.sends[0]!.form;
    expect(form.has('overlay')).toBe(true);
    expect(form.has('texts')).toBe(false);
    expect(form.has('altText')).toBe(false);
  });

  it('keeps what the person typed in the description, not the pre-fill', async () => {
    await toEditor();
    await press('add text');
    await press('next');
    await openOptions();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        alt(),
        'My own words',
      );
      alt().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await closeSheet();
    await act(async () => submit().click());
    expect(spy.sends[0]!.form.get('altText')).toBe('My own words');
  });
});

describe('a refused overlay', () => {
  it.each(['over', 'tooBig', 'failed'] as const)(
    'with %s sends nothing, goes back to the editor and keeps the elements',
    async (kind) => {
      spy.overlay = (kind === 'tooBig'
        ? { kind, bytes: 4_000_000 }
        : { kind }) as unknown as OverlayResult;
      await toEditor();
      await press('add text');
      await press('next');
      await act(async () => submit().click());
      expect(spy.sends).toHaveLength(0);
      expect(back).toHaveBeenCalledTimes(1);
      expect(count()).toBe('1');
    },
  );

  it('tells the editor which one it was, so it can say so over the frame', async () => {
    spy.overlay = { kind: 'over' } as OverlayResult;
    await toEditor();
    await press('add text');
    await press('next');
    await act(async () => submit().click());
    expect(note()).toBe('over');
  });

  it('keeps the elements after a refusal by the API too, to try again', async () => {
    await toEditor();
    await press('add text');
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
    expect(spy.sends).toHaveLength(1);
    await act(async () => window.history.back());
    expect(count()).toBe('1');
  });
});

describe('leaving with edits', () => {
  const asking = () =>
    container.querySelector('dialog[aria-labelledby="flash-discard-title"]')!.hasAttribute('open');

  it('asks before Retake when there is an element, and keeps it on Keep editing', async () => {
    await toEditor();
    await press('add emoji');
    await press('retake');
    expect(asking()).toBe(true);
    await press('FlashComposer.discard.keep');
    expect(asking()).toBe(false);
    expect(count()).toBe('1');
  });

  it('does not ask when nothing was edited', async () => {
    await toEditor();
    await press('retake');
    expect(asking()).toBe(false);
  });

  it('drops the elements with a discarded photo, so the next one starts clean', async () => {
    await toEditor();
    await press('add emoji');
    await press('retake');
    await press('FlashComposer.discard.discard');
    await press('pick');
    await act(async () => {});
    expect(count()).toBe('0');
  });
});
