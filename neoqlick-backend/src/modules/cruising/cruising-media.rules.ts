/** Pure rules of Cruising's profile photos and videos. */

import { MAX_VIDEO_SECONDS } from '../../common/media/video-probe.js';

/**
 * What `GET /cruising/media` answers in `limits` while the running website still reads it: a number
 * nobody reaches, since there is no highest number of photos, videos or uploads. Removed once the
 * website that ignores `limits` is deployed.
 */
export const OLD_WEBSITE_LIMIT = 1_000_000;
/** Verification photos a member can send a day. */
export const VERIFICATIONS_PER_DAY = 5;
/** Largest photo (a video's limit is `MAX_VIDEO_BYTES` in `common/media`). */
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

export type MediaKind = 'PHOTO' | 'VIDEO';
export const MEDIA_ALBUMS = ['PUBLIC', 'PRIVATE'] as const;
export type MediaAlbum = (typeof MEDIA_ALBUMS)[number];
export type MediaStatus = 'PROCESSING' | 'LIVE' | 'HIDDEN' | 'FAILED';
/** Why a video FAILED: codes the web turns into words. */
export type MediaFailure = 'unreadable' | 'too-long' | 'blocked' | 'interrupted';

const fit = (landscape: number, portrait: number, side: 'iw' | 'ih') =>
  `if(gte(iw\\,ih)\\,min(${landscape}\\,${side})\\,min(${portrait}\\,${side}))`;

/**
 * The transcoder's arguments (no shell: an array for spawn): H.264/AAC MP4 inside 1280×720
 * (720×1280 upright), at most 60 s, no metadata or chapters (no camera data or location), the index
 * first so it plays while it loads, at most 2 threads.
 */
export function transcodeArgs(input: string, output: string): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    '-y',
    '-i',
    input,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-t',
    String(MAX_VIDEO_SECONDS),
    '-vf',
    `scale=w='${fit(1280, 720, 'iw')}':h='${fit(720, 1280, 'ih')}':force_original_aspect_ratio=decrease:force_divisible_by=2`,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '26',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-ac',
    '2',
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    '-sn',
    '-dn',
    '-movflags',
    '+faststart',
    '-threads',
    '2',
    '-f',
    'mp4',
    output,
  ];
}

/** The poster's arguments: one frame at `at` seconds, as PNG on stdout (sharp makes the WebP). */
export function posterArgs(input: string, at: number): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    '-ss',
    at.toFixed(2),
    '-i',
    input,
    '-frames:v',
    '1',
    '-map_metadata',
    '-1',
    '-f',
    'image2pipe',
    '-vcodec',
    'png',
    'pipe:1',
  ];
}

/** What decides whether a person may see a media file. */
export interface MediaAccess {
  viewerId: string;
  viewerIsAdmin: boolean;
  /** The viewer's Cruising profile: entered (current terms) and with a nickname. */
  viewerEntered: boolean;
  viewerHasNickname: boolean;
  ownerId: string;
  status: MediaStatus;
  ownerSuspended: boolean;
  /** A block between the two, either way. */
  blocked: boolean;
  /** The item's album (none: PUBLIC). */
  album?: MediaAlbum;
  /** The owner shared their private album with the viewer. */
  granted?: boolean;
}

/**
 * Who sees a photo or video: its owner and the team always; anyone else only a LIVE
 * item of a member who isn't suspended, when they entered Cruising with a nickname (as profiles
 * ask) and no block stands between them. A private album's item also needs the
 * owner's grant. Never signed-out visitors.
 */
export function canSeeMedia(access: MediaAccess): boolean {
  if (access.viewerId === access.ownerId || access.viewerIsAdmin) return true;
  return (
    access.status === 'LIVE' &&
    (access.album !== 'PRIVATE' || !!access.granted) &&
    access.viewerEntered &&
    access.viewerHasNickname &&
    !access.ownerSuspended &&
    !access.blocked
  );
}

/** Reports of media that hide it at once, until the team reviews it. */
export const MEDIA_HIDE_AT_ONCE = ['MINOR', 'NON_CONSENSUAL', 'STOLEN', 'ILLEGAL'] as const;

export function mediaHidesAtOnce(reason: string): boolean {
  return (MEDIA_HIDE_AT_ONCE as readonly string[]).includes(reason);
}

export type ReportTargetKind =
  'spot' | 'review' | 'profile' | 'conversation' | 'media' | 'meetup' | 'alert' | 'room_message';

/**
 * The reasons each target takes: WRONG_INFO only on a spot; STOLEN only on media or a profile;
 * NON_CONSENSUAL on those and on a conversation (a video call is reported through it); DANGER and
 * WRONG_INFO never on media.
 */
export function reasonAllowedOn(target: ReportTargetKind, reason: string): boolean {
  if (reason === 'WRONG_INFO') return target === 'spot';
  if (reason === 'NON_CONSENSUAL') {
    return target === 'media' || target === 'profile' || target === 'conversation';
  }
  if (reason === 'STOLEN') return target === 'media' || target === 'profile';
  if (reason === 'DANGER') return target !== 'media';
  return true;
}

/**
 * The cover of a member: the public LIVE photo they chose, else their first public LIVE photo (by
 * position); a private album's photo never is. Items come in position order.
 */
export function coverOf<
  T extends {
    id: string;
    kind: MediaKind;
    status: MediaStatus;
    cover: boolean;
    album?: MediaAlbum;
  },
>(items: readonly T[]): string | null {
  const photos = items.filter(
    (item) => item.kind === 'PHOTO' && item.status === 'LIVE' && item.album !== 'PRIVATE',
  );
  return (photos.find((item) => item.cover) ?? photos[0])?.id ?? null;
}

/** My list in its new order once `id` moves to `index` (clamped); unknown ids change nothing. */
export function reorder(ids: readonly string[], id: string, index: number): string[] {
  const from = ids.indexOf(id);
  if (from < 0) return [...ids];
  const rest = ids.filter((other) => other !== id);
  const to = Math.max(0, Math.min(index, rest.length));
  return [...rest.slice(0, to), id, ...rest.slice(to)];
}

const REF = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/;

/** A media reference as a person types it (any case, spaces and a leading # ignored), or null. */
export function normalizeMediaRef(value: string | null | undefined): string | null {
  const ref = (value ?? '').trim().replace(/^#/, '').replace(/\s+/g, '').toUpperCase();
  return REF.test(ref) ? ref : null;
}
