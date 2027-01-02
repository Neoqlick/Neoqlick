import type { FlashFilter } from './filters';
import { placeParts, type PlaceBox, type PlaceChoice } from '../swipe-places';
import { ALT_TEXT_MAX, PUBLISHED_SKEW_MS } from './limits';

/** What the person chose for the Flash. */
export type PublishChoice = {
  viewMode: 'WINDOW' | 'ONCE';
  audience: 'DECK' | 'MATCHES';
  filter: FlashFilter;
  /** The crop as the form sends it (JSON fractions), or null for the whole picture. */
  crop: string | null;
  altText: string;
  /** The overlay PNG of the text, emoji and time, or none. */
  overlay?: Blob | null;
  /** What the text boxes say, only for the API's check. */
  texts?: readonly string[];
  /** The poll, question, slider and mention stickers (data, not pixels), or none. */
  stickers?: readonly object[] | null;
  /** The Location sticker: what was picked and where its pill is on the frame, or none. */
  place?: { choice: PlaceChoice; box: PlaceBox } | null;
};

/**
 * The multipart of a Flash: `file` always; `filter` only when it is not `NONE`, `altText` only when
 * there is one, `overlay` only when something is drawn, `texts` only when a text box says
 * something, `stickers` only when there is a poll, a question, a slider or a mention, and the place
 * fields (one of `placeToken` or `placeText`, and the box) only when there is a Location sticker. A
 * Flash with none of the optional parts is the old shape.
 */
export function buildFlashForm(photo: Blob, choice: PublishChoice): FormData {
  const form = new FormData();
  form.set('file', photo, 'flash.jpg');
  if (choice.crop) form.set('crop', choice.crop);
  form.set('viewMode', choice.viewMode);
  form.set('audience', choice.audience);
  if (choice.filter !== 'NONE') form.set('filter', choice.filter);
  const alt = cleanAltText(choice.altText);
  if (alt) form.set('altText', alt);
  if (choice.overlay) form.set('overlay', choice.overlay, 'overlay.png');
  if (choice.texts && choice.texts.length > 0) form.set('texts', JSON.stringify(choice.texts));
  if (choice.stickers && choice.stickers.length > 0) {
    form.set('stickers', JSON.stringify(choice.stickers));
  }
  if (choice.place) {
    for (const [name, value] of Object.entries(placeParts(choice.place.choice, choice.place.box))) {
      form.set(name, value);
    }
  }
  return form;
}

/** Code points, not UTF-16 units: the API counts them this way. */
export const codePoints = (text: string): number => Array.from(text).length;

/** The alt text as the API takes it: trimmed, no line breaks, control or bidirectional characters, at most 200. */
export function cleanAltText(text: string): string {
  // oxlint-disable-next-line no-control-regex
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g, ' ');
  return Array.from(flat.replace(/\s+/g, ' ').trim()).slice(0, ALT_TEXT_MAX).join('');
}

/** What the route answers with, whatever happened. */
export type UploadResult =
  | { kind: 'ok'; id: string }
  | { kind: 'refused'; status: number; code: string | undefined; retryAfter: number | undefined }
  /** The body was not fully sent: nothing can have been published, a retry is safe. */
  | { kind: 'failedBefore' }
  /** The body was sent but the answer is lost: the Flash may exist (look in `mine`). */
  | { kind: 'lost' }
  | { kind: 'aborted' };

export type UploadHandlers = {
  /** 0 to 1 while the body goes out. */
  onProgress: (fraction: number) => void;
  /** The body is out: Cancel goes away. */
  onSent: () => void;
};

/** A minimal `XMLHttpRequest`, so the logic is tested without a browser. */
export type XhrLike = {
  upload: {
    onprogress:
      ((event: { loaded: number; total: number; lengthComputable: boolean }) => void) | null;
    onload: (() => void) | null;
  };
  onload: (() => void) | null;
  onerror: (() => void) | null;
  ontimeout: (() => void) | null;
  onabort: (() => void) | null;
  status: number;
  responseText: string;
  open(method: string, url: string): void;
  send(body: FormData): void;
  abort(): void;
  getResponseHeader(name: string): string | null;
  timeout: number;
};

/** Reads the route's answer: JSON with `id`, or `{ code, detail, retryAfter }`; anything else is `undefined`. */
export function readAnswer(
  status: number,
  text: string,
):
  | { ok: true; id: string }
  | { ok: false; code: string | undefined; retryAfter: number | undefined }
  | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!json || typeof json !== 'object') return undefined;
  const body = json as { id?: unknown; code?: unknown; retryAfter?: unknown };
  if (status >= 200 && status < 300) {
    return typeof body.id === 'string' ? { ok: true, id: body.id } : undefined;
  }
  return {
    ok: false,
    code: typeof body.code === 'string' ? body.code : undefined,
    retryAfter:
      typeof body.retryAfter === 'number' && body.retryAfter > 0 ? body.retryAfter : undefined,
  };
}

/** Sends the Flash. Returns the promise of the result and a function that cancels it (until the body is out). */
export function sendFlash(
  path: string,
  form: FormData,
  handlers: UploadHandlers,
  make: () => XhrLike = () => new XMLHttpRequest() as unknown as XhrLike,
): { done: Promise<UploadResult>; cancel: () => void } {
  const xhr = make();
  let sent = false;
  let finished = false;
  const done = new Promise<UploadResult>((resolve) => {
    const end = (result: UploadResult) => {
      if (finished) return;
      finished = true;
      resolve(result);
    };
    // After the body is out, whatever goes wrong may have happened after the API took the Flash.
    const broke = () => end(sent ? { kind: 'lost' } : { kind: 'failedBefore' });
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0)
        handlers.onProgress(event.loaded / event.total);
    };
    xhr.upload.onload = () => {
      sent = true;
      handlers.onSent();
    };
    xhr.onload = () => {
      const status = xhr.status;
      const answer = readAnswer(status, xhr.responseText);
      const header = Number(xhr.getResponseHeader('Retry-After'));
      const wait = Number.isFinite(header) && header > 0 ? header : undefined;
      // Nginx's own throttle (429) and size limit (413) answer before the API sees anything and
      // with a page of their own, not our JSON: they are refusals, told by their status.
      if (!answer && (status === 429 || status === 413)) {
        return end({ kind: 'refused', status, code: undefined, retryAfter: wait });
      }
      // 502 and 504 and a reply that is not the route's JSON (a proxy's page) do not say what the API did.
      if (!answer || status === 502 || status === 504) return broke();
      if (answer.ok) return end({ kind: 'ok', id: answer.id });
      end({ kind: 'refused', status, code: answer.code, retryAfter: answer.retryAfter ?? wait });
    };
    xhr.onerror = broke;
    xhr.ontimeout = broke;
    xhr.onabort = () => end({ kind: 'aborted' });
    xhr.open('POST', path);
    xhr.send(form);
  });
  return {
    done,
    cancel: () => {
      if (!sent && !finished) xhr.abort();
    },
  };
}

/**
 * Whether a Flash of `mine` was published by the press at `shareTime`: it ends 24 hours after it
 * (give or take a minute of clock skew). A Flash that was already there on arrival ends earlier.
 */
export function publishedBy(
  mine: { id: string; expiresAt: string }[],
  shareTime: number,
): { id: string } | undefined {
  const floor = shareTime + 24 * 60 * 60 * 1000 - PUBLISHED_SKEW_MS;
  return mine.find((flash) => Date.parse(flash.expiresAt) >= floor);
}
