import 'reflect-metadata';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Role } from '../src/generated/prisma/client.js';
import { deleteUserRecomputingRatings } from '../src/modules/cruising/cruising.repository.js';
import { SwipeFlashLifeRepository } from '../src/modules/swipe/swipe-flash-life.repository.js';
import { detachAccountCases } from '../src/modules/swipe/swipe-held-cases.repository.js';
import { viewerRef } from '../src/modules/swipe/swipe-flash-view.rules.js';
import { bootFlash, HOUR, type FlashHarness, type Person } from './flash-harness.js';

const POLL = '11111111-1111-4111-8111-111111111111';
const QUESTION = '22222222-2222-4222-8222-222222222222';
const SLIDER = '33333333-3333-4333-8333-333333333333';
const MENTION = '44444444-4444-4444-8444-444444444444';
const at = { x: 0.5, y: 0.5, scale: 1, rotation: 0 };

describe('Flash answers (e2e)', () => {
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

  const put = (who: Person, flashId: string, stickerId: string, body: unknown) =>
    request(h.server())
      .put(`/v1/swipe/flashes/${flashId}/answers/${stickerId}`)
      .set(who.auth)
      .send(body as object);
  const withdraw = (who: Person, flashId: string, stickerId: string) =>
    request(h.server()).delete(`/v1/swipe/flashes/${flashId}/answers/${stickerId}`).set(who.auth);
  const sheet = (who: Person, flashId: string, query = '') =>
    request(h.server()).get(`/v1/swipe/flashes/${flashId}/answers${query}`).set(who.auth);
  const report = (who: Person, flashId: string, ref: string, body: unknown) =>
    request(h.server())
      .post(`/v1/swipe/flashes/${flashId}/answers/${ref}/report`)
      .set(who.auth)
      .send(body as object);
  const rows = (flashId: string) => h.prisma.swipeFlashAnswer.findMany({ where: { flashId } });

  /** A live Flash with the four stickers, and a viewer who has had its file served. */
  async function scene() {
    const author = await h.member();
    const viewer = await h.member();
    const mentioned = await h.member();
    const flash = await h.flash(author, {
      stickers: [
        { id: POLL, type: 'POLL', prompt: 'Tea or coffee?', options: ['Tea', 'Coffee'], ...at },
        { id: QUESTION, type: 'QUESTION', prompt: 'Ask me anything', ...at },
        { id: SLIDER, type: 'SLIDER', prompt: 'How much', emoji: '😍', ...at },
        { id: MENTION, type: 'MENTION', userId: mentioned.id, ...at },
      ],
    });
    await h.serve(viewer, flash.id);
    return { author, viewer, mentioned, flash };
  }

  it('takes a poll vote once and answers with my answer and no results below five', async () => {
    const { viewer, flash } = await scene();
    const res = await put(viewer, flash.id, POLL, { choice: 1 });
    expect([res.status, res.body]).toEqual([200, { myAnswer: { choice: 1 }, results: null }]);
    const [row] = await rows(flash.id);
    expect(row).toMatchObject({ viewerId: viewer.id, stickerId: POLL, choice: 1, kind: 'POLL' });
    expect(row?.viewerName).toBe(viewer.nickname);
    const again = await put(viewer, flash.id, POLL, { choice: 0 });
    expect([again.status, again.body.code]).toEqual([409, 'ANSWERED']);
    expect((await rows(flash.id))[0]?.choice).toBe(1);
  });

  it('shows results only after I answered and five people did', async () => {
    const { viewer, flash } = await scene();
    const others: Person[] = [];
    for (let i = 0; i < 4; i += 1) {
      const other = await h.member();
      await h.serve(other, flash.id);
      others.push(other);
    }
    for (const [i, other] of others.entries()) {
      const res = await put(other, flash.id, POLL, { choice: i < 3 ? 0 : 1 });
      expect(res.body.results).toBeNull();
    }
    const last = await put(viewer, flash.id, POLL, { choice: 0 });
    expect(last.body.results).toEqual({ percent: [80, 20] });
    const open = await h.open(viewer, flash.id);
    const poll = open.body.stickers.find((s: { id: string }) => s.id === POLL);
    expect(poll.myAnswer).toEqual({ choice: 0 });
    expect(poll.results).toEqual({ percent: [80, 20] });
    // a person who has not answered sees no results
    const fresh = await h.member();
    await h.serve(fresh, flash.id);
    const unanswered = (await h.open(fresh, flash.id)).body.stickers.find(
      (s: { id: string }) => s.id === POLL,
    );
    expect(unanswered.results).toBeNull();
  });

  it('checks the kind: slider range, question text, and the wrong kind of value', async () => {
    const { viewer, flash } = await scene();
    for (const [sticker, body] of [
      [POLL, { choice: 2 }],
      [POLL, { choice: 0.5 }],
      [POLL, { choice: '0' }],
      [POLL, { text: 'x' }],
      [SLIDER, { choice: 101 }],
      [SLIDER, { choice: -1 }],
      [QUESTION, { choice: 1 }],
      [QUESTION, { text: '' }],
      [QUESTION, { text: 'x'.repeat(201) }],
      [QUESTION, { text: 'a\u202Eb' }],
      [QUESTION, { text: 'x', choice: 1 }],
      [POLL, {}],
    ] as const) {
      const res = await put(viewer, flash.id, sticker, body);
      expect([JSON.stringify(body), res.status, res.body.code]).toEqual([
        JSON.stringify(body),
        400,
        'ANSWER_INVALID',
      ]);
    }
    const contact = await put(viewer, flash.id, QUESTION, { text: 'call 612 345 678' });
    expect([contact.status, contact.body.code]).toEqual([400, 'CONTACT_SHARING']);
    expect(await rows(flash.id)).toHaveLength(0);
    const slider = await put(viewer, flash.id, SLIDER, { choice: 100 });
    expect(slider.status).toBe(200);
    const question = await put(viewer, flash.id, QUESTION, { text: ' hello ' });
    expect([question.status, question.body]).toEqual([
      200,
      { myAnswer: { text: 'hello' }, results: null },
    ]);
  });

  it('is the one 404 for everything the viewer may not see', async () => {
    const { author, viewer, flash } = await scene();
    const cases: [string, Person, string, string][] = [
      ['own flash', author, flash.id, POLL],
      ['mention sticker', viewer, flash.id, MENTION],
      ['unknown sticker', viewer, flash.id, '99999999-9999-4999-8999-999999999999'],
      ['not a uuid sticker', viewer, flash.id, 'nope'],
      ['not a uuid flash', viewer, 'nope', POLL],
    ];
    for (const [name, who, id, sticker] of cases) {
      const res = await put(who, id, sticker, { choice: 0 });
      expect([name, res.status]).toEqual([name, 404]);
    }
    const stranger = await h.member();
    expect((await put(stranger, flash.id, POLL, { choice: 0 })).status).toBe(404);
    const ended = await h.flash(author, {
      stickers: [{ id: POLL, type: 'POLL', prompt: 'p', options: ['a', 'b'], ...at }],
      expiresAt: new Date(Date.now() - HOUR),
    });
    await h.prisma.swipeFlashView.create({
      data: {
        flashId: ended.id,
        viewerId: viewer.id,
        viewerName: viewer.nickname,
        servedAt: new Date(),
        listed: true,
      },
    });
    expect((await put(viewer, ended.id, POLL, { choice: 0 })).status).toBe(404);
    expect(await rows(ended.id)).toHaveLength(0);
    for (const status of ['HIDDEN', 'HELD', 'REMOVED'] as const) {
      const other = await h.flash(author, {
        status,
        stickers: [{ id: POLL, type: 'POLL', prompt: 'p', options: ['a', 'b'], ...at }],
      });
      await h.prisma.swipeFlashView.create({
        data: {
          flashId: other.id,
          viewerId: viewer.id,
          viewerName: viewer.nickname,
          servedAt: new Date(),
          listed: true,
        },
      });
      expect([status, (await put(viewer, other.id, POLL, { choice: 0 })).status]).toEqual([
        status,
        404,
      ]);
    }
  });

  it('tells 409 and 403 before the 400 and the 404, and 409 when there is no username', async () => {
    const { flash } = await scene();
    const old = await h.member({ terms: '2020-01-01' });
    const suspended = await h.member({ suspended: true });
    const nameless = await h.member({ nickname: false });
    expect((await put(old, flash.id, POLL, 'garbage')).status).toBe(409);
    expect((await put(suspended, 'nope', POLL, 'garbage')).status).toBe(403);
    const none = await put(nameless, flash.id, POLL, { choice: 0 });
    expect([none.status, none.body.code]).toEqual([409, 'ACCOUNT_INCOMPLETE']);
  });

  it('refuses a person who was not served, or is no longer listed, or was blocked', async () => {
    const { author, viewer, flash } = await scene();
    const unserved = await h.member();
    expect((await put(unserved, flash.id, POLL, { choice: 0 })).status).toBe(404);
    await h.prisma.swipeFlashView.update({
      where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
      data: { listed: false },
    });
    expect((await put(viewer, flash.id, POLL, { choice: 0 })).status).toBe(404);
    await h.prisma.swipeFlashView.update({
      where: { flashId_viewerId: { flashId: flash.id, viewerId: viewer.id } },
      data: { listed: true },
    });
    await h.block(author, viewer);
    expect((await put(viewer, flash.id, POLL, { choice: 0 })).status).toBe(404);
    expect(await rows(flash.id)).toHaveLength(0);
  });

  it('two at once: one 200, one 409, one row', async () => {
    const { viewer, flash } = await scene();
    const results = await Promise.all([
      put(viewer, flash.id, POLL, { choice: 0 }),
      put(viewer, flash.id, POLL, { choice: 1 }),
    ]);
    expect(results.map((res) => res.status).toSorted()).toEqual([200, 409]);
    expect(await rows(flash.id)).toHaveLength(1);
  });

  it('withdrawing a question answer leaves a tombstone nobody sees and nobody can replace', async () => {
    const { author, viewer, flash } = await scene();
    expect((await put(viewer, flash.id, QUESTION, { text: 'my secret' })).status).toBe(200);
    expect((await withdraw(viewer, flash.id, QUESTION)).status).toBe(204);
    const [row] = await rows(flash.id);
    expect(row).toMatchObject({ withdrawn: true, text: null, viewerName: null });
    const again = await put(viewer, flash.id, QUESTION, { text: 'new' });
    expect([again.status, again.body.code]).toEqual([409, 'ANSWERED']);
    const list = await sheet(author, flash.id);
    const question = list.body.stickers.find((s: { id: string }) => s.id === QUESTION);
    expect(question.tally).toEqual({ count: 0 });
    expect(question.items).toEqual([]);
    const mine = (await h.open(viewer, flash.id)).body.stickers.find(
      (s: { id: string }) => s.id === QUESTION,
    );
    expect(mine.myAnswer).toBeNull();
    // withdrawing a poll vote changes nothing, and anything else is 204 as well
    await put(viewer, flash.id, POLL, { choice: 0 });
    expect((await withdraw(viewer, flash.id, POLL)).status).toBe(204);
    expect(await rows(flash.id)).toHaveLength(2);
    expect((await withdraw(viewer, 'nope', 'nope')).status).toBe(204);
    const suspended = await h.member({ suspended: true });
    expect((await withdraw(suspended, flash.id, QUESTION)).status).toBe(204);
  });

  it('lists the answers for the author only, by name, 20 a page, and not people who left the list', async () => {
    const { author, viewer, flash } = await scene();
    expect((await sheet(viewer, flash.id)).status).toBe(404);
    const people: Person[] = [];
    for (let i = 0; i < 22; i += 1) {
      const person = await h.member();
      await h.serve(person, flash.id);
      await put(person, flash.id, QUESTION, { text: `answer ${i}` });
      people.push(person);
    }
    await put(viewer, flash.id, SLIDER, { choice: 40 });
    const first = await sheet(author, flash.id);
    expect(first.status).toBe(200);
    const question = first.body.stickers.find((s: { id: string }) => s.id === QUESTION);
    expect(question.tally).toEqual({ count: 22 });
    expect(question.items).toHaveLength(20);
    expect(question.totalPages).toBe(2);
    const names = question.items.map((item: { nickname: string }) => item.nickname);
    expect(names).toEqual(names.toSorted());
    expect(JSON.stringify(first.body)).not.toContain(viewer.id);
    const second = await sheet(author, flash.id, '?page=2');
    expect(second.body.stickers.find((s: { id: string }) => s.id === QUESTION).items).toHaveLength(
      2,
    );
    const slider = first.body.stickers.find((s: { id: string }) => s.id === SLIDER);
    expect(slider.tally).toEqual({ average: 40, count: 1 });
    // the author reads a poll by its option texts and a slider by its emoji
    expect(slider.emoji).toEqual(expect.any(String));
    const poll = first.body.stickers.find((s: { id: string }) => s.id === POLL);
    expect(poll.options).toHaveLength(2);
    expect(question.options).toBeUndefined();
    // somebody who left the list counts nowhere
    await h.prisma.swipeFlashView.update({
      where: { flashId_viewerId: { flashId: flash.id, viewerId: people[0]!.id } },
      data: { listed: false },
    });
    const after = await sheet(author, flash.id);
    expect(after.body.stickers.find((s: { id: string }) => s.id === QUESTION).tally).toEqual({
      count: 21,
    });
    // the reference blocks that person through the existing route
    const ref = question.items[0].ref;
    expect(ref).toBe(
      viewerRef(flash.id, people.find((p) => p.nickname === question.items[0].nickname)!.id),
    );
  });

  it('reports one answer: a case about the answerer, the Flash untouched, and optionally a block', async () => {
    const { author, viewer, flash } = await scene();
    await put(viewer, flash.id, QUESTION, { text: 'rude words' });
    const ref = viewerRef(flash.id, viewer.id);
    const stranger = await h.member();
    expect((await report(stranger, flash.id, ref, { reason: 'HARASSMENT' })).status).toBe(404);
    expect((await report(author, flash.id, '0'.repeat(24), { reason: 'HARASSMENT' })).status).toBe(
      404,
    );
    expect((await report(author, flash.id, ref, { reason: 'NOPE' })).status).toBe(400);
    const ok = await report(author, flash.id, ref, { reason: 'HARASSMENT', block: true });
    expect(ok.status).toBe(204);
    const made = await h.prisma.swipeReport.findFirstOrThrow({
      where: { reporterId: author.id, reportedId: viewer.id },
    });
    expect(made.flashId).toBeNull();
    expect(made.about).toBe('OTHER');
    expect(made.details).toContain('Ask me anything');
    expect(made.details).toContain('rude words');
    expect((await h.reload(flash.id))?.status).toBe('LIVE');
    expect(await rows(flash.id)).toHaveLength(0);
  });

  it('reports a person, not one answer: every question they answered is in the snapshot', async () => {
    const author = await h.member();
    const viewer = await h.member();
    const second = '55555555-5555-4555-8555-555555555555';
    const flash = await h.flash(author, {
      stickers: [
        { id: QUESTION, type: 'QUESTION', prompt: 'First question', ...at },
        { id: second, type: 'QUESTION', prompt: 'Second question', ...at },
      ],
    });
    await h.serve(viewer, flash.id);
    await put(viewer, flash.id, QUESTION, { text: 'a nice answer' });
    await put(viewer, flash.id, second, { text: 'abusive words' });
    const res = await report(author, flash.id, viewerRef(flash.id, viewer.id), {
      reason: 'HARASSMENT',
    });
    expect(res.status).toBe(204);
    const made = await h.prisma.swipeReport.findFirstOrThrow({ where: { reportedId: viewer.id } });
    expect(made.details).toBe(
      'Question: First question\nAnswer: a nice answer\nQuestion: Second question\nAnswer: abusive words',
    );
  });

  it('reports a withdrawn answer with the fixed text, and never makes a report without a question answer', async () => {
    const { author, viewer, flash } = await scene();
    await put(viewer, flash.id, QUESTION, { text: 'regret' });
    await withdraw(viewer, flash.id, QUESTION);
    const ref = viewerRef(flash.id, viewer.id);
    expect((await report(author, flash.id, ref, { reason: 'HARASSMENT' })).status).toBe(204);
    const made = await h.prisma.swipeReport.findFirstOrThrow({ where: { reportedId: viewer.id } });
    expect(made.details).toContain('answer withdrawn by the person');
    expect(made.details).not.toContain('regret');
    // a poll answerer has no question answer to report
    const other = await h.member();
    await h.serve(other, flash.id);
    await put(other, flash.id, POLL, { choice: 0 });
    expect(
      (await report(author, flash.id, viewerRef(flash.id, other.id), { reason: 'HARASSMENT' }))
        .status,
    ).toBe(404);
  });

  it('the team reads the answer as it was reported, whatever happened to the answer or the Flash after', async () => {
    const { author, viewer, flash } = await scene();
    const admin = await h.member({ role: Role.ADMIN });
    await put(viewer, flash.id, QUESTION, { text: 'rude words' });
    const ref = viewerRef(flash.id, viewer.id);
    expect((await report(author, flash.id, ref, { reason: 'HARASSMENT' })).status).toBe(204);
    const snapshot = 'Question: Ask me anything\nAnswer: rude words';
    const queue = async () => {
      const res = await request(h.server())
        .get('/v1/admin/swipe/reports?status=OPEN')
        .set(admin.auth);
      expect(res.status).toBe(200);
      return res.body.items.filter(
        (item: { reported: { id: string } }) => item.reported.id === viewer.id,
      );
    };
    expect((await queue()).map((item: { details: string }) => item.details)).toEqual([snapshot]);
    // The person deletes the answer: the tombstone changes nothing in the report.
    expect((await withdraw(viewer, flash.id, QUESTION)).status).toBe(204);
    expect((await queue()).map((item: { details: string }) => item.details)).toEqual([snapshot]);
    // The Flash is deleted: the snapshot is still there, and no Flash with it.
    await request(h.server()).delete(`/v1/swipe/flashes/${flash.id}`).set(author.auth).expect(204);
    const after = await queue();
    expect(after.map((item: { details: string }) => item.details)).toEqual([snapshot]);
    expect(after[0].flash).toBeNull();
  });

  it("the team reads a Flash's stickers by name and never by account", async () => {
    const author = await h.member();
    const mentioned = await h.member();
    const admin = await h.member({ role: Role.ADMIN });
    const flash = await h.flash(author, {
      altText: 'A quiet street',
      placeKey: 'N1',
      placeLat: 40.4,
      placeLon: -3.7,
      placeName: 'Cafe Luna',
      placeKind: 'cafe',
      placeX: 0.5,
      placeY: 0.5,
      placeW: 0.3,
      placeH: 0.1,
      placeRot: 0,
      stickers: [
        { id: POLL, type: 'POLL', prompt: 'Tea or coffee?', options: ['Tea', 'Coffee'], ...at },
        { id: QUESTION, type: 'QUESTION', prompt: 'Ask me anything', ...at },
        { id: SLIDER, type: 'SLIDER', prompt: 'How much', emoji: '😍', ...at },
        { id: MENTION, type: 'MENTION', userId: mentioned.id, ...at },
      ],
    });
    const res = await request(h.server()).get('/v1/admin/swipe/flashes?status=new').set(admin.auth);
    expect(res.status).toBe(200);
    const card = res.body.items.find((item: { id: string }) => item.id === flash.id);
    expect(card.altText).toBe('A quiet street');
    expect(card.stickers.map((sticker: { type: string }) => sticker.type)).toEqual([
      'POLL',
      'QUESTION',
      'SLIDER',
      'MENTION',
    ]);
    expect(card.stickers[3].nickname).toBe(mentioned.nickname);
    expect(JSON.stringify(card)).not.toContain(mentioned.id);
    // Texts only: no position, size or rotation of a sticker, and no box or key of the place.
    for (const sticker of card.stickers) {
      for (const key of ['x', 'y', 'scale', 'rotation', 'userId']) {
        expect(sticker).not.toHaveProperty(key);
      }
    }
    expect(card.place).toEqual({ name: 'Cafe Luna', kind: 'cafe' });
  });

  it('a block of the pair, from any side, deletes the answers between them', async () => {
    const { author, viewer, flash } = await scene();
    await put(viewer, flash.id, POLL, { choice: 0 });
    await put(viewer, flash.id, QUESTION, { text: 'hi' });
    const own = await h.flash(viewer, {
      stickers: [{ id: POLL, type: 'POLL', prompt: 'p', options: ['a', 'b'], ...at }],
    });
    await h.serve(author, own.id);
    await put(author, own.id, POLL, { choice: 1 });
    const res = await h.blockBy(author, {
      flashId: flash.id,
      viewerRef: viewerRef(flash.id, viewer.id),
    });
    expect(res.status).toBe(204);
    expect(await rows(flash.id)).toHaveLength(0);
    expect(await rows(own.id)).toHaveLength(0);
  });

  it('the job deletes answers when the time is up, whatever the status, and not before', async () => {
    const author = await h.member();
    const viewer = await h.member();
    const live = await h.flash(author);
    const make = async (extra: object) => {
      const f = await h.flash(author, extra);
      await h.prisma.swipeFlashAnswer.create({
        data: {
          flashId: f.id,
          viewerId: viewer.id,
          stickerId: POLL,
          kind: 'POLL',
          choice: 0,
          viewerName: 'x',
        },
      });
      return f;
    };
    await h.prisma.swipeFlashAnswer.create({
      data: {
        flashId: live.id,
        viewerId: viewer.id,
        stickerId: POLL,
        kind: 'POLL',
        choice: 0,
        viewerName: 'x',
      },
    });
    const past = new Date(Date.now() - HOUR);
    const gone = [
      await make({ status: 'EXPIRED', expiresAt: past }),
      await make({ status: 'HELD', expiresAt: past }),
      await make({ status: 'HIDDEN', expiresAt: past }),
      await make({ status: 'REMOVED', expiresAt: past }),
      await make({ status: 'LIVE', expiresAt: past }),
      await make({ status: 'LIVE', endReason: 'AUTHOR' }),
    ];
    const deleted = await h.app.get(SwipeFlashLifeRepository).deleteEndedAnswers(new Date(), 100);
    expect(deleted).toBe(gone.length);
    expect(await rows(live.id)).toHaveLength(1);
    for (const flash of gone) expect(await rows(flash.id)).toHaveLength(0);
  });

  it('deleting an account takes its answers, and the mention of it out of every Flash', async () => {
    const { author, viewer, mentioned, flash } = await scene();
    await put(viewer, flash.id, POLL, { choice: 0 });
    // the mentioned person also mentions the author on their own Flash (mutual)
    const theirs = await h.flash(mentioned, {
      stickers: [{ id: MENTION, type: 'MENTION', userId: author.id, ...at }],
    });
    await deleteUserRecomputingRatings(h.prisma, mentioned.id, (tx) =>
      detachAccountCases(tx, mentioned.id, new Date()),
    );
    const after = await h.reload(flash.id);
    expect(JSON.stringify(after?.stickers)).not.toContain(mentioned.id);
    expect(JSON.stringify(after?.stickers)).toContain(POLL);
    expect(await h.reload(theirs.id)).toBeNull();
    await deleteUserRecomputingRatings(h.prisma, viewer.id, (tx) =>
      detachAccountCases(tx, viewer.id, new Date()),
    );
    expect(await rows(flash.id)).toHaveLength(0);
    // a Flash whose only sticker was the mention keeps SQL NULL, not an empty list
    const only = await h.flash(author, {
      stickers: [{ id: MENTION, type: 'MENTION', userId: viewer.id, ...at }],
    });
    const third = await h.member();
    const another = await h.flash(third, {
      stickers: [{ id: MENTION, type: 'MENTION', userId: author.id, ...at }],
    });
    await deleteUserRecomputingRatings(h.prisma, author.id, (tx) =>
      detachAccountCases(tx, author.id, new Date()),
    );
    expect(await h.reload(only.id)).toBeNull();
    const row = await h.prisma.$queryRaw<{ s: string | null }[]>`
      SELECT stickers::text AS s FROM swipe_flashes WHERE id = ${another.id}::uuid`;
    expect(row[0]?.s).toBeNull();
  });
});
