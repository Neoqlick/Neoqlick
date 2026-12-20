import { z } from 'zod';
import { accountLocaleSchema, paginationSchema } from '../../common/schemas/common.schemas.js';
import { WEBAPPS } from '../../common/webapps.js';

export const roleSchema = z.enum(['ADMIN', 'CLIENT']);

const passwordSchema = z.string().min(12).max(256);

export const createUserSchema = z
  .object({
    email: z.email().max(254),
    name: z.string().trim().min(1).max(120),
    password: passwordSchema,
    role: roleSchema,
    /** The account's language, one of the seven (the API's emails narrow it to English or Spanish). */
    locale: accountLocaleSchema.default('en'),
  })
  .strict();
export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    password: passwordSchema.optional(),
    isActive: z.boolean().optional(),
    role: roleSchema.optional(),
    /** The account's language, one of the seven (the form keeps what the account has). */
    locale: accountLocaleSchema.optional(),
    /** The team corrects an age (never to under 18); it reaches the app profiles. */
    birthYear: z.number().int().min(1900).max(2100).optional(),
  })
  .strict();
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export const listUsersQuerySchema = paginationSchema.extend({
  role: roleSchema.optional(),
  /** Accounts that signed up from this app or use it. */
  app: z.enum(WEBAPPS).optional(),
  /** Part of the name, the email or the username. */
  q: z.string().trim().min(1).max(120).optional(),
});
export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;
