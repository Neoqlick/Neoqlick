import 'reflect-metadata';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { deleteUserRecomputingRatings } from '../src/modules/cruising/cruising.repository.js';
import { detachAccountCases } from '../src/modules/swipe/swipe-held-cases.repository.js';
import { bootFlash, type FlashHarness } from './flash-harness.js';

const at = { x: 0.5, y: 0.5, scale: 1, rotation: 0 };
const POLL = {
  id: '11111111-1111-4111-8111-111111111111',
  type: 'POLL',
  prompt: 'p',
  options: ['a', 'b'],
  ...at,
};

const failure = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    return String((error as Error).message);
  }
  return 'accepted';
};

const mention = (userId: string) => ({
  id: '44444444-4444-4444-8444-444444444444',
  type: 'MENTION',
  userId,
  ...at,
});

describe('Flash composer: what the database enforces (e2e)', () => {
  let h: FlashHarness;

  beforeAll(async () => {
    h = await bootFlash();
  });
  afterEach(async () => {
    h.arrange();
    await h.clean();
  });
  afterAll(async () => {
    await h?.close();
  });

  it('keeps stickers a list of at most 16 KB', async () => {
    const author = await h.member();
    const flash = await h.flash(author);
    const set = (json: string) =>
      h.prisma
        .$executeRaw`UPDATE swipe_flashes SET stickers = ${json}::jsonb WHERE id = ${flash.id}::uuid`;
    expect(await failure(set('{"a":1}'))).toContain('swipe_flashes_stickers_shape');
    expect(await failure(set(JSON.stringify([{ pad: 'x'.repeat(17_000) }])))).toContain(
      'swipe_flashes_stickers_shape',
    );
    expect(await failure(set(JSON.stringify([POLL])))).toBe('accepted');
  });

  it('clears stickers and alt text when the Flash ends, and when its file goes', async () => {
    const author = await h.member();
    const ended = await h.flash(author, { stickers: [POLL], altText: 'a cat' });
    await h.prisma.swipeFlash.update({ where: { id: ended.id }, data: { status: 'EXPIRED' } });
    const a = await h.reload(ended.id);
    expect(a?.stickers).toBeNull();
    const kept = await h.flash(author, { stickers: [POLL], altText: 'a cat' });
    for (const status of ['HIDDEN', 'HELD', 'REMOVED'] as const) {
      await h.prisma.swipeFlash.update({ where: { id: kept.id }, data: { status } });
      expect((await h.reload(kept.id))?.stickers).not.toBeNull();
    }
    await h.prisma.swipeFlash.update({ where: { id: kept.id }, data: { storageKey: null } });
    const b = await h.reload(kept.id);
    expect([b?.stickers, b?.altText]).toEqual([null, null]);
    // the table itself refuses an ended Flash with stickers
    const live = await h.flash(author);
    expect(
      await failure(
        h.prisma
          .$executeRaw`UPDATE swipe_flashes SET status = 'EXPIRED', stickers = ${JSON.stringify([POLL])}::jsonb WHERE id = ${live.id}::uuid`,
      ),
    ).toBe('accepted');
    expect((await h.reload(live.id))?.stickers).toBeNull();
  });

  it('answers: one per kind, a tombstone with no text and no name, and no time at all', async () => {
    const author = await h.member();
    const viewer = await h.member();
    const flash = await h.flash(author);
    const insert = (
      kind: string,
      choice: number | null,
      text: string | null,
      withdrawn: boolean,
      name: string | null,
    ) =>
      h.prisma.$executeRaw`INSERT INTO swipe_flash_answers
        (flash_id, viewer_id, sticker_id, kind, choice, text, withdrawn, viewer_name)
        VALUES (${flash.id}::uuid, ${viewer.id}::uuid, gen_random_uuid(),
          ${kind}::"SwipeFlashAnswerKind", ${choice}::smallint, ${text}, ${withdrawn}, ${name})`;
    expect(await failure(insert('POLL', 2, null, false, 'x'))).toContain(
      'swipe_flash_answers_shape',
    );
    expect(await failure(insert('POLL', 1, 'text', false, 'x'))).toContain(
      'swipe_flash_answers_shape',
    );
    expect(await failure(insert('SLIDER', 101, null, false, 'x'))).toContain(
      'swipe_flash_answers_shape',
    );
    expect(await failure(insert('QUESTION', 1, 'x', false, 'x'))).toContain(
      'swipe_flash_answers_shape',
    );
    expect(await failure(insert('QUESTION', null, '', false, 'x'))).toContain(
      'swipe_flash_answers_shape',
    );
    expect(await failure(insert('QUESTION', null, 'x'.repeat(201), false, 'x'))).toMatch(
      /too long|shape/,
    );
    expect(await failure(insert('QUESTION', null, 'hello', true, null))).toContain(
      'swipe_flash_answers_shape',
    );
    expect(await failure(insert('QUESTION', null, null, true, 'x'))).toContain(
      'swipe_flash_answers_shape',
    );
    expect(await failure(insert('POLL', 0, null, true, null))).toContain(
      'swipe_flash_answers_shape',
    );
    expect(await failure(insert('POLL', 0, null, false, 'x'))).toBe('accepted');
    expect(await failure(insert('SLIDER', 100, null, false, 'x'))).toBe('accepted');
    expect(await failure(insert('QUESTION', null, 'hello', false, 'x'))).toBe('accepted');
    expect(await failure(insert('QUESTION', null, null, true, null))).toBe('accepted');
    const columns = await h.prisma.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns WHERE table_name = 'swipe_flash_answers'`;
    expect(columns.map((c) => c.column_name).toSorted()).toEqual(
      [
        'choice',
        'flash_id',
        'kind',
        'sticker_id',
        'text',
        'viewer_id',
        'viewer_name',
        'withdrawn',
      ].toSorted(),
    );
    const triggers = await h.prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE c.relname = 'swipe_flash_answers' AND NOT t.tgisinternal`;
    expect(triggers[0]?.n).toBe(0);
  });

  it('a held case made when the account is deleted keeps the texts and never a mention', async () => {
    const author = await h.member();
    const friend = await h.member();
    const flash = await h.flash(author, {
      preserve: true,
      stickers: [
        POLL,
        { id: '44444444-4444-4444-8444-444444444444', type: 'MENTION', userId: friend.id, ...at },
      ],
    });
    await deleteUserRecomputingRatings(h.prisma, author.id, (tx) =>
      detachAccountCases(tx, author.id, new Date()),
    );
    const held = await h.prisma.swipeHeldCase.findFirstOrThrow({ where: { flashRef: flash.ref } });
    expect(JSON.stringify(held.stickers)).toContain('"prompt":"p"');
    expect(JSON.stringify(held.stickers)).not.toContain(friend.id);
    expect(JSON.stringify(held.stickers)).not.toContain('MENTION');
    await h.prisma.swipeHeldCase.deleteMany({ where: { id: held.id } });
  });

  it('two people who mention each other and are deleted together both finish', async () => {
    const a = await h.member();
    const b = await h.member();
    await h.flash(a, { stickers: [mention(b.id)] });
    await h.flash(b, { stickers: [mention(a.id)] });
    await Promise.all([
      deleteUserRecomputingRatings(h.prisma, a.id, (tx) =>
        detachAccountCases(tx, a.id, new Date()),
      ),
      deleteUserRecomputingRatings(h.prisma, b.id, (tx) =>
        detachAccountCases(tx, b.id, new Date()),
      ),
    ]);
    expect(await h.prisma.user.count({ where: { id: { in: [a.id, b.id] } } })).toBe(0);
    expect(await h.prisma.swipeFlash.count({ where: { ownerId: { in: [a.id, b.id] } } })).toBe(0);
  });
});
