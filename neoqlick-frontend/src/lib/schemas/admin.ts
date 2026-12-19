import { z } from 'zod';
import { routing } from '@/i18n/routing';
import { requiredString } from './common';

export const ROLES = ['ADMIN', 'CLIENT'] as const;

/** Languages a welcome email can be written in (the create form's choices). */
export const EMAIL_LOCALES = ['es', 'en'] as const;

export const passwordSchema = z.string().min(12, 'password').max(256, 'tooLong');

export const userCreateSchema = z.object({
  name: requiredString(120),
  email: z.string().trim().min(1, 'required').pipe(z.email('email')),
  role: z.enum(ROLES, 'choice'),
  password: passwordSchema,
  locale: z.enum(EMAIL_LOCALES, 'choice'),
});

/** An optional year of birth: empty keeps it, otherwise a four-digit year of someone 18 to 120. */
export function birthYearSchema(now?: Date) {
  return z
    .string()
    .transform((value) => value.trim())
    .pipe(
      z
        .string()
        .refine((value) => {
          if (value === '') return true;
          // The bounds move with the calendar: read when validating, not when this module loads.
          const year = (now ?? new Date()).getUTCFullYear();
          const number = Number(value);
          return /^\d{4}$/.test(value) && number < year - 18 && number >= year - 120;
        }, 'birthYear')
        .transform((value) => (value === '' ? undefined : Number(value))),
    );
}

export const userUpdateSchema = z.object({
  birthYear: birthYearSchema().optional(),
  name: requiredString(120),
  role: z.enum(ROLES, 'choice'),
  isActive: z.boolean(),
  // The account's language, one of the six: an edit never turns a fr, de, it or pt into English.
  locale: z.enum(routing.locales, 'choice'),
});

export const passwordResetSchema = z.object({ password: passwordSchema });
