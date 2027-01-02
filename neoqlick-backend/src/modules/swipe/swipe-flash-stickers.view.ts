/**
 * How a Flash's stickers are said to someone: to a viewer, to the author, never to a person who
 * must not see them. Reads the answers and, for a mention, the match; the rules of what is shown
 * (the 5-answer rule, who sees a mention) are here and nowhere else.
 */
import type { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { matchedWith, visibleOwner } from './swipe-flash.viewable.js';
import {
  readStored,
  type StoredInteractive,
  type StoredSticker,
} from './swipe-flash-stickers.rules.js';

type Db = PrismaService | Prisma.TransactionClient;

/** Results are shown only once the viewer has answered and at least this many people have. */
export const RESULTS_MIN_ANSWERS = 5;

interface Placed {
  id: string;
  x: number;
  y: number;
  scale: number;
  rotation: number;
}

export type StickerResults = { percent: [number, number] } | { average: number } | null;
export type StickerAnswer = { choice: number } | { text: string } | null;

export type StickerView =
  | (Placed & {
      type: 'POLL';
      prompt: string;
      options: [string, string];
      myAnswer: StickerAnswer;
      results: StickerResults;
    })
  | (Placed & { type: 'QUESTION'; prompt: string; myAnswer: StickerAnswer; results: null })
  | (Placed & {
      type: 'SLIDER';
      prompt: string;
      emoji: string;
      myAnswer: StickerAnswer;
      results: StickerResults;
    })
  /** For the mentioned person: where the chat with the author is. */
  | (Placed & { type: 'MENTION'; matchId: string })
  /** For the author: the person's name while the match, no block and standing hold; else null. */
  | (Placed & { type: 'MENTION'; nickname: string | null });

const placed = (sticker: StoredSticker): Placed => ({
  id: sticker.id,
  x: sticker.x,
  y: sticker.y,
  scale: sticker.scale,
  rotation: sticker.rotation,
});

/** Two integer percentages that sum to 100 (largest remainder). */
export function percentages(first: number, second: number): [number, number] {
  const total = first + second;
  if (total === 0) return [0, 0];
  const a = Math.floor((first * 100) / total);
  const b = Math.floor((second * 100) / total);
  const left = 100 - a - b;
  if (left === 0) return [a, b];
  const firstRemainder = (first * 100) % total;
  const secondRemainder = (second * 100) % total;
  return firstRemainder >= secondRemainder ? [a + left, b] : [a, b + left];
}

/** What the answers of one sticker come to, or null below the minimum or for a question. */
export function resultsOf(
  sticker: StoredInteractive,
  counts: { choice: number | null; n: number }[],
): StickerResults {
  if (sticker.type === 'QUESTION') return null;
  const total = counts.reduce((sum, row) => sum + row.n, 0);
  if (total < RESULTS_MIN_ANSWERS) return null;
  if (sticker.type === 'POLL') {
    const first = counts.find((row) => row.choice === 0)?.n ?? 0;
    const second = counts.find((row) => row.choice === 1)?.n ?? 0;
    return { percent: percentages(first, second) };
  }
  const sum = counts.reduce((acc, row) => acc + (row.choice ?? 0) * row.n, 0);
  return { average: Math.round(sum / total) };
}

/**
 * The names of the mentioned people of a Flash's author that still hold (a match, no block either
 * way, in standing), in one query for any number of ids.
 */
export async function mentionStanding(
  db: Db,
  ownerId: string,
  ids: string[],
  now: Date,
): Promise<Map<string, string | null>> {
  const standing = new Map<string, string | null>();
  if (ids.length === 0) return standing;
  const people = await db.user.findMany({
    where: { id: { in: ids }, AND: [visibleOwner(ownerId, now), matchedWith(ownerId)] },
    select: { id: true, username: true },
  });
  for (const person of people) standing.set(person.id, person.username);
  return standing;
}

/** The ids of the people a Flash's stickers mention. */
export function mentionedIds(stickers: unknown): string[] {
  return readStored(stickers).flatMap((entry) => (entry.type === 'MENTION' ? [entry.userId] : []));
}

/**
 * The stickers as `viewerId` sees them on a Flash of `ownerId`. The author sees every mention (with
 * the name only while the match, no block either way and standing hold) and no answers here (they
 * have their own route). A viewer sees the interactive stickers with their own answer and, once
 * they have answered and enough have, the results; a mention only if it is theirs and still holds.
 */
export async function stickersView(
  db: Db,
  flash: { id: string; ownerId: string; stickers: unknown },
  viewerId: string,
  now: Date,
  /** The standing of the mentioned people, when the caller read it for many Flashes at once. */
  knownStanding?: Map<string, string | null>,
): Promise<StickerView[]> {
  const stored = readStored(flash.stickers);
  if (stored.length === 0) return [];
  const own = flash.ownerId === viewerId;
  const mentionIds = mentionedIds(flash.stickers);
  const standing = knownStanding ?? (await mentionStanding(db, flash.ownerId, mentionIds, now));
  const mine = new Map<string, StickerAnswer>();
  const counts = new Map<string, { choice: number | null; n: number }[]>();
  if (!own && stored.some((entry) => entry.type !== 'MENTION')) {
    const given = await db.swipeFlashAnswer.findMany({
      where: { flashId: flash.id, viewerId, withdrawn: false },
      select: { stickerId: true, kind: true, choice: true, text: true },
    });
    for (const row of given) {
      mine.set(
        row.stickerId,
        row.kind === 'QUESTION' ? { text: row.text ?? '' } : { choice: row.choice ?? 0 },
      );
    }
    if (given.some((row) => row.kind !== 'QUESTION')) {
      const grouped = await db.swipeFlashAnswer.groupBy({
        by: ['stickerId', 'choice'],
        where: { flashId: flash.id, withdrawn: false, kind: { not: 'QUESTION' } },
        _count: { _all: true },
      });
      for (const row of grouped) {
        const list = counts.get(row.stickerId) ?? [];
        list.push({ choice: row.choice, n: row._count._all });
        counts.set(row.stickerId, list);
      }
    }
  }
  let matchId: Map<string, string> | null = null;
  if (!own && mentionIds.includes(viewerId) && standing.has(viewerId)) {
    const match = await db.swipeMatch.findFirst({
      where: {
        OR: [
          { userAId: flash.ownerId, userBId: viewerId },
          { userAId: viewerId, userBId: flash.ownerId },
        ],
      },
      select: { id: true },
    });
    if (match) matchId = new Map([[viewerId, match.id]]);
  }
  const out: StickerView[] = [];
  for (const entry of stored) {
    if (entry.type === 'MENTION') {
      if (own) {
        out.push({
          ...placed(entry),
          type: 'MENTION',
          nickname: standing.get(entry.userId) ?? null,
        });
      } else if (entry.userId === viewerId && matchId?.get(viewerId)) {
        out.push({ ...placed(entry), type: 'MENTION', matchId: matchId.get(viewerId) as string });
      }
      continue;
    }
    const myAnswer = mine.get(entry.id) ?? null;
    const results = myAnswer ? resultsOf(entry, counts.get(entry.id) ?? []) : null;
    if (entry.type === 'POLL') {
      out.push({
        ...placed(entry),
        type: 'POLL',
        prompt: entry.prompt,
        options: entry.options,
        myAnswer,
        results,
      });
    } else if (entry.type === 'QUESTION') {
      out.push({
        ...placed(entry),
        type: 'QUESTION',
        prompt: entry.prompt,
        myAnswer,
        results: null,
      });
    } else {
      out.push({
        ...placed(entry),
        type: 'SLIDER',
        prompt: entry.prompt,
        emoji: entry.emoji,
        myAnswer,
        results,
      });
    }
  }
  return out;
}
