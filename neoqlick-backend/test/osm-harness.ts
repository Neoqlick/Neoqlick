import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { expect } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { OsmRunError, type OsmRunErrorCode } from '../src/modules/cruising/osm/osm-error.js';
import { OsmExtractor, parseExportLine } from '../src/modules/cruising/osm/osm-extract.js';
import { OsmDownloader, type OsmProbe } from '../src/modules/cruising/osm/osm-fetch.js';
import type { OsmElement } from '../src/modules/cruising/osm/osm.rules.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/** A country of the places list that has an extract and that no other spec uses. */
export const COUNTRY = 'UY';
/** Montevideo: the specs' venues stand around here. */
export const BASE = { lat: -34.9, lng: -56.2 };

/** A point `meters` north of `from` (a degree of latitude is 111194.9 m on the sphere used). */
export function north(from: { lat: number; lng: number }, meters: number) {
  return { lat: from.lat + meters / 111194.93, lng: from.lng };
}

/** One line of what `osmium export -f geojsonseq` writes. */
export function nodeLine(
  id: number,
  version: number,
  at: { lat: number; lng: number },
  tags: Record<string, string>,
  timestamp = 1_767_323_045,
): string {
  return JSON.stringify({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [at.lng, at.lat] },
    properties: {
      '@type': 'node',
      '@id': id,
      '@version': version,
      '@timestamp': timestamp,
      ...tags,
    },
  });
}

export function areaLine(
  id: number,
  version: number,
  box: { minLat: number; maxLat: number; minLng: number; maxLng: number },
  tags: Record<string, string>,
): string {
  const ring = [
    [box.minLng, box.minLat],
    [box.maxLng, box.minLat],
    [box.maxLng, box.maxLat],
    [box.minLng, box.maxLat],
    [box.minLng, box.minLat],
  ];
  return JSON.stringify({
    type: 'Feature',
    geometry: { type: 'Polygon', coordinates: [ring] },
    properties: {
      '@type': 'way',
      '@id': id,
      '@version': version,
      '@timestamp': 1_767_323_045,
      ...tags,
    },
  });
}

/** The server of extracts: hands out a file built by the test, and fails when told to. */
export class FakeDownloader extends OsmDownloader {
  lastModified = new Date('2026-12-10T00:00:00Z');
  content = '';
  fail: OsmRunError | null = null;
  probes: { path: string; since: Date | null }[] = [];
  downloads = 0;

  probe(path: string, since: Date | null): Promise<OsmProbe> {
    this.probes.push({ path, since });
    if (this.fail) return Promise.reject(this.fail);
    const changed = !since || this.lastModified.getTime() > since.getTime();
    return Promise.resolve({
      changed,
      lastModified: this.lastModified,
      contentLength: this.content.length,
      url: `https://osm-extracts.invalid/${path}`,
    });
  }

  async download(_probe: OsmProbe, destination: string): Promise<number> {
    this.downloads += 1;
    await writeFile(destination, this.content, { mode: 0o600 });
    return this.content.length;
  }
}

/** Stands in for osmium: reads the exported lines the test wrote into the "download". */
export class FakeExtractor extends OsmExtractor {
  installed = true;
  failWith: OsmRunError | null = null;
  seenFiles: string[] = [];

  available(): Promise<boolean> {
    return Promise.resolve(this.installed);
  }

  async *elements(input: string): AsyncIterable<OsmElement> {
    this.seenFiles.push(input);
    if (this.failWith) throw this.failWith;
    const text = await readFile(input, 'utf8');
    let previous = '';
    for (const line of text.split('\n')) {
      const element = parseExportLine(line);
      if (!element) continue;
      const key = `${element.type}:${element.id}`;
      if (key === previous) continue;
      previous = key;
      yield element;
    }
  }
}

export interface Person {
  id: string;
  auth: { Authorization: string };
}

export interface OsmHarness {
  app: NestExpressApplication;
  prisma: PrismaService;
  downloader: FakeDownloader;
  extractor: FakeExtractor;
  tag: string;
  /** A new admin: the routes are limited per account, so a spec that calls many takes more. */
  admin(): Promise<Person>;
  member(): Promise<Person>;
  close(): Promise<void>;
}

export async function bootOsm(): Promise<OsmHarness> {
  // Letters only: a name made of digits would read as a phone number and be dropped.
  const tag = randomUUID()
    .slice(0, 8)
    .replace(/[0-9]/g, (digit) => 'ghijklmnop'[Number(digit)]!);
  const downloader = new FakeDownloader();
  const extractor = new FakeExtractor();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(OsmDownloader)
    .useValue(downloader)
    .overrideProvider(OsmExtractor)
    .useValue(extractor)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
  configureApp(app);
  await app.init();
  const prisma = app.get(PrismaService);
  let made = 0;
  async function person(role: Role): Promise<Person> {
    made += 1;
    const email = `e2e-osm-${role.toLowerCase()}-${made}-${tag}@neoqlick.test`;
    const user = await prisma.user.create({
      data: { email, name: `Osm ${role} ${made}`, role, passwordHash: 'not-a-real-hash' },
    });
    const token = await app
      .get(JwtService)
      .signAsync({ sub: user.id, email, name: user.name, role });
    return { id: user.id, auth: { Authorization: `Bearer ${token}` } };
  }
  await cleanOsm(prisma, tag);
  return {
    app,
    prisma,
    downloader,
    extractor,
    tag,
    admin: () => person(Role.ADMIN),
    member: () => person(Role.CLIENT),
    async close() {
      await cleanOsm(prisma, tag);
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@neoqlick.test` } } });
      await app.close();
    },
  };
}

/** Everything the specs made: the venue rows, the runs of the country and the spots with the tag. */
export async function cleanOsm(prisma: PrismaService, tag: string): Promise<void> {
  await prisma.cruisingOsmVenue.deleteMany({ where: { countryCode: COUNTRY } });
  // One run at a time, whatever the country: a stray run of another one would block them all.
  await prisma.cruisingOsmImportRun.deleteMany({});
  await prisma.cruisingSpot.deleteMany({ where: { name: { contains: tag } } });
  await prisma.activityLog.deleteMany({ where: { action: { startsWith: 'cruising.osm_' } } });
}

export function send(app: NestExpressApplication) {
  return {
    get: (path: string, who?: Person) => {
      const call = request(app.getHttpServer()).get(`/v1${path}`);
      return who ? call.set(who.auth) : call;
    },
    post: (path: string, body: unknown, who?: Person) => {
      const call = request(app.getHttpServer())
        .post(`/v1${path}`)
        .send(body as object);
      return who ? call.set(who.auth) : call;
    },
    patch: (path: string, body: unknown, who?: Person) => {
      const call = request(app.getHttpServer())
        .patch(`/v1${path}`)
        .send(body as object);
      return who ? call.set(who.auth) : call;
    },
  };
}

export function expectFailed(run: { status: string; error: string | null }, code: OsmRunErrorCode) {
  expect(run.status).toBe('FAILED');
  expect(run.error).toBe(code);
}
