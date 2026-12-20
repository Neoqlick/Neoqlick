// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const read = vi.hoisted(() => vi.fn());
const edit = vi.hoisted(() => vi.fn());
const destroy = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
const readSize = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh }),
}));
vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
}));
vi.mock('@/app/[locale]/swipe/highlight/actions', () => ({
  readHighlightAction: read,
  editHighlightAction: edit,
  deleteHighlightAction: destroy,
}));
vi.mock('./compress', () => ({ readPhotoSize: readSize }));

import { HighlightEditor } from './HighlightEditor';

let container: HTMLDivElement;
let root: Root;
const onClose = vi.fn();

const HIGHLIGHT = { id: 'h1', title: 'Trip', count: 2 };

async function settle() {
  for (let round = 0; round < 6; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}
async function render() {
  await act(async () => {
    root.render(<HighlightEditor locale="en" highlight={HIGHLIGHT} base="/en" onClose={onClose} />);
  });
  await settle();
}
const button = (label: string) =>
  [...document.querySelectorAll('button')].find(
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
const submit = async () => {
  await act(async () => {
    document
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await settle();
};
const nameField = () => document.querySelector<HTMLInputElement>('input[type="text"]')!;
const alertText = () => document.querySelector('[role="alert"]')?.textContent ?? null;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  read.mockResolvedValue({ ok: true, items: [{ id: 'f1' }, { id: 'f2' }] });
  edit.mockResolvedValue({ ok: true, deleted: false });
  destroy.mockResolvedValue({ ok: true });
  readSize.mockResolvedValue({ width: 900, height: 1600 });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(new Blob(['x'], { type: 'image/webp' }), { status: 200 })),
  );
  let counter = 0;
  URL.createObjectURL = vi.fn(() => `blob:cover-${(counter += 1)}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('the editor of one of my Destacados (from the circle’s "…")', () => {
  it('opens as a native modal dialog named by its title, listing the Flashes in it through the BFF route', async () => {
    await render();
    const dialog = document.querySelector('dialog')!;
    expect(dialog.open).toBe(true);
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect(read).toHaveBeenCalledWith('en', 'h1');
    const images = [...dialog.querySelectorAll('img')].map((img) => img.getAttribute('src'));
    expect(images).toEqual(['/en/highlight-file/h1/f1', '/en/highlight-file/h1/f2']);
  });

  it('renames it: Save is off until the name changed, and the name goes out as typed (the server trims)', async () => {
    await render();
    expect(button('Swipe.highlights.saveName')!.disabled).toBe(true);
    await type(nameField(), 'Beach days');
    expect(button('Swipe.highlights.saveName')!.disabled).toBe(false);
    await submit();
    expect(edit).toHaveBeenCalledWith('en', 'h1', { title: 'Beach days' });
    expect(document.body.textContent).toContain('Swipe.highlights.renamed');
    expect(refresh).toHaveBeenCalled();
  });

  it('says a refusal of the new name (contact details) and keeps what was typed', async () => {
    edit.mockResolvedValueOnce({ ok: false, refusal: 'contact', message: 'No contact details.' });
    await render();
    await type(nameField(), 'call 600');
    await submit();
    expect(alertText()).toBe('No contact details.');
    expect(nameField().value).toBe('call 600');
  });

  it('takes one Flash out of it and tells which', async () => {
    await render();
    await click(button('Swipe.highlights.removeLabel {"number":2}'));
    expect(edit).toHaveBeenCalledWith('en', 'h1', { remove: ['f2'] });
    expect(document.querySelectorAll('dialog img')).toHaveLength(1);
    expect(document.body.textContent).toContain('Swipe.highlights.removed {"number":2}');
  });

  it('taking out the last Flash deletes the Destacado (the API says so): the editor closes', async () => {
    edit.mockResolvedValueOnce({ ok: true, deleted: true });
    await render();
    await click(button('Swipe.highlights.removeLabel {"number":1}'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalled();
  });

  it('deleting it asks first, says that the archive stays, then deletes and closes', async () => {
    await render();
    await click(button('Swipe.highlights.delete'));
    expect(document.body.textContent).toContain('Swipe.highlights.deleteConfirm');
    expect(destroy).not.toHaveBeenCalled();
    await click(button('Swipe.highlights.keep'));
    expect(destroy).not.toHaveBeenCalled();
    await click(button('Swipe.highlights.delete'));
    await click(button('Swipe.highlights.deleteYes'));
    expect(destroy).toHaveBeenCalledWith('en', 'h1');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalled();
  });

  it('says a failed deletion and stays open', async () => {
    destroy.mockResolvedValueOnce({ ok: false, refusal: 'error', message: 'Could not.' });
    await render();
    await click(button('Swipe.highlights.delete'));
    await click(button('Swipe.highlights.deleteYes'));
    expect(alertText()).toBe('Could not.');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('changes the cover: a square crop of one of its Flashes, or the whole picture', async () => {
    await render();
    await click(button('Swipe.highlights.changeCover'));
    expect(document.querySelector('[data-testid="crop-window"]')).not.toBeNull();
    // Two Flashes: the cover is chosen among them.
    expect(document.querySelectorAll('input[type="radio"]')).toHaveLength(2);
    await click(button('Swipe.highlights.saveCover'));
    expect(edit).toHaveBeenCalledWith('en', 'h1', {
      coverFlashId: 'f1',
      crop: { x: 0, y: 0.21875, w: 1, h: 0.5625 },
    });
    expect(document.body.textContent).toContain('Swipe.highlights.coverSaved');
    await click(button('Swipe.highlights.changeCover'));
    await click(button('Swipe.highlights.useWhole'));
    expect(edit).toHaveBeenLastCalledWith('en', 'h1', { coverFlashId: 'f1', crop: undefined });
  });

  it('cannot change the cover of an emptied Destacado, and says a failed read', async () => {
    read.mockResolvedValueOnce({ ok: true, items: [] });
    await render();
    expect(button('Swipe.highlights.changeCover')!.disabled).toBe(true);
    expect(document.body.textContent).toContain('Swipe.highlights.itemsEmpty');
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    read.mockResolvedValueOnce({ ok: false, refusal: 'error', message: 'x' });
    await render();
    expect(alertText()).toBe('Swipe.highlights.errors.load');
  });
});
