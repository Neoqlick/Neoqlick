import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { listedViewerWhere } from './swipe-flash.viewable.js';
import { SwipeFlashLifeRepository } from './swipe-flash-life.repository.js';
import { SwipeFlashViewRepository, TX_OPTIONS } from './swipe-flash-view.repository.js';
import { viewerRef } from './swipe-flash-view.rules.js';
import { readStored, type StoredInteractive } from './swipe-flash-stickers.rules.js';
import { resultsOf, type StickerResults } from './swipe-flash-stickers.view.js';

/** What a person answers: a poll's option, a slider's value or a question's text. */
export type AnswerInput = { choice: number } | { text: string };

export type PutOutcome =
  'NOT_FOUND' | 'INVALID' | 'ANSWERED' | { myAnswer: AnswerInput; results: StickerResults };

export const ANSWERS_PAGE_SIZE = 20;

export interface AnswerSheetSticker {
  id: string;
  type: 'POLL' | 'QUESTION' | 'SLIDER';
  prompt: string;
  /** A poll's two options (the author reads the counts by their words). */
  options?: [string, string];
  /** A slider's emoji. */
  emoji?: string;
  tally: { options: [number, number] } | { average: number; count: number } | { count: number };
  items: { ref: string; nickname: string; choice?: number; text?: string }[];
  page: number;
  totalPages: number;
}

/** The answers to the stickers of a Flash: written under the opening's locks, read for the author. */
@Injectable()
export class SwipeFlashAnswerRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly views: SwipeFlashViewRepository,
    private readonly life: SwipeFlashLifeRepository,
  ) {}

  /**
   * One answer, once. The locks and the conditions are the reaction's (the pair, the accounts, the
   * Flash `FOR SHARE`, the person's own view row, then "may they still open it" read again), so a
   * block or an end never leaves a row behind. A second answer to the same sticker, a withdrawn
   * question's included, is 'ANSWERED' and changes nothing.
   */
  async put(
    viewerId: string,
    flashId: string,
    stickerId: string,
    input: AnswerInput,
    viewerName: string,
    now: Date,
  ): Promise<PutOutcome> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.views.lockFlash(tx, viewerId, flashId);
      if (!locked || locked.own) return 'NOT_FOUND';
      await tx.$queryRaw`SELECT 1 FROM swipe_flash_views
        WHERE flash_id = ${flashId}::uuid AND viewer_id = ${viewerId}::uuid FOR UPDATE`;
      const view = await tx.swipeFlashView.findUnique({
        where: { flashId_viewerId: { flashId, viewerId } },
        select: { servedAt: true, listed: true },
      });
      if (!view?.servedAt || !view.listed) return 'NOT_FOUND';
      if (!(await this.views.allowed(tx, viewerId, flashId, false, now))) return 'NOT_FOUND';
      const flash = await tx.swipeFlash.findUnique({
        where: { id: flashId },
        select: { stickers: true },
      });
      const sticker = readStored(flash?.stickers).find(
        (entry): entry is StoredInteractive => entry.id === stickerId && entry.type !== 'MENTION',
      );
      if (!sticker) return 'NOT_FOUND';
      const fits =
        sticker.type === 'QUESTION'
          ? 'text' in input
          : 'choice' in input &&
            (sticker.type === 'POLL'
              ? input.choice === 0 || input.choice === 1
              : input.choice >= 0 && input.choice <= 100);
      if (!fits) return 'INVALID';
      const inserted = await tx.$executeRaw`INSERT INTO swipe_flash_answers
          (flash_id, viewer_id, sticker_id, kind, choice, text, withdrawn, viewer_name)
        VALUES (${flashId}::uuid, ${viewerId}::uuid, ${stickerId}::uuid,
          ${sticker.type}::"SwipeFlashAnswerKind",
          ${'choice' in input ? input.choice : null}::smallint,
          ${'text' in input ? input.text : null}, false, ${viewerName})
        ON CONFLICT DO NOTHING`;
      if (inserted === 0) return 'ANSWERED';
      return { myAnswer: input, results: await this.results(tx, flashId, sticker) };
    }, TX_OPTIONS);
  }

  private async results(
    tx: Pick<PrismaService, 'swipeFlashAnswer'>,
    flashId: string,
    sticker: StoredInteractive,
  ): Promise<StickerResults> {
    if (sticker.type === 'QUESTION') return null;
    const grouped = await tx.swipeFlashAnswer.groupBy({
      by: ['choice'],
      where: { flashId, stickerId: sticker.id, withdrawn: false },
      _count: { _all: true },
    });
    return resultsOf(
      sticker,
      grouped.map((row) => ({ choice: row.choice, n: row._count._all })),
    );
  }

  /**
   * `DELETE`: a question answer becomes a tombstone (no text, no name: the person can never answer
   * that sticker again); anything else changes nothing. Only the caller's own row is touched.
   */
  async withdraw(viewerId: string, flashId: string, stickerId: string): Promise<void> {
    await this.prisma.swipeFlashAnswer.updateMany({
      where: { flashId, viewerId, stickerId, kind: 'QUESTION', withdrawn: false },
      data: { withdrawn: true, text: null, viewerName: null },
    });
  }

  /** The author's own `LIVE` Flash in time with the author in standing, else null. */
  private async ownLive(
    tx: Pick<PrismaService, 'swipeFlash'>,
    ownerId: string,
    flashId: string,
    now: Date,
  ) {
    return tx.swipeFlash.findFirst({
      where: { id: flashId, ownerId, status: 'LIVE', expiresAt: { gt: now } },
      select: { id: true, stickers: true },
    });
  }

  /**
   * The author's page of answers: for each question, poll and slider, its tally and a page of the
   * people who answered it. Only people still in the author's list; a withdrawn answer counts
   * nowhere. Ordered by the name they answered with, then by id: there is no time to order by.
   */
  async sheet(
    ownerId: string,
    flashId: string,
    page: number,
    now: Date,
  ): Promise<{ stickers: AnswerSheetSticker[] } | null> {
    return this.prisma.$transaction(
      async (tx) => {
        const flash = await this.ownLive(tx, ownerId, flashId, now);
        if (!flash || !(await this.life.authorInStanding(ownerId, now, tx))) return null;
        const stickers = readStored(flash.stickers).filter(
          (entry): entry is StoredInteractive => entry.type !== 'MENTION',
        );
        const out: AnswerSheetSticker[] = [];
        for (const sticker of stickers) {
          const where = {
            flashId,
            stickerId: sticker.id,
            withdrawn: false,
            viewer: { swipeFlashViews: { some: { flashId, ...listedViewerWhere(ownerId, now) } } },
          };
          const total = await tx.swipeFlashAnswer.count({ where });
          const rows = await tx.swipeFlashAnswer.findMany({
            where,
            orderBy: [{ viewerName: 'asc' }, { viewerId: 'asc' }],
            skip: (page - 1) * ANSWERS_PAGE_SIZE,
            take: ANSWERS_PAGE_SIZE,
            select: { viewerId: true, viewerName: true, choice: true, text: true },
          });
          const items = rows.map((row) => ({
            ref: viewerRef(flashId, row.viewerId),
            nickname: row.viewerName ?? '',
            ...(sticker.type === 'QUESTION'
              ? { text: row.text ?? '' }
              : { choice: row.choice ?? 0 }),
          }));
          let tally: AnswerSheetSticker['tally'];
          if (sticker.type === 'QUESTION') {
            tally = { count: total };
          } else {
            const grouped = await tx.swipeFlashAnswer.groupBy({
              by: ['choice'],
              where,
              _count: { _all: true },
            });
            const n = (value: number) =>
              grouped.find((row) => row.choice === value)?._count._all ?? 0;
            if (sticker.type === 'POLL') {
              tally = { options: [n(0), n(1)] };
            } else {
              const sum = grouped.reduce(
                (acc, row) => acc + (row.choice ?? 0) * row._count._all,
                0,
              );
              tally = { average: total === 0 ? 0 : Math.round(sum / total), count: total };
            }
          }
          out.push({
            id: sticker.id,
            type: sticker.type,
            prompt: sticker.prompt,
            ...(sticker.type === 'POLL' ? { options: sticker.options } : {}),
            ...(sticker.type === 'SLIDER' ? { emoji: sticker.emoji } : {}),
            tally,
            items,
            page,
            totalPages: Math.max(1, Math.ceil(total / ANSWERS_PAGE_SIZE)),
          });
        }
        return { stickers: out };
      },
      { isolationLevel: 'RepeatableRead', maxWait: 10_000, timeout: 15_000 },
    );
  }

  /**
   * What a report needs: every question of the Flash that the person whose reference it is
   * answered, in the order of the stickers, each with its prompt and the answer (null for a
   * withdrawn one), on the author's own live Flash. The reference names a person, and a Flash can
   * hold several questions. Null when the person answered none.
   */
  async forReport(
    ownerId: string,
    flashId: string,
    ref: string,
    now: Date,
  ): Promise<{ answererId: string; items: { prompt: string; text: string | null }[] } | null> {
    const flash = await this.ownLive(this.prisma, ownerId, flashId, now);
    if (!flash) return null;
    const rows = await this.prisma.swipeFlashAnswer.findMany({
      where: { flashId, kind: 'QUESTION' },
      select: { viewerId: true, stickerId: true, text: true, withdrawn: true },
    });
    const first = rows.find((row) => viewerRef(flashId, row.viewerId) === ref);
    if (!first) return null;
    const theirs = rows.filter((row) => row.viewerId === first.viewerId);
    const items = readStored(flash.stickers).flatMap((sticker) => {
      if (sticker.type !== 'QUESTION') return [];
      const answer = theirs.find((row) => row.stickerId === sticker.id);
      return answer
        ? [{ prompt: sticker.prompt, text: answer.withdrawn ? null : answer.text }]
        : [];
    });
    return items.length > 0 ? { answererId: first.viewerId, items } : null;
  }
}
