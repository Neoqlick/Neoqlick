import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootFlash, type FlashHarness } from './flash-harness.js';

const sql = readFileSync(
  join(
    import.meta.dirname,
    '../prisma/migrations/20261202150000_swipe_messages_flash_reply/migration.sql',
  ),
  'utf8',
);

const statements = () =>
  sql
    .replace(/^--.*$/gm, '')
    .split(';')
    .map((statement) => statement.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

/** The migration of the reply to a Flash: two columns, one index, one foreign key; nothing else. */
describe('Flash: the migration of swipe_messages.flash_id and flash_reply (e2e)', () => {
  let h: FlashHarness;

  beforeAll(async () => {
    h = await bootFlash();
  });

  afterAll(async () => {
    await h?.close();
  });

  it('adds two columns, one index and one foreign key to swipe_messages and touches nothing else', () => {
    const all = statements();
    expect(all).toEqual([
      'ALTER TABLE "swipe_messages" ADD COLUMN "flash_id" UUID, ADD COLUMN "flash_reply" BOOLEAN NOT NULL DEFAULT false',
      'CREATE INDEX "swipe_messages_flash_id_idx" ON "swipe_messages"("flash_id")',
      expect.stringMatching(
        /^ALTER TABLE "swipe_messages" ADD CONSTRAINT "swipe_messages_flash_id_fkey" FOREIGN KEY \("flash_id"\) REFERENCES "swipe_flashes"\("id"\) ON DELETE SET NULL/,
      ),
    ]);
    for (const statement of all) {
      expect(statement).not.toMatch(/^(UPDATE|INSERT|DELETE|DROP)\b|\bDROP\b|\bALTER TYPE\b/);
    }
  });

  it('has the columns of the design: a nullable id and a flag that is never null and false by default', async () => {
    const columns = await h.prisma.$queryRaw<
      {
        column_name: string;
        udt_name: string;
        is_nullable: string;
        column_default: string | null;
      }[]
    >`SELECT column_name, udt_name, is_nullable, column_default FROM information_schema.columns
      WHERE table_name = 'swipe_messages' AND column_name IN ('flash_id', 'flash_reply')
      ORDER BY column_name`;
    expect(columns).toEqual([
      { column_name: 'flash_id', udt_name: 'uuid', is_nullable: 'YES', column_default: null },
      { column_name: 'flash_reply', udt_name: 'bool', is_nullable: 'NO', column_default: 'false' },
    ]);
  });

  it('has the index by Flash and a foreign key that sets null', async () => {
    const indexes = await h.prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE tablename = 'swipe_messages' AND indexname = 'swipe_messages_flash_id_idx'`;
    expect(indexes).toHaveLength(1);
    expect(indexes[0]?.indexdef).toContain('(flash_id)');
    const keys = await h.prisma.$queryRaw<{ ref: string; delete_rule: string }[]>`
      SELECT confrelid::regclass::text AS ref, confdeltype::text AS delete_rule
      FROM pg_constraint
      WHERE conrelid = 'swipe_messages'::regclass AND contype = 'f' AND conname = 'swipe_messages_flash_id_fkey'`;
    // 'n' is SET NULL.
    expect(keys).toEqual([{ ref: 'swipe_flashes', delete_rule: 'n' }]);
  });

  it('the previous API still inserts a message with neither column, and the new columns are as for a plain message', async () => {
    const a = await h.member();
    const b = await h.member();
    const match = await h.match(a, b);
    const id = randomUUID();
    // The INSERT of the previous API: no Flash, no flag.
    await h.prisma.$executeRaw`INSERT INTO swipe_messages (id, match_id, sender_id, text)
      VALUES (${id}::uuid, ${match.id}::uuid, ${a.id}::uuid, 'hola')`;
    expect(await h.prisma.swipeMessage.findUnique({ where: { id } })).toMatchObject({
      flashId: null,
      flashReply: false,
    });
  });

  it('deleting the Flash row (the previous API deletes them too) keeps the message and the flag, and the id goes to null', async () => {
    const author = await h.member();
    const viewer = await h.member();
    const match = await h.match(author, viewer);
    const flash = await h.flash(author);
    const message = await h.prisma.swipeMessage.create({
      data: {
        matchId: match.id,
        senderId: viewer.id,
        text: 'kept',
        flashId: flash.id,
        flashReply: true,
      },
    });
    await h.prisma.$executeRaw`DELETE FROM swipe_flashes WHERE id = ${flash.id}::uuid`;
    expect(await h.prisma.swipeMessage.findUnique({ where: { id: message.id } })).toMatchObject({
      flashId: null,
      flashReply: true,
    });
  });

  it('a message cannot point to a Flash that does not exist', async () => {
    const a = await h.member();
    const b = await h.member();
    const match = await h.match(a, b);
    await expect(
      h.prisma.swipeMessage.create({
        data: { matchId: match.id, senderId: a.id, text: 'x', flashId: randomUUID() },
      }),
    ).rejects.toMatchObject({ code: 'P2003' });
  });
});
