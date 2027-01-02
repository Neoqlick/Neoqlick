import { SHEET_MAX_PAGES } from './swipe-flash';

/** What the author's sheet holds of one sticker's answers: the API's block and how far it was read. */
export type AnswerBlock = {
  id: string;
  type: 'POLL' | 'QUESTION' | 'SLIDER';
  prompt: string;
  options?: [string, string];
  emoji?: string;
  tally: { options: [number, number] } | { average: number; count: number } | { count: number };
  items: { ref: string; nickname: string; choice?: number; text?: string }[];
  /** Pages of this block that were read (one for all blocks on a refresh; "See more" reads the next). */
  pagesRead: number;
  totalPages: number;
};

/** What the API sends per sticker: `page` and `totalPages` of its people. */
export type ApiBlock = Omit<AnswerBlock, 'pagesRead'> & { page: number };

export type AnswersState = {
  blocks: AnswerBlock[];
  /** The first read has come back (a Flash with no poll, question or slider then shows nothing). */
  loaded: boolean;
  /** The first read failed: nothing is held. */
  failed: boolean;
  /** A later read failed: what is held stays, with a small note. */
  refreshFailed: boolean;
};

export const emptyAnswers: AnswersState = {
  blocks: [],
  loaded: false,
  failed: false,
  refreshFailed: false,
};

const known = (block: ApiBlock): boolean =>
  block.type === 'POLL' || block.type === 'QUESTION' || block.type === 'SLIDER';

/**
 * Page 1 of every block, read again: the tally and the newest people replace what was held. A block
 * that had only its first page is replaced whole (so a person who left is gone); a block the author
 * read further keeps what it had beyond the first page, and the people not shown again are kept.
 */
export function mergeFirstPage(previous: AnswersState, read: readonly ApiBlock[]): AnswersState {
  const blocks = read.filter(known).map((block): AnswerBlock => {
    const held = previous.blocks.find((one) => one.id === block.id);
    const { page: _page, ...rest } = block;
    if (!held || held.pagesRead <= 1) return { ...rest, pagesRead: 1 };
    const fresh = new Set(block.items.map((item) => item.ref));
    return {
      ...rest,
      items: [...block.items, ...held.items.filter((item) => !fresh.has(item.ref))],
      pagesRead: held.pagesRead,
    };
  });
  return { blocks, loaded: true, failed: false, refreshFailed: false };
}

/** The next page of one block: its people not yet shown are appended; the other blocks keep theirs. */
export function appendPage(
  previous: AnswersState,
  blockId: string,
  page: number,
  read: readonly ApiBlock[],
): AnswersState {
  const next = read.find((block) => block.id === blockId);
  if (!next) return previous;
  return {
    ...previous,
    refreshFailed: false,
    blocks: previous.blocks.map((block) => {
      if (block.id !== blockId) return block;
      const seen = new Set(block.items.map((item) => item.ref));
      return {
        ...block,
        tally: next.tally,
        totalPages: next.totalPages,
        items: [...block.items, ...next.items.filter((item) => !seen.has(item.ref))],
        pagesRead: page,
      };
    }),
  };
}

/** A read that failed: the first one leaves nothing, a later one keeps what is held. */
export function readFailed(previous: AnswersState): AnswersState {
  return previous.loaded
    ? { ...previous, refreshFailed: true }
    : { ...previous, failed: true, loaded: true };
}

/** Whether a block has pages left that the author may still ask for. */
export const hasMorePages = (block: AnswerBlock): boolean =>
  block.pagesRead < block.totalPages && block.pagesRead < SHEET_MAX_PAGES;

/** The word the author reads for a person's choice: the poll's option, or the slider's number. */
export function choiceLabel(block: AnswerBlock, choice: number | undefined): string | null {
  if (choice === undefined) return null;
  if (block.type === 'POLL') return block.options?.[choice === 1 ? 1 : 0] ?? String(choice + 1);
  return String(choice);
}
