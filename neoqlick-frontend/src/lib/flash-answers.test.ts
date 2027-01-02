import { describe, expect, it } from 'vitest';
import {
  appendPage,
  choiceLabel,
  emptyAnswers,
  hasMorePages,
  mergeFirstPage,
  readFailed,
  type ApiBlock,
} from './flash-answers';
import { SHEET_MAX_PAGES } from './swipe-flash';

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
    const first = mergeFirstPage(emptyAnswers, [block()]);
    const further = appendPage(first, 'q1', 2, [block({ items: [person(3), person(4)], page: 2 })]);
    expect(further.blocks[0]).toMatchObject({ pagesRead: 2 });
    const refreshed = mergeFirstPage(further, [block({ items: [person(9), person(1)] })]);
    expect(refreshed.blocks[0]!.items.map((one) => one.ref)).toEqual([
      'r9',
      'r1',
      'r2',
      'r3',
      'r4',
    ]);
    expect(refreshed.blocks[0]!.pagesRead).toBe(2);
  });

  it('never repeats a person when a page is read twice, and leaves the other blocks alone', () => {
    const two = mergeFirstPage(emptyAnswers, [block(), block({ id: 'q2', items: [person(7)] })]);
    const more = appendPage(two, 'q1', 2, [block({ items: [person(2), person(3)], page: 2 })]);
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

  it('offers more pages only while there are some and under the sheet’s own limit', () => {
    const held = mergeFirstPage(emptyAnswers, [block({ totalPages: SHEET_MAX_PAGES + 5 })])
      .blocks[0]!;
    expect(hasMorePages(held)).toBe(true);
    expect(hasMorePages({ ...held, pagesRead: SHEET_MAX_PAGES })).toBe(false);
    expect(hasMorePages({ ...held, totalPages: 1 })).toBe(false);
  });

  it('names a poll choice by its option and a slider choice by its number', () => {
    const poll = { ...block(), type: 'POLL', options: ['Tea', 'Coffee'], pagesRead: 1 } as never;
    expect(choiceLabel(poll, 0)).toBe('Tea');
    expect(choiceLabel(poll, 1)).toBe('Coffee');
    expect(choiceLabel(poll, undefined)).toBeNull();
    expect(choiceLabel({ ...(poll as object), type: 'SLIDER' } as never, 73)).toBe('73');
  });
});
