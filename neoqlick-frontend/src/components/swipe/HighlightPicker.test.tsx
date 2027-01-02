// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const listMine = vi.hoisted(() => vi.fn());
const addTo = vi.hoisted(() => vi.fn());
const create = vi.hoisted(() => vi.fn());
const readSize = vi.hoisted(() => vi.fn());

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
}));
vi.mock('@/app/[locale]/swipe/highlight/actions', () => ({
  listMyHighlightsAction: listMine,
  addToHighlightAction: addTo,
  createHighlightAction: create,
}));
vi.mock('./compress', () => ({ readPhotoSize: readSize }));

import { HighlightPicker } from './HighlightPicker';

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
const onClose = vi.fn();
const onDone = vi.fn();
const onTermsNeeded = vi.fn();

const MINE = [
  { id: 'h1', title: 'Trip', count: 2, coverFlashId: 'f1', position: 0 },
  { id: 'h2', title: 'Beach', count: 1, coverFlashId: 'f2', position: 1 },
];

async function render(flashIds = ['f1']) {
  await act(async () => {
    root.render(
      <HighlightPicker
        locale="en"
        flashIds={flashIds}
        fileHref={(id) => `/en/archive-file/${id}`}
        coverHref={(id) => `/en/highlight-cover/${id}`}
        headingId="pick"
        onClose={onClose}
        onDone={onDone}
        onTermsNeeded={onTermsNeeded}
      />,
    );
  });
  await settle();
}

/** Lets the pending reads (the list, the picture, its size) and their renders land. */
async function settle() {
  for (let round = 0; round < 6; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

const button = (label: string) =>
  [...container.querySelectorAll('button')].find(
    (element) =>
      element.getAttribute('aria-label') === label || element.textContent?.trim() === label,
  ) as HTMLButtonElement | undefined;
const click = async (element: Element | undefined | null) => {
  expect(element, 'the element to click').toBeTruthy();
  await act(async () => (element as HTMLElement).click());
  await settle();
};
const type = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
/** Submits the name's form (its "Next"), as Enter or the button does. */
const next = async () => {
  await act(async () => {
    container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await settle();
};
const alertText = () => container.querySelector('[role="alert"]')?.textContent ?? null;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  listMine.mockResolvedValue({ ok: true, items: MINE });
  addTo.mockResolvedValue({ ok: true });
  create.mockResolvedValue({ ok: true, id: 'new1', title: 'Trip' });
  readSize.mockResolvedValue({ width: 900, height: 1600 });
  fetchMock = vi.fn(
    async () => new Response(new Blob(['x'], { type: 'image/webp' }), { status: 200 }),
  );
  vi.stubGlobal('fetch', fetchMock);
  let counter = 0;
  URL.createObjectURL = vi.fn(() => `blob:cover-${(counter += 1)}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('the picker: the list', () => {
  it('shows the author’s Destacados as circles with their cover through the BFF route, and + New', async () => {
    await render();
    expect(listMine).toHaveBeenCalledWith('en');
    expect(button('Swipe.highlights.addTo {"title":"Trip"}')).toBeDefined();
    expect(button('Swipe.highlights.addTo {"title":"Beach"}')).toBeDefined();
    expect(button('Swipe.highlights.newLabel')).toBeDefined();
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/en/highlight-cover/h1');
  });

  it('adds the Flash (or the chosen Flashes) to one and tells the result', async () => {
    await render(['f1', 'f2']);
    await click(button('Swipe.highlights.addTo {"title":"Beach"}'));
    expect(addTo).toHaveBeenCalledWith('en', 'h2', ['f1', 'f2']);
    expect(onDone).toHaveBeenCalledWith('Swipe.highlights.added {"title":"Beach"}', null);
  });

  it('says what the API refused and stays open; 409 ARCHIVE_TERMS goes to the terms instead', async () => {
    addTo.mockResolvedValueOnce({ ok: false, refusal: 'full', message: 'No room left.' });
    await render();
    await click(button('Swipe.highlights.addTo {"title":"Trip"}'));
    expect(alertText()).toBe('No room left.');
    expect(onDone).not.toHaveBeenCalled();
    addTo.mockResolvedValueOnce({ ok: false, refusal: 'terms', message: 'rules' });
    await click(button('Swipe.highlights.addTo {"title":"Trip"}'));
    expect(onTermsNeeded).toHaveBeenCalledTimes(1);
  });

  it('with none yet says so and offers New; with a failed read, a retry', async () => {
    listMine.mockResolvedValueOnce({ ok: true, items: [] });
    await render();
    expect(container.querySelector('h3')?.textContent).toBe('Swipe.highlights.noneTitle');
    expect(container.querySelector('[data-empty-state] p')?.textContent).toBe(
      'Swipe.highlights.none',
    );
    expect(button('Swipe.highlights.newLabel')).toBeDefined();
    await act(async () => root.unmount());
    root = createRoot(container);
    listMine.mockResolvedValueOnce({ ok: false, refusal: 'error', message: 'x' });
    await render();
    expect(alertText()).toContain('Swipe.highlights.errors.load');
    await click(button('Swipe.highlights.retry'));
    expect(listMine).toHaveBeenCalledTimes(3);
    expect(button('Swipe.highlights.addTo {"title":"Trip"}')).toBeDefined();
  });

  it('closes with Cancel', async () => {
    await render();
    await click(button('Swipe.highlights.cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('the picker: + New, its name and the cover crop', () => {
  async function toTitle(flashIds = ['f1']) {
    await render(flashIds);
    await click(button('Swipe.highlights.newLabel'));
  }
  const nameField = () => container.querySelector<HTMLInputElement>('input[type="text"]')!;

  it('asks the name first: labelled, at most 24 characters, with the default filled in', async () => {
    await toTitle();
    expect(nameField().value).toBe('Swipe.highlights.defaultTitle');
    expect(nameField().maxLength).toBe(24);
    const label = container.querySelector<HTMLLabelElement>(`label[for="${nameField().id}"]`);
    expect(label?.textContent).toBe('Swipe.highlights.titleLabel');
    // Nothing is asked of the picture before the cover step.
    expect(fetchMock).not.toHaveBeenCalled();
    await click(button('Swipe.highlights.back'));
    expect(button('Swipe.highlights.newLabel')).toBeDefined();
  });

  it('then the cover: the Flash read at its own size under a square cropper, and Create sends the crop', async () => {
    await toTitle();
    await type(nameField(), '  Trip  ');
    await next();
    expect(fetchMock).toHaveBeenCalledWith('/en/archive-file/f1', { cache: 'no-store' });
    expect(container.querySelector('[data-testid="crop-window"]')).not.toBeNull();
    await click(button('Swipe.highlights.create'));
    // A 900x1600 picture: the biggest square is 900x900, centred: x 0, y 0.21875, 1 by 0.5625.
    expect(create).toHaveBeenCalledWith('en', {
      // The name is sent trimmed (the server trims it too).
      title: 'Trip',
      flashIds: ['f1'],
      coverFlashId: 'f1',
      crop: { x: 0, y: 0.21875, w: 1, h: 0.5625 },
    });
    expect(onDone).toHaveBeenCalledWith('Swipe.highlights.created {"title":"Trip"}', {
      id: 'new1',
      title: 'Trip',
    });
  });

  it('can use the whole picture instead: no crop is sent', async () => {
    await toTitle();
    await next();
    await click(button('Swipe.highlights.useWhole'));
    expect(create.mock.calls[0]![1]).toMatchObject({ coverFlashId: 'f1', crop: undefined });
  });

  it('with several Flashes the cover is chosen among them, and the choice is the one cropped', async () => {
    await toTitle(['f1', 'f2', 'f3']);
    await next();
    const radios = [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios).toHaveLength(3);
    await click(radios[2]);
    expect(fetchMock).toHaveBeenLastCalledWith('/en/archive-file/f3', { cache: 'no-store' });
    await click(button('Swipe.highlights.create'));
    expect(create.mock.calls[0]![1]).toMatchObject({
      flashIds: ['f1', 'f2', 'f3'],
      coverFlashId: 'f3',
    });
  });

  it('a picture too small for a cover has no cropper and cannot be cropped, only used whole', async () => {
    readSize.mockResolvedValue({ width: 150, height: 150 });
    await toTitle();
    await next();
    expect(container.querySelector('[data-testid="crop-window"]')).toBeNull();
    expect(container.textContent).toContain('Swipe.highlights.coverTooSmall');
    expect(button('Swipe.highlights.create')!.disabled).toBe(true);
    await click(button('Swipe.highlights.useWhole'));
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('a picture that cannot be read says so and cannot be created from', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await toTitle();
    await next();
    expect(alertText()).toBe('Swipe.highlights.errors.picture');
    expect(button('Swipe.highlights.create')!.disabled).toBe(true);
  });

  it('when only a later run failed, leaves with the Destacado that exists and says to add the rest', async () => {
    create.mockResolvedValueOnce({
      ok: false,
      refusal: 'full',
      message: 'No room left.',
      partial: { id: 'h9', title: 'Trip' },
    });
    await toTitle();
    await next();
    await click(button('Swipe.highlights.create'));
    expect(onDone).toHaveBeenCalledWith('Swipe.highlights.createdPartly {"title":"Trip"}', {
      id: 'h9',
      title: 'Trip',
    });
    expect(alertText()).toBeFalsy();
  });

  it('says a refusal of the creation (the cut was too small) and stays on the cover', async () => {
    create.mockResolvedValueOnce({
      ok: false,
      refusal: 'cropTooSmall',
      message: 'The chosen area is too small.',
    });
    await toTitle();
    await next();
    await click(button('Swipe.highlights.create'));
    expect(alertText()).toBe('The chosen area is too small.');
    expect(onDone).not.toHaveBeenCalled();
    create.mockResolvedValueOnce({ ok: false, refusal: 'terms', message: 'rules' });
    await click(button('Swipe.highlights.create'));
    expect(onTermsNeeded).toHaveBeenCalledTimes(1);
  });

  it('frees the picture’s address when it goes', async () => {
    await toTitle();
    await next();
    await act(async () => root.unmount());
    root = createRoot(container);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:cover-1');
  });
});
