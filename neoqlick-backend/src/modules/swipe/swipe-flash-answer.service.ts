import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { z } from 'zod';
import {
  SwipeFlashAnswerRepository,
  type AnswerInput,
  type AnswerSheetSticker,
} from './swipe-flash-answer.repository.js';
import { SwipeFlashViewService } from './swipe-flash-view.service.js';
import { cleanAnswer } from './swipe-flash-stickers.rules.js';
import { isUuid, isViewerRefShaped } from './swipe-flash-view.rules.js';
import { sharesContact } from './swipe-chat-guard.js';
import { reportReasonSchema } from './swipe.schemas.js';
import { SwipeService } from './swipe.service.js';
import type { StickerResults } from './swipe-flash-stickers.view.js';

export const ANSWER_INVALID = 'ANSWER_INVALID';

const invalid = () =>
  new BadRequestException({ message: 'That answer is not valid', code: ANSWER_INVALID });

/** What the report of an answer says, besides the answer itself. */
const reportBody = z
  .object({
    reason: reportReasonSchema,
    details: z.string().max(1000).optional(),
    block: z.boolean().optional(),
  })
  .strict();

/** The part of the report's text that is the snapshot of the question and its answer. */
const DETAILS_MAX = 1000;
const WITHDRAWN = 'answer withdrawn by the person';
const quote = (text: string): string => text.replaceAll('\n', ' ');

/**
 * The answers to a Flash's polls, questions and sliders: one per person and sticker, never changed.
 * A person is told the same 404 for everything they may not see, as for a reaction.
 */
@Injectable()
export class SwipeFlashAnswerService {
  constructor(
    private readonly answers: SwipeFlashAnswerRepository,
    private readonly views: SwipeFlashViewService,
    private readonly swipe: SwipeService,
  ) {}

  /**
   * The shape of a body, with no look at the Flash: exactly one of an integer `choice` or a text.
   * A text that gives a way to contact anyone is `CONTACT_SHARING`.
   */
  private parse(body: unknown): AnswerInput {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw invalid();
    const keys = Object.keys(body);
    if (keys.length !== 1) throw invalid();
    const value = (body as Record<string, unknown>)[keys[0] as string];
    if (keys[0] === 'choice') {
      if (typeof value !== 'number' || !Number.isInteger(value)) throw invalid();
      return { choice: value };
    }
    if (keys[0] === 'text') {
      const text = cleanAnswer(value);
      if (text === null) throw invalid();
      if (sharesContact(text)) {
        throw new BadRequestException({
          message: 'An answer cannot give a way to contact anyone',
          code: 'CONTACT_SHARING',
        });
      }
      return { text };
    }
    throw invalid();
  }

  /**
   * `PUT /swipe/flashes/:id/answers/:stickerId`: the entry gate (409, 403), the username (409), the
   * body (400), then the one 404. A second answer to a sticker is 409 `ANSWERED`.
   */
  async put(
    userId: string,
    id: string,
    stickerId: string,
    body: unknown,
    now = new Date(),
  ): Promise<{ myAnswer: AnswerInput; results: StickerResults }> {
    const profile = await this.views.gate(userId, now);
    await this.views.needsName(profile, userId, id, now);
    const input = this.parse(body);
    if (!isUuid(id) || !isUuid(stickerId)) throw new NotFoundException();
    const outcome = await this.answers.put(
      userId,
      id,
      stickerId,
      input,
      profile.nickname as string,
      now,
    );
    if (outcome === 'NOT_FOUND') throw new NotFoundException();
    if (outcome === 'INVALID') throw invalid();
    if (outcome === 'ANSWERED') {
      throw new ConflictException({ message: 'You already answered this', code: 'ANSWERED' });
    }
    return outcome;
  }

  /** `DELETE`: 204 always, no gate. */
  async withdraw(userId: string, id: string, stickerId: string): Promise<void> {
    if (isUuid(id) && isUuid(stickerId)) await this.answers.withdraw(userId, id, stickerId);
  }

  /** `GET /swipe/flashes/:id/answers`: the author's own `LIVE` Flash only, no entry gate. */
  async sheet(
    userId: string,
    id: string,
    page: number,
    now = new Date(),
  ): Promise<{ stickers: AnswerSheetSticker[] }> {
    if (!isUuid(id)) throw new NotFoundException();
    const sheet = await this.answers.sheet(userId, id, page, now);
    if (!sheet) throw new NotFoundException();
    return sheet;
  }

  /** `POST /swipe/flashes/:id/answers/:ref/report`. */
  async report(
    userId: string,
    id: string,
    ref: string,
    body: unknown,
    now = new Date(),
  ): Promise<void> {
    await this.views.gate(userId, now);
    await this.swipe.assertCanReport(userId, now);
    const parsed = reportBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Invalid report');
    if (!isUuid(id) || !isViewerRefShaped(ref)) throw new NotFoundException();
    const found = await this.answers.forReport(userId, id, ref, now);
    if (!found) throw new NotFoundException();
    const snapshot = found.items
      .map(
        (item) =>
          `Question: ${quote(item.prompt)}\nAnswer: ${item.text === null ? WITHDRAWN : quote(item.text)}`,
      )
      .join('\n')
      .slice(0, DETAILS_MAX);
    const own = parsed.data.details?.trim();
    const details =
      own && snapshot.length + 1 + own.length <= DETAILS_MAX ? `${snapshot}\n${own}` : snapshot;
    await this.swipe.reportFromAnswer(
      {
        reporterId: userId,
        reportedId: found.answererId,
        reason: parsed.data.reason,
        details,
        block: parsed.data.block === true,
      },
      now,
    );
  }
}
