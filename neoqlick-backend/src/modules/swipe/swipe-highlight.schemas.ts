import { z } from 'zod';
import {
  HIGHLIGHT_DEFAULT_TITLE,
  HIGHLIGHT_IDS_PER_REQUEST,
  HIGHLIGHT_ORDER_IDS_MAX,
  HIGHLIGHT_TITLE_MAX,
} from './swipe-archive.rules.js';
import { cropSchema, reportReasonSchema } from './swipe.schemas.js';

const flashIds = z.array(z.uuid()).max(HIGHLIGHT_IDS_PER_REQUEST);
const title = z.string().trim().min(1).max(HIGHLIGHT_TITLE_MAX);

/** The cover: one of the Destacado's Flashes, or a square crop of it. */
const cover = z.strictObject({ flashId: z.uuid(), crop: cropSchema.optional() });

/** `POST /swipe/highlights`. */
export const createHighlightSchema = z.strictObject({
  title: title.default(HIGHLIGHT_DEFAULT_TITLE),
  flashIds: flashIds.min(1),
  cover: cover.optional(),
});
export type CreateHighlightInput = z.infer<typeof createHighlightSchema>;

/** `PATCH /swipe/highlights/:id`: one or more sections, additive. */
export const patchHighlightSchema = z
  .strictObject({
    title: title.optional(),
    cover: cover.optional(),
    add: flashIds.optional(),
    remove: flashIds.optional(),
    order: z.array(z.uuid()).max(HIGHLIGHT_ORDER_IDS_MAX).optional(),
  })
  .refine((value) => Object.values(value).some((entry) => entry !== undefined), {
    message: 'Send something to change',
  });
export type PatchHighlightInput = z.infer<typeof patchHighlightSchema>;

/** `POST /swipe/archive/delete`: 1 to 50 unique ids. */
export const deleteArchivedSchema = z.strictObject({
  ids: z
    .array(z.uuid())
    .min(1)
    .max(50)
    .refine((ids) => new Set(ids).size === ids.length, { message: 'The ids must be unique' }),
});
export type DeleteArchivedInput = z.infer<typeof deleteArchivedSchema>;

/** `DELETE /swipe/archive`: the whole archive, only with the confirmation word. */
export const deleteWholeArchiveSchema = z.strictObject({ confirm: z.literal('DELETE_ARCHIVE') });
export type DeleteWholeArchiveInput = z.infer<typeof deleteWholeArchiveSchema>;

/** `GET /swipe/archive?page=`. */
export const archiveQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});
export type ArchiveQuery = z.infer<typeof archiveQuerySchema>;

/** `POST /swipe/highlights/:id/items/:flashId/report`: the body of the existing report, without ids. */
export const reportItemSchema = z.object({
  reason: reportReasonSchema,
  details: z.string().trim().max(1000).optional(),
  /** Optional "Also block this person"; unticked by default. */
  block: z.boolean().optional(),
});
export type ReportItemInput = z.infer<typeof reportItemSchema>;

/**
 * The ids of a Destacado route are any text here: whether they are well formed is the service's to
 * answer with the one 404, never a 400 that would tell a garbage id from a missing one.
 */
export const highlightParamSchema = z.object({ id: z.string() });
export const highlightItemParamSchema = z.object({ id: z.string(), flashId: z.string() });
export type HighlightParam = z.infer<typeof highlightParamSchema>;
export type HighlightItemParam = z.infer<typeof highlightItemParamSchema>;
