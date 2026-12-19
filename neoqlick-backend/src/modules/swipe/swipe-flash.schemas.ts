import { z } from 'zod';
import { cropFieldSchema } from './swipe.schemas.js';

/**
 * The multipart fields sent with a Flash: how it is opened and who may open it. The two ticks
 * are optional and ignored: an old website still sends them.
 */
export const publishFlashSchema = z.object({
  consent: z.string().optional(),
  ackScreenshots: z.string().optional(),
  viewMode: z.enum(['WINDOW', 'ONCE']),
  audience: z.enum(['DECK', 'MATCHES']),
  /** Optional 9:16 crop, JSON `{"x":0,"y":0,"w":1,"h":1}`; the same parsing as a profile photo's. */
  crop: cropFieldSchema.optional(),
  /**
   * The location sticker and the composer's fields are `unknown` here on purpose: a part sent twice
   * arrives as an array, and the service reads each one after the gate and refuses it with its own
   * code, so a suspended author is told 403 and one on old terms 409 before any of them, and the
   * pipe never answers for them.
   */
  placeToken: z.unknown().optional(),
  placeText: z.unknown().optional(),
  placeX: z.unknown().optional(),
  placeY: z.unknown().optional(),
  placeW: z.unknown().optional(),
  placeH: z.unknown().optional(),
  placeRot: z.unknown().optional(),
  filter: z.unknown().optional(),
  stickers: z.unknown().optional(),
  texts: z.unknown().optional(),
  altText: z.unknown().optional(),
  /** Only ever a file part; a text field of this name is refused by the service. */
  overlay: z.unknown().optional(),
});
export type PublishFlashInput = z.infer<typeof publishFlashSchema>;

/**
 * The id and the token of the member routes are any string here: whether they are well formed is
 * the service's to answer with the one 404, never a 400 that would tell a garbage id from a missing
 * Flash.
 */
export const flashIdParamSchema = z.object({ id: z.string() });
export type FlashIdParam = z.infer<typeof flashIdParamSchema>;
export const flashStickerParamSchema = z.object({ id: z.string(), stickerId: z.string() });
export type FlashStickerParam = z.infer<typeof flashStickerParamSchema>;
export const flashRefParamSchema = z.object({ id: z.string(), ref: z.string() });
export type FlashRefParam = z.infer<typeof flashRefParamSchema>;
/** The page of the author's answers: a positive whole number, 1 by default. */
export const answersPageSchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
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
