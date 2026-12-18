import { Prisma } from '../generated/prisma/client.js';

/** The apps whose conversations the inbox lists, in the order that breaks a tie on time. */
export const INBOX_APPS = ['CRUISING', 'SWIPE'] as const;
export type InboxApp = (typeof INBOX_APPS)[number];

/** An unread count never goes past this: the page shows "99+" and nobody needs more. */
export const INBOX_UNREAD_CAP = 100;

/** Where the previous page ended in the merged order. */
export interface InboxCursor {
  activityAt: Date;
  app: InboxApp;
  id: string;
}

/** How an app's rows tie with the cursor's time: none, any id, or only ids after the cursor's. */
export type CursorTies = 'none' | 'all' | 'idBefore';

/** The part of the merged order that an app's own rows must come after. */
export function cursorBound(
  app: InboxApp,
  cursor: InboxCursor | null,
): { at: Date; ties: CursorTies; id: string } | null {
  if (!cursor) return null;
  if (app === cursor.app) return { at: cursor.activityAt, ties: 'idBefore', id: cursor.id };
  return { at: cursor.activityAt, ties: app > cursor.app ? 'all' : 'none', id: cursor.id };
}

/** The only tables and columns the statements below may name (they are written, never input). */
export type InboxName =
  | 'swipe_matches'
  | 'swipe_messages'
  | 'swipe_blocks'
  | 'swipe_profiles'
  | 'cruising_conversations'
  | 'cruising_messages'
  | 'cruising_blocks'
  | 'cruising_profiles'
  | 'match_id'
  | 'conversation_id';

/** The tables and columns of one app's conversations. */
export interface InboxTables {
  app: InboxApp;
  conversations: 'swipe_matches' | 'cruising_conversations';
  messages: 'swipe_messages' | 'cruising_messages';
  /** The column of the messages table that points at the conversation. */
  messageConversation: 'match_id' | 'conversation_id';
  blocks: 'swipe_blocks' | 'cruising_blocks';
  profiles: 'swipe_profiles' | 'cruising_profiles';
}

/** What the rows statement returns, as the database names it. */
export interface InboxRowRecord {
  id: string;
  activity_at: Date;
  last_message_at: Date | null;
  created_at: Date;
  nickname: string | null;
}

/** What the counts statement returns. */
export interface InboxCountRecord {
  id: string;
  unread: number;
  last_sender: string | null;
}

const ident = (name: InboxName) => Prisma.raw(`"${name}"`);

/**
 * The person's own conversations of one app, newest first, `limit` of them after the cursor: a
 * block either way is left out here, in the statement, so a page is never short because of it.
 * Read only.
 */
export function inboxRowsQuery(
  tables: InboxTables,
  userId: string,
  options: { unreadOnly: boolean; after: InboxCursor | null; limit: number },
): Prisma.Sql {
  const bound = cursorBound(tables.app, options.after);
  const after = bound
    ? bound.ties === 'none'
      ? Prisma.sql`AND t.activity_at < ${bound.at}::timestamptz`
      : bound.ties === 'all'
        ? Prisma.sql`AND t.activity_at <= ${bound.at}::timestamptz`
        : Prisma.sql`AND (t.activity_at < ${bound.at}::timestamptz
            OR (t.activity_at = ${bound.at}::timestamptz AND t.id < ${bound.id}::uuid))`
    : Prisma.empty;
  const unread = options.unreadOnly
    ? Prisma.sql`AND EXISTS (
        SELECT 1 FROM ${ident(tables.messages)} g
        WHERE g.${ident(tables.messageConversation)} = t.id
          AND g.sender_id = t.partner_id
          AND (t.read_at IS NULL OR g.created_at > t.read_at))`
    : Prisma.empty;
  return Prisma.sql`
    SELECT t.id, t.activity_at, t.last_message_at, t.created_at, p.nickname
    FROM (
      SELECT m.id, m.created_at, m.last_message_at,
        coalesce(m.last_message_at, m.created_at) AS activity_at,
        CASE WHEN m.user_a_id = ${userId}::uuid THEN m.user_b_id ELSE m.user_a_id END AS partner_id,
        CASE WHEN m.user_a_id = ${userId}::uuid THEN m.read_a_at ELSE m.read_b_at END AS read_at
      FROM ${ident(tables.conversations)} m
      WHERE m.user_a_id = ${userId}::uuid OR m.user_b_id = ${userId}::uuid
    ) t
    LEFT JOIN ${ident(tables.profiles)} p ON p.user_id = t.partner_id
    WHERE NOT EXISTS (
        SELECT 1 FROM ${ident(tables.blocks)} b
        WHERE (b.blocker_id = ${userId}::uuid AND b.blocked_id = t.partner_id)
           OR (b.blocker_id = t.partner_id AND b.blocked_id = ${userId}::uuid))
      ${after}
      ${unread}
    ORDER BY t.activity_at DESC, t.id DESC
    LIMIT ${options.limit}
  `;
}

/** The unread count (capped) and who wrote last, for a page's conversations in one statement. */
export function inboxCountsQuery(tables: InboxTables, userId: string, ids: string[]): Prisma.Sql {
  const list = Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));
  return Prisma.sql`
    SELECT t.id,
      (SELECT count(*)::int FROM (
        SELECT 1 FROM ${ident(tables.messages)} g
        WHERE g.${ident(tables.messageConversation)} = t.id
          AND g.sender_id = t.partner_id
          AND (t.read_at IS NULL OR g.created_at > t.read_at)
        LIMIT ${INBOX_UNREAD_CAP}) capped) AS unread,
      (SELECT g.sender_id FROM ${ident(tables.messages)} g
        WHERE g.${ident(tables.messageConversation)} = t.id
        ORDER BY g.created_at DESC LIMIT 1) AS last_sender
    FROM (
      SELECT m.id,
        CASE WHEN m.user_a_id = ${userId}::uuid THEN m.user_b_id ELSE m.user_a_id END AS partner_id,
        CASE WHEN m.user_a_id = ${userId}::uuid THEN m.read_a_at ELSE m.read_b_at END AS read_at
      FROM ${ident(tables.conversations)} m
      WHERE m.id IN (${list})
        AND (m.user_a_id = ${userId}::uuid OR m.user_b_id = ${userId}::uuid)
    ) t
  `;
}
