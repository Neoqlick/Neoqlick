import { z } from 'zod';
import { API_APPS } from './notifications';

/** What the Server Actions of the notification centre accept: every input is parsed with Zod. */

export const entryIdSchema = z.uuid();
export const webappSchema = z.enum(['cruising', 'swipe', 'videochat']);
export const scopeSchema = z.enum(['app', 'all']);

/** A browser's `PushSubscription.toJSON()`, as the Server Actions receive it. */
export const pushInputSchema = z.object({
  endpoint: z.url({ protocol: /^https$/ }).max(2_000),
  keys: z.object({
    p256dh: z.string().min(1).max(200),
    auth: z.string().min(1).max(100),
  }),
  locale: z.enum(['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br']).catch('en'),
  timeZone: z.string().min(1).max(64).optional().catch(undefined),
});
export type PushInput = z.input<typeof pushInputSchema>;

/** `HH:MM`, as the API reads the quiet hours. */
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const settingsInputSchema = z.object({
  quietEnabled: z.boolean(),
  quietFrom: clock,
  quietTo: clock,
  dailyLimit: z.coerce.number().int().min(5).max(100),
  timeZone: z.string().min(1).max(64).optional(),
});

export const kindsInputSchema = z
  .array(
    z.object({
      app: z.enum(API_APPS),
      kind: z.string().min(1).max(40),
      centre: z.boolean().optional(),
      push: z.boolean().optional(),
    }),
  )
  .min(1)
  .max(100);

/** A push endpoint as the browser sends it for a status check: https, at most 2000 characters. */
export const pushEndpointSchema = z.url({ protocol: /^https$/ }).max(2_000);

export const deviceIdSchema = z.uuid();
