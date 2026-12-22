import { z } from 'zod';
import { accountLocaleSchema } from '../../common/schemas/common.schemas.js';
import { kindSpec } from './notification-catalogue.js';
import {
  clockMinutes,
  DAILY_LIMIT_MAX,
  DAILY_LIMIT_MIN,
  isValidTimeZone,
} from './notification.rules.js';

export const adultAppSchema = z.enum(['CRUISING', 'SWIPE', 'VIDEOCHAT']);

/**
 * The website's server says a device is the app host's, from the host it answers on (never from the
 * browser). Absent: an app's own host, as before the app host existed.
 */
const appHostSchema = z.boolean().default(false);

const booleanQuery = z.enum(['true', 'false']).transform((value) => value === 'true');

/** `GET /notifications`: a cursor, never pages (the head of the list moves while it is read). */
export const listQuerySchema = z.object({
  app: adultAppSchema.optional(),
  unread: booleanQuery.optional(),
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(30),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

export const readSchema = z.object({ ids: z.array(z.uuid()).min(1).max(100) });
export type ReadInput = z.infer<typeof readSchema>;

export const readAllSchema = z.object({ app: adultAppSchema.optional() });
export type ReadAllInput = z.infer<typeof readAllSchema>;

const timeZoneSchema = z
  .string()
  .max(64)
  .refine(isValidTimeZone, { message: 'Not an IANA time zone' });

const clockSchema = z
  .string()
  .refine((value) => clockMinutes(value) !== null, { message: 'Use HH:MM' });

export const preferencesPatchSchema = z
  .strictObject({
    settings: z
      .strictObject({
        timeZone: timeZoneSchema.optional(),
        quietEnabled: z.boolean().optional(),
        quietFrom: clockSchema.optional(),
        quietTo: clockSchema.optional(),
        dailyLimit: z.number().int().min(DAILY_LIMIT_MIN).max(DAILY_LIMIT_MAX).optional(),
      })
      .optional(),
    kinds: z
      .array(
        z
          .strictObject({
            app: adultAppSchema,
            kind: z.string().min(1).max(40),
            centre: z.boolean().optional(),
            push: z.boolean().optional(),
          })
          .superRefine((value, context) => {
            const entry = kindSpec(value.app, value.kind);
            if (!entry) {
              context.addIssue({ code: 'custom', path: ['kind'], message: 'Unknown kind' });
              return;
            }
            if (value.centre === false && entry.mandatory) {
              context.addIssue({
                code: 'custom',
                path: ['centre'],
                message: 'This notification always stays in the centre',
              });
            }
            if (value.push === true && !entry.pushable) {
              context.addIssue({
                code: 'custom',
                path: ['push'],
                message: 'This notification has no push',
              });
            }
          }),
      )
      .max(100)
      .optional(),
    // An app's push can only be turned off here: on is done by subscribing on the app's host.
    apps: z
      .strictObject({
        CRUISING: z.strictObject({ pushOn: z.literal(false) }).optional(),
        SWIPE: z.strictObject({ pushOn: z.literal(false) }).optional(),
        VIDEOCHAT: z.strictObject({ pushOn: z.literal(false) }).optional(),
      })
      .optional(),
  })
  .refine((value) => value.settings || value.kinds || value.apps, {
    message: 'Nothing to change',
  });
export type PreferencesPatch = z.infer<typeof preferencesPatchSchema>;

export const appParamSchema = z.object({ app: adultAppSchema });
export type AppParam = z.infer<typeof appParamSchema>;

export const deviceIdParamSchema = z.object({ id: z.uuid() });
export type DeviceIdParam = z.infer<typeof deviceIdParamSchema>;

/** A push endpoint: an https URL (a capability URL, never logged). */
const endpointSchema = z.url({ protocol: /^https$/ }).max(2_000);

/** A browser's `PushSubscription.toJSON()` with its language, its zone and the offered kinds. */
export const subscribeSchema = z.object({
  endpoint: endpointSchema,
  keys: z.object({
    p256dh: z.string().min(1).max(200),
    auth: z.string().min(1).max(100),
  }),
  locale: accountLocaleSchema,
  timeZone: timeZoneSchema.optional(),
  enableKinds: z.array(z.string().min(1).max(40)).max(10).optional(),
  appHost: appHostSchema,
});
export type SubscribeInput = z.infer<typeof subscribeSchema>;

/** `GET /notifications/push`: with `appHost=true` each device says whether it is the app host's. */
export const devicesQuerySchema = z.object({ appHost: booleanQuery.optional() });
export type DevicesQuery = z.infer<typeof devicesQuerySchema>;

export const unsubscribeSchema = z.object({ endpoint: z.string().min(1).max(2_000) });
export type UnsubscribeInput = z.infer<typeof unsubscribeSchema>;

/** `POST /notifications/push/release`. */
export const releaseDeviceSchema = z.object({ endpoint: endpointSchema });
export type ReleaseDeviceInput = z.infer<typeof releaseDeviceSchema>;

/** `POST /notifications/push/:app/check`: the endpoint is validated as the subscribe route does. */
export const checkDeviceSchema = z.object({ endpoint: endpointSchema, appHost: appHostSchema });
export type CheckDeviceInput = z.infer<typeof checkDeviceSchema>;
