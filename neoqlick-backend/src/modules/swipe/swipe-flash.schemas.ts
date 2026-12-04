import { z } from 'zod';
import { cropFieldSchema } from './swipe.schemas.js';

/** The multipart fields sent with a Flash: both ticks, how it is opened and who may open it. */
export const publishFlashSchema = z.object({
  /** The photo consent: only I appear, I am 18+, I took it, I want it here. */
  consent: z.literal('true'),
  /** "I know that anyone who sees it can take a screenshot." */
  ackScreenshots: z.literal('true'),
  viewMode: z.enum(['WINDOW', 'ONCE']),
  audience: z.enum(['DECK', 'MATCHES']),
  /** Optional 9:16 crop, JSON `{"x":0,"y":0,"w":1,"h":1}`; the same parsing as a profile photo's. */
  crop: cropFieldSchema.optional(),
});
export type PublishFlashInput = z.infer<typeof publishFlashSchema>;

/**
 * The id and the token of the member routes are any string here: whether they are well formed is
 * the service's to answer with the one 404, never a 400 that would tell a garbage id from a missing
 * Flash.
 */
export const flashIdParamSchema = z.object({ id: z.string() });
export type FlashIdParam = z.infer<typeof flashIdParamSchema>;
export const flashTokenParamSchema = z.object({ token: z.string() });
export type FlashTokenParam = z.infer<typeof flashTokenParamSchema>;

/**
 * The body of an opening is read by the service (`ackListed` must be `true`), after the gate: the
 * order of the answers puts the 409 and the 403 before a 400 on the body.
 */
export const openFlashBodySchema = z.unknown();

/**
 * The body of a reaction is read by the service too (`kind`, one of six): the 409 and the 403 of
 * the entry come before a 400.
 */
export const reactionBodySchema = z.unknown();
