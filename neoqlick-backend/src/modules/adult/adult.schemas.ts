import { z } from 'zod';
import { SUSPENSION_DURATIONS } from '../videochat/videochat.schemas.js';
import { LINK_APPS } from './adult-links.rules.js';
import { ADULT_APPS, SERIOUS_CATEGORIES, SUSPENSION_CATEGORIES } from './adult.rules.js';

export const adultAppSchema = z.enum(ADULT_APPS);
export type AdultAppInput = z.infer<typeof adultAppSchema>;

/** Any category a moderator can give a suspension. */
export const suspensionCategorySchema = z.enum(SUSPENSION_CATEGORIES);

/** `?app=`: the app asking (names and the verification's source app). */
export const appQuerySchema = z.object({ app: adultAppSchema });
export type AppQuery = z.infer<typeof appQuerySchema>;

export const blockRefParamSchema = z.object({ ref: z.string().regex(/^[0-9a-f]{24}$/) });
export type BlockRefParam = z.infer<typeof blockRefParamSchema>;

export const userIdParamSchema = z.object({ userId: z.uuid() });
export type UserIdParam = z.infer<typeof userIdParamSchema>;
export const pairParamSchema = z.object({ userId: z.uuid(), otherId: z.uuid() });
export type PairParam = z.infer<typeof pairParamSchema>;

export const reviewParamSchema = z.object({ app: adultAppSchema, userId: z.uuid() });
export type ReviewParam = z.infer<typeof reviewParamSchema>;

/** The team's decision on a waiting photo: only here can it be a possible minor. */
export const verificationDecisionSchema = z.object({
  outcome: z.enum(['APPROVE', 'REJECT', 'MINOR']),
  note: z.string().trim().max(300).optional(),
});
export type AdultVerificationDecision = z.infer<typeof verificationDecisionSchema>;

/** The copies of the decision route under each app's admin: approve or reject only. */
export const appVerificationDecisionSchema = z.object({
  outcome: z.enum(['APPROVE', 'REJECT']),
  note: z.string().trim().max(300).optional(),
});
export type AppVerificationDecision = z.infer<typeof appVerificationDecisionSchema>;

/** The other multipart field of the photo: the person's explicit consent (the literal `true`). */
export const verificationUploadFieldsSchema = z.object({ consent: z.string().max(20).optional() });
export type VerificationUploadFields = z.infer<typeof verificationUploadFieldsSchema>;

/** The member asked, from their own account's email address, to see their photo again. */
export const grantCopySchema = z.object({ fromAccountEmail: z.literal(true) });
export type GrantCopyInput = z.infer<typeof grantCopySchema>;

export const quarantineParamSchema = z.object({ id: z.uuid() });
export type QuarantineParam = z.infer<typeof quarantineParamSchema>;

export const quarantineReportSchema = z.object({
  authorityRef: z.string().trim().min(1).max(200),
});
export type QuarantineReportInput = z.infer<typeof quarantineReportSchema>;

export const quarantineHoldSchema = z.object({
  holdUntil: z.coerce.date(),
  note: z.string().trim().min(1).max(500),
});
export type QuarantineHoldInput = z.infer<typeof quarantineHoldSchema>;

export const withdrawVerificationSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});
export type WithdrawVerificationInput = z.infer<typeof withdrawVerificationSchema>;

export const sharedSuspensionSchema = z.object({
  category: z.enum(SERIOUS_CATEGORIES),
  sourceApp: adultAppSchema,
  reason: z.string().trim().min(1).max(500),
  duration: z.enum(SUSPENSION_DURATIONS),
  reportId: z.uuid().optional(),
});
export type SharedSuspensionInput = z.infer<typeof sharedSuspensionSchema>;

export const liftSuspensionSchema = z.object({
  reason: z.string().trim().min(1).max(500),
  /** Required on a person whose possible-minor case was reported: no authority hold applies. */
  noAuthorityHold: z.boolean().optional(),
});
export type LiftSuspensionInput = z.infer<typeof liftSuspensionSchema>;

export const bannedEmailSchema = z.object({ email: z.email().max(254) });
export type BannedEmailInput = z.infer<typeof bannedEmailSchema>;

/** `:app` of the "Also on" switches: only the apps with a profile page of others. */
export const linkAppParamSchema = z.object({ app: z.enum(LINK_APPS) });
export type LinkAppParam = z.infer<typeof linkAppParamSchema>;

/** Turning on needs the version of the text shown; turning off needs nothing. */
export const linkSettingSchema = z.discriminatedUnion('enabled', [
  z.object({ enabled: z.literal(true), textVersion: z.string().max(40).optional() }),
  z.object({ enabled: z.literal(false) }),
]);
export type LinkSettingInput = z.infer<typeof linkSettingSchema>;
