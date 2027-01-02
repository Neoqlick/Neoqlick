import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const api = vi.hoisted(() => ({
  listMyHighlights: vi.fn(),
  createHighlight: vi.fn(),
  updateHighlight: vi.fn(),
  deleteHighlight: vi.fn(),
  getHighlight: vi.fn(),
  reportHighlightItem: vi.fn(),
  blockHighlightAuthor: vi.fn(),
  revalidated: [] as string[],
}));
vi.mock('@/lib/api/swipe-highlights', () => ({
  listMyHighlights: api.listMyHighlights,
  createHighlight: api.createHighlight,
  updateHighlight: api.updateHighlight,
  deleteHighlight: api.deleteHighlight,
  getHighlight: api.getHighlight,
  reportHighlightItem: api.reportHighlightItem,
  blockHighlightAuthor: api.blockHighlightAuthor,
}));
vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => api.revalidated.push(path),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) => {
    return (key: string) => `${namespace}.${key}`;
  },
}));

import {
  addToHighlightAction,
  blockHighlightAction,
  createHighlightAction,
  deleteHighlightAction,
  editHighlightAction,
  listMyHighlightsAction,
  readHighlightAction,
  reportHighlightItemAction,
} from './actions';

const H = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
const F1 = '1c2f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5c';
const F2 = '2d3f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5d';

const many = (n: number) =>
  Array.from({ length: n }, (_, i) => `${String(i).padStart(8, '0')}${F1.slice(8)}`);

const refuse = (
  status: number,
  code?: string,
  errors: { path: string; message: string }[] = [],
) => {
  throw new ApiError(status, { title: 'x', code, errors });
};

beforeEach(() => {
  for (const fn of Object.values(api)) if (typeof fn === 'function') fn.mockReset();
  api.revalidated.length = 0;
  api.createHighlight.mockResolvedValue({ id: H });
  api.updateHighlight.mockResolvedValue({ id: H });
  api.deleteHighlight.mockResolvedValue(undefined);
  api.listMyHighlights.mockResolvedValue([]);
});

describe('createHighlightAction', () => {
  it('sends the name trimmed, the Flashes once each and the cover, and refreshes the profile and the archive', async () => {
    const result = await createHighlightAction('en', {
      title: '  Trip ',
      flashIds: [F1, F2, F1],
      coverFlashId: F2,
    });
    expect(result).toEqual({ ok: true, id: H, title: 'Trip' });
    expect(api.createHighlight).toHaveBeenCalledWith({
      title: 'Trip',
      flashIds: [F1, F2],
      cover: { flashId: F2 },
    });
    expect(api.revalidated).toEqual(['/en/swipe/me', '/en/swipe/archive']);
  });

  it('sends the cover crop as four numbers inside the picture, and nothing else of what the form carried', async () => {
    await createHighlightAction('es', {
      title: 'Viaje',
      flashIds: [F1],
      coverFlashId: F1,
      crop: { x: 0, y: 0.21875, w: 1, h: 0.5625, extra: 'x' } as never,
    });
    expect(api.createHighlight).toHaveBeenCalledWith({
      title: 'Viaje',
      flashIds: [F1],
      cover: { flashId: F1, crop: { x: 0, y: 0.21875, w: 1, h: 0.5625 } },
    });
  });

  it('uses the default name when none is typed', async () => {
    await createHighlightAction('en', { title: '   ', flashIds: [F1], coverFlashId: F1 });
    expect(api.createHighlight.mock.calls[0]![0].title).toBe('Highlights');
  });

  it('refuses, without asking the API, what the API would refuse as malformed', async () => {
    const bad = [
      { title: 'x', flashIds: [], coverFlashId: F1 },
      { title: 'x', flashIds: ['not-an-id'], coverFlashId: F1 },
      { title: 'x', flashIds: [F1], coverFlashId: F2 },
      { title: 'x', flashIds: [F1], coverFlashId: 'nope' },
      {
        title: 'x',
        flashIds: Array.from({ length: 31 }, (_, i) => `${i}${F1.slice(1)}`),
        coverFlashId: F1,
      },
      { title: 'x', flashIds: [F1], coverFlashId: F1, crop: { x: 0.5, y: 0, w: 0.9, h: 0.5 } },
      { title: 'x', flashIds: [F1], coverFlashId: F1, crop: { x: 0, y: 0, w: 0, h: 0.5 } },
      { title: 'x', flashIds: [F1], coverFlashId: F1, crop: { x: Number.NaN, y: 0, w: 1, h: 1 } },
    ];
    for (const input of bad) {
      const result = await createHighlightAction('en', input);
      expect(result.ok, JSON.stringify(input)).toBe(false);
    }
    expect(api.createHighlight).not.toHaveBeenCalled();
  });

  it.each([
    [409, 'ARCHIVE_TERMS', 'terms'],
    // The limit of Destacados no longer exists: a 409 with its old code is a plain error.
    [409, 'HIGHLIGHT_LIMIT', 'error'],
    [409, 'HIGHLIGHT_ONCE', 'once'],
    [507, 'ARCHIVE_FULL', 'full'],
    [400, 'CROP_TOO_SMALL', 'cropTooSmall'],
    [429, undefined, 'busy'],
  ] as const)(
    'says the refusal %s %s as %s, in the words of Swipe.highlights.errors',
    async (status, code, refusal) => {
      api.createHighlight.mockImplementationOnce(async () => refuse(status, code));
      const result = await createHighlightAction('en', {
        title: 'x',
        flashIds: [F1],
        coverFlashId: F1,
      });
      expect(result).toEqual({
        ok: false,
        refusal,
        message: `Swipe.highlights.errors.${refusal}`,
      });
      expect(api.revalidated).toEqual([]);
    },
  );

  it('says a name with contact details as such', async () => {
    api.createHighlight.mockImplementationOnce(async () =>
      refuse(400, undefined, [{ path: 'title', message: 'no contact' }]),
    );
    const result = await createHighlightAction('en', {
      title: 'x',
      flashIds: [F1],
      coverFlashId: F1,
    });
    expect(result).toMatchObject({ ok: false, refusal: 'contact' });
  });

  it('a failure that is not the API’s is the generic text', async () => {
    api.createHighlight.mockRejectedValueOnce(new Error('network'));
    const result = await createHighlightAction('en', {
      title: 'x',
      flashIds: [F1],
      coverFlashId: F1,
    });
    expect(result).toMatchObject({ ok: false, refusal: 'error' });
  });
});

describe('input that did not come from our page returns an error instead of throwing', () => {
  const bad = [undefined, null, 'x', 5, {}, [1], [null], ['nope']] as never[];

  it('create: not an object, ids that are not an array of ids, a crop that is not four numbers', async () => {
    for (const input of bad) {
      expect(await createHighlightAction('en', input), JSON.stringify(input)).toMatchObject({
        ok: false,
      });
    }
    for (const flashIds of bad) {
      const result = await createHighlightAction('en', { title: 'x', flashIds, coverFlashId: F1 });
      expect(result).toMatchObject({ ok: false });
    }
    for (const crop of [null, 'x', 5, [], { x: '0', y: 0, w: 1, h: 1 }] as never[]) {
      const result = await createHighlightAction('en', {
        title: 'x',
        flashIds: [F1],
        coverFlashId: F1,
        crop,
      });
      expect(result, JSON.stringify(crop)).toMatchObject({ ok: false });
    }
    expect(api.createHighlight).not.toHaveBeenCalled();
  });

  it('create: a name that is not text is the default name, not a throw', async () => {
    await createHighlightAction('en', { title: 7 as never, flashIds: [F1], coverFlashId: F1 });
    expect(api.createHighlight.mock.calls[0]![0].title).toBe('Highlights');
  });

  it('add and edit: bad lists, a removal past one request, a missing edit', async () => {
    for (const ids of bad) {
      expect(await addToHighlightAction('en', H, ids)).toMatchObject({ ok: false });
      expect(await editHighlightAction('en', H, { remove: ids })).toMatchObject({ ok: false });
    }
    const over = many(201);
    expect(await editHighlightAction('en', H, { remove: over })).toMatchObject({ ok: false });
    for (const edit of [null, undefined, 'x', 5] as never[]) {
      expect(await editHighlightAction('en', H, edit)).toMatchObject({ ok: false });
    }
    expect(await editHighlightAction('en', H, { title: 5 as never })).toMatchObject({ ok: true });
    expect(api.updateHighlight).toHaveBeenCalledTimes(1);
  });

  it('report: no input at all is the error text', async () => {
    expect(await reportHighlightItemAction('en', H, F1, undefined as never)).toEqual({
      ok: false,
      message: 'Swipe.flash.viewer.reportError',
    });
  });
});

describe('a Destacado has no highest number of Flashes', () => {
  it('creates with the first 200 and adds the rest in runs of 200, in order', async () => {
    const ids = many(450);
    const result = await createHighlightAction('en', {
      title: 'Big',
      flashIds: ids,
      coverFlashId: ids[0]!,
    });
    expect(result).toMatchObject({ ok: true });
    expect(api.createHighlight.mock.calls[0]![0].flashIds).toEqual(ids.slice(0, 200));
    expect(api.updateHighlight.mock.calls.map((call) => call[1])).toEqual([
      { add: ids.slice(200, 400) },
      { add: ids.slice(400) },
    ]);
  });

  it('puts a cover from a later run in the creation', async () => {
    const ids = many(300);
    await createHighlightAction('en', { title: 'Big', flashIds: ids, coverFlashId: ids[250]! });
    const sent = api.createHighlight.mock.calls[0]![0].flashIds as string[];
    expect(sent).toHaveLength(200);
    expect(sent[0]).toBe(ids[250]);
    const added = api.updateHighlight.mock.calls.flatMap((call) => call[1].add as string[]);
    expect([...sent, ...added].toSorted()).toEqual([...ids].toSorted());
  });

  it('when a later run fails, gives back the Destacado that exists so a second is never made', async () => {
    api.updateHighlight.mockImplementationOnce(async () => refuse(507, 'ARCHIVE_FULL'));
    const ids = many(450);
    const result = await createHighlightAction('en', {
      title: 'Big',
      flashIds: ids,
      coverFlashId: ids[0]!,
    });
    expect(result).toMatchObject({ ok: false, refusal: 'full', partial: { id: H, title: 'Big' } });
    expect(api.createHighlight).toHaveBeenCalledTimes(1);
  });

  it('adds 450 to an existing one in three calls', async () => {
    expect(await addToHighlightAction('en', H, many(450))).toEqual({ ok: true });
    expect(api.updateHighlight).toHaveBeenCalledTimes(3);
  });

  it('says the refusal of a later run, and still refreshes what the first ones did', async () => {
    api.updateHighlight.mockImplementationOnce(async () => refuse(507, 'ARCHIVE_FULL'));
    const result = await addToHighlightAction('en', H, many(450));
    expect(result).toMatchObject({ ok: false, refusal: 'full' });
    expect(api.revalidated).toEqual(['/en/swipe/me', '/en/swipe/archive']);
  });
});

describe('addToHighlightAction', () => {
  it('adds the Flashes to the Destacado (once each)', async () => {
    expect(await addToHighlightAction('en', H, [F1, F2, F1])).toEqual({ ok: true });
    expect(api.updateHighlight).toHaveBeenCalledWith(H, { add: [F1, F2] });
  });

  it('refuses bad ids without asking, and says 409 ARCHIVE_TERMS as the rules', async () => {
    expect(await addToHighlightAction('en', 'nope', [F1])).toMatchObject({ ok: false });
    expect(await addToHighlightAction('en', H, [])).toMatchObject({ ok: false });
    expect(await addToHighlightAction('en', H, ['nope'])).toMatchObject({ ok: false });
    expect(api.updateHighlight).not.toHaveBeenCalled();
    api.updateHighlight.mockImplementationOnce(async () => refuse(409, 'ARCHIVE_TERMS'));
    expect(await addToHighlightAction('en', H, [F1])).toMatchObject({
      ok: false,
      refusal: 'terms',
    });
  });
});

describe('editHighlightAction', () => {
  it('sends only the parts that were asked for', async () => {
    await editHighlightAction('en', H, { title: ' New name ' });
    await editHighlightAction('en', H, { remove: [F1, F1] });
    await editHighlightAction('en', H, { coverFlashId: F2, crop: { x: 0, y: 0, w: 1, h: 1 } });
    expect(api.updateHighlight.mock.calls).toEqual([
      [H, { title: 'New name' }],
      [H, { remove: [F1] }],
      [H, { cover: { flashId: F2, crop: { x: 0, y: 0, w: 1, h: 1 } } }],
    ]);
  });

  it('says when taking out the last Flash deleted the Destacado', async () => {
    api.updateHighlight.mockResolvedValueOnce({ id: H, deleted: true });
    expect(await editHighlightAction('en', H, { remove: [F1] })).toEqual({
      ok: true,
      deleted: true,
    });
    api.updateHighlight.mockResolvedValueOnce({ id: H });
    expect(await editHighlightAction('en', H, { title: 'x' })).toEqual({
      ok: true,
      deleted: false,
    });
  });

  it('refuses an empty edit, bad ids and an empty removal without asking', async () => {
    expect(await editHighlightAction('en', H, {})).toMatchObject({ ok: false });
    expect(await editHighlightAction('en', 'nope', { title: 'x' })).toMatchObject({ ok: false });
    expect(await editHighlightAction('en', H, { remove: [] })).toMatchObject({ ok: false });
    expect(await editHighlightAction('en', H, { remove: ['nope'] })).toMatchObject({ ok: false });
    expect(await editHighlightAction('en', H, { coverFlashId: 'nope' })).toMatchObject({
      ok: false,
    });
    expect(api.updateHighlight).not.toHaveBeenCalled();
  });
});

describe('deleteHighlightAction, readHighlightAction, listMyHighlightsAction', () => {
  it('deletes by id, never by a malformed one', async () => {
    expect(await deleteHighlightAction('en', H)).toEqual({ ok: true });
    expect(api.deleteHighlight).toHaveBeenCalledWith(H);
    expect(await deleteHighlightAction('en', 'nope')).toMatchObject({ ok: false });
    expect(api.deleteHighlight).toHaveBeenCalledTimes(1);
  });

  it('reads the Flashes of one Destacado as bare ids, nothing else', async () => {
    api.getHighlight.mockResolvedValueOnce({
      id: H,
      title: 'Trip',
      nickname: 'ana',
      items: [
        { id: F1, ageDays: 3 },
        { id: F2, ageDays: 4 },
      ],
    });
    expect(await readHighlightAction('en', H)).toEqual({
      ok: true,
      items: [{ id: F1 }, { id: F2 }],
    });
  });

  it('lists my Destacados, and says a failure', async () => {
    const items = [{ id: H, title: 'Trip', count: 1, coverFlashId: F1, position: 0 }];
    api.listMyHighlights.mockResolvedValueOnce(items);
    expect(await listMyHighlightsAction('en')).toEqual({ ok: true, items });
    api.listMyHighlights.mockRejectedValueOnce(new ApiError(503, { title: 'down' }));
    expect(await listMyHighlightsAction('en')).toMatchObject({ ok: false, refusal: 'error' });
  });
});

describe('the viewer’s report and block of a Destacado', () => {
  it('reports one item through the Destacado, with the reason, the text and the optional block', async () => {
    api.reportHighlightItem.mockResolvedValue(undefined);
    const result = await reportHighlightItemAction('en', H, F1, {
      reason: 'SPAM',
      details: '  text ',
      block: true,
    });
    expect(result).toEqual({ ok: true });
    expect(api.reportHighlightItem).toHaveBeenCalledWith(H, F1, {
      reason: 'SPAM',
      details: 'text',
      block: true,
    });
  });

  it('refuses a reason that is not one of the seven, and bad ids, without asking', async () => {
    expect(await reportHighlightItemAction('en', H, F1, { reason: 'WHATEVER' })).toEqual({
      ok: false,
      message: 'Swipe.flash.viewer.reportError',
    });
    expect(await reportHighlightItemAction('en', 'nope', F1, { reason: 'SPAM' })).toMatchObject({
      ok: false,
    });
    expect(api.reportHighlightItem).not.toHaveBeenCalled();
  });

  it('says a failed report and a failed block', async () => {
    api.reportHighlightItem.mockRejectedValueOnce(new Error('x'));
    expect(await reportHighlightItemAction('en', H, F1, { reason: 'SPAM' })).toEqual({
      ok: false,
      message: 'Swipe.flash.viewer.reportError',
    });
    api.blockHighlightAuthor.mockRejectedValueOnce(new Error('x'));
    expect(await blockHighlightAction('en', H)).toEqual({
      ok: false,
      message: 'Swipe.flash.viewer.blockError',
    });
  });

  it('blocks the author of the Destacado by its id, and refreshes the deck', async () => {
    api.blockHighlightAuthor.mockResolvedValue(undefined);
    expect(await blockHighlightAction('en', H)).toEqual({ ok: true });
    expect(api.blockHighlightAuthor).toHaveBeenCalledWith(H);
    expect(api.revalidated).toEqual(['/en/swipe/deck']);
    expect(await blockHighlightAction('en', 'nope')).toMatchObject({ ok: false });
  });
});
