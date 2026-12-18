import { z } from 'zod';
import { CALL_APPS, type CallApp } from './calls.rules.js';

/** `POST /calls`: exactly one target, and the app is where the tie is. */
export const startCallSchema = z.union([
  z.strictObject({ app: z.literal('SWIPE'), matchId: z.uuid() }),
  z.strictObject({ app: z.literal('CRUISING'), conversationId: z.uuid() }),
]);
export type StartCallInput = z.infer<typeof startCallSchema>;

/** `?app=` of `GET /calls/current` and `GET /calls/events`. */
export const callAppQuerySchema = z.strictObject({ app: z.enum(CALL_APPS) });
export type CallAppQuery = z.infer<typeof callAppQuerySchema>;

/** The reasons each app's report of a person takes (a call is reported with these). */
export const CALL_REPORT_REASONS: Record<CallApp, readonly string[]> = {
  SWIPE: ['MINOR', 'NON_CONSENSUAL', 'ILLEGAL', 'HARASSMENT', 'SPAM', 'OTHER'],
  CRUISING: ['MINOR', 'NON_CONSENSUAL', 'ILLEGAL', 'DANGER', 'HARASSMENT', 'SPAM', 'OTHER'],
};

/** `POST /calls/:id/report`: the reason is checked against the call's app by the service (400). */
export const callReportSchema = z.strictObject({
  reason: z.enum(['MINOR', 'NON_CONSENSUAL', 'ILLEGAL', 'DANGER', 'HARASSMENT', 'SPAM', 'OTHER']),
  details: z.string().trim().max(1000).optional(),
  /** "Also block this person": the shared block follows, after the report is stored. */
  block: z.boolean().optional(),
});
export type CallReportInput = z.infer<typeof callReportSchema>;

/** `:id` of every call route: a uuid, checked before any row is touched. */
export const callIdParamSchema = z.strictObject({ id: z.uuid() });
export type CallIdParam = z.infer<typeof callIdParamSchema>;
