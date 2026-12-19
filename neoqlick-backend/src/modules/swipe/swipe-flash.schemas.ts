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
   * The location sticker. All are plain strings here: the service reads them after the gate and
   * before the image, so a bad one is a 400 with its own code and a missing terms version is a 409.
   */
  placeToken: z.string().optional(),
  placeText: z.string().optional(),
  placeX: z.string().optional(),
  placeY: z.string().optional(),
  placeW: z.string().optional(),
  placeH: z.string().optional(),
  placeRot: z.string().optional(),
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
