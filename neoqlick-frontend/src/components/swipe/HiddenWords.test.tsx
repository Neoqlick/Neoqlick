// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HiddenWord, HiddenWordsPage } from '@/lib/api/swipe';
import type { HiddenWordsAddState } from '@/lib/swipe-hidden-words';
import { HiddenWords } from './HiddenWords';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  add: vi.fn(),
  remove: vi.fn(),
  more: vi.fn(),
  removeForm: vi.fn(),
}));

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));
vi.mock('@/app/[locale]/swipe/me/privacy/actions', () => ({
  addHiddenWordAction: (previous: HiddenWordsAddState, data: FormData) => api.add(previous, data),
  removeHiddenWordAction: (id: string, locale: string) => api.remove(id, locale),
  moreHiddenWordsAction: (after: string) => api.more(after),
  removeHiddenWordFormAction: (data: FormData) => api.removeForm(data),
}));

const word = (id: string, text = `word ${id}`): HiddenWord => ({ id, word: text });
const page = (ids: string[], next: string | null = null): HiddenWordsPage => ({
  items: ids.map((id) => word(id)),
  next,
});

let container: HTMLDivElement;
let root: Root;

async function show(initial: HiddenWordsPage | null) {
  await act(async () => {
    root.render(<HiddenWords locale="es" initial={initial} />);
  });
}
const field = () => container.querySelector<HTMLInputElement>('input[name="word"]')!;
const addButton = () => container.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
const chips = () => [...container.querySelectorAll('ul li')].map((li) => li.textContent);
const cross = (id: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label='remove {"word":"word ${id}"}']`)!;
const alertText = () => container.querySelector('[role="alert"]')?.textContent;
const heard = () => container.querySelector('output')!.textContent!.trim();
const moreButton = () =>
  [...container.querySelectorAll('button')].find((button) => button.textContent === 'more');

/** Enter in the line sends the form's submit event (happy-dom has no implicit submission). */
async function pressEnter() {
  field().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

async function type(text: string) {
  await act(async () => {
    const input = field();
    // React tracks the value it set: go through the native setter so it sees the change.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  api.add.mockReset();
  api.remove.mockReset().mockResolvedValue(true);
  api.more.mockReset();
  api.removeForm.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('the section with no words yet', () => {
  it('is the line, its button and the sentence, with no list, no Show more and no picture', async () => {
    await show(page([]));
    expect(field().labels?.[0]?.textContent).toBe('fieldLabel');
    expect(addButton().textContent).toBe('add');
    expect(container.querySelector('ul')).toBeNull();
    expect(moreButton()).toBeUndefined();
    expect(container.querySelector('img, svg')).toBeNull();
    expect(container.textContent).toContain('note');
    expect(alertText()).toBeUndefined();
  });
});

describe('typing the next word while one is saved', () => {
  it('empties the line as the word leaves and keeps what is typed meanwhile', async () => {
    let answer: (state: HiddenWordsAddState) => void = () => undefined;
    api.add.mockReturnValue(new Promise<HiddenWordsAddState>((resolve) => (answer = resolve)));
    await show(page([]));
    await type('one');
    await act(pressEnter);
    expect((api.add.mock.calls[0]![1] as FormData).get('word')).toBe('one');
    expect(field().value).toBe('');
    await type('two');
    await act(async () => answer({ status: 'error', stamp: 1, error: 'refused', value: 'one' }));
    // The refused word does not write over the one being typed.
    expect(field().value).toBe('two');
    expect(alertText()).toBe('refused');
  });
});

describe('the words as chips', () => {
  it('names each cross by its word, and carries what the form needs without JavaScript', async () => {
    await show(page(['a', 'b']));
    expect(chips()).toEqual(['word a', 'word b']);
    expect(cross('a').getAttribute('aria-label')).toBe('remove {"word":"word a"}');
    const form = cross('a').closest('form')!;
    expect(form.querySelector<HTMLInputElement>('input[name="id"]')!.value).toBe('a');
    expect(form.querySelector<HTMLInputElement>('input[name="locale"]')!.value).toBe('es');
  });

  it('keeps a word of 40 letters with no space inside its chip: it may break, never widen', async () => {
    await show({ items: [word('long', 'x'.repeat(40))], next: null });
    expect(chips()).toEqual(['x'.repeat(40)]);
    const css = readFileSync(join(import.meta.dirname, 'HiddenWords.module.css'), 'utf8');
    const rule = (selector: string) =>
      new RegExp(`\\n${selector.replace('.', '\\.')} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
    expect(rule('.word')).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule('.word')).toMatch(/min-width:\s*0/);
    expect(rule('.chip')).toMatch(/max-width:\s*100%/);
    expect(rule('.chipForm')).toMatch(/max-width:\s*100%/);
    expect(rule('.chips')).toMatch(/flex-wrap:\s*wrap/);
    // Every target is 44 px and none is stretched to the card.
    expect(rule('.cross')).toMatch(/width:\s*44px/);
    expect(rule('.cross')).toMatch(/height:\s*44px/);
    expect(css).not.toMatch(/(?<!max-)width:\s*100%/);
  });
});

describe('adding a word', () => {
  it('sends the line, puts the word first as the API keeps it, empties the line and keeps the focus there', async () => {
    await show(page(['a']));
    api.add.mockResolvedValue({
      status: 'success',
      stamp: 1,
      added: 'new one',
      items: [word('n')],
    } satisfies HiddenWordsAddState);
    await type('new one');
    await act(async () => addButton().click());
    const data = api.add.mock.calls[0]![1] as FormData;
    expect(data.get('word')).toBe('new one');
    expect(data.get('locale')).toBe('es');
    expect(chips()).toEqual(['word n', 'word a']);
    expect(field().value).toBe('');
    expect(document.activeElement).toBe(field());
    expect(heard()).toBe('added {"word":"new one"}');
  });

  it('is the same with Enter in the line', async () => {
    await show(page([]));
    api.add.mockResolvedValue({
      status: 'success',
      stamp: 1,
      added: 'x',
      items: [word('x')],
    });
    await type('x');
    await act(async () => pressEnter());
    expect(api.add).toHaveBeenCalledTimes(1);
    expect(chips()).toEqual(['word x']);
    expect(document.activeElement).toBe(field());
  });

  it('shows no error and changes nothing for a word that exists already', async () => {
    await show(page(['a', 'b']));
    api.add.mockResolvedValue({
      status: 'success',
      stamp: 1,
      added: 'word a',
      items: [word('a')],
    });
    await type('word a');
    await act(async () => addButton().click());
    expect(chips()).toEqual(['word a', 'word b']);
    expect(alertText()).toBeUndefined();
    expect(field().getAttribute('aria-invalid')).toBeNull();
    expect(field().value).toBe('');
  });

  it('shows the short error at the field, keeps what was typed and the focus in the line', async () => {
    await show(page(['a']));
    api.add.mockResolvedValue({ status: 'error', stamp: 1, error: 'too long', value: '!!!' });
    await type('!!!');
    await act(async () => addButton().click());
    expect(alertText()).toBe('too long');
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(field().getAttribute('aria-describedby')).toBe(
      container.querySelector('[role="alert"]')!.id,
    );
    expect(field().value).toBe('!!!');
    expect(document.activeElement).toBe(field());
    expect(chips()).toEqual(['word a']);
  });

  it('takes the error away at the next answer that is good', async () => {
    await show(page(['a']));
    api.add.mockResolvedValueOnce({ status: 'error', stamp: 1, error: 'bad', value: '!' });
    await type('!');
    await act(async () => addButton().click());
    expect(alertText()).toBe('bad');
    api.add.mockResolvedValueOnce({
      status: 'success',
      stamp: 2,
      added: 'ok',
      items: [word('o')],
    });
    await type('ok');
    await act(async () => addButton().click());
    expect(alertText()).toBeUndefined();
    expect(chips()).toEqual(['word o', 'word a']);
  });

  it('says nothing for an empty line', async () => {
    await show(page(['a']));
    api.add.mockResolvedValue({ status: 'idle', stamp: 1 });
    await act(async () => addButton().click());
    expect(alertText()).toBeUndefined();
    expect(heard()).toBe('');
    expect(chips()).toEqual(['word a']);
  });

  it('disables the button while it saves, so a second tap sends nothing', async () => {
    await show(page([]));
    let finish: (state: HiddenWordsAddState) => void = () => {};
    api.add.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    await type('x');
    await act(async () => addButton().click());
    expect(addButton().disabled).toBe(true);
    await act(async () => addButton().click());
    await act(async () => pressEnter());
    expect(api.add).toHaveBeenCalledTimes(1);
    await act(async () => finish({ status: 'success', stamp: 1, added: 'x', items: [word('x')] }));
    expect(addButton().disabled).toBe(false);
  });

  it('leaves the focus where the person took it while the word was saved', async () => {
    await show(page(['a']));
    let finish: (state: HiddenWordsAddState) => void = () => {};
    api.add.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    await type('x');
    await act(async () => addButton().click());
    cross('a').focus();
    await act(async () => finish({ status: 'success', stamp: 1, added: 'x', items: [word('x')] }));
    expect(document.activeElement).toBe(cross('a'));
  });

  it('while words are left to show, keeps the ones on screen and the place of the next page', async () => {
    await show(page(['b', 'a'], 'a'));
    api.add.mockResolvedValue({ status: 'success', stamp: 1, added: 'n', items: [word('n')] });
    await type('n');
    await act(async () => addButton().click());
    expect(chips()).toEqual(['word n', 'word b', 'word a']);
    api.more.mockResolvedValue(page(['0']));
    await act(async () => moreButton()!.click());
    expect(api.more).toHaveBeenCalledWith('a');
    expect(chips()).toEqual(['word n', 'word b', 'word a', 'word 0']);
  });
});

describe('a list that cannot be read', () => {
  it('says so, and shows the words when a later read works', async () => {
    await show(null);
    expect(alertText()).toBe('loadError');
    expect(container.querySelector('form')).toBeNull();
    await show(page(['a']));
    expect(alertText()).toBeUndefined();
    expect(chips()).toEqual(['word a']);
  });

  it('never takes away what is on screen nor what is being typed', async () => {
    await show(page(['a']));
    await type('half a wo');
    await show(null);
    expect(chips()).toEqual(['word a']);
    expect(field().value).toBe('half a wo');
    expect(alertText()).toBeUndefined();
  });
});

describe('removing a word', () => {
  it('takes the chip away at once, asks for its removal once and says so politely', async () => {
    await show(page(['a', 'b', 'c']));
    await act(async () => cross('b').click());
    expect(chips()).toEqual(['word a', 'word c']);
    expect(api.remove).toHaveBeenCalledTimes(1);
    expect(api.remove).toHaveBeenCalledWith('b', 'es');
    // With JavaScript on, the form's own action (for a page not ready yet) is not the one that runs.
    expect(api.removeForm).not.toHaveBeenCalled();
    expect(heard()).toBe('removed {"word":"word b"}');
  });

  it('sends nothing twice for a double tap', async () => {
    await show(page(['a', 'b']));
    const button = cross('a');
    await act(async () => {
      button.click();
      button.click();
    });
    expect(api.remove).toHaveBeenCalledTimes(1);
    expect(chips()).toEqual(['word b']);
  });

  it('moves the focus to the next chip, and to the line after the last one', async () => {
    await show(page(['a', 'b', 'c']));
    await act(async () => cross('b').click());
    expect(document.activeElement).toBe(cross('c'));
    await act(async () => cross('c').click());
    expect(document.activeElement).toBe(field());
  });

  it('brings the chip back where it was, with a short error and the focus on it, when the removal fails', async () => {
    await show(page(['a', 'b', 'c']));
    api.remove.mockResolvedValue(false);
    await act(async () => cross('b').click());
    expect(chips()).toEqual(['word a', 'word b', 'word c']);
    expect(alertText()).toBe('removeError');
    expect(document.activeElement).toBe(cross('b'));
    expect(heard()).toBe('');
  });

  it('does the same when the call itself fails', async () => {
    await show(page(['a', 'b']));
    api.remove.mockRejectedValue(new Error('network'));
    await act(async () => cross('a').click());
    expect(chips()).toEqual(['word a', 'word b']);
    expect(alertText()).toBe('removeError');
  });

  it('lets the chip be removed again after a failure', async () => {
    await show(page(['a', 'b']));
    api.remove.mockResolvedValueOnce(false);
    await act(async () => cross('a').click());
    await act(async () => cross('a').click());
    expect(api.remove).toHaveBeenCalledTimes(2);
    expect(chips()).toEqual(['word b']);
    expect(alertText()).toBeUndefined();
  });
});

describe('Show more', () => {
  it('is there only while the API has a next page, and goes when it has none', async () => {
    await show(page(['a'], 'a'));
    expect(moreButton()).toBeDefined();
    api.more.mockResolvedValue(page(['b'], null));
    await act(async () => moreButton()!.click());
    expect(api.more).toHaveBeenCalledWith('a');
    expect(chips()).toEqual(['word a', 'word b']);
    expect(moreButton()).toBeUndefined();
  });

  it('puts the focus on the first new chip', async () => {
    await show(page(['a'], 'a'));
    api.more.mockResolvedValue(page(['b', 'c'], null));
    await act(async () => moreButton()!.click());
    expect(document.activeElement).toBe(cross('b'));
  });

  it('asks for the page after the last word it saw, even when that word was removed: none skipped, none repeated', async () => {
    await show(page(['a', 'b'], 'b'));
    await act(async () => cross('b').click());
    expect(chips()).toEqual(['word a']);
    api.more.mockResolvedValue(page(['b', 'c', 'd'], 'd'));
    await act(async () => moreButton()!.click());
    expect(api.more).toHaveBeenCalledWith('b');
    // A word the page repeats is shown once.
    expect(chips()).toEqual(['word a', 'word b', 'word c', 'word d']);
    api.more.mockResolvedValue(page(['d', 'e'], null));
    await act(async () => moreButton()!.click());
    expect(api.more).toHaveBeenLastCalledWith('d');
    expect(chips()).toEqual(['word a', 'word b', 'word c', 'word d', 'word e']);
  });

  it('asks once for a double tap', async () => {
    await show(page(['a'], 'a'));
    let finish: (value: HiddenWordsPage) => void = () => {};
    api.more.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const button = moreButton()!;
    await act(async () => {
      button.click();
      button.click();
    });
    expect(api.more).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
    await act(async () => finish(page(['b'])));
    expect(chips()).toEqual(['word a', 'word b']);
  });

  it('says so and keeps the button when the next page cannot be read, then works on a second try', async () => {
    await show(page(['a'], 'a'));
    api.more.mockResolvedValueOnce(null);
    await act(async () => moreButton()!.click());
    expect(alertText()).toBe('moreError');
    expect(moreButton()).toBeDefined();
    expect(chips()).toEqual(['word a']);
    api.more.mockResolvedValueOnce(page(['b']));
    await act(async () => moreButton()!.click());
    expect(alertText()).toBeUndefined();
    expect(chips()).toEqual(['word a', 'word b']);
  });
});
