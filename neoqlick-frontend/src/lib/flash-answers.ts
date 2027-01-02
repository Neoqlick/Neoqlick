import { SHEET_MAX_PAGES, SHEET_PAGE_SIZE } from './swipe-flash';

/** What the author's sheet holds of one sticker's answers: the API's block and how far it was read. */
export type AnswerBlock = {
  id: string;
  type: 'POLL' | 'QUESTION' | 'SLIDER';
  prompt: string;
  options?: [string, string];
  emoji?: string;
  tally: { options: [number, number] } | { average: number; count: number } | { count: number };
  items: { ref: string; nickname: string; choice?: number; text?: string }[];
  totalPages: number;
};

/** What the API sends per sticker: `page` and `totalPages` of its people. */
export type ApiBlock = AnswerBlock & { page: number };

/** How many people answered, as the API counts them. */
export const answerCount = (block: Pick<AnswerBlock, 'tally'>): number =>
  'options' in block.tally ? block.tally.options[0] + block.tally.options[1] : block.tally.count;

/**
 * The page "See more" asks for: the one after the people held, as the list of who watched does, so
 * a person who left (or was blocked) never makes the next page skip someone.
 */
export const nextPage = (block: Pick<AnswerBlock, 'items'>): number =>
  Math.floor(block.items.length / SHEET_PAGE_SIZE) + 1;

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
 * read further keeps what it had beyond the first page, and the people not shown again are kept,
 * unless the count dropped (someone withdrew, left or was blocked): then it starts again from page
 * 1, because what is held beyond it may have shifted.
 */
export function mergeFirstPage(previous: AnswersState, read: readonly ApiBlock[]): AnswersState {
  const blocks = read.filter(known).map((block): AnswerBlock => {
    const held = previous.blocks.find((one) => one.id === block.id);
    const { page: _page, ...rest } = block;
    if (!held || held.items.length <= SHEET_PAGE_SIZE || answerCount(block) < answerCount(held)) {
      return rest;
    }
    const fresh = new Set(block.items.map((item) => item.ref));
    return {
      ...rest,
      items: [...block.items, ...held.items.filter((item) => !fresh.has(item.ref))],
    };
  });
  return { blocks, loaded: true, failed: false, refreshFailed: false };
}

/** The next page of one block: its people not yet shown are appended; the other blocks keep theirs. */
export function appendPage(
  previous: AnswersState,
  blockId: string,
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
      };
    }),
  };
}

/** A person is gone from every block (blocked from here): their answers are not shown again. */
export function removePerson(previous: AnswersState, ref: string): AnswersState {
  return {
    ...previous,
    blocks: previous.blocks.map((block) =>
      block.items.some((item) => item.ref === ref)
        ? { ...block, items: block.items.filter((item) => item.ref !== ref) }
        : block,
    ),
  };
}

/** A read that failed: the first one leaves nothing, a later one keeps what is held. */
export function readFailed(previous: AnswersState): AnswersState {
  return previous.loaded
    ? { ...previous, refreshFailed: true }
    : { ...previous, failed: true, loaded: true };
}

/** Whether a block has people left that the author may still ask for. */
export const hasMorePages = (block: AnswerBlock): boolean =>
  block.items.length < answerCount(block) &&
  nextPage(block) <= Math.min(block.totalPages, SHEET_MAX_PAGES);

/** The word the author reads for a person's choice: the poll's option, or the slider's number. */
export function choiceLabel(block: AnswerBlock, choice: number | undefined): string | null {
  if (choice === undefined) return null;
  if (block.type === 'POLL') return block.options?.[choice === 1 ? 1 : 0] ?? String(choice + 1);
  return String(choice);
}
