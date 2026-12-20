import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { CRUISING_PAGE_LOCALES as ACCOUNT_LOCALES } from '../src/modules/indexnow/indexnow.rules.js';
import { IndexNowClient, type IndexNowRequest } from '../src/modules/indexnow/indexnow.client.js';
import { IndexNowService } from '../src/modules/indexnow/indexnow.service.js';
import { INDEXNOW_PAGE_LOCALES } from '../src/modules/indexnow/indexnow.tokens.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
/** A country no other spec uses. */
const COUNTRY = 'TV';
const ORIGIN = 'http://cruising.localhost:3000';
const MINUTE = 60_000;

const inEveryLanguage = (...paths: string[]) =>
  paths.flatMap((path) => ACCOUNT_LOCALES.map((locale) => `${ORIGIN}/${locale}${path}`)).toSorted();

const only = (locale: string, ...paths: string[]) =>
  paths.map((path) => `${ORIGIN}/${locale}${path}`).toSorted();

/** The languages the job sends in; tests change it in place to add or remove one. */
const testLocales: string[] = [...ACCOUNT_LOCALES];
const setLocales = (next: readonly string[]) => testLocales.splice(0, testLocales.length, ...next);

class FakeClient extends IndexNowClient {
  calls: { endpoint: string; body: IndexNowRequest }[] = [];
  answers: (number | Error)[] = [];
  /** Runs while a request is in flight: after the job read what to send, before it clears it. */
  during: (() => Promise<void>) | undefined;
  async submit(endpoint: string, body: IndexNowRequest): Promise<number> {
    this.calls.push({ endpoint, body });
    await this.during?.();
    const answer = this.answers.shift() ?? 200;
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  }
}

describe('IndexNow: which events queue which addresses (e2e)', () => {
  const tag = randomUUID()
    .slice(0, 8)
    .replace(/[0-9]/g, (digit) => 'ghijklmnop'[Number(digit)]!);
  const citySlug = `ix-${tag}`;
  const client = new FakeClient();
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let service: IndexNowService;
  let clock = Date.parse('2026-12-01T10:00:00Z');
  const t = (minutes = 0) => new Date(clock + minutes * MINUTE);

  const LONG = 'A description that is long enough to be indexed.';
  const slug = (name: string) => `${tag}-${name}`;
  const mine = (url: string) => url.includes(tag) || /\/places\/tv(\/|$)/.test(url);

  /** The paths (without language) of my pages that were sent since `from`, each with its count. */
  function sent(from = 0): Map<string, number> {
    const counts = new Map<string, number>();
    for (const call of client.calls.slice(from)) {
      for (const url of call.body.urlList.filter(mine)) {
        counts.set(url, (counts.get(url) ?? 0) + 1);
      }
    }
    return counts;
  }
  const urlsSince = (from: number) => [...sent(from).keys()].toSorted();

  async function spot(name: string, over: Record<string, unknown> = {}) {
    return prisma.cruisingSpot.create({
      data: {
        slug: slug(name),
        name: `${name} ${tag}`,
        type: 'BAR_CLUB',
        lat: -8.5 + Math.random() / 100,
        lng: 179.2,
        countryCode: COUNTRY,
        city: `Ix ${tag}`,
        citySlug,
        description: LONG,
        status: 'LIVE',
        contentUpdatedAt: new Date('2026-11-01T12:00:00Z'),
        ...over,
      },
    });
  }

  async function clean() {
    await prisma.cruisingSpot.deleteMany({ where: { slug: { startsWith: `${tag}-` } } });
    await prisma.indexNowPage.deleteMany({});
    await prisma.indexNowState.deleteMany({});
  }

  /** One turn, a minute after the last, unless told otherwise; returns the first new call. */
  async function turn(afterMinutes = 11) {
    clock += afterMinutes * MINUTE;
    const from = client.calls.length;
    const result = await service.tick(t());
    return { from, result };
  }

  beforeAll(async () => {
    process.env.INDEXNOW_KEY = KEY;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(IndexNowClient)
      .useValue(client)
      .overrideProvider(INDEXNOW_PAGE_LOCALES)
      .useValue(testLocales)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    service = app.get(IndexNowService);
    await clean();
  });

  afterAll(async () => {
    delete process.env.INDEXNOW_KEY;
    await clean();
    await app?.close();
  });

  beforeEach(() => {
    client.answers = [];
  });

  it('does nothing without a key: nothing is read, remembered or sent', async () => {
    const config = app.get(AppConfigService);
    const key = vi.spyOn(config, 'indexNowKey', 'get').mockReturnValue(undefined);
    await spot('off');
    const from = client.calls.length;
    expect(await service.tick(t())).toBe('off');
    expect(client.calls.length).toBe(from);
    expect(await prisma.indexNowPage.count()).toBe(0);
    key.mockRestore();
    await prisma.cruisingSpot.deleteMany({ where: { slug: slug('off') } });
  });

  it('first sends every indexable page in every language, and never a thin one', async () => {
    await spot('a');
    await spot('b');
    await spot('c');
    await spot('thin', { description: 'Too short.' });
    const { from, result } = await turn(0);
    expect(result).toBe('sent');
    expect(urlsSince(from)).toEqual(
      inEveryLanguage(
        `/spots/${slug('a')}`,
        `/spots/${slug('b')}`,
        `/spots/${slug('c')}`,
        `/places/${COUNTRY.toLowerCase()}/${citySlug}`,
        `/places/${COUNTRY.toLowerCase()}`,
      ),
    );
    // The body names the host, the key and where the key is served, and goes to the one endpoint.
    const call = client.calls.at(-1)!;
    expect(call.endpoint).toBe('https://api.indexnow.org/indexnow');
    expect(call.body).toMatchObject({
      host: 'cruising.localhost:3000',
      key: KEY,
      keyLocation: `${ORIGIN}/${KEY}.txt`,
    });
    expect(await prisma.indexNowPage.count({ where: { path: { contains: slug('thin') } } })).toBe(
      0,
    );
  });

  it('sends nothing when the same state is read again', async () => {
    const { from, result } = await turn();
    expect(result).toBe('idle');
    expect(client.calls.length).toBe(from);
  });

  it('a thin spot that gains a description is sent, with its city and country (new date)', async () => {
    await prisma.cruisingSpot.update({
      where: { slug: slug('thin') },
      data: { description: LONG, contentUpdatedAt: new Date('2026-11-05T12:00:00Z') },
    });
    const { from } = await turn();
    expect(urlsSince(from)).toEqual(
      inEveryLanguage(
        `/spots/${slug('thin')}`,
        `/places/${COUNTRY.toLowerCase()}/${citySlug}`,
        `/places/${COUNTRY.toLowerCase()}`,
      ),
    );
  });

  it('an edit of an indexable spot sends the spot, its city and its country', async () => {
    await prisma.cruisingSpot.update({
      where: { slug: slug('a') },
      data: { contentUpdatedAt: new Date('2026-11-09T12:00:00Z') },
    });
    const { from } = await turn();
    expect(urlsSince(from)).toEqual(
      inEveryLanguage(
        `/spots/${slug('a')}`,
        `/places/${COUNTRY.toLowerCase()}/${citySlug}`,
        `/places/${COUNTRY.toLowerCase()}`,
      ),
    );
  });

  it('a check-in style write that leaves the content day alone sends nothing', async () => {
    await prisma.cruisingSpot.update({
      where: { slug: slug('b') },
      data: { name: `Renamed ${tag}` },
    });
    const { from, result } = await turn();
    expect(result).toBe('idle');
    expect(urlsSince(from)).toEqual([]);
  });

  it('a hidden spot is sent as removed; the city and country are removed when it drops below three', async () => {
    await prisma.cruisingSpot.update({ where: { slug: slug('a') }, data: { status: 'HIDDEN' } });
    const first = await turn();
    // Four indexable became three: the city stays indexed, but the hidden spot was the latest edit,
    // so the city's and the country's date moved back and their pages changed.
    expect(urlsSince(first.from)).toEqual(
      inEveryLanguage(
        `/spots/${slug('a')}`,
        `/places/${COUNTRY.toLowerCase()}/${citySlug}`,
        `/places/${COUNTRY.toLowerCase()}`,
      ),
    );
    await prisma.cruisingSpot.update({ where: { slug: slug('b') }, data: { status: 'HIDDEN' } });
    const second = await turn();
    expect(urlsSince(second.from)).toEqual(
      inEveryLanguage(
        `/spots/${slug('b')}`,
        `/places/${COUNTRY.toLowerCase()}/${citySlug}`,
        `/places/${COUNTRY.toLowerCase()}`,
      ),
    );
    // A removal is forgotten once it was sent.
    expect(await prisma.indexNowPage.count({ where: { listed: false } })).toBe(0);
  });

  it('a city that gets its third indexable spot again is sent, with the country', async () => {
    await prisma.cruisingSpot.update({ where: { slug: slug('b') }, data: { status: 'LIVE' } });
    const { from } = await turn();
    expect(urlsSince(from)).toEqual(
      inEveryLanguage(
        `/spots/${slug('b')}`,
        `/places/${COUNTRY.toLowerCase()}/${citySlug}`,
        `/places/${COUNTRY.toLowerCase()}`,
      ),
    );
  });

  it('a removed spot is sent too', async () => {
    await prisma.cruisingSpot.update({ where: { slug: slug('c') }, data: { status: 'REMOVED' } });
    const { from } = await turn();
    expect(urlsSince(from)).toContain(`${ORIGIN}/en/spots/${slug('c')}`);
  });

  it('a spot with a short description is sent when it gets its first LIVE review', async () => {
    await spot('review', { description: 'Short.' });
    const quiet = await turn();
    expect(urlsSince(quiet.from).filter((url) => url.includes(slug('review')))).toEqual([]);
    await prisma.cruisingSpot.update({
      where: { slug: slug('review') },
      data: { ratingCount: 1, contentUpdatedAt: new Date('2026-11-20T12:00:00Z') },
    });
    const { from } = await turn();
    expect(urlsSince(from)).toContain(`${ORIGIN}/en/spots/${slug('review')}`);
  });

  describe('failures', () => {
    it('retries a 503 after 1, then 2 minutes, and a 429 and a network error alike', async () => {
      await spot('late');
      client.answers = [503, 429, new Error('socket hang up')];
      const first = await turn();
      expect(first.result).toBe('failed');
      expect(client.calls.length).toBe(first.from + 1);
      // Still waiting 59 seconds later; the queue is kept.
      clock += 59_000;
      expect(await service.tick(t())).toBe('waiting');
      clock += 1_000;
      expect(await service.tick(t())).toBe('failed');
      // The wait doubled: 2 minutes.
      clock += 119_000;
      expect(await service.tick(t())).toBe('waiting');
      clock += 1_000;
      expect(await service.tick(t())).toBe('failed');
      // 4 minutes now; the fourth try is answered 200.
      clock += 4 * MINUTE;
      expect(await service.tick(t())).toBe('sent');
      expect(client.calls.length).toBe(first.from + 4);
      expect(sent(first.from).get(`${ORIGIN}/en/spots/${slug('late')}`)).toBe(4);
      // Sent: nothing is due.
      clock += 11 * MINUTE;
      expect(await service.tick(t())).toBe('idle');
    });

    it('waits longer after each refusal too, and keeps the queue', async () => {
      await spot('refused');
      client.answers = [403, 422];
      const first = await turn();
      expect(first.result).toBe('failed');
      clock += 59_000;
      expect(await service.tick(t())).toBe('waiting');
      clock += 1_000;
      expect(await service.tick(t())).toBe('failed');
      // The second refusal doubled the wait to 2 minutes.
      clock += 119_000;
      expect(await service.tick(t())).toBe('waiting');
      clock += 1_000;
      expect(await service.tick(t())).toBe('sent');
      expect(client.calls.length).toBe(first.from + 3);
      expect(urlsSince(first.from)).toContain(`${ORIGIN}/en/spots/${slug('refused')}`);
    });

    it('sends an address once however many times it changed while the queue waited', async () => {
      client.answers = [500];
      await prisma.cruisingSpot.update({
        where: { slug: slug('refused') },
        data: { contentUpdatedAt: new Date('2026-11-10T12:00:00Z') },
      });
      const first = await turn();
      expect(first.result).toBe('failed');
      await prisma.cruisingSpot.update({
        where: { slug: slug('refused') },
        data: { contentUpdatedAt: new Date('2026-11-11T12:00:00Z') },
      });
      clock += 10 * MINUTE;
      expect(await service.tick(t())).toBe('sent');
      const counts = sent(first.from);
      expect(counts.get(`${ORIGIN}/en/spots/${slug('refused')}`)).toBe(2);
      // The second attempt carried it once: one URL per language, not two.
      expect(
        client.calls.at(-1)!.body.urlList.filter((u) => u.endsWith(`/spots/${slug('refused')}`)),
      ).toHaveLength(ACCOUNT_LOCALES.length);
    });
  });

  const pages = (...names: string[]) => names.map((name) => `/spots/${slug(name)}`);

  describe('a language is added or removed', () => {
    const NEW = 'xx';
    const city = `/places/${COUNTRY.toLowerCase()}/${citySlug}`;
    const country = `/places/${COUNTRY.toLowerCase()}`;

    beforeAll(async () => {
      await clean();
      await spot('l1');
      await spot('l2');
      await spot('l3');
      await spot('lthin', { description: 'Short.' });
      setLocales(ACCOUNT_LOCALES);
      await turn();
    });
    afterAll(() => {
      setLocales(ACCOUNT_LOCALES);
    });

    it('sends every listed page once, in the added language only, then never again', async () => {
      setLocales([...ACCOUNT_LOCALES, NEW]);
      const first = await turn();
      expect(first.result).toBe('sent');
      expect(urlsSince(first.from)).toEqual(only(NEW, ...pages('l1', 'l2', 'l3'), city, country));
      expect(await prisma.indexNowPage.count({ where: { owedLocales: { isEmpty: false } } })).toBe(
        0,
      );
      expect((await prisma.indexNowState.findUnique({ where: { id: 1 } }))?.locales).toEqual(
        testLocales,
      );
      const second = await turn();
      expect(second.result).toBe('idle');
      expect(urlsSince(second.from)).toEqual([]);
    });

    it('keeps what is owed through a failed send and sends it once when it works', async () => {
      setLocales([...ACCOUNT_LOCALES, NEW, 'yy']);
      client.answers = [503];
      const failed = await turn();
      expect(failed.result).toBe('failed');
      clock += 2 * MINUTE;
      const from = client.calls.length;
      expect(await service.tick(t())).toBe('sent');
      expect(urlsSince(from)).toEqual(only('yy', ...pages('l1', 'l2', 'l3'), city, country));
      const after = await turn();
      expect(after.result).toBe('idle');
    });

    it('sends nothing when a language is removed, and nothing is owed in it', async () => {
      setLocales(ACCOUNT_LOCALES);
      const { from, result } = await turn();
      expect(result).toBe('idle');
      expect(urlsSince(from)).toEqual([]);
      expect((await prisma.indexNowState.findUnique({ where: { id: 1 } }))?.locales).toEqual(
        testLocales,
      );
    });

    it('a page that changes after that goes in the current languages only', async () => {
      await prisma.cruisingSpot.update({
        where: { slug: slug('l1') },
        data: { contentUpdatedAt: new Date('2026-11-21T12:00:00Z') },
      });
      const { from } = await turn();
      expect(urlsSince(from)).toEqual(inEveryLanguage(...pages('l1'), city, country));
    });

    it('with no stored set it counts as the six old languages and sends pt-br once', async () => {
      await prisma.indexNowState.deleteMany({});
      setLocales(ACCOUNT_LOCALES);
      const first = await turn();
      expect(urlsSince(first.from)).toEqual(
        only('pt-br', ...pages('l1', 'l2', 'l3'), city, country),
      );
      const second = await turn();
      expect(urlsSince(second.from)).toEqual([]);
    });
    it('a change queued while a request is in flight stays queued and is sent next', async () => {
      const path = pages('l2')[0]!;
      await prisma.indexNowPage.update({
        where: { path },
        data: { queuedAt: new Date(t().getTime() - MINUTE) },
      });
      client.during = async () => {
        client.during = undefined;
        await prisma.indexNowPage.update({
          where: { path },
          data: { queuedAt: new Date(t().getTime() + MINUTE) },
        });
      };
      const first = await turn(0);
      expect(first.result).toBe('sent');
      expect(urlsSince(first.from)).toEqual(inEveryLanguage(path));
      expect((await prisma.indexNowPage.findUnique({ where: { path } }))?.queuedAt).not.toBeNull();
      const next = await turn();
      expect(urlsSince(next.from)).toEqual(inEveryLanguage(path));
      expect((await prisma.indexNowPage.findUnique({ where: { path } }))?.queuedAt).toBeNull();
    });

    it('a language owed while a request is in flight stays owed and is sent next', async () => {
      // The stored set already has both languages, so no scan adds more to owe.
      setLocales([...ACCOUNT_LOCALES, NEW, 'yy']);
      await prisma.indexNowState.update({ where: { id: 1 }, data: { locales: testLocales } });
      const path = pages('l3')[0]!;
      await prisma.indexNowPage.update({ where: { path }, data: { owedLocales: [NEW] } });
      client.during = async () => {
        client.during = undefined;
        await prisma.indexNowPage.update({ where: { path }, data: { owedLocales: [NEW, 'yy'] } });
      };
      const first = await turn(0);
      expect(urlsSince(first.from)).toEqual(only(NEW, path));
      expect((await prisma.indexNowPage.findUnique({ where: { path } }))?.owedLocales).toEqual([
        'yy',
      ]);
      const next = await turn();
      expect(urlsSince(next.from)).toEqual(only('yy', path));
      expect((await prisma.indexNowPage.findUnique({ where: { path } }))?.owedLocales).toEqual([]);
    });
  });

  it('cuts a large queue into requests of at most 10,000 URLs, each address once', async () => {
    const paths = Array.from({ length: 3000 }, (_, i) => `/spots/${tag}-bulk-${i}`);
    await prisma.indexNowPage.createMany({
      data: paths.map((path) => ({
        path,
        modified: '2026-11-01',
        listed: true,
        queuedAt: new Date('2026-12-01T00:00:00Z'),
      })),
    });
    const { from } = await turn();
    const calls = client.calls.slice(from);
    // They are no longer in the sitemap, so they are queued as removals and sent as such.
    expect(calls.length).toBe(
      Math.ceil(
        (3000 * ACCOUNT_LOCALES.length) /
          (Math.floor(10_000 / ACCOUNT_LOCALES.length) * ACCOUNT_LOCALES.length),
      ),
    );
    for (const call of calls) expect(call.body.urlList.length).toBeLessThanOrEqual(10_000);
    const all = calls.flatMap((call) => call.body.urlList);
    expect(all.length).toBe(3000 * ACCOUNT_LOCALES.length);
    expect(new Set(all).size).toBe(all.length);
    expect(await prisma.indexNowPage.count({ where: { path: { contains: `${tag}-bulk-` } } })).toBe(
      0,
    );
  });
});
