import { z } from 'zod';

export const createAppealSchema = z.object({
  noticeId: z.uuid(),
  message: z.string().trim().min(1).max(2000),
});
export type CreateAppealInput = z.infer<typeof createAppealSchema>;

export const appealsQuerySchema = z.object({
  status: z.enum(['OPEN', 'ACCEPTED', 'REJECTED']).default('OPEN'),
});
export type AppealsQuery = z.infer<typeof appealsQuerySchema>;

export const acceptAppealSchema = z.object({
  answer: z.string().trim().max(2000).optional(),
});
export type AcceptAppealInput = z.infer<typeof acceptAppealSchema>;

export const rejectAppealSchema = z.object({
  answer: z.string().trim().min(1).max(2000),
});
export type RejectAppealInput = z.infer<typeof rejectAppealSchema>;

export const decideHeldCaseSchema = z.object({
  decision: z.enum(['NO_ACTION', 'REMOVE']),
  blockImage: z.boolean().optional(),
});
export type DecideHeldCaseInput = z.infer<typeof decideHeldCaseSchema>;

export const preserveHeldCaseSchema = z.object({
  on: z.boolean(),
  note: z.string().trim().max(1000).optional(),
});
export type PreserveHeldCaseInput = z.infer<typeof preserveHeldCaseSchema>;
