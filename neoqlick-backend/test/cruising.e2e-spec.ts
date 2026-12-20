import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as argon2 from 'argon2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import { Role } from '../src/generated/prisma/client.js';
import { MailService, type MailMessage } from '../src/modules/mail/mail.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 8);
const password = 'cruising-password-1';

type Person = { id: string; email: string; auth: { Authorization: string } };

/** Mails never carry a spot's name or its slug (names here are "<Name> <tag>"). */
const NAME = new RegExp(`(old pier|wood|reported|dangerous|takedown)[ -]${tag}`, 'i');

/** A box in the middle of the Pacific: nothing else lives there, so each run sees only its spots. */
const BOX = '-150,10,-149,11';
const at = (n: number) => ({ lat: 10.5 + n / 1000, lng: -149.5 + n / 1000 });

const csvRow = (cells: (string | number)[]) => cells.join(';');

const spotBody = (name: string, n: number, over: Record<string, unknown> = {}) => ({
  name: `${name} ${tag}`,
  type: 'BEACH',
  ...at(n),
  countryCode: 'ES',
  city: `Playa ${tag}`,
  description: 'A quiet place at the end of the beach.',
  ...over,
});

describe('Cruising (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let version: string;
  let admin: Person;
  let ana: Person;
  let bea: Person;
  let carla: Person;
  let dani: Person;
  let eva: Person;
  const sent: MailMessage[] = [];

  const server = () => app.getHttpServer();

  async function person(name: string, role: Role = Role.CLIENT): Promise<Person> {
    const email = `e2e-cruising-${name.toLowerCase()}-${tag}@neoqlick.test`;
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    const user = await prisma.user.create({
      data: { email, name, role, passwordHash },
    });
    const token = await app.get(JwtService).signAsync({ sub: user.id, email, name, role });
    return { id: user.id, email, auth: { Authorization: `Bearer ${token}` } };
  }

  /** A member who has entered, set up straight in the database (entering has its own limit). */
  async function member(name: string): Promise<Person> {
    const who = await person(name);
    await prisma.cruisingProfile.create({
      data: { userId: who.id, birthYear: 1990, termsVersion: version, acceptedAt: new Date() },
    });
    return who;
  }

  const enter = (who: Person) =>
    request(server())
      .put('/v1/cruising/me')
      .set(who.auth)
      .send({ acceptTerms: true, consentSpecialData: true, termsVersion: version });

  const propose = async (who: Person, name: string, n: number, over = {}) => {
    const res = await request(server())
      .post('/v1/cruising/spots')
      .set(who.auth)
      .send(spotBody(name, n, over))
      .expect(201);
    return res.body as { id: string; slug: string; status: string };
  };

  const approve = (id: string) =>
    request(server()).post(`/v1/admin/cruising/spots/${id}/approve`).set(admin.auth).expect(204);

  /**
   * A LIVE spot set up straight in the database (proposing has its own limit, 5 a day): by a new
   * member, or by `owner`. Returns the spot and who proposed it.
   */
  let seeded = 0;
  async function liveSpot(
    name: string,
    n: number,
    owner?: Person,
    status: 'LIVE' | 'PENDING' = 'LIVE',
  ) {
    seeded += 1;
    const by = owner ?? (await member(`Seed${seeded}`));
    const full = `${name} ${tag}`;
    const slug = `${full.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    const row = await prisma.cruisingSpot.create({
      data: {
        slug,
        name: full,
        type: 'BEACH',
        ...at(n),
        countryCode: 'ES',
        city: `Playa ${tag}`,
        citySlug: `playa-${tag}`,
        description: 'A quiet place at the end of the beach.',
        status,
        createdById: by.id,
      },
    });
    return { id: row.id, slug: row.slug, owner: by };
  }

  const inBox = async () => {
    const res = await request(server()).get(`/v1/cruising/spots?bbox=${BOX}`).expect(200);
    return res.body as { items: { slug: string; lat: number; lng: number }[]; truncated: boolean };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    version = app.get(AppConfigService).cruisingTermsVersion;
    vi.spyOn(app.get(MailService), 'send').mockImplementation((message: MailMessage) => {
      sent.push(message);
      return Promise.resolve();
    });
    admin = await person('Admin', Role.ADMIN);
    ana = await person('Ana');
    bea = await person('Bea');
    carla = await person('Carla');
    dani = await person('Dani');
    eva = await person('Eva');
    for (const who of [ana, bea, dani, eva]) {
      await prisma.cruisingProfile.create({
        data: { userId: who.id, birthYear: 1990, termsVersion: version, acceptedAt: new Date() },
      });
    }
  });

  beforeEach(() => {
    sent.length = 0;
  });

  afterAll(async () => {
    if (prisma) {
      // Spots stay when their proposer goes: delete this run's by name.
      await prisma.cruisingTakedown.deleteMany({ where: { email: { contains: `-${tag}@` } } });
      await prisma.cruisingSpot.deleteMany({ where: { name: { contains: tag } } });
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@neoqlick.test` } } });
    }
    await app?.close();
  });

  it('lets anyone browse the map, but validates the box', async () => {
    const res = await request(server()).get(`/v1/cruising/spots?bbox=${BOX}`).expect(200);
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(res.body).toEqual({ items: [], truncated: false });
    for (const bbox of [
      undefined,
      '',
      '1,2,3',
      '-150,10,-150,11',
      '-149,10,-150,11',
      '-150,11,-149,10',
      '-181,0,0,1',
      '0,-91,1,1',
      '0,0,1,91',
      'a,b,c,d',
    ]) {
      const url = bbox === undefined ? '/v1/cruising/spots' : `/v1/cruising/spots?bbox=${bbox}`;
      await request(server()).get(url).expect(400);
    }
    await request(server()).get(`/v1/cruising/spots?bbox=${BOX}&type=MOON`).expect(400);
    await request(server()).get('/v1/cruising/spots/no-such-spot').expect(404);
    await request(server()).get('/v1/cruising/places/ES/no-such-city-xyz').expect(404);
    await request(server()).get('/v1/cruising/places').expect(200);
    await request(server()).get('/v1/cruising/sitemap').expect(200);
  });

  it('asks for 18+, the consent and the current rules before anything else', async () => {
    await request(server()).get('/v1/cruising/me').expect(401);
    const before = await request(server()).get('/v1/cruising/me').set(carla.auth).expect(200);
    expect(before.body).toMatchObject({ onboarded: false, allowed: false, termsVersion: version });

    await request(server())
      .post('/v1/cruising/reports')
      .set(carla.auth)
      .send({ spotId: randomUUID(), reason: 'SPAM' })
      .expect(403);

    // An account without its age or a name can't enter: 409 with a code the website acts on.
    const incomplete = await enter(carla).expect(409);
    expect(incomplete.body).toMatchObject({ code: 'ACCOUNT_INCOMPLETE' });
    expect(await prisma.cruisingProfile.count({ where: { userId: carla.id } })).toBe(0);
    await prisma.user.update({
      where: { id: carla.id },
      data: {
        birthYear: 1990,
        adultConfirmedAt: new Date(),
        username: `carla_${tag}`,
        country: 'FR',
      },
    });
    const old = await request(server()).put('/v1/cruising/me').set(carla.auth).send({
      acceptTerms: true,
      consentSpecialData: true,
      termsVersion: '2000-01-01',
    });
    expect(old.status).toBe(409);
    await request(server())
      .put('/v1/cruising/me')
      .set(carla.auth)
      .send({ acceptTerms: true, termsVersion: version })
      .expect(400);
    await request(server())
      .put('/v1/cruising/me')
      .set(carla.auth)
      .send({
        acceptTerms: true,
        consentSpecialData: false,
        termsVersion: version,
      })
      .expect(400);
    expect(await prisma.cruisingProfile.count({ where: { userId: carla.id } })).toBe(0);

    const ok = await enter(carla).expect(200);
    expect(ok.body).toMatchObject({ onboarded: true, allowed: true, suspended: false });
    const profile = await prisma.cruisingProfile.findUnique({ where: { userId: carla.id } });
    expect(profile?.birthYear).toBe(1990);
    // The country and the name come from the account too.
    expect(profile).toMatchObject({ country: 'FR', nickname: `carla_${tag}` });

    // A new version asks again.
    await prisma.cruisingProfile.update({
      where: { userId: carla.id },
      data: { termsVersion: 'older' },
    });
    const again = await request(server()).get('/v1/cruising/me').set(carla.auth).expect(200);
    expect(again.body).toMatchObject({ onboarded: false, allowed: false });
    await request(server())
      .post('/v1/cruising/spots')
      .set(carla.auth)
      .send(spotBody('Again', 2))
      .expect(403);
    await enter(carla).expect(200);
  });

  it('switches the email alerts off and on', async () => {
    const off = await request(server())
      .patch('/v1/cruising/profile')
      .set(dani.auth)
      .send({ emailAlerts: false })
      .expect(200);
    expect(off.body.emailAlerts).toBe(false);
    await request(server())
      .patch('/v1/cruising/profile')
      .set(dani.auth)
      .send({ emailAlerts: true })
      .expect(200);
    await request(server()).patch('/v1/cruising/profile').send({ emailAlerts: true }).expect(401);
  });

  it('proposes a spot, the team approves it and it goes public', async () => {
    const spot = await propose(ana, 'Old pier', 1, { lat: 10.123456789, lng: -149.987654321 });
    expect(spot).toMatchObject({ status: 'PENDING', slug: `old-pier-${tag}` });

    // Pending: not on the map, not on its page.
    expect((await inBox()).items).toEqual([]);
    await request(server()).get(`/v1/cruising/spots/${spot.slug}`).expect(404);
    const mine = await request(server()).get('/v1/cruising/me/spots').set(ana.auth).expect(200);
    expect(mine.body.items[0]).toMatchObject({ id: spot.id, status: 'PENDING' });
    expect((await request(server()).get('/v1/cruising/me/spots').set(bea.auth)).body.items).toEqual(
      [],
    );

    // Only the team sees it, and only the team decides.
    await request(server()).get('/v1/admin/cruising/spots').set(ana.auth).expect(403);
    await request(server())
      .post(`/v1/admin/cruising/spots/${spot.id}/approve`)
      .set(ana.auth)
      .expect(403);
    await request(server()).get('/v1/admin/cruising/spots').expect(401);
    const queue = await request(server())
      .get(`/v1/admin/cruising/spots?status=PENDING&q=${tag}`)
      .set(admin.auth)
      .expect(200);
    expect(queue.body.items).toHaveLength(1);
    expect(queue.body.items[0]).toMatchObject({
      id: spot.id,
      createdBy: { userId: ana.id, email: ana.email },
      openReports: 0,
    });

    // The team corrects a field; the slug stays.
    await request(server())
      .patch(`/v1/admin/cruising/spots/${spot.id}`)
      .set(admin.auth)
      .send({ description: 'Corrected by the team.' })
      .expect(204);
    await approve(spot.id);
    await request(server())
      .post(`/v1/admin/cruising/spots/${spot.id}/approve`)
      .set(admin.auth)
      .expect(409);

    // The proposer is told, without the name of the spot.
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe(ana.email);
    expect(sent[0]?.subject).toBe('Your spot is live — Cruising');
    expect(sent[0]?.text).not.toMatch(NAME);
    expect(sent[0]?.html).not.toMatch(NAME);

    // Public now, with rounded coordinates.
    const map = await inBox();
    expect(map.items.map((item) => item.slug)).toEqual([spot.slug]);
    expect(map.items[0]).toMatchObject({ lat: 10.12346, lng: -149.98765 });
    expect(map.truncated).toBe(false);
    const page = await request(server()).get(`/v1/cruising/spots/${spot.slug}`).expect(200);
    expect(page.body).toMatchObject({
      slug: spot.slug,
      type: 'BEACH',
      countryCode: 'ES',
      description: 'Corrected by the team.',
      bestTimes: null,
      ratingAvg: 0,
      ratingCount: 0,
    });
    const filtered = await request(server()).get(`/v1/cruising/spots?bbox=${BOX}&type=PARK`);
    expect(filtered.body.items).toEqual([]);
    const city = await request(server()).get(`/v1/cruising/places/es/playa-${tag}`).expect(200);
    expect(city.body).toMatchObject({ countryCode: 'ES', city: `Playa ${tag}` });
    expect(city.body.items).toHaveLength(1);
    const places = await request(server()).get('/v1/cruising/places').expect(200);
    const spain = places.body.countries.find(
      (c: { countryCode: string }) => c.countryCode === 'ES',
    );
    expect(spain.cities.some((c: { citySlug: string }) => c.citySlug === `playa-${tag}`)).toBe(
      true,
    );
    const sitemap = await request(server()).get('/v1/cruising/sitemap').expect(200);
    expect(sitemap.body.items.some((i: { slug: string }) => i.slug === spot.slug)).toBe(true);

    // A live spot cannot be changed or deleted by its proposer.
    await request(server())
      .patch(`/v1/cruising/spots/${spot.id}`)
      .set(ana.auth)
      .send({ name: 'Renamed' })
      .expect(409);
    await request(server()).delete(`/v1/cruising/spots/${spot.id}`).set(ana.auth).expect(409);

    // The team hides it again.
    await request(server())
      .post(`/v1/admin/cruising/spots/${spot.id}/hide`)
      .set(admin.auth)
      .expect(204);
    expect((await inBox()).items).toEqual([]);
    await request(server())
      .post(`/v1/admin/cruising/spots/${spot.id}/hide`)
      .set(admin.auth)
      .expect(409);
    await request(server()).get(`/v1/cruising/spots/${spot.slug}`).expect(404);
  });

  it('gives a second spot with the same name its own slug', async () => {
    const first = await propose(bea, 'Twin', 2);
    const second = await propose(eva, 'Twin', 3);
    expect(first.slug).toBe(`twin-${tag}`);
    expect(second.slug).toBe(`twin-${tag}-2`);
  });

  it('rejects with a reason, lets the proposer edit and sends it back for review', async () => {
    const spot = await propose(dani, 'Wood', 4, { type: 'FOREST' });
    await request(server())
      .post(`/v1/admin/cruising/spots/${spot.id}/reject`)
      .set(admin.auth)
      .send({ reason: 'x' })
      .expect(400);
    await request(server())
      .post(`/v1/admin/cruising/spots/${spot.id}/reject`)
      .set(admin.auth)
      .send({ reason: 'Too close to a school' })
      .expect(204);
    // Dani turned the alerts on again above; decisions are always mailed anyway.
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain('Too close to a school');
    expect(sent[0]?.text).not.toMatch(NAME);
    await request(server())
      .post(`/v1/admin/cruising/spots/${spot.id}/reject`)
      .set(admin.auth)
      .send({ reason: 'Too close to a school' })
      .expect(409);

    const mine = await request(server()).get('/v1/cruising/me/spots').set(dani.auth);
    expect(mine.body.items.find((i: { id: string }) => i.id === spot.id)).toMatchObject({
      status: 'REJECTED',
      rejectReason: 'Too close to a school',
    });

    // Not hers: 404.
    await request(server())
      .patch(`/v1/cruising/spots/${spot.id}`)
      .set(bea.auth)
      .send({ name: 'Mine now' })
      .expect(404);
    await request(server()).delete(`/v1/cruising/spots/${spot.id}`).set(bea.auth).expect(404);

    const edited = await request(server())
      .patch(`/v1/cruising/spots/${spot.id}`)
      .set(dani.auth)
      .send({ city: `Other ${tag}`, bestTimes: 'weekday evenings' })
      .expect(200);
    expect(edited.body).toMatchObject({ id: spot.id, slug: spot.slug, status: 'PENDING' });
    const row = await prisma.cruisingSpot.findUnique({ where: { id: spot.id } });
    expect(row).toMatchObject({
      status: 'PENDING',
      rejectReason: null,
      citySlug: `other-${tag}`,
      bestTimes: 'weekday evenings',
    });
    await request(server())
      .patch(`/v1/cruising/spots/${spot.id}`)
      .set(dani.auth)
      .send({})
      .expect(400);
    await request(server()).delete(`/v1/cruising/spots/${spot.id}`).set(dani.auth).expect(204);
    expect(await prisma.cruisingSpot.count({ where: { id: spot.id } })).toBe(0);
  });

  it('validates a proposal', async () => {
    // Few cases: the schema's own tests cover the rest, and proposing is limited per minute.
    const bad = [
      { name: 'x' },
      { type: 'MOON' },
      { lat: 91 },
      { countryCode: 'ZZ' },
      { description: 'x'.repeat(1001) },
      { bestTimes: 'x'.repeat(201) },
    ];
    for (const over of bad) {
      const res = await request(server())
        .post('/v1/cruising/spots')
        .set(eva.auth)
        .send(spotBody('Bad', 9, over));
      expect({ over, status: res.status }).toEqual({ over, status: 400 });
    }
  });

  it('allows 5 proposals a day', async () => {
    const frank = await member('Frank');
    for (let n = 0; n < 5; n += 1) await propose(frank, `Many ${n}`, 20 + n);
    const sixth = await request(server())
      .post('/v1/cruising/spots')
      .set(frank.auth)
      .send(spotBody('Many 5', 30));
    expect(sixth.status).toBe(429);
  });

  it('counts only indexable spots per city, with the description length on the city list', async () => {
    const slug = `idx-${tag}`;
    const slugOf = (label: string) => `${label}-${tag}`;
    const make = (label: string, description: string, city = slug) =>
      prisma.cruisingSpot.create({
        data: {
          slug: slugOf(label),
          name: `Idx ${label} ${tag}`,
          type: 'BEACH',
          lat: 20.5,
          lng: -140.5,
          countryCode: 'ES',
          city: `Idx ${tag}`,
          citySlug: city,
          description,
          status: 'LIVE',
          createdById: ana.id,
        },
      });
    await make('plain39', 'x'.repeat(39));
    await make('plain40', 'x'.repeat(40));
    // Code points, not UTF-16 units: 39 emoji are 78 units, and still one short.
    await make('emoji39', '\u{1F600}'.repeat(39));
    await make('emoji40', '\u{1F600}'.repeat(40));
    // Edge blanks do not count: 39 letters between spaces are 39.
    await make('padded39', `   ${'x'.repeat(39)}   `);
    const short = await make('short-reviewed', 'short');
    await request(server())
      .put(`/v1/cruising/spots/${short.id}/review`)
      .set(bea.auth)
      .send({ rating: 4 })
      .expect(200);

    const city = await request(server()).get(`/v1/cruising/places/es/${slug}`).expect(200);
    const byslug = Object.fromEntries(
      city.body.items.map((item: { slug: string }) => [item.slug, item]),
    );
    expect(city.body.items).toHaveLength(6);
    // plain40, emoji40 and the reviewed short one, counted over the whole city.
    expect(city.body.indexableCount).toBe(3);
    expect(byslug[slugOf('plain39')].descriptionLength).toBe(39);
    expect(byslug[slugOf('plain40')].descriptionLength).toBe(40);
    expect(byslug[slugOf('emoji39')].descriptionLength).toBe(39);
    expect(byslug[slugOf('emoji40')].descriptionLength).toBe(40);
    expect(byslug[slugOf('padded39')].descriptionLength).toBe(39);
    expect(byslug[slugOf('short-reviewed')]).toMatchObject({
      descriptionLength: 5,
      ratingCount: 1,
    });

    // The places list counts the same: plain40, emoji40 and the reviewed short one.
    const places = await request(server()).get('/v1/cruising/places').expect(200);
    const entry = places.body.countries
      .find((c: { countryCode: string }) => c.countryCode === 'ES')
      .cities.find((c: { citySlug: string }) => c.citySlug === slug);
    expect(entry).toMatchObject({ citySlug: slug, count: 6, indexableCount: 3 });

    // And the sitemap hands out the same facts, from the same definition.
    const sitemap = await request(server()).get('/v1/cruising/sitemap').expect(200);
    const mine = sitemap.body.items.filter((i: { citySlug: string }) => i.citySlug === slug);
    expect(mine).toHaveLength(6);
    for (const item of mine as { slug: string; descriptionLength: number }[]) {
      expect(item.descriptionLength).toBe(byslug[item.slug].descriptionLength);
    }

    // A city of 3 LIVE spots with 2 indexable is 3 and 2; a hidden spot is in neither count.
    const other = `idx2-${tag}`;
    await make('o1', 'y'.repeat(40), other);
    await make('o2', 'y'.repeat(41), other);
    await make('o3', 'y', other);
    const hidden = await make('o4', 'y'.repeat(60), other);
    await prisma.cruisingSpot.update({ where: { id: hidden.id }, data: { status: 'HIDDEN' } });
    const again = await request(server()).get('/v1/cruising/places').expect(200);
    const second = again.body.countries
      .find((c: { countryCode: string }) => c.countryCode === 'ES')
      .cities.find((c: { citySlug: string }) => c.citySlug === other);
    expect(second).toMatchObject({ count: 3, indexableCount: 2 });
    const secondCity = await request(server()).get(`/v1/cruising/places/es/${other}`).expect(200);
    expect(secondCity.body.items).toHaveLength(3);
    expect(secondCity.body.indexableCount).toBe(2);

    // A city larger than the list (200) is counted whole: 201 indexable spots, 200 listed.
    const big = `idx3-${tag}`;
    await prisma.cruisingSpot.createMany({
      data: Array.from({ length: 201 }, (_, n) => ({
        slug: `big${n}-${tag}`,
        name: `Idx big ${n} ${tag}`,
        // The last one is a sauna with the lowest rating: it falls outside the 200 listed.
        type: n === 200 ? ('SAUNA' as const) : ('BEACH' as const),
        ratingAvg: n === 200 ? 1 : 4,
        ratingCount: n === 200 ? 3 : 1,
        lat: 20.5,
        lng: -140.5,
        countryCode: 'ES',
        city: `Idx big ${tag}`,
        citySlug: big,
        description: 'z'.repeat(45),
        status: 'LIVE' as const,
        createdById: ana.id,
      })),
    });
    const bigCity = await request(server()).get(`/v1/cruising/places/es/${big}`).expect(200);
    expect(bigCity.body.items).toHaveLength(200);
    expect(bigCity.body.indexableCount).toBe(201);
    // The whole city, not the 200 listed: spots, reviews (200 x 1 listed, 3 more outside) and types.
    expect(bigCity.body.count).toBe(201);
    expect(bigCity.body.reviewCount).toBe(203);
    expect(bigCity.body.typeCounts).toEqual({ BEACH: 200, SAUNA: 1 });
  });

  it('keeps one review per member, recomputes the rating and filters contact details', async () => {
    const spot = await liveSpot('Reviewed', 5, ana);
    const review = (who: Person, body: object) =>
      request(server()).put(`/v1/cruising/spots/${spot.id}/review`).set(who.auth).send(body);
    const rating = async () => {
      const res = await request(server()).get(`/v1/cruising/spots/${spot.slug}`).expect(200);
      return { avg: res.body.ratingAvg, count: res.body.ratingCount };
    };

    await review(carla, { rating: 5, text: 'Great at night.' }).expect(200);
    await review(bea, { rating: 4 }).expect(200);
    expect(await rating()).toEqual({ avg: 4.5, count: 2 });

    // The same member again replaces the review.
    const replaced = await review(bea, { rating: 2, text: 'Not so good.' }).expect(200);
    expect(replaced.body).toMatchObject({
      rating: 2,
      text: 'Not so good.',
      mine: true,
      author: null,
    });
    expect(await rating()).toEqual({ avg: 3.5, count: 2 });
    expect(await prisma.cruisingReview.count({ where: { spotId: spot.id } })).toBe(2);

    await review(bea, { rating: 0 }).expect(400);
    await review(bea, { rating: 6 }).expect(400);
    await review(bea, { rating: 3, text: 'x'.repeat(1001) }).expect(400);
    for (const text of [
      'Call me on +34 612 345 678',
      'mail me bea@example.com',
      'see https://example.com',
      'find me on instagram',
    ]) {
      await review(bea, { rating: 3, text }).expect(400);
    }
    expect(await rating()).toEqual({ avg: 3.5, count: 2 });

    // Only members who entered read them; the public page shows the average and the count.
    await request(server()).get(`/v1/cruising/spots/${spot.id}/reviews`).expect(401);
    const list = await request(server())
      .get(`/v1/cruising/spots/${spot.id}/reviews?page=1&pageSize=1`)
      .set(bea.auth)
      .expect(200);
    expect(list.body).toMatchObject({ total: 2, page: 1, pageSize: 1 });
    expect(list.body.items).toHaveLength(1);
    const all = await request(server())
      .get(`/v1/cruising/spots/${spot.id}/reviews`)
      .set(bea.auth)
      .expect(200);
    expect(all.body.items.filter((item: { mine: boolean }) => item.mine)).toHaveLength(1);
    expect(JSON.stringify(all.body)).not.toContain(bea.id);
    expect(JSON.stringify(all.body)).not.toContain(carla.id);

    // A review of a spot that is not live is a 404.
    const pending = await liveSpot('Not live', 6, ana, 'PENDING');
    await request(server())
      .put(`/v1/cruising/spots/${pending.id}/review`)
      .set(bea.auth)
      .send({ rating: 3 })
      .expect(404);

    // The sitemap counts the LIVE reviews and dates the page by the latest change of the spot or
    // of a review; a spot that is not live is not listed.
    const later = new Date(Date.now() + 3_600_000);
    await prisma.cruisingReview.updateMany({
      where: { spotId: spot.id, userId: carla.id },
      data: { updatedAt: later },
    });
    const sitemapItem = async (slug: string) =>
      (await request(server()).get('/v1/cruising/sitemap').expect(200)).body.items.find(
        (item: { slug: string }) => item.slug === slug,
      );
    expect(await sitemapItem(spot.slug)).toMatchObject({
      reviewCount: 2,
      descriptionLength: 'A quiet place at the end of the beach.'.length,
      updatedAt: later.toISOString().slice(0, 10),
    });
    expect(await sitemapItem(pending.slug)).toBeUndefined();

    await request(server())
      .delete(`/v1/cruising/spots/${spot.id}/review`)
      .set(bea.auth)
      .expect(204);
    expect(await rating()).toEqual({ avg: 5, count: 1 });
    await request(server())
      .delete(`/v1/cruising/spots/${spot.id}/review`)
      .set(bea.auth)
      .expect(404);
  });

  it('dates a sitemap entry by content only: not by check-ins, and not by a hidden review', async () => {
    const spot = await liveSpot('Dated', 7, ana);
    const item = async () =>
      (await request(server()).get('/v1/cruising/sitemap').expect(200)).body.items.find(
        (i: { slug: string }) => i.slug === spot.slug,
      ) as { updatedAt: string; reviewCount: number };
    const past = new Date('2026-03-04T10:00:00Z');
    // updated_at and the content date both start at that day (the column has no trigger).
    await prisma.cruisingSpot.update({
      where: { id: spot.id },
      data: { contentUpdatedAt: past, updatedAt: past },
    });
    expect((await item()).updatedAt).toBe('2026-03-04');

    // A check-in counts into the busiest hours, which writes the spot, but moves no public date.
    const visitor = await member('Dated check-in');
    await prisma.cruisingProfile.update({
      where: { userId: visitor.id },
      data: { nickname: `visitor-${tag}` },
    });
    await request(server())
      .post('/v1/cruising/check-ins')
      .set(visitor.auth)
      .send({ spotId: spot.id, hours: 2, anonymous: false })
      .expect(201);
    const after = await prisma.cruisingSpot.findUniqueOrThrow({ where: { id: spot.id } });
    expect(after.hourCheckIns).toBe(1);
    expect(after.updatedAt.getTime()).toBeGreaterThan(past.getTime());
    expect((await item()).updatedAt).toBe('2026-03-04');

    // A LIVE review moves it; once the team hides that review the count goes down and the date
    // goes back, because a hidden review is no content of the page.
    const put = (who: Person, rating: number) =>
      request(server()).put(`/v1/cruising/spots/${spot.id}/review`).set(who.auth).send({ rating });
    const review = (await put(carla, 4).expect(200)).body as { id: string };
    const reviewDay = new Date('2026-06-07T10:00:00Z');
    await prisma.cruisingReview.update({
      where: { id: review.id },
      data: { updatedAt: reviewDay },
    });
    expect(await item()).toMatchObject({ reviewCount: 1, updatedAt: '2026-06-07' });
    await request(server())
      .post('/v1/cruising/reports')
      .set(bea.auth)
      .send({ reviewId: review.id, reason: 'ILLEGAL' })
      .expect(204);
    await prisma.cruisingReview.update({
      where: { id: review.id },
      data: { updatedAt: new Date('2027-01-01T10:00:00Z') },
    });
    expect(await item()).toMatchObject({ reviewCount: 0, updatedAt: '2026-03-04' });

    // The team's own change to the page does move it.
    const dayBefore = new Date().toISOString().slice(0, 10);
    await request(server())
      .patch(`/v1/admin/cruising/spots/${spot.id}`)
      .set(admin.auth)
      .send({ description: 'Corrected again by the team.' })
      .expect(204);
    // Either day, so a run across midnight UTC cannot fail.
    const dayAfter = new Date().toISOString().slice(0, 10);
    expect([dayBefore, dayAfter]).toContain((await item()).updatedAt);
  });

  it('limits reviews to 10 a day, creating or editing', async () => {
    const gina = await member('Gina');
    const spots = [];
    for (let n = 0; n < 11; n += 1) spots.push(await liveSpot(`Many reviews ${n}`, 40 + n));
    // Ten reviews written today (set up in the database: the route is limited per minute too).
    await prisma.cruisingReview.createMany({
      data: spots.slice(0, 10).map((spot) => ({ spotId: spot.id, userId: gina.id, rating: 3 })),
    });
    // Editing one of today's doesn't count again; a new one does.
    await request(server())
      .put(`/v1/cruising/spots/${spots[0]?.id}/review`)
      .set(gina.auth)
      .send({ rating: 4 })
      .expect(200);
    const eleventh = await request(server())
      .put(`/v1/cruising/spots/${spots[10]?.id}/review`)
      .set(gina.auth)
      .send({ rating: 3 });
    expect(eleventh.status).toBe(429);
  });

  it('hides a spot reported as MINOR at once, emails the team and restores it when dismissed', async () => {
    const spot = await liveSpot('Reported', 7);
    await request(server())
      .post('/v1/cruising/reports')
      .set(bea.auth)
      .send({ spotId: spot.id, reason: 'WRONG_INFO' })
      .expect(400);
    await request(server())
      .post('/v1/cruising/reports')
      .set(bea.auth)
      .send({ spotId: randomUUID(), reason: 'SPAM' })
      .expect(404);

    await request(server())
      .post('/v1/cruising/reports')
      .set(bea.auth)
      .send({ spotId: spot.id, reason: 'MINOR', details: 'Children play there.' })
      .expect(204);
    expect((await inBox()).items.map((i) => i.slug)).not.toContain(spot.slug);
    await request(server()).get(`/v1/cruising/spots/${spot.slug}`).expect(404);
    const alert = sent.find((mail) => mail.subject === 'Cruising: possible minor reported');
    expect(alert?.to).toBe(app.get(AppConfigService).teamNotifyTo);
    expect(alert?.text).not.toMatch(NAME);

    const open = await request(server())
      .get('/v1/admin/cruising/reports?status=OPEN')
      .set(admin.auth)
      .expect(200);
    const report = open.body.items.find(
      (item: { target?: { spot?: { id: string } } }) => item.target?.spot?.id === spot.id,
    );
    expect(report).toMatchObject({
      reason: 'MINOR',
      reporter: { userId: bea.id },
      reported: { userId: spot.owner.id },
    });
    await request(server()).get('/v1/admin/cruising/reports').set(bea.auth).expect(403);

    await request(server())
      .post(`/v1/admin/cruising/reports/${report.id}/dismiss`)
      .set(admin.auth)
      .expect(204);
    await request(server())
      .post(`/v1/admin/cruising/reports/${report.id}/dismiss`)
      .set(admin.auth)
      .expect(404);
    await request(server()).get(`/v1/cruising/spots/${spot.slug}`).expect(200);
  });

  it('hides a review reported as ILLEGAL and puts the rating right again', async () => {
    const spot = await liveSpot('Review reports', 8);
    const put = (who: Person, rating: number) =>
      request(server()).put(`/v1/cruising/spots/${spot.id}/review`).set(who.auth).send({ rating });
    await put(bea, 5).expect(200);
    const mine = await put(eva, 1).expect(200);
    const rating = async () =>
      (await request(server()).get(`/v1/cruising/spots/${spot.slug}`)).body.ratingAvg;
    expect(await rating()).toBe(3);

    // Not one's own review.
    await request(server())
      .post('/v1/cruising/reports')
      .set(eva.auth)
      .send({ reviewId: mine.body.id, reason: 'SPAM' })
      .expect(404);
    await request(server())
      .post('/v1/cruising/reports')
      .set(bea.auth)
      .send({ reviewId: mine.body.id, reason: 'WRONG_INFO', details: 'x' })
      .expect(400);
    await request(server())
      .post('/v1/cruising/reports')
      .set(bea.auth)
      .send({ reviewId: mine.body.id, reason: 'ILLEGAL' })
      .expect(204);
    expect(await rating()).toBe(5);
    const list = await request(server())
      .get(`/v1/cruising/spots/${spot.id}/reviews`)
      .set(bea.auth)
      .expect(200);
    expect(list.body.items.map((i: { id: string }) => i.id)).not.toContain(mine.body.id);

    const open = await request(server())
      .get('/v1/admin/cruising/reports?status=OPEN')
      .set(admin.auth)
      .expect(200);
    const report = open.body.items.find(
      (item: { target?: { review?: { id: string } } }) => item.target?.review?.id === mine.body.id,
    );
    expect(report).toBeDefined();
    await request(server())
      .post(`/v1/admin/cruising/reports/${report.id}/dismiss`)
      .set(admin.auth)
      .expect(204);
    expect(await rating()).toBe(3);
  });

  it('acts on a report: rejects the spot, suspends its proposer and lifts it', async () => {
    const hana = await member('Hana');
    const spot = await liveSpot('Dangerous', 9, hana);
    await request(server())
      .post('/v1/cruising/reports')
      .set(bea.auth)
      .send({ spotId: spot.id, reason: 'DANGER', details: 'Cliff edge.' })
      .expect(204);
    // DANGER doesn't hide it by itself.
    await request(server()).get(`/v1/cruising/spots/${spot.slug}`).expect(200);

    const open = await request(server())
      .get('/v1/admin/cruising/reports')
      .set(admin.auth)
      .expect(200);
    const report = open.body.items.find(
      (item: { target?: { spot?: { id: string } } }) => item.target?.spot?.id === spot.id,
    );
    sent.length = 0;
    await request(server())
      .post(`/v1/admin/cruising/reports/${report.id}/action`)
      .set(admin.auth)
      .send({ remove: true, suspend: '7d', reason: 'Dangerous place' })
      .expect(204);
    expect((await prisma.cruisingSpot.findUnique({ where: { id: spot.id } }))?.status).toBe(
      'REMOVED',
    );
    await request(server()).get(`/v1/cruising/spots/${spot.slug}`).expect(404);
    const done = await request(server())
      .get('/v1/admin/cruising/reports?status=ACTIONED')
      .set(admin.auth)
      .expect(200);
    expect(done.body.items.some((i: { id: string }) => i.id === report.id)).toBe(true);
    expect(sent.map((mail) => mail.subject)).toEqual(
      expect.arrayContaining([
        'We removed one of your spots — Cruising',
        'Your Cruising account is suspended — Cruising',
      ]),
    );
    for (const mail of sent) expect(mail.text).not.toMatch(NAME);

    // Suspended: browse yes, propose, review and report no.
    const me = await request(server()).get('/v1/cruising/me').set(hana.auth).expect(200);
    expect(me.body).toMatchObject({ suspended: true, allowed: false });
    expect(me.body.suspension.until).toBeTruthy();
    await request(server()).get(`/v1/cruising/spots?bbox=${BOX}`).expect(200);
    await request(server())
      .post('/v1/cruising/spots')
      .set(hana.auth)
      .send(spotBody('Suspended', 10))
      .expect(403);
    const other = await liveSpot('Other live', 11);
    await request(server())
      .put(`/v1/cruising/spots/${other.id}/review`)
      .set(hana.auth)
      .send({ rating: 3 })
      .expect(403);
    await request(server())
      .post('/v1/cruising/reports')
      .set(hana.auth)
      .send({ spotId: other.id, reason: 'SPAM' })
      .expect(403);

    const suspensions = await request(server())
      .get('/v1/admin/cruising/suspensions')
      .set(admin.auth)
      .expect(200);
    expect(
      suspensions.body.items.find((i: { userId: string }) => i.userId === hana.id),
    ).toMatchObject({
      email: hana.email,
      reason: 'Dangerous place',
    });
    await request(server())
      .delete(`/v1/admin/cruising/users/${hana.id}/suspension`)
      .set(admin.auth)
      .expect(204);
    await request(server())
      .delete(`/v1/admin/cruising/users/${hana.id}/suspension`)
      .set(admin.auth)
      .expect(404);
    expect((await request(server()).get('/v1/cruising/me').set(hana.auth)).body.allowed).toBe(true);

    // The team can also suspend directly; not a member: 404.
    await request(server())
      .post(`/v1/admin/cruising/users/${hana.id}/suspend`)
      .set(admin.auth)
      .send({ duration: 'permanent', category: 'DANGER' })
      .expect(204);
    await request(server())
      .post(`/v1/admin/cruising/users/${admin.id}/suspend`)
      .set(admin.auth)
      .send({ duration: '24h', category: 'SPAM' })
      .expect(404);
    await request(server())
      .delete(`/v1/admin/cruising/users/${hana.id}/suspension`)
      .set(admin.auth)
      .expect(204);
  });

  it('takes a spot down from a removal request, and the team answers', async () => {
    const spot = await liveSpot('Takedown', 12);
    const res = await request(server())
      .post('/v1/cruising/takedown')
      .send({
        email: `victim-${tag}@example.com`,
        spotLink: `https://cruising.neoqlick.com/es/spots/${spot.slug.toUpperCase()}`,
        reason: 'ILLEGAL',
        details: 'This place is private property.',
        locale: 'es',
      })
      .expect(200);
    expect(res.body.id).toBeTruthy();
    expect((await prisma.cruisingSpot.findUnique({ where: { id: spot.id } }))?.status).toBe(
      'HIDDEN',
    );
    await request(server()).get(`/v1/cruising/spots/${spot.slug}`).expect(404);
    expect(sent.map((mail) => mail.subject)).toEqual(
      expect.arrayContaining([
        'Cruising: removal request',
        'Hemos recibido tu solicitud de retirada — Cruising',
      ]),
    );
    for (const mail of sent) expect(mail.text).not.toMatch(NAME);

    const open = await request(server())
      .get('/v1/admin/cruising/takedowns?status=OPEN')
      .set(admin.auth)
      .expect(200);
    expect(open.body.items.find((i: { id: string }) => i.id === res.body.id)).toMatchObject({
      email: `victim-${tag}@example.com`,
      spot: { id: spot.id },
    });
    await request(server()).get('/v1/admin/cruising/takedowns').set(ana.auth).expect(403);

    sent.length = 0;
    await request(server())
      .post(`/v1/admin/cruising/takedowns/${res.body.id}`)
      .set(admin.auth)
      .send({ remove: true, response: 'Removed.' })
      .expect(204);
    expect((await prisma.cruisingSpot.findUnique({ where: { id: spot.id } }))?.status).toBe(
      'REMOVED',
    );
    expect(sent.map((mail) => mail.subject)).toContain('Hemos retirado el contenido — Cruising');
    await request(server())
      .post(`/v1/admin/cruising/takedowns/${res.body.id}`)
      .set(admin.auth)
      .send({ remove: true })
      .expect(404);

    // A request that is closed restores the spot.
    const second = await liveSpot('Takedown two', 13);
    const closed = await request(server())
      .post('/v1/cruising/takedown')
      .send({
        email: `victim2-${tag}@example.com`,
        spotLink: second.slug,
        reason: 'OTHER',
        details: 'I would like this removed.',
      })
      .expect(200);
    // Not a minor or illegal: it stays visible until the team decides.
    const stillLive = await request(server()).get(`/v1/cruising/spots/${second.slug}`);
    expect(stillLive.status).toBe(200);
    await request(server())
      .post(`/v1/admin/cruising/takedowns/${closed.body.id}`)
      .set(admin.auth)
      .send({ remove: false, response: 'Nothing to remove.' })
      .expect(204);
    await request(server()).get(`/v1/cruising/spots/${second.slug}`).expect(200);
    // The honeypot pretends and stores nothing.
    const before = await prisma.cruisingTakedown.count();
    await request(server())
      .post('/v1/cruising/takedown')
      .send({ email: 'bot@example.com', reason: 'OTHER', details: 'xxxxxxxxxxxx', website: 'x' })
      .expect(200);
    expect(await prisma.cruisingTakedown.count()).toBe(before);
    await request(server())
      .post('/v1/cruising/takedown')
      .send({ email: 'nope', reason: 'OTHER', details: 'xxxxxxxxxxxx' })
      .expect(400);
  });

  it('shows the team its overview and the digest counts', async () => {
    const res = await request(server())
      .get('/v1/admin/cruising/overview')
      .set(admin.auth)
      .expect(200);
    for (const key of [
      'members',
      'pendingSpots',
      'liveSpots',
      'openReports',
      'openTakedowns',
      'reviews',
      'suspended',
    ]) {
      expect(typeof res.body[key]).toBe('number');
    }
    await request(server()).get('/v1/admin/cruising/overview').set(ana.auth).expect(403);
  });

  it('exports the Cruising data and deletes it with the account, keeping the spots', async () => {
    const ines = await person('Ines');
    await prisma.user.update({
      where: { id: ines.id },
      data: {
        birthYear: 1985,
        adultConfirmedAt: new Date(),
        username: `ines_${tag}`,
        gender: 'WOMAN',
        country: 'ES',
      },
    });
    await enter(ines).expect(200);
    const mine = await liveSpot('Ines spot', 14, ines);
    const target = await liveSpot('Rated by Ines', 15);
    await request(server())
      .put(`/v1/cruising/spots/${target.id}/review`)
      .set(ines.auth)
      .send({ rating: 1, text: 'Meh.' })
      .expect(200);
    await request(server())
      .put(`/v1/cruising/spots/${target.id}/review`)
      .set(bea.auth)
      .send({ rating: 5 })
      .expect(200);
    await request(server())
      .post('/v1/cruising/reports')
      .set(ines.auth)
      .send({ spotId: target.id, reason: 'SPAM' })
      .expect(204);
    const rating = async () =>
      (await request(server()).get(`/v1/cruising/spots/${target.slug}`)).body;
    expect(await rating()).toMatchObject({ ratingAvg: 3, ratingCount: 2 });

    const exported = await request(server()).get('/v1/auth/me/export').set(ines.auth).expect(200);
    expect(exported.body.cruising.profile).toMatchObject({ birthYear: 1985, emailAlerts: true });
    // The shared fields are in the export too, the year only.
    expect(exported.body.user).toMatchObject({
      username: `ines_${tag}`,
      birthYear: 1985,
      gender: 'WOMAN',
      country: 'ES',
    });
    expect(exported.body.user.adultConfirmedAt).toBeTruthy();
    expect(JSON.stringify(exported.body.cruising)).not.toContain('1985-03-03');
    expect(exported.body.cruising.spotsProposed.map((s: { slug: string }) => s.slug)).toEqual([
      mine.slug,
    ]);
    expect(exported.body.cruising.reviews).toHaveLength(1);
    expect(exported.body.cruising.reviews[0]).toMatchObject({
      rating: 1,
      spot: { slug: target.slug },
    });
    expect(exported.body.cruising.reportsMade).toHaveLength(1);

    // Someone who never entered has no Cruising section.
    const none = await request(server()).get('/v1/auth/me/export').set(admin.auth).expect(200);
    expect(none.body.cruising).toBeNull();

    // Deleting the account (the password is needed).
    const login = await request(server())
      .post('/v1/auth/login')
      .send({ email: ines.email, password })
      .expect(200);
    await request(server())
      .delete('/v1/auth/me')
      .set({ Authorization: `Bearer ${login.body.accessToken}` })
      .send({ password })
      .expect(204);
    expect(await prisma.cruisingProfile.count({ where: { userId: ines.id } })).toBe(0);
    expect(await prisma.cruisingReview.count({ where: { userId: ines.id } })).toBe(0);
    expect(await prisma.cruisingReport.count({ where: { reporterId: ines.id } })).toBe(0);
    // Her spot stays, with nobody behind it; the spot she reviewed has its rating worked out again.
    const kept = await prisma.cruisingSpot.findUnique({ where: { id: mine.id } });
    expect(kept).toMatchObject({ status: 'LIVE', createdById: null });
    expect(await rating()).toMatchObject({ ratingAvg: 5, ratingCount: 1 });
  });

  const lastActivity = (action: string) =>
    prisma.activityLog.findFirst({
      where: { action, actorId: admin.id },
      orderBy: { createdAt: 'desc' },
    });

  const seededCount = () =>
    prisma.cruisingSpot.count({ where: { city: `Seed ${tag}`, createdById: null } });

  const importSpots = (body: Record<string, unknown>, who: Person = admin) =>
    request(server()).post('/v1/admin/cruising/spots/import').set(who.auth).send(body);

  describe('seeding the directory', () => {
    // Somewhere in the Southern Ocean, a different place each run: nothing else lives there, so
    // the duplicate check only ever sees this run's spots.
    const base = { lat: -50 + Math.random() * 5, lng: -120 + Math.random() * 5 };
    /** `n` hundredths of a degree north of the base (about 1.1 km each), plus `metres` more. */
    const near = (n: number, metres = 0) => ({
      lat: Number((base.lat + n / 100 + metres / 111_195).toFixed(5)),
      lng: Number(base.lng.toFixed(5)),
    });
    const teamSpot = (name: string, n: number, over: Record<string, unknown> = {}) => ({
      name: `${name} ${tag}`,
      type: 'PARK',
      ...near(n),
      countryCode: 'ES',
      city: `Seed ${tag}`,
      description: 'Paths under the pines.',
      ...over,
    });

    it('creates a team spot, LIVE at once, with no proposer and in the activity log', async () => {
      const res = await request(server())
        .post('/v1/admin/cruising/spots')
        .set(admin.auth)
        .send(teamSpot('Pine Park', 0))
        .expect(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        slug: `pine-park-${tag}`,
        status: 'LIVE',
      });
      const row = await prisma.cruisingSpot.findUnique({ where: { id: res.body.id } });
      expect(row).toMatchObject({ status: 'LIVE', createdById: null });
      expect(row?.reviewedAt).toBeInstanceOf(Date);
      await request(server()).get(`/v1/cruising/spots/${res.body.slug}`).expect(200);
      expect(await lastActivity('cruising.spot_created')).toMatchObject({
        targetType: 'cruising',
        targetId: res.body.id,
        details: { status: 'LIVE' },
      });
      expect(sent).toHaveLength(0);
    });

    it('leaves a team spot PENDING with publish false, and checks it like a proposal', async () => {
      const res = await request(server())
        .post('/v1/admin/cruising/spots')
        .set(admin.auth)
        .send(teamSpot('Quiet Corner', 3, { publish: false }))
        .expect(201);
      expect(res.body.status).toBe('PENDING');
      await request(server()).get(`/v1/cruising/spots/${res.body.slug}`).expect(404);
      for (const bad of [{ lat: 91 }, { type: 'POOL' }, { countryCode: 'XX' }, { name: 'A' }]) {
        await request(server())
          .post('/v1/admin/cruising/spots')
          .set(admin.auth)
          .send(teamSpot('Bad', 4, bad))
          .expect(400);
      }
    });

    it('is for the team only', async () => {
      await request(server())
        .post('/v1/admin/cruising/spots')
        .set(ana.auth)
        .send(teamSpot('Not mine', 5))
        .expect(403);
      await importSpots({ format: 'csv', content: 'name', dryRun: true }, ana).expect(403);
      await request(server())
        .post('/v1/admin/cruising/spots')
        .send(teamSpot('Nobody', 5))
        .expect(401);
      expect(
        await prisma.cruisingSpot.count({
          where: { name: { in: [`Not mine ${tag}`, `Nobody ${tag}`] } },
        }),
      ).toBe(0);
    });

    /** Columns in another order, semicolons, a BOM, a quoted field and Spanish labels. */
    const csv = () =>
      [
        '﻿City;Type;Lat;Lng;Name;Description;countrycode;Best times',
        // 2: near (40 m) the LIVE team spot "Pine Park", same type: a duplicate.
        csvRow([
          `Seed ${tag}`,
          'Parque',
          near(0, 40).lat,
          near(0).lng,
          `Twin ${tag}`,
          'X',
          'es',
          '',
        ]),
        // 3: the same place but another type: fine.
        csvRow([
          `Seed ${tag}`,
          'Playa',
          near(0, 40).lat,
          near(0).lng,
          `Sand ${tag}`,
          'Y',
          'es',
          '',
        ]),
        // 4: a quoted field holding the separator and quotes.
        csvRow([
          `Seed ${tag}`,
          'Bosque o monte',
          near(10).lat,
          near(10).lng,
          `Woods ${tag}`,
          '"Left at the gate; then ""the oak"""',
          'ES',
          'weekday evenings',
        ]),
        // 5: within 100 m of row 4, same type: a duplicate of an earlier row.
        csvRow([
          `Seed ${tag}`,
          'forest',
          near(10, 60).lat,
          near(10).lng,
          `Woods2 ${tag}`,
          'Z',
          'ES',
          '',
        ]),
        // 6: a latitude out of range.
        csvRow([`Seed ${tag}`, 'PARK', 95, near(20).lng, `North ${tag}`, 'Z', 'ES', '']),
        // 7: an unknown type.
        csvRow([
          `Seed ${tag}`,
          'Piscina',
          near(30).lat,
          near(30).lng,
          `Pool ${tag}`,
          'Z',
          'ES',
          '',
        ]),
        // 8: the REJECTED one below is no duplicate.
        csvRow([`Seed ${tag}`, 'Cine', near(40).lat, near(40).lng, `Cinema ${tag}`, 'Z', 'ES', '']),
      ].join('\r\n');

    it('imports a CSV: a dry run first, then the rows in one go and one activity entry', async () => {
      // A rejected spot right where row 8 is: rejected spots don't count as duplicates.
      await prisma.cruisingSpot.create({
        data: {
          slug: `rejected-cinema-${tag}`,
          name: `Rejected cinema ${tag}`,
          type: 'CINEMA',
          ...near(40),
          countryCode: 'ES',
          city: `Elsewhere ${tag}`,
          citySlug: `elsewhere-${tag}`,
          description: 'Rejected.',
          status: 'REJECTED',
        },
      });
      const before = await seededCount();
      const expected = {
        items: [
          { row: 3, name: `Sand ${tag}`, city: `Seed ${tag}`, countryCode: 'ES', type: 'BEACH' },
          { row: 4, name: `Woods ${tag}`, city: `Seed ${tag}`, countryCode: 'ES', type: 'FOREST' },
          { row: 8, name: `Cinema ${tag}`, city: `Seed ${tag}`, countryCode: 'ES', type: 'CINEMA' },
        ],
        skipped: [
          { row: 2, reason: `Duplicate of "Pine Park ${tag}" (within 100 m)` },
          { row: 5, reason: 'Duplicate of row 4 (within 100 m)' },
          { row: 6, reason: expect.stringMatching(/^lat: /) },
          { row: 7, reason: expect.stringMatching(/^type: /) },
        ],
      };

      const dry = await importSpots({ format: 'csv', content: csv(), dryRun: true }).expect(200);
      expect(dry.body).toEqual({ created: 0, ...expected });
      expect(await seededCount()).toBe(before);

      const real = await importSpots({ format: 'csv', content: csv(), dryRun: false }).expect(200);
      expect(real.body).toEqual({ created: 3, ...expected });
      expect(await seededCount()).toBe(before + 3);
      const woods = await prisma.cruisingSpot.findFirst({ where: { name: `Woods ${tag}` } });
      expect(woods).toMatchObject({
        slug: `woods-${tag}`,
        status: 'LIVE',
        createdById: null,
        description: 'Left at the gate; then "the oak"',
        bestTimes: 'weekday evenings',
        citySlug: `seed-${tag}`,
      });
      expect(await lastActivity('cruising.spots_imported')).toMatchObject({
        targetType: 'cruising',
        details: { created: 3, skipped: 4, format: 'csv', status: 'LIVE' },
      });

      // Again: every row is now a duplicate (or still invalid), so nothing is created.
      const again = await importSpots({ format: 'csv', content: csv() }).expect(200);
      expect(again.body.created).toBe(0);
      expect(again.body.skipped).toHaveLength(7);
    });

    it('imports GeoJSON points, PENDING with publish false, numbered by index', async () => {
      const feature = (name: string, n: number, type: string, geometryType = 'Point') => ({
        type: 'Feature',
        geometry: { type: geometryType, coordinates: [near(n).lng, near(n).lat] },
        properties: {
          name: `${name} ${tag}`,
          type,
          countryCode: 'pt',
          city: `Seed ${tag}`,
          description: 'By the dunes.',
        },
      });
      const content = JSON.stringify({
        type: 'FeatureCollection',
        features: [
          feature('Dunes', 50, 'Beach'),
          feature('Line', 51, 'BEACH', 'LineString'),
          feature('Rest stop', 52, 'Área de descanso'),
        ],
      });
      const res = await importSpots({ format: 'geojson', content, publish: false }).expect(200);
      expect(res.body).toEqual({
        created: 2,
        items: [
          { row: 0, name: `Dunes ${tag}`, city: `Seed ${tag}`, countryCode: 'PT', type: 'BEACH' },
          {
            row: 2,
            name: `Rest stop ${tag}`,
            city: `Seed ${tag}`,
            countryCode: 'PT',
            type: 'REST_AREA',
          },
        ],
        skipped: [{ row: 1, reason: 'Not a Point feature' }],
      });
      const dunes = await prisma.cruisingSpot.findFirst({ where: { name: `Dunes ${tag}` } });
      expect(dunes).toMatchObject({ status: 'PENDING', createdById: null, reviewedAt: null });
      expect(Number(dunes?.lat)).toBe(near(50).lat);
    });

    it('takes a large file but refuses one it cannot read, over 500 rows or over 2 MB', async () => {
      const header = 'name,type,lat,lng,countryCode,city,description,notes';
      const row = (n: number, notes = '') => [
        `Big ${n} ${tag}`,
        'PARK',
        near(100 + n).lat,
        near(100 + n).lng,
        'ES',
        'C',
        'D',
        notes,
      ];
      // About 1.5 MB in 300 rows: past the global 100 KB body limit.
      const large = [
        header,
        ...Array.from({ length: 300 }, (_, n) => row(n, 'x'.repeat(5000)).join(',')),
      ];
      const dry = await importSpots({
        format: 'csv',
        content: large.join('\n'),
        dryRun: true,
      }).expect(200);
      expect(dry.body.items).toHaveLength(300);

      const many = [header, ...Array.from({ length: 501 }, (_, n) => row(n).join(','))];
      const tooMany = await importSpots({ format: 'csv', content: many.join('\n'), dryRun: true });
      expect(tooMany.status).toBe(400);
      expect(tooMany.body.detail).toContain('500');

      await importSpots({ format: 'csv', content: 'name,type\nA,PARK', dryRun: true }).expect(400);
      await importSpots({ format: 'geojson', content: '{"type":"Feature"}' }).expect(400);
      await importSpots({ format: 'kml', content: 'x' }).expect(400);
      await importSpots({ format: 'csv', content: 'x'.repeat(2 * 1024 * 1024 + 1) }).expect(400);
      expect(
        await prisma.cruisingSpot.count({ where: { name: { startsWith: 'Big ', contains: tag } } }),
      ).toBe(0);
    });

    it('imports tags (enum or label, separated by |), opening hours and tips', async () => {
      const content = [
        'name,type,lat,lng,countryCode,city,description,tags,openingHours,tips',
        [
          `Tagged ${tag}`,
          'PARK',
          near(40).lat,
          near(40).lng,
          'ES',
          `Seed ${tag}`,
          'Tagged park',
          'Nudista|night| PARKING',
          'Summer evenings',
          'Use the north gate',
        ].join(','),
        [
          `Bad tag ${tag}`,
          'PARK',
          near(42).lat,
          near(42).lng,
          'ES',
          `Seed ${tag}`,
          'X',
          'Pool',
          '',
          '',
        ].join(','),
      ].join('\n');
      const res = await importSpots({ format: 'csv', content }).expect(200);
      expect(res.body.created).toBe(1);
      expect(res.body.skipped).toEqual([{ row: 3, reason: expect.stringContaining('tags') }]);
      const row = await prisma.cruisingSpot.findFirstOrThrow({ where: { name: `Tagged ${tag}` } });
      expect(row).toMatchObject({
        tags: ['NUDIST', 'NIGHT', 'PARKING'],
        openingHours: 'Summer evenings',
        tips: 'Use the north gate',
      });
      expect(row.timeZone).toEqual(expect.any(String));
    });
  });

  it('searches cities and spots by text, ignoring accents and case, LIVE spots only', async () => {
    let made = 0;
    const place = async (name: string, city: string, status: 'LIVE' | 'PENDING' = 'LIVE') => {
      made += 1;
      const full = `${name} ${tag}`;
      return prisma.cruisingSpot.create({
        data: {
          slug: `search-${made}-${tag}`,
          name: full,
          type: 'PARK',
          // Away from BOX, so the map's tests don't see them.
          lat: 13.5 + made / 100,
          lng: -146.5 - made / 100,
          countryCode: 'ES',
          city: `${city} ${tag}`,
          citySlug: `${city
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()}-${tag}`,
          description: 'A place for the search tests.',
          status,
        },
      });
    };
    const faro = await place('Faro Ñandú', 'Málaga');
    await place('Pinar del Norte', 'Málaga');
    await place('Bosque escondido', 'Oculta', 'PENDING');

    const search = (q: string) =>
      request(server()).get('/v1/cruising/search').query({ q }).expect(200);

    const city = await search(`MALAGA ${tag}`);
    expect(city.headers['cache-control']).toBe('public, max-age=60');
    expect(city.body.places).toEqual([
      {
        countryCode: 'ES',
        city: `Málaga ${tag}`,
        citySlug: `malaga-${tag}`,
        count: 2,
        bbox: [-146.52, 13.51, -146.51, 13.52],
      },
    ]);
    expect(city.body.spots).toEqual([]);

    const spot = await search(`nandu ${tag}`);
    expect(spot.body.places).toEqual([]);
    expect(spot.body.spots).toEqual([
      {
        id: faro.id,
        slug: faro.slug,
        name: `Faro Ñandú ${tag}`,
        type: 'PARK',
        lat: 13.51,
        lng: -146.51,
        ratingAvg: 0,
        ratingCount: 0,
        osm: false,
      },
    ]);

    // Spots that aren't LIVE are never found, nor their cities.
    const hidden = await search(`escondido ${tag}`);
    expect(hidden.body).toEqual({ places: [], spots: [] });
    expect((await search(`oculta ${tag}`)).body.places).toEqual([]);

    // Wildcards typed are literal.
    expect((await search(`%${tag}`)).body).toEqual({ places: [], spots: [] });

    for (const q of ['a', ' b ', 'x'.repeat(61)]) {
      await request(server()).get('/v1/cruising/search').query({ q }).expect(400);
    }
    await request(server()).get('/v1/cruising/search').expect(400);
  });

  const slugsWithMinRating = async (minRating: number) => {
    const res = await request(server())
      .get(`/v1/cruising/spots?bbox=${BOX}&minRating=${minRating}`)
      .expect(200);
    return (res.body.items as { slug: string }[]).map((item) => item.slug);
  };

  it('filters the map by a minimum rating, leaving out spots with no rating', async () => {
    const good = await liveSpot('Rated good', 401);
    const poor = await liveSpot('Rated poor', 402);
    const unrated = await liveSpot('Unrated', 403);
    await prisma.cruisingSpot.update({
      where: { id: good.id },
      data: { ratingAvg: 4.5, ratingCount: 2 },
    });
    await prisma.cruisingSpot.update({
      where: { id: poor.id },
      data: { ratingAvg: 2, ratingCount: 1 },
    });
    const four = await slugsWithMinRating(4);
    expect(four).toContain(good.slug);
    expect(four).not.toContain(poor.slug);
    expect(four).not.toContain(unrated.slug);
    const one = await slugsWithMinRating(1);
    expect(one).toEqual(expect.arrayContaining([good.slug, poor.slug]));
    expect(one).not.toContain(unrated.slug);
    const all = (await inBox()).items.map((item) => item.slug);
    expect(all).toEqual(expect.arrayContaining([good.slug, poor.slug, unrated.slug]));
    for (const bad of ['0', '6', '2.5', 'x']) {
      await request(server()).get(`/v1/cruising/spots?bbox=${BOX}&minRating=${bad}`).expect(400);
    }
  });

  it('keeps tags, opening hours and tips and filters the map by all the chosen tags', async () => {
    const proposer = await member('Tagger');
    const proposed = await request(server())
      .post('/v1/cruising/spots')
      .set(proposer.auth)
      .send({
        name: `Tagged beach ${tag}`,
        type: 'BEACH',
        ...at(451),
        countryCode: 'ES',
        city: `Playa ${tag}`,
        description: 'A beach with tags.',
        tags: ['NUDIST', 'PARKING', 'NUDIST'],
        openingHours: 'All day',
        tips: 'Walk to the far end',
      })
      .expect(201);
    // The proposer edits it while it waits; the team corrects and publishes it.
    await request(server())
      .patch(`/v1/cruising/spots/${proposed.body.id}`)
      .set(proposer.auth)
      .send({ tags: ['NUDIST', 'PARKING', 'LIT'] })
      .expect(200);
    await request(server())
      .patch(`/v1/admin/cruising/spots/${proposed.body.id}`)
      .set(admin.auth)
      .send({ tips: 'Walk to the north end', openingHours: null })
      .expect(204);
    await request(server())
      .post(`/v1/admin/cruising/spots/${proposed.body.id}/approve`)
      .set(admin.auth)
      .expect(204);
    const other = await liveSpot('Untagged', 452);
    await prisma.cruisingSpot.update({ where: { id: other.id }, data: { tags: ['NUDIST'] } });

    const page = await request(server())
      .get(`/v1/cruising/spots/${proposed.body.slug}`)
      .expect(200);
    expect(page.body).toMatchObject({
      tags: ['NUDIST', 'PARKING', 'LIT'],
      openingHours: null,
      tips: 'Walk to the north end',
    });
    const slugsWith = async (tags: string) =>
      (
        (await request(server()).get(`/v1/cruising/spots?bbox=${BOX}&tags=${tags}`).expect(200))
          .body.items as { slug: string }[]
      ).map((item) => item.slug);
    expect(await slugsWith('NUDIST')).toEqual(
      expect.arrayContaining([proposed.body.slug, other.slug]),
    );
    const both = await slugsWith('NUDIST,LIT');
    expect(both).toContain(proposed.body.slug);
    expect(both).not.toContain(other.slug);
    await request(server()).get(`/v1/cruising/spots?bbox=${BOX}&tags=POOL`).expect(400);
    await request(server())
      .post('/v1/cruising/spots')
      .set(proposer.auth)
      .send({
        name: `Bad tags ${tag}`,
        type: 'BEACH',
        ...at(453),
        countryCode: 'ES',
        city: `Playa ${tag}`,
        description: 'X',
        tags: ['POOL'],
      })
      .expect(400);
    // The proposer's LIVE spots count toward the Explorer badge.
    expect(
      (await prisma.cruisingProfile.findUniqueOrThrow({ where: { userId: proposer.id } }))
        .spotsLive,
    ).toBe(1);
  });
});
