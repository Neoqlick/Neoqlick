import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { initialHiddenWordsState, type HiddenWordsAddState } from '@/lib/swipe-hidden-words';
import {
  addHiddenWordAction,
  moreHiddenWordsAction,
  removeHiddenWordAction,
  removeHiddenWordFormAction,
} from './actions';

const api = vi.hoisted(() => ({
  added: [] as string[][],
  removed: [] as string[],
  listed: [] as (string | null | undefined)[],
  revalidated: [] as string[],
  add: async (): Promise<void> => {},
  remove: async (): Promise<void> => {},
  pages: [] as { items: { id: string; word: string }[]; next: string | null }[],
  failList: false,
}));

vi.mock('@/lib/api/swipe', () => ({
  addHiddenWords: async (words: string[]) => {
    api.added.push(words);
    return api.add();
  },
  removeHiddenWord: async (id: string) => {
    api.removed.push(id);
    return api.remove();
  },
  listHiddenWords: async (after?: string | null) => {
    api.listed.push(after);
    if (api.failList) throw new ApiError(503, {});
    const index = after ? api.pages.findIndex((page) => page.items.at(-1)?.id === after) + 1 : 0;
    return api.pages[index] ?? { items: [], next: null };
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: (path: string) => api.revalidated.push(path) }));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) => {
    return (key: string) => `${namespace}.${key}`;
  },
}));

const word = (id: string) => ({ id, word: `word ${id}` });
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};
const add = (
  text: string,
  extra: Record<string, string> = {},
  previous = initialHiddenWordsState,
) => addHiddenWordAction(previous, form({ locale: 'es', word: text, ...extra }));

beforeEach(() => {
  api.added = [];
  api.removed = [];
  api.listed = [];
  api.revalidated = [];
  api.add = async () => {};
  api.remove = async () => {};
  api.failList = false;
  api.pages = [{ items: [word('a'), word('b')], next: null }];
});

describe('adding a hidden word', () => {
  it('sends the word cleaned of stray spaces, reads the list again and refreshes the page', async () => {
    const answer = await add('  red   flag ');
    expect(api.added).toEqual([['red flag']]);
    expect(answer).toEqual({
      status: 'success',
      stamp: 1,
      added: 'red flag',
      page: { items: [word('a'), word('b')], next: null },
      pages: 1,
    });
    expect(api.revalidated).toEqual(['/es/swipe/me/privacy']);
  });

  it('does nothing and says nothing for an empty line', async () => {
    expect(await add('   ')).toEqual({ status: 'idle', stamp: 1 });
    expect(api.added).toEqual([]);
    expect(api.listed).toEqual([]);
  });

  it('counts a stamp on from the one before, so the page can tell one answer from the next', async () => {
    const first = await add('a');
    expect((await add('a', {}, first)).stamp).toBe(2);
  });

  it('a word that exists already is accepted by the API and the list comes back as it was', async () => {
    const answer = await add('word a');
    expect(answer.status).toBe('success');
    expect(answer.error).toBeUndefined();
    expect(answer.page?.items).toEqual([word('a'), word('b')]);
  });

  it('refuses a word of more than 40 characters at the field without calling the API', async () => {
    const answer = await add('x'.repeat(41));
    expect(answer).toMatchObject({
      status: 'error',
      error: 'Swipe.me.hiddenWords.invalid',
      value: 'x'.repeat(41),
    });
    expect(api.added).toEqual([]);
    // Forty characters is the limit, as a person counts them (an emoji is one).
    expect((await add('😀'.repeat(40))).status).toBe('success');
    expect(api.added).toEqual([['😀'.repeat(40)]]);
  });

  it('shows the API’s 400 (nothing to match) as the same short error at the field, keeping what was typed', async () => {
    api.add = async () => {
      throw new ApiError(400, { errors: [{ path: 'words.0', message: 'invalid' }] });
    };
    expect(await add('!!!')).toEqual({
      status: 'error',
      stamp: 1,
      error: 'Swipe.me.hiddenWords.invalid',
      value: '!!!',
    });
    expect(api.listed).toEqual([]);
    expect(api.revalidated).toEqual([]);
  });

  it.each([404, 429, 500, 503])(
    'says it could not add it when the API answers %i',
    async (status) => {
      api.add = async () => {
        throw new ApiError(status, {});
      };
      expect(await add('red flag')).toMatchObject({
        status: 'error',
        error: 'Swipe.me.hiddenWords.saveError',
        value: 'red flag',
      });
    },
  );

  it('reads as many pages again as the person had open, and no more than ten', async () => {
    api.pages = Array.from({ length: 12 }, (_, index) => ({
      items: [word(`p${index}`)],
      next: index < 11 ? `p${index}` : null,
    }));
    const two = await add('x', { pages: '2' });
    expect(two.pages).toBe(2);
    expect(two.page?.items.map((item) => item.id)).toEqual(['p0', 'p1']);
    expect(two.page?.next).toBe('p1');
    api.listed = [];
    const many = await add('x', { pages: '99' });
    expect(many.pages).toBe(10);
    expect(api.listed).toHaveLength(10);
    expect(await add('x', { pages: 'nonsense' })).toMatchObject({ pages: 1 });
  });

  it('keeps the word and says the list could not be read when only the second call fails', async () => {
    api.failList = true;
    expect(await add('red flag')).toEqual({
      status: 'error',
      stamp: 1,
      error: 'Swipe.me.hiddenWords.loadError',
    } satisfies HiddenWordsAddState);
    expect(api.added).toEqual([['red flag']]);
  });

  it('answers in the language of the form, never one outside the site’s', async () => {
    await add('a', { locale: 'zz' });
    expect(api.revalidated).toEqual(['/en/swipe/me/privacy']);
  });
});

describe('removing a hidden word', () => {
  it('asks the API to remove it and says it is gone', async () => {
    expect(await removeHiddenWordAction('abc-123_X')).toBe(true);
    expect(api.removed).toEqual(['abc-123_X']);
  });

  it.each([404, 500, 503])(
    'says it is not known to be gone when the API answers %i',
    async (status) => {
      api.remove = async () => {
        throw new ApiError(status, {});
      };
      expect(await removeHiddenWordAction('abc')).toBe(false);
    },
  );

  it('sends nothing to the API for an id that is not one', async () => {
    for (const id of ['', '../x', 'a b', 'x'.repeat(65), 'a/b']) {
      expect(await removeHiddenWordAction(id)).toBe(false);
    }
    expect(api.removed).toEqual([]);
  });

  it('the form without JavaScript removes it and refreshes the page, failing or not', async () => {
    await removeHiddenWordFormAction(form({ locale: 'es', id: 'abc' }));
    expect(api.removed).toEqual(['abc']);
    expect(api.revalidated).toEqual(['/es/swipe/me/privacy']);
    api.remove = async () => {
      throw new ApiError(503, {});
    };
    await removeHiddenWordFormAction(form({ locale: 'es', id: 'abd' }));
    expect(api.revalidated).toHaveLength(2);
  });
});

describe('the next page', () => {
  it('reads the page after the id given', async () => {
    api.pages = [
      { items: [word('a')], next: 'a' },
      { items: [word('b')], next: null },
    ];
    expect(await moreHiddenWordsAction('a')).toEqual({ items: [word('b')], next: null });
    expect(api.listed).toEqual(['a']);
  });

  it('answers null when it cannot be read, and reads nothing for an id that is not one', async () => {
    expect(await moreHiddenWordsAction('a b')).toBeNull();
    expect(api.listed).toEqual([]);
    api.failList = true;
    expect(await moreHiddenWordsAction('a')).toBeNull();
  });
});
