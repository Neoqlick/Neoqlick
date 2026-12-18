import { z } from 'zod';
import {
  decodeCursor,
  INBOX_APPS,
  INBOX_DEFAULT_LIMIT,
  INBOX_MAX_LIMIT,
  type InboxCursor,
} from './inbox.rules.js';

/** `?app=&unread=&cursor=&limit=`: Videochat and any other app are a 400. */
export const inboxQuerySchema = z.object({
  app: z.enum(INBOX_APPS).optional(),
  unread: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  cursor: z
    .string()
    .max(200)
    .optional()
    .transform((value, ctx): InboxCursor | undefined => {
      if (value === undefined) return undefined;
      const cursor = decodeCursor(value);
      if (!cursor) {
        ctx.issues.push({ code: 'custom', message: 'Not a cursor', input: value });
        return undefined;
      }
      return cursor;
    }),
  limit: z.coerce.number().int().min(1).max(INBOX_MAX_LIMIT).default(INBOX_DEFAULT_LIMIT),
});
export type InboxQuery = z.infer<typeof inboxQuerySchema>;
