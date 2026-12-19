import { readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import request from 'supertest';
import { vi } from 'vitest';
import { AppConfigService } from '../src/config/app-config.service.js';
import { EsriTileService } from '../src/modules/cruising/esri-tile.service.js';
import { UpstreamPacer } from '../src/modules/cruising/map-tiles.rules.js';
import { SwipePlacesService } from '../src/modules/swipe/swipe-places.service.js';
import { issuePlaceToken, type PlaceCandidate } from '../src/modules/swipe/swipe-places.rules.js';
import { PlacesUpstream } from '../src/modules/swipe/swipe-places.upstream.js';
import { TileDiskCache, TurnQueue } from '../src/modules/swipe/swipe-tiles.cache.js';
import { SwipeTilesService } from '../src/modules/swipe/swipe-tiles.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { bootFlash, type Person } from './flash-harness.js';

export const SECRET = 'place-e2e-secret-place-e2e-secret-0123456789';
export const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const png = (fill = 7) => Buffer.concat([PNG_HEAD, Buffer.alloc(60, fill)]);

const fixtureText = (name: string): string =>
  readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');
export const REVERSE_BODY = fixtureText('photon-reverse.json');
export const SEARCH_BODY = fixtureText('photon-search.json');

/** What the fake upstream is told to answer for one request. */
export interface Reply {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
  /** Wait this long before answering. */
  delayMs?: number;
  /** Never answer (the socket is closed when the fake stops). */
  hang?: boolean;
}

export interface Call {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  at: number;
  /** How many requests were being answered when this one arrived, itself included. */
  concurrent: number;
}

const defaults = (url: string): Reply => {
  if (url.startsWith('/photon/reverse')) return { body: REVERSE_BODY };
  if (url.startsWith('/photon/api')) return { body: SEARCH_BODY };
  if (url.startsWith('/tiles/')) return { body: png(), headers: { 'content-type': 'image/png' } };
  return { status: 404, body: 'not found' };
};
function NO_SCRIPT(): undefined {
  return undefined;
}

/**
 * A real HTTP server on a free port that stands for Photon (`/photon`) and the tile server
 * (`/tiles`) and records every call it gets: method, URL, every header, the time and how many were
 * in flight. No test reaches the real services.
 */
export async function startFake() {
  const calls: Call[] = [];
  let inFlight = 0;
  let peak = 0;
  const sockets = new Set<import('node:net').Socket>();
  let script: (call: Call) => Reply | undefined = NO_SCRIPT;
  const server: Server = createServer((req, res) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    const call: Call = {
      method: req.method ?? '',
      url: req.url ?? '',
      headers: req.headers,
      at: Date.now(),
      concurrent: inFlight,
    };
    calls.push(call);
    const reply = { ...defaults(call.url), ...script(call) };
    const finish = () => {
      inFlight -= 1;
    };
    res.on('close', finish);
    if (reply.hang) return;
    setTimeout(() => {
      res.writeHead(reply.status ?? 200, {
        'content-type': 'application/json',
        ...reply.headers,
      });
      res.end(reply.body ?? '');
    }, reply.delayMs ?? 0);
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    calls,
    /** The calls to one of the two services. */
    photon: () => calls.filter((call) => call.url.startsWith('/photon/')),
    tiles: () => calls.filter((call) => call.url.startsWith('/tiles/')),
    peak: () => peak,
    /** What the fake answers from now on: `undefined` keeps the default. */
    answer(next: (call: Call) => Reply | undefined) {
      script = next;
    },
    reset() {
      calls.length = 0;
      peak = 0;
      script = NO_SCRIPT;
    },
    async stop() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** A JPEG with a pattern of its own, not 9:16: every upload is really cropped. */
export async function jpeg(seed: number, side = 64, width = 1000, height = 800): Promise<Buffer> {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      const gx = Math.floor((x * side) / width);
      const gy = Math.floor((y * side) / height);
      const v = ((gx * (seed + 3)) ^ (gy * (seed * 7 + 1))) & 0xff;
      pixels[i] = v;
      pixels[i + 1] = (v * seed) & 0xff;
      pixels[i + 2] = 255 - v;
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .jpeg()
    .toBuffer();
}

/** The Cathedral of the recorded answer and a bar of the recorded search: places to pick. */
export const DOM: PlaceCandidate = {
  key: 'W4532022',
  name: 'Kölner Dom',
  kind: 'place_of_worship',
  lat: 50.9413035,
  lon: 6.958138,
  area: 'Köln',
};

/** The app of the place specs: Flash's harness, the fake upstream and fast queues. */
export async function bootPlaces(options: { from?: string | null } = {}) {
  const from = options.from === undefined ? SWIPE_TERMS_VERSION : options.from;
  const flash = await bootFlash({ archiveFrom: from });
  const { app, prisma } = flash;
  const config = app.get(AppConfigService);
  const fake = await startFake();
  const tilesDir = await mkdtemp(join(tmpdir(), 'neoqlick-places-tiles-'));
  let secret: string | undefined = SECRET;

  /** Everything a test starts from, again after a `restoreAllMocks`. */
  const arrange = () => {
    flash.arrange();
    vi.spyOn(config, 'placeTokenSecret', 'get').mockImplementation(() => secret);
    vi.spyOn(config, 'placesSearchUrl', 'get').mockReturnValue(`${fake.url}/photon`);
    vi.spyOn(config, 'tilesUrl', 'get').mockReturnValue(`${fake.url}/tiles`);
    vi.spyOn(config, 'swipeTilesDir', 'get').mockReturnValue(tilesDir);
    vi.spyOn(config, 'esri', 'get').mockReturnValue(null);
    // The queues of the real services are slow by design (they have their own unit tests).
    Object.assign(app.get(PlacesUpstream), {
      pacer: new UpstreamPacer(100_000, 3000),
      pausedUntil: 0,
    });
    const tiles = app.get(SwipeTilesService);
    tiles.queue = new TurnQueue(0, 6000);
    tiles.useCache(new TileDiskCache(tilesDir));
    Object.assign(app.get(SwipePlacesService), { cache: new Map(), flights: new Map() });
    // A cap reached by one test pauses the satellite of the process until the end of its day.
    Object.assign(app.get(EsriTileService), { pausedUntil: 0 });
  };
  arrange();

  const server = () => app.getHttpServer();

  /** A member who can publish a Flash: verified, with a live public photo. */
  async function publisher(
    memberOptions: Parameters<typeof flash.member>[0] = {},
  ): Promise<Person> {
    const who = await flash.member(memberOptions);
    await prisma.adultVerification.create({
      data: { userId: who.id, status: 'APPROVED', sourceApp: 'SWIPE', decidedAt: new Date() },
    });
    await prisma.swipePhoto.create({
      data: {
        ref: `P${Math.random().toString(36).slice(2, 9).toUpperCase()}`.slice(0, 8),
        ownerId: who.id,
        storageKey: `${crypto.randomUUID()}.webp`,
        width: 10,
        height: 10,
        hash: 'f0f0f0f00f0f0f0f',
        status: 'LIVE',
        inAlbum: false,
      },
    });
    return who;
  }

  const nearby = (who: Person | undefined, body: unknown, ip?: string) => {
    let call = request(server()).post('/v1/swipe/places/nearby');
    if (who) call = call.set(who.auth);
    if (ip) call = call.set('X-Forwarded-For', ip);
    return body === undefined ? call : call.send(body as object);
  };
  const search = (who: Person | undefined, body: unknown, ip?: string) => {
    let call = request(server()).post('/v1/swipe/places/search');
    if (who) call = call.set(who.auth);
    if (ip) call = call.set('X-Forwarded-For', ip);
    return body === undefined ? call : call.send(body as object);
  };
  /** `query` is the raw query string after the key, without the `?`. */
  const page = (who: Person | undefined, key: string, query: string, ip?: string) => {
    let call = request(server()).get(`/v1/swipe/places/${key}${query ? `?${query}` : ''}`);
    if (who) call = call.set(who.auth);
    if (ip) call = call.set('X-Forwarded-For', ip);
    return call;
  };
  const tile = (who: Person | undefined, path: string, ip?: string) => {
    let call = request(server())
      .get(`/v1/swipe/tiles/${path}`)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
    if (who) call = call.set(who.auth);
    if (ip) call = call.set('X-Forwarded-For', ip);
    return call;
  };

  /** A place token as the API would sign it now. */
  const tokenFor = (place: PlaceCandidate = DOM, now = Date.now()) =>
    issuePlaceToken(SECRET, place, now);

  const BOX = { placeX: '0.5', placeY: '0.4', placeW: '0.3', placeH: '0.08', placeRot: '0.02' };
  const publish = async (
    who: Person | undefined,
    fields: Record<string, string> = {},
    file: Buffer | undefined = undefined,
    seed = 1,
  ) => {
    let call = request(server()).post('/v1/swipe/flashes');
    if (who) call = call.set(who.auth);
    const all: Record<string, string> = { viewMode: 'WINDOW', audience: 'DECK', ...fields };
    for (const [key, value] of Object.entries(all)) call = call.field(key, value);
    return call.attach('file', file ?? (await jpeg(seed)), 'flash.jpg');
  };

  const uploadedFiles = async () => (await readdir(flash.uploads, { recursive: true })).length;
  const tileFiles = async () =>
    (await readdir(tilesDir, { recursive: true, withFileTypes: true }).catch(() => [])).filter(
      (entry) => entry.isFile(),
    );

  async function clean() {
    await flash.clean();
    fake.reset();
    await rm(tilesDir, { recursive: true, force: true });
    secret = SECRET;
    arrange();
  }

  async function close() {
    await fake.stop();
    await rm(tilesDir, { recursive: true, force: true });
    await flash.close();
  }

  return {
    ...flash,
    config,
    fake,
    tilesDir,
    arrange,
    setSecret: (next: string | undefined) => {
      secret = next;
    },
    publisher,
    nearby,
    search,
    page,
    tile,
    tokenFor,
    BOX,
    publish,
    uploadedFiles,
    tileFiles,
    clean,
    close,
  };
}

export type PlacesHarness = Awaited<ReturnType<typeof bootPlaces>>;
