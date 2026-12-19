import { createHmac, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import type { SwipeProfile } from '../../generated/prisma/client.js';
import { parseTile } from '../cruising/map-tiles.rules.js';
import { assertAllowedProfile } from './swipe-allowed.js';
import { ARCHIVE_TERMS_FROM, termsAtLeast } from './swipe-archive.rules.js';
import { SwipeFlashLifeRepository } from './swipe-flash-life.repository.js';
import { trayPeople, type TrayPerson } from './swipe-flash-life.service.js';
import { circleViewerOf } from './swipe-flash.viewable.js';
import { isUuid } from './swipe-flash-view.rules.js';
import { PlaceMapTokens } from './swipe-places.map-token.js';
import { NO_FLASH, SwipePlacesRepository, type PlaceContext } from './swipe-places.repository.js';
import {
  cleanPlaceText,
  issuePlaceToken,
  nearbyBodySchema,
  normaliseQuery,
  parseBody,
  parseBox,
  PLACE_KEY_PATTERN,
  PLACE_TILE_ZOOM,
  readPlaceToken,
  searchBodySchema,
  tileOf,
  parseTileY,
  TILE_LAYERS,
  type PlaceBox,
  type PlaceToStore,
  type PlaceCandidate,
  type PlaceData,
  type TileLayer,
} from './swipe-places.rules.js';
import { PlacesUpstream } from './swipe-places.upstream.js';
import { sharesContact } from './swipe-chat-guard.js';
import { SwipeRepository } from './swipe.repository.js';
import { SwipeTilesService, type PlaceTile } from './swipe-tiles.service.js';

const WHOLE_NUMBER = /^(?:0|[1-9]\d{0,7})$/;

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

/** The most entries the no-position search cache holds. */
export const PLACES_CACHE_MAX = 500;
export const PLACES_CACHE_TTL_MS = 10 * 60 * 1000;

/** A place of a sheet: what the browser lists, with the token that picks it. */
export interface PlaceItem {
  token: string;
  name: string;
  kind: string | null;
  area: string | null;
}

export interface PlacesAnswer {
  items: PlaceItem[];
}

export interface PlacePage {
  place: { key: string; name: string; kind: string | null; lat: number; lon: number };
  mapToken: string | null;
  satellite: boolean;
  people: TrayPerson[];
}

/** The place fields of a publish, as the multipart gives them. */
export interface PlaceFields {
  placeToken?: unknown;
  placeText?: unknown;
  placeX?: unknown;
  placeY?: unknown;
  placeW?: unknown;
  placeH?: unknown;
  placeRot?: unknown;
}

/** A multipart value that is a string: a repeated part arrives as an array and is no string. */
const plain = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

/**
 * The location sticker's routes: the two lookups (never cached when they carry a position), the
 * place of a publish, the place page and its tiles. The gate is Swipe's own and, next to it, the
 * terms version of `ARCHIVE_TERMS_FROM`.
 */
@Injectable()
export class SwipePlacesService {
  /** The key of every key derived from input: random per process, so it is guessable by nobody. */
  private readonly keyMaterial = randomBytes(32);
  private readonly cache = new Map<string, { exp: number; places: PlaceCandidate[] }>();
  private readonly flights = new Map<string, Promise<PlaceCandidate[]>>();
  /** Replaced by tests. */
  now: () => number = () => Date.now();

  constructor(
    private readonly config: AppConfigService,
    private readonly swipe: SwipeRepository,
    private readonly life: SwipeFlashLifeRepository,
    private readonly places: SwipePlacesRepository,
    private readonly upstream: PlacesUpstream,
    private readonly tiles: SwipeTilesService,
    private readonly mapTokens: PlaceMapTokens,
    @Inject(ARCHIVE_TERMS_FROM) private readonly termsFrom: string | null,
  ) {}

  // ---- The gate ----------------------------------------------------------------------------------

  /**
   * Swipe's gate (409 not entered or terms older than the current version, 403 suspended or inactive)
   * and the terms version the places were announced with.
   */
  private async gate(userId: string, now: Date): Promise<SwipeProfile> {
    const profile = assertAllowedProfile(await this.swipe.findProfile(userId), now);
    // 409 (terms) comes before 403 (suspended or inactive), as the order of answers says.
    this.assertTerms(profile);
    if (!(await this.life.viewerAllowed(userId, now))) {
      throw new ForbiddenException({
        message: 'Your account is suspended',
        code: 'ACCOUNT_SUSPENDED',
      });
    }
    return profile;
  }

  private assertTerms(profile: Pick<SwipeProfile, 'termsVersion'>): void {
    if (!termsAtLeast(profile.termsVersion, this.termsFrom)) {
      throw new ConflictException({
        message: 'Confirm your age and accept the rules first',
        code: 'TERMS_NOT_ACCEPTED',
      });
    }
  }

  private secret(): string {
    const secret = this.config.placeTokenSecret;
    if (!secret) {
      throw new ServiceUnavailableException({
        message: 'Places are not set up',
        code: 'PLACES_NOT_CONFIGURED',
      });
    }
    return secret;
  }

  /** An HMAC of the parts under the process's own key: a key derived from input is never readable. */
  private hmac(...parts: string[]): string {
    return createHmac('sha256', this.keyMaterial).update(parts.join('\u0000')).digest('base64url');
  }

  private sign(secret: string, found: PlaceCandidate[]): PlacesAnswer {
    const at = this.now();
    return {
      items: found.map((place) => ({
        token: issuePlaceToken(secret, place, at),
        name: place.name,
        kind: place.kind,
        area: place.area,
      })),
    };
  }

  /** Identical requests of one member at once share one request to the search service. */
  private flight(key: string, run: () => Promise<PlaceCandidate[]>): Promise<PlaceCandidate[]> {
    const running = this.flights.get(key);
    if (running) return running;
    const started = run().finally(() => this.flights.delete(key));
    this.flights.set(key, started);
    return started;
  }

  // ---- The two lookups ---------------------------------------------------------------------------

  /** `POST /swipe/places/nearby`: never cached, whoever asks. */
  async nearby(userId: string, body: unknown, at = new Date()): Promise<PlacesAnswer> {
    await this.gate(userId, at);
    const secret = this.secret();
    const { lat, lon } = parseBody(nearbyBodySchema, body);
    const found = await this.flight(this.hmac('nearby', userId, String(lat), String(lon)), () =>
      this.upstream.nearby(lat, lon),
    );
    return this.sign(secret, found);
  }

  /**
   * `POST /swipe/places/search`: with a position it is never cached (a hit would say that someone was
   * near a moment ago); without one, by the normalised text for ten minutes, for everybody.
   */
  async search(userId: string, body: unknown, at = new Date()): Promise<PlacesAnswer> {
    await this.gate(userId, at);
    const secret = this.secret();
    const { q, lat, lon } = parseBody(searchBodySchema, body);
    if (lat !== undefined && lon !== undefined) {
      const found = await this.flight(
        this.hmac('search', userId, normaliseQuery(q), String(lat), String(lon)),
        () => this.upstream.search(q, { lat, lon }),
      );
      return this.sign(secret, found);
    }
    const cacheKey = this.hmac('search', normaliseQuery(q));
    const now = this.now();
    const hit = this.cache.get(cacheKey);
    if (hit && hit.exp > now) return this.sign(secret, hit.places);
    const found = await this.flight(this.hmac('search', userId, normaliseQuery(q)), () =>
      this.upstream.search(q),
    );
    this.cache.delete(cacheKey);
    this.cache.set(cacheKey, { exp: this.now() + PLACES_CACHE_TTL_MS, places: found });
    while (this.cache.size > PLACES_CACHE_MAX) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
    return this.sign(secret, found);
  }

  // ---- A publish ---------------------------------------------------------------------------------

  /**
   * The place of a publish, checked before any image work: `placeToken` or `placeText`, at most one
   * (400 `PLACE_CONFLICT`); the token's own data is the only data stored (400 `PLACE_TOKEN_INVALID`);
   * a label is trimmed, 40 characters at most and gives no way to contact anyone (400
   * `CONTACT_SHARING`); the box is required (400 `PLACE_BOX_INVALID`). Null when there is no place.
   * With a place field the terms version of the places must have been accepted (409).
   */
  forPublish(
    fields: PlaceFields,
    profile: Pick<SwipeProfile, 'termsVersion'>,
  ): PlaceToStore | null {
    // Any value that is not absent or empty counts as sent, an array (a repeated part) included: it
    // is then refused with the field's own code below, after the terms check.
    const hasToken = fields.placeToken !== undefined && fields.placeToken !== '';
    const hasText = fields.placeText !== undefined && fields.placeText !== '';
    if (!hasToken && !hasText) return null;
    this.assertTerms(profile);
    if (hasToken && hasText) {
      throw new BadRequestException({
        message: 'Choose a place or write a label, not both',
        code: 'PLACE_CONFLICT',
      });
    }
    const box = parseBox({
      x: plain(fields.placeX),
      y: plain(fields.placeY),
      w: plain(fields.placeW),
      h: plain(fields.placeH),
      rot: plain(fields.placeRot),
    });
    if (hasToken) {
      const secret = this.config.placeTokenSecret;
      const token = plain(fields.placeToken);
      const place =
        secret && token !== undefined ? readPlaceToken(secret, token, this.now()) : null;
      if (!place) {
        throw new BadRequestException({
          message: 'That place is no longer valid: pick it again',
          code: 'PLACE_TOKEN_INVALID',
        });
      }
      return this.toStore(place, box);
    }
    const label = cleanPlaceText(plain(fields.placeText) ?? '');
    if (label === null) {
      throw new BadRequestException({
        message: 'The label is 1 to 40 characters',
        code: 'PLACE_TEXT_INVALID',
      });
    }
    if (sharesContact(label)) {
      throw new BadRequestException({
        message: 'A label cannot give a way to contact anyone',
        code: 'CONTACT_SHARING',
      });
    }
    return this.toStore({ name: label, key: null, kind: null, lat: null, lon: null }, box);
  }

  private toStore(
    place: PlaceData | { name: string; key: null; kind: null; lat: null; lon: null },
    box: PlaceBox | null,
  ): PlaceToStore {
    if (!box) {
      throw new BadRequestException({
        message: 'The label needs its position in the picture',
        code: 'PLACE_BOX_INVALID',
      });
    }
    return {
      placeKey: place.key,
      placeName: place.name,
      placeKind: place.kind,
      placeLat: place.lat,
      placeLon: place.lon,
      placeX: box.x,
      placeY: box.y,
      placeW: box.w,
      placeH: box.h,
      placeRot: box.rot,
    };
  }

  // ---- The place page ----------------------------------------------------------------------------

  /**
   * `GET /swipe/places/:key?flash=[&highlight=|&archive=1]`. The same two reads happen whatever the
   * parameters are, and every refusal is the one 404.
   */
  async page(
    userId: string,
    key: string,
    query: Record<string, unknown>,
    at = new Date(),
  ): Promise<PlacePage> {
    const profile = await this.gate(userId, at);
    const parsed = this.context(key, query);
    const viewer = circleViewerOf(userId, profile, at);
    const [header, rows] = await Promise.all([
      this.places.header(viewer, parsed.context, parsed.key, at),
      this.places.circles(viewer, parsed.key, at),
    ]);
    if (!parsed.valid || !header) throw new NotFoundException();
    const secret = this.config.placeTokenSecret;
    const mapToken = secret
      ? this.mapTokens.issue(
          secret,
          userId,
          tileOf(header.lat, header.lon, PLACE_TILE_ZOOM),
          this.now(),
        )
      : null;
    const satellite = secret ? await this.tiles.satelliteAvailable() : false;
    return { place: header, mapToken, satellite, people: trayPeople(rows, at) };
  }

  /** The key and the context of a request, or a sentinel that reads nothing when it is malformed. */
  private context(
    key: string,
    query: Record<string, unknown>,
  ): { valid: boolean; key: string; context: PlaceContext } {
    // A request that is not well formed still reads what a well formed one reads, for the key it
    // carries and a Flash that does not exist, so its work says nothing about the Flash.
    const invalid = {
      valid: false,
      key,
      context: { kind: 'live', flashId: NO_FLASH },
    } as const;
    const flash = textOf(query.flash);
    const highlight = query.highlight;
    const archive = query.archive;
    if (!PLACE_KEY_PATTERN.test(key) || flash === undefined || !isUuid(flash)) return invalid;
    if (highlight !== undefined && archive !== undefined) return invalid;
    if (highlight !== undefined) {
      const id = textOf(highlight);
      if (id === undefined || !isUuid(id)) return invalid;
      return { valid: true, key, context: { kind: 'highlight', flashId: flash, highlightId: id } };
    }
    if (archive !== undefined) {
      if (archive !== '1') return invalid;
      return { valid: true, key, context: { kind: 'archive', flashId: flash } };
    }
    return { valid: true, key, context: { kind: 'live', flashId: flash } };
  }

  // ---- The tiles ---------------------------------------------------------------------------------

  /** `GET /swipe/tiles/:layer/:z/:x/:y.png?t=`: only what the member's map token opens, else 404. */
  async tile(
    userId: string,
    layer: string,
    z: string,
    x: string,
    y: string,
    token: unknown,
  ): Promise<PlaceTile> {
    const secret = this.config.placeTokenSecret;
    const yDigits = parseTileY(y);
    // Whole numbers written the one way (`015` and `1e1` are not tiles), so a tile has one address.
    const coords =
      yDigits === null || ![z, x, yDigits].every((part) => WHOLE_NUMBER.test(part))
        ? null
        : parseTile(z, x, yDigits);
    if (
      !secret ||
      !coords ||
      coords.z !== PLACE_TILE_ZOOM ||
      typeof token !== 'string' ||
      !(TILE_LAYERS as readonly string[]).includes(layer)
    ) {
      throw new NotFoundException();
    }
    const known = layer as TileLayer;
    if (known === 'sat' && !this.tiles.satelliteConfigured) throw new NotFoundException();
    if (!this.mapTokens.consume(secret, token, userId, known, coords, this.now())) {
      throw new NotFoundException();
    }
    return this.tiles.tile(known, coords.x, coords.y);
  }
}
