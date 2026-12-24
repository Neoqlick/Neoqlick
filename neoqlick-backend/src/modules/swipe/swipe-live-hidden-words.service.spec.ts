import { describe, expect, it, vi } from 'vitest';
import type { SwipeProfile } from '../../generated/prisma/client.js';
import { HIDDEN_WORDS_PAGE, lookupKeys } from './swipe-live-hidden-words.rules.js';
import type { SwipeLiveHiddenWordsRepository } from './swipe-live-hidden-words.repository.js';
import { SwipeLiveHiddenWordsService } from './swipe-live-hidden-words.service.js';
import { SWIPE_TERMS_VERSION } from './swipe.schemas.js';

const ME = 'me';

const member = (over: Partial<SwipeProfile> = {}): SwipeProfile =>
  ({ userId: ME, termsVersion: SWIPE_TERMS_VERSION, suspendedAt: null, ...over }) as SwipeProfile;

function setup(profile: SwipeProfile | null = member()) {
  const repository = {
    findProfile: vi.fn(async () => profile),
    page: vi.fn(async (): Promise<{ id: string; word: string }[]> => []),
    addAll: vi.fn(async () => undefined),
    withKeys: vi.fn(async (): Promise<{ id: string; word: string }[]> => []),
    removeOwn: vi.fn(async () => undefined),
    hasAny: vi.fn(async () => true),
    hasAnyKey: vi.fn(async (_userId: string, _keys: readonly string[]) => false),
  };
  const service = new SwipeLiveHiddenWordsService(
    repository as unknown as SwipeLiveHiddenWordsRepository,
  );
  const added = vi.fn();
  service.onAdded(added);
  return { service, repository, added };
}

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `id-${i}`, word: `w${i}` }));

describe('SwipeLiveHiddenWordsService', () => {
  describe('the gate of the profile', () => {
    it.each([
      ['no profile', null, 409],
      ['old terms', member({ termsVersion: 'old' }), 409],
      ['suspended', member({ suspendedAt: new Date('2020-01-01') }), 403],
    ])('refuses every route for %s and touches nothing', async (_name, profile, status) => {
      const t = setup(profile);
      const calls = [
        () => t.service.list(ME, undefined),
        () => t.service.add(ME, ['word']),
        () => t.service.remove(ME, 'id'),
      ];
      for (const call of calls) {
        await expect(call()).rejects.toMatchObject({ status });
      }
      expect(t.repository.page).not.toHaveBeenCalled();
      expect(t.repository.addAll).not.toHaveBeenCalled();
      expect(t.repository.removeOwn).not.toHaveBeenCalled();
      expect(t.added).not.toHaveBeenCalled();
    });
  });

  describe('list', () => {
    it('is a page of 50 and a `next` only when there is more, read one past the page', async () => {
      const t = setup();
      t.repository.page.mockResolvedValueOnce(rows(HIDDEN_WORDS_PAGE + 1));
      const first = await t.service.list(ME, undefined);
      expect(t.repository.page).toHaveBeenCalledWith(ME, undefined, HIDDEN_WORDS_PAGE + 1);
      expect(first.items).toHaveLength(HIDDEN_WORDS_PAGE);
      expect(first.next).toBe(`id-${HIDDEN_WORDS_PAGE - 1}`);

      t.repository.page.mockResolvedValueOnce(rows(HIDDEN_WORDS_PAGE));
      expect((await t.service.list(ME, 'id-0')).next).toBeNull();
      expect(t.repository.page).toHaveBeenLastCalledWith(ME, 'id-0', HIDDEN_WORDS_PAGE + 1);

      t.repository.page.mockResolvedValueOnce([]);
      expect(await t.service.list(ME, undefined)).toEqual({ items: [], next: null });
    });

    it('answers only { id, word }', async () => {
      const t = setup();
      t.repository.page.mockResolvedValueOnce([{ id: 'a', word: 'Café' }]);
      expect(await t.service.list(ME, undefined)).toEqual({
        items: [{ id: 'a', word: 'Café' }],
        next: null,
      });
    });
  });

  describe('add', () => {
    it('keeps one entry per key, as typed, and tells the rooms', async () => {
      const t = setup();
      await t.service.add(ME, ['Café', 'cafe', 'Red Flag', 'red-flag']);
      expect(t.repository.addAll).toHaveBeenCalledWith(ME, [
        { word: 'Café', key: 'cafe' },
        { word: 'Red Flag', key: 'red flag' },
      ]);
      expect(t.added).toHaveBeenCalledWith(ME);
    });

    it('answers the words as they are kept, read by their keys', async () => {
      const t = setup();
      t.repository.withKeys.mockResolvedValueOnce([{ id: 'a', word: 'Café' }]);
      expect(await t.service.add(ME, ['cafe', 'CAFÉ'])).toEqual({
        items: [{ id: 'a', word: 'Café' }],
      });
      expect(t.repository.withKeys).toHaveBeenCalledWith(ME, ['cafe']);
    });

    it('tells the rooms also when every word was there already: any POST sets the flag', async () => {
      const t = setup();
      await t.service.add(ME, ['again']);
      await t.service.add(ME, ['again']);
      expect(t.added).toHaveBeenCalledTimes(2);
    });

    it('does not tell the rooms of a write that failed', async () => {
      const t = setup();
      t.repository.addAll.mockRejectedValueOnce(new Error('down'));
      await expect(t.service.add(ME, ['x'])).rejects.toThrow('down');
      expect(t.added).not.toHaveBeenCalled();
    });

    it('a listener that throws does not undo the write', async () => {
      const t = setup();
      t.added.mockImplementation(() => {
        throw new Error('listener');
      });
      await expect(t.service.add(ME, ['x'])).resolves.toEqual({ items: [] });
    });
  });

  describe('remove', () => {
    it('deletes the caller’s own word only, is silent about a missing one and never tells the rooms', async () => {
      const t = setup();
      await expect(t.service.remove(ME, 'someone-elses')).resolves.toBeUndefined();
      expect(t.repository.removeOwn).toHaveBeenCalledWith(ME, 'someone-elses');
      expect(t.added).not.toHaveBeenCalled();
    });
  });

  describe('matches (the room’s question)', () => {
    it('is one query of the keys of the comment', async () => {
      const t = setup();
      t.repository.hasAnyKey.mockResolvedValueOnce(true);
      expect(await t.service.matches('host', 'a Red Flag here')).toBe(true);
      expect(t.repository.hasAnyKey).toHaveBeenCalledTimes(1);
      expect(t.repository.hasAnyKey).toHaveBeenCalledWith('host', lookupKeys('a Red Flag here'));
      expect(t.repository.hasAnyKey.mock.calls[0]![1]).toContain('red flag');
    });

    it('asks nothing of a comment with no word or emoji', async () => {
      const t = setup();
      expect(await t.service.matches('host', '...!?')).toBe(false);
      expect(t.repository.hasAnyKey).not.toHaveBeenCalled();
    });

    it('lets a failed read through, for the room to hide the comment', async () => {
      const t = setup();
      t.repository.hasAnyKey.mockRejectedValueOnce(new Error('down'));
      await expect(t.service.matches('host', 'hello')).rejects.toThrow('down');
    });

    it('is not gated: it asks for the host, not for the caller', async () => {
      const t = setup(null);
      await expect(t.service.matches('host', 'hello')).resolves.toBe(false);
      expect(t.repository.findProfile).not.toHaveBeenCalled();
    });
  });

  it('hasAny asks the host’s own rows', async () => {
    const t = setup();
    expect(await t.service.hasAny('host')).toBe(true);
    expect(t.repository.hasAny).toHaveBeenCalledWith('host');
  });
});
