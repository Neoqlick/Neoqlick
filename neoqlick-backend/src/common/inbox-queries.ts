import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import {
  cursorBound,
  INBOX_UNREAD_CAP,
  type InboxApp,
  type InboxCursor,
} from '../modules/inbox/inbox.rules.js';

/** The tables and columns of one app's conversations: constants, never input. */
export interface InboxTables {
  app: InboxApp;
  conversations: string;
  messages: string;
  /** The column of the messages table that points at the conversation. */
  messageConversation: string;
  blocks: string;
  profiles: string;
}

export interface InboxRowFacts {
  id: string;
  activityAt: Date;
  lastMessageAt: Date | null;
  createdAt: Date;
  name: string | null;
}

export interface InboxCounts {
  unread: number;
  mine: boolean;
}

const ident = (name: string) => Prisma.raw(`"${name}"`);

/**
 * The person's own conversations of one app, newest first, `limit` of them after the cursor: a
 * block either way is left out here, in the statement, so a page is never short because of it.
 * Read only.
 */
export async function inboxRows(
  prisma: PrismaService,
  tables: InboxTables,
  userId: string,
  options: { unreadOnly: boolean; after: InboxCursor | null; limit: number },
): Promise<InboxRowFacts[]> {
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
  const rows = await prisma.$queryRaw<
    {
      id: string;
      activity_at: Date;
      last_message_at: Date | null;
      created_at: Date;
      nickname: string | null;
    }[]
  >(Prisma.sql`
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
  `);
  return rows.map((row) => ({
    id: row.id,
    activityAt: row.activity_at,
    lastMessageAt: row.last_message_at,
    createdAt: row.created_at,
    name: row.nickname,
  }));
}

/** The unread count (capped) and who wrote last, for a page's conversations in one statement. */
export async function inboxCounts(
  prisma: PrismaService,
  tables: InboxTables,
  userId: string,
  ids: string[],
): Promise<Map<string, InboxCounts>> {
  const counts = new Map<string, InboxCounts>();
  if (ids.length === 0) return counts;
  const list = Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));
  const rows = await prisma.$queryRaw<{ id: string; unread: number; last_sender: string | null }[]>(
    Prisma.sql`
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
  `,
  );
  for (const row of rows) {
    counts.set(row.id, { unread: row.unread, mine: row.last_sender === userId });
  }
  return counts;
}
