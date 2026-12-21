import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { SWIPE_TERMS_VERSION } from '../src/lib/swipe-terms';
import {
  accountId,
  adminHeaders,
  adminUrl,
  API_URL,
  asAdmin,
  createNeoqlickUser,
  deleteNeoqlickUser,
  runTag,
  type NeoqlickUser,
} from './helpers';
import { sql } from './osm';

/*
 * What the moderation panel shows of a Flash's interactive stickers and of a reported answer:
 * the card of the Flash (poll, question, slider, mention, place, alt text) and the queue item of a
 * report about an answer, in English and Spanish. The report keeps the text as it was when it was
 * made: the person withdrawing the answer, and the author deleting the Flash, change nothing in
 * the queue. The Flash is written to the database (the pipeline of a real photo is not what is
 * tested here); the answers and the report go through the API.
 */
test.use({ launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH || undefined } });

const POLL = '11111111-1111-4111-8111-111111111111';
const QUESTION = '22222222-2222-4222-8222-222222222222';
const SLIDER = '33333333-3333-4333-8333-333333333333';
const MENTION = '44444444-4444-4444-8444-444444444444';

const lit = (value: string) => `'${value.replaceAll("'", "''")}'`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/** An account that has entered Swipe; its nickname is its username. */
async function member(request: APIRequestContext, name: string, tag: string) {
  const user: NeoqlickUser & { nickname: string } = {
    name,
    username: `${name}_${tag}`,
    nickname: `${name}_${tag}`,
    email: `e2e-stickers-${name}-${tag}@neoqlick.test`,
    password: `stickers-pass-${tag}-0`,
  };
  const token = await createNeoqlickUser(request, user);
  const entered = await request.put(`${API_URL}/swipe/me`, {
    headers: bearer(token),
    data: { acceptTerms: true, consentSpecialData: true, termsVersion: SWIPE_TERMS_VERSION },
  });
  expect(entered.ok()).toBeTruthy();
  return { user, token, id: await accountId(request, token) };
}

async function openQueue(page: Page, locale: 'en' | 'es', tab: string, extra = '') {
  await page.goto(adminUrl(`/${locale}/swipe?tab=${tab}${extra}`));
}

test('the admin card shows the stickers and a report about an answer keeps its snapshot', async ({
  browser,
  request,
}) => {
  test.setTimeout(150_000);
  const tag = runTag();
  const people = {
    author: await member(request, 'author', tag),
    viewer: await member(request, 'viewer', tag),
    mentioned: await member(request, 'friend', tag),
  };
  const flashId = randomUUID();
  const ref = `ST${tag.toUpperCase()}`.slice(0, 12);
  const hash = Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join(
    '',
  );
  const at = '"x":0.5,"y":0.5,"scale":1,"rotation":0';
  const stickers = `[
    {"id":"${POLL}","type":"POLL","prompt":"Tea or coffee ${tag}?","options":["Tea ${tag}","Coffee ${tag}"],${at}},
    {"id":"${QUESTION}","type":"QUESTION","prompt":"Ask me anything ${tag}",${at}},
    {"id":"${SLIDER}","type":"SLIDER","prompt":"How much ${tag}","emoji":"😍",${at}},
    {"id":"${MENTION}","type":"MENTION","userId":"${people.mentioned.id}",${at}}
  ]`;
  sql(`insert into swipe_flashes
    (id, ref, owner_id, width, height, hash, view_mode, audience, status, expires_at, stickers,
     alt_text, place_key, place_lat, place_lon, place_name, place_kind, place_x, place_y, place_w, place_h, place_rot)
    values (${lit(flashId)}, ${lit(ref)}, ${lit(people.author.id)}, 1080, 1920, ${lit(hash)},
      'WINDOW', 'DECK', 'LIVE', now() + interval '10 hours', ${lit(stickers)}::jsonb,
      ${lit(`A quiet street ${tag}`)}, 'N1', 40.4, -3.7, ${lit(`Cafe Luna ${tag}`)}, 'cafe', 0.5, 0.5, 0.3, 0.1, 0)`);
  // The viewer has had the file served and is in the author's list: the answers are open to them.
  sql(`insert into swipe_flash_views (flash_id, viewer_id, served_at, listed, viewer_name)
    values (${lit(flashId)}, ${lit(people.viewer.id)}, now(), true, ${lit(people.viewer.user.nickname)})`);

  let reportId = '';
  const context = await browser.newContext();
  try {
    const answered = await request.put(`${API_URL}/swipe/flashes/${flashId}/answers/${QUESTION}`, {
      headers: bearer(people.viewer.token),
      data: { text: `rude words ${tag}` },
    });
    expect(answered.status()).toBe(200);
    const poll = await request.put(`${API_URL}/swipe/flashes/${flashId}/answers/${POLL}`, {
      headers: bearer(people.viewer.token),
      data: { choice: 1 },
    });
    expect(poll.status()).toBe(200);

    // The author reports the answer from the activity sheet's list.
    const sheet = await request.get(`${API_URL}/swipe/flashes/${flashId}/answers`, {
      headers: bearer(people.author.token),
    });
    expect(sheet.status()).toBe(200);
    const body = (await sheet.json()) as {
      stickers: Array<{ id: string; items?: Array<{ ref: string }> }>;
    };
    const viewerRef = body.stickers.find((sticker) => sticker.id === QUESTION)?.items?.[0]?.ref;
    expect(viewerRef).toBeTruthy();
    const reported = await request.post(
      `${API_URL}/swipe/flashes/${flashId}/answers/${viewerRef}/report`,
      { headers: bearer(people.author.token), data: { reason: 'HARASSMENT' } },
    );
    expect(reported.status()).toBe(204);

    await asAdmin(context);
    const page = await context.newPage();

    // --- The card, in English: every kind, the place and the alt text. -------------------------
    await openQueue(page, 'en', 'flashes', '&bucket=new');
    const card = page.locator('article').filter({ hasText: ref });
    const marks = card.getByTestId('sticker-marks');
    await expect(marks).toBeVisible();
    await expect(marks.getByText(`Tea or coffee ${tag}?`)).toBeVisible();
    await expect(
      marks
        .getByRole('listitem')
        .filter({ hasText: `Tea ${tag}` })
        .last(),
    ).toBeVisible();
    await expect(marks.getByText(`Coffee ${tag}`)).toBeVisible();
    await expect(marks.getByText(`Ask me anything ${tag}`)).toBeVisible();
    await expect(marks.getByText(`How much ${tag}`)).toBeVisible();
    await expect(marks.getByText('😍', { exact: false })).toBeVisible();
    await expect(marks.getByText(people.mentioned.user.nickname)).toBeVisible();
    await expect(marks.getByText(`Cafe Luna ${tag} (cafe)`)).toBeVisible();
    await expect(marks.getByText(`A quiet street ${tag}`)).toBeVisible();
    for (const label of ['Poll:', 'Question:', 'Slider:', 'Mention:', 'Place:', 'Alt text:']) {
      await expect(marks.getByText(label)).toBeVisible();
    }
    // What the team never reads: an account, an answer, who answered, a count.
    const text = (await card.innerText()) + (await card.innerHTML());
    expect(text).not.toContain(people.mentioned.id);
    expect(text).not.toContain(people.viewer.id);
    expect(text).not.toContain(`rude words ${tag}`);
    expect(text).not.toContain(people.viewer.user.nickname);

    // The API says the same: the mention is a name, and no id of the person is in the card.
    const listed = await request.get(`${API_URL}/admin/swipe/flashes?status=new`, {
      headers: await adminHeaders(),
    });
    const items = (
      (await listed.json()) as { items: Array<{ id: string; stickers: object[]; place: object }> }
    ).items;
    const mine = items.find((item) => item.id === flashId);
    expect(mine).toBeTruthy();
    expect(JSON.stringify(mine)).not.toContain(people.mentioned.id);
    // Texts only: nothing says where a sticker sits, and the place has no key or box.
    for (const sticker of mine!.stickers) {
      for (const key of ['x', 'y', 'scale', 'rotation', 'userId']) {
        expect(sticker).not.toHaveProperty(key);
      }
    }
    expect(mine!.place).toEqual({ name: `Cafe Luna ${tag}`, kind: 'cafe' });

    // --- The card, in Spanish. -----------------------------------------------------------------
    await openQueue(page, 'es', 'flashes', '&bucket=new');
    const cardEs = page.locator('article').filter({ hasText: ref });
    const marksEs = cardEs.getByTestId('sticker-marks');
    for (const label of ['Encuesta:', 'Pregunta:', 'Deslizador:', 'Mención:', 'Lugar:']) {
      await expect(marksEs.getByText(label)).toBeVisible();
    }
    await expect(marksEs.getByText('Texto alternativo:')).toBeVisible();
    await expect(marksEs.getByText(`Tea or coffee ${tag}?`)).toBeVisible();

    // --- The queue item, in both languages: the question and the answer as they were reported. --
    const snapshot = `Question: Ask me anything ${tag}\nAnswer: rude words ${tag}`;
    for (const locale of ['en', 'es'] as const) {
      await openQueue(page, locale, 'reports');
      const item = page.locator('article').filter({ hasText: `rude words ${tag}` });
      await expect(item).toHaveCount(1);
      await expect(item.getByText(people.viewer.user.nickname).first()).toBeVisible();
      expect((await item.locator('p', { hasText: 'Question:' }).innerText()).trim()).toBe(snapshot);
    }

    // --- The person deletes the answer, and the author deletes the Flash: the snapshot stays. ---
    const withdrawn = await request.delete(
      `${API_URL}/swipe/flashes/${flashId}/answers/${QUESTION}`,
      { headers: bearer(people.viewer.token) },
    );
    expect(withdrawn.status()).toBe(204);
    const deleted = await request.delete(`${API_URL}/swipe/flashes/${flashId}`, {
      headers: bearer(people.author.token),
    });
    expect(deleted.status()).toBe(204);
    for (const locale of ['en', 'es'] as const) {
      await openQueue(page, locale, 'reports');
      const item = page.locator('article').filter({ hasText: `rude words ${tag}` });
      await expect(item).toHaveCount(1);
      expect((await item.locator('p', { hasText: 'Question:' }).innerText()).trim()).toBe(snapshot);
      // The Flash is gone: no Flash line and no file link on the item.
      await expect(item.getByText(ref)).toHaveCount(0);
    }

    // The queue's own copy of the report, to decide it at the end.
    const reports = await request.get(`${API_URL}/admin/swipe/reports?status=OPEN`, {
      headers: await adminHeaders(),
    });
    const queue = (
      (await reports.json()) as {
        items: Array<{ id: string; details: string | null }>;
      }
    ).items;
    reportId = queue.find((item) => item.details === snapshot)?.id ?? '';
    expect(reportId).not.toBe('');
  } finally {
    if (reportId) {
      await request.post(`${API_URL}/admin/swipe/reports/${reportId}/dismiss`, {
        headers: await adminHeaders(),
        data: {},
      });
    }
    await context.close();
    for (const { user } of Object.values(people)) await deleteNeoqlickUser(request, user);
  }
});
