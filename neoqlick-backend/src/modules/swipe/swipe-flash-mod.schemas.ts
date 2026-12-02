import { z } from 'zod';
import { reportReasonSchema } from './swipe.schemas.js';

export const adminFlashesQuerySchema = z.object({
  status: z.enum(['new', 'hidden', 'held']).default('hidden'),
});
export type AdminFlashesQuery = z.infer<typeof adminFlashesQuerySchema>;

export const removeFlashSchema = z.object({
  reason: z.string().trim().min(1).max(300),
  /** Defaults to true for MINOR and NON_CONSENSUAL, false otherwise (6.2.1.8). */
  blockImage: z.boolean().optional(),
  /** Optional policy category (used when removing directly without an open report). */
  category: reportReasonSchema.optional(),
});
export type RemoveFlashInput = z.infer<typeof removeFlashSchema>;

export const preserveFlashSchema = z.object({
  on: z.boolean(),
  note: z.string().trim().max(1000).optional(),
});
export type PreserveFlashInput = z.infer<typeof preserveFlashSchema>;

export const hashParamSchema = z.object({
  hash: z.string().regex(/^[0-9a-f]{16}$/i),
});
export type HashParam = z.infer<typeof hashParamSchema>;
