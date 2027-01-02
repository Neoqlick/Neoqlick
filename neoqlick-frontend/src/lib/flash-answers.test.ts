import { describe, expect, it } from 'vitest';
import {
  appendPage,
  choiceLabel,
  emptyAnswers,
  hasMorePages,
  mergeFirstPage,
  nextPage,
  readFailed,
  removePerson,
  type ApiBlock,
} from './flash-answers';
import { SHEET_MAX_PAGES, SHEET_PAGE_SIZE } from './swipe-flash';

const person = (n: number) => ({ ref: `r${n}`, nickname: `n${n}`, text: `t${n}` });
const block = (patch: Partial<ApiBlock> = {}): ApiBlock => ({
  id: 'q1',
  type: 'QUESTION',
  prompt: 'Ask',
  tally: { count: 30 },
  items: [person(1), person(2)],
  page: 1,
  totalPages: 3,
  ...patch,
});

/** One full page of a question with 40 people: page 1 is r1 to r20, page 2 is r21 to r40. */
const page = (n: 1 | 2, patch: Partial<ApiBlock> = {}) =>
  block({
    tally: { count: 40 },
    totalPages: 2,
    page: n,
    items: Array.from({ length: SHEET_PAGE_SIZE }, (_, at) =>
      person((n - 1) * SHEET_PAGE_SIZE + at + 1),
    ),
    ...patch,
  });

describe('the answers held by the sheet', () => {
  it('holds nothing until the first read, and a Flash with no sticker stays empty', () => {
    expect(emptyAnswers.loaded).toBe(false);
    const none = mergeFirstPage(emptyAnswers, []);
    expect(none).toMatchObject({ loaded: true, blocks: [], failed: false });
  });

  it('drops a block of a type it does not know', () => {
    const read = mergeFirstPage(emptyAnswers, [block({ type: 'GAME' as never })]);
    expect(read.blocks).toEqual([]);
  });

  it('replaces a block that was read once, so a person who left is gone', () => {
    const first = mergeFirstPage(emptyAnswers, [block()]);
    const again = mergeFirstPage(first, [block({ items: [person(2)] })]);
    expect(again.blocks[0]!.items.map((one) => one.ref)).toEqual(['r2']);
  });

  it('keeps the pages the author read further, with the newest people first', () => {
    const first = mergeFirstPage(emptyAnswers, [page(1)]);
    const further = appendPage(first, 'q1', [page(2)]);
    expect(further.blocks[0]!.items).toHaveLength(SHEET_PAGE_SIZE * 2);
    const refreshed = mergeFirstPage(further, [
      block({ tally: { count: 41 }, items: [person(900), ...page(1).items.slice(0, -1)] }),
    ]);
    const refs = refreshed.blocks[0]!.items.map((one) => one.ref);
    expect(refs).toHaveLength(SHEET_PAGE_SIZE * 2 + 1);
    expect(refs[0]).toBe('r900');
    expect(refs.slice(-3)).toEqual(['r38', 'r39', 'r40']);
  });

  it('starts again from the first page when the count drops, so a person who left is not kept', () => {
    const further = appendPage(mergeFirstPage(emptyAnswers, [page(1)]), 'q1', [page(2)]);
    const dropped = mergeFirstPage(further, [
      block({ tally: { count: 39 }, items: page(1).items.slice(1) }),
    ]);
    expect(dropped.blocks[0]!.items).toHaveLength(SHEET_PAGE_SIZE - 1);
    expect(dropped.blocks[0]!.items.map((one) => one.ref)).not.toContain('r1');
    expect(dropped.blocks[0]!.items.map((one) => one.ref)).not.toContain('r25');
  });

  it('asks for the page after the people it holds, not after the pages it read', () => {
    const held = mergeFirstPage(emptyAnswers, [page(1)]).blocks[0]!;
    expect(nextPage(held)).toBe(2);
    // One of them was blocked: 19 are held, and page 1 is read again (nobody is skipped).
    expect(nextPage(removePerson({ ...emptyAnswers, blocks: [held] }, 'r3').blocks[0]!)).toBe(1);
  });

  it('takes a blocked person out of every block, and leaves the other ones alone', () => {
    const two = mergeFirstPage(emptyAnswers, [block(), block({ id: 'q2', items: [person(7)] })]);
    const without = removePerson(two, 'r1');
    expect(without.blocks[0]!.items.map((one) => one.ref)).toEqual(['r2']);
    expect(without.blocks[1]).toBe(two.blocks[1]);
  });

  it('never repeats a person when a page is read twice, and leaves the other blocks alone', () => {
    const two = mergeFirstPage(emptyAnswers, [block(), block({ id: 'q2', items: [person(7)] })]);
    const more = appendPage(two, 'q1', [block({ items: [person(2), person(3)], page: 2 })]);
    expect(more.blocks[0]!.items.map((one) => one.ref)).toEqual(['r1', 'r2', 'r3']);
    expect(more.blocks[1]).toBe(two.blocks[1]);
  });

  it('says a failed first read as failed, and a later one as a note that keeps what is held', () => {
    expect(readFailed(emptyAnswers)).toMatchObject({ failed: true, loaded: true });
    const held = mergeFirstPage(emptyAnswers, [block()]);
    const later = readFailed(held);
    expect(later.refreshFailed).toBe(true);
    expect(later.blocks).toBe(held.blocks);
    expect(mergeFirstPage(later, [block()]).refreshFailed).toBe(false);
  });

  it('offers more people only while there are some and under the sheet’s own limit', () => {
    const held = mergeFirstPage(emptyAnswers, [page(1, { totalPages: SHEET_MAX_PAGES + 5 })])
      .blocks[0]!;
    expect(hasMorePages(held)).toBe(true);
    const all = {
      ...held,
      items: Array.from({ length: SHEET_MAX_PAGES * SHEET_PAGE_SIZE }, (_, n) => person(n)),
    };
    expect(hasMorePages(all)).toBe(false);
    expect(hasMorePages({ ...held, totalPages: 1 })).toBe(false);
    expect(hasMorePages({ ...held, tally: { count: SHEET_PAGE_SIZE } })).toBe(false);
  });

  it('names a poll choice by its option and a slider choice by its number', () => {
    const poll = { ...block(), type: 'POLL', options: ['Tea', 'Coffee'] } as never;
    expect(choiceLabel(poll, 0)).toBe('Tea');
    expect(choiceLabel(poll, 1)).toBe('Coffee');
    expect(choiceLabel(poll, undefined)).toBeNull();
    expect(choiceLabel({ ...(poll as object), type: 'SLIDER' } as never, 73)).toBe('73');
  });
});
