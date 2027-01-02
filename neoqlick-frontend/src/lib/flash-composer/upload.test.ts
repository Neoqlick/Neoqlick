import { describe, expect, it } from 'vitest';
import {
  buildFlashForm,
  cleanAltText,
  codePoints,
  publishedBy,
  readAnswer,
  sendFlash,
  type XhrLike,
} from './upload';

const photo = new Blob(['x'], { type: 'image/jpeg' });
const choice = {
  viewMode: 'WINDOW' as const,
  audience: 'DECK' as const,
  filter: 'NONE' as const,
  crop: '{"x":0,"y":0,"w":1,"h":1}',
  altText: '',
};

describe('the multipart of a Flash', () => {
  it('sends only the four parts of the plain shape, and none of the later ones', () => {
    const form = buildFlashForm(photo, choice);
    expect([...form.keys()].sort()).toEqual(['audience', 'crop', 'file', 'viewMode']);
    for (const absent of ['overlay', 'texts', 'stickers', 'filter', 'altText'])
      expect(form.has(absent), absent).toBe(false);
  });

  it('adds the filter only when there is one, and the description only when it has text', () => {
    const form = buildFlashForm(photo, { ...choice, filter: 'NOIR', altText: '  A sunset  ' });
    expect(form.get('filter')).toBe('NOIR');
    expect(form.get('altText')).toBe('A sunset');
    expect(buildFlashForm(photo, { ...choice, altText: '   ' }).has('altText')).toBe(false);
  });

  it('adds the overlay as a PNG file and the texts as one JSON array, when there are some', () => {
    const overlay = new Blob(['png'], { type: 'image/png' });
    const form = buildFlashForm(photo, { ...choice, overlay, texts: ['Hi', 'Two\nlines'] });
    const part = form.get('overlay') as File;
    expect(part.name).toBe('overlay.png');
    expect(part.type).toBe('image/png');
    expect(JSON.parse(form.get('texts') as string)).toEqual(['Hi', 'Two\nlines']);
    expect(form.has('stickers')).toBe(false);
  });

  it('adds the interactive stickers as one JSON array, and only when there are some', () => {
    const stickers = [{ type: 'QUESTION', prompt: 'Hi', x: 0.5, y: 0.5, scale: 1, rotation: 0 }];
    const form = buildFlashForm(photo, { ...choice, stickers });
    expect(JSON.parse(form.get('stickers') as string)).toEqual(stickers);
    expect(form.has('overlay')).toBe(false);
    expect(form.has('texts')).toBe(false);
    expect(buildFlashForm(photo, { ...choice, stickers: [] }).has('stickers')).toBe(false);
    expect(buildFlashForm(photo, { ...choice, stickers: null }).has('stickers')).toBe(false);
  });

  it('sends no overlay and no texts when there are none', () => {
    const form = buildFlashForm(photo, { ...choice, overlay: null, texts: [] });
    expect(form.has('overlay')).toBe(false);
    expect(form.has('texts')).toBe(false);
  });

  it('sends no crop when the whole picture is meant', () => {
    expect(buildFlashForm(photo, { ...choice, crop: null }).has('crop')).toBe(false);
  });
});

describe('the description of the picture', () => {
  it('flattens line breaks and control and direction characters, like the API wants', () => {
    expect(cleanAltText('a\nb\u202ec\u2066d\u0007e')).toBe('a b c d e');
  });
  it('counts code points: an emoji is one, and 200 is the most kept', () => {
    expect(codePoints('a😀b')).toBe(3);
    expect(codePoints(cleanAltText('😀'.repeat(250)))).toBe(200);
  });
});

class FakeXhr implements XhrLike {
  upload: XhrLike['upload'] = { onprogress: null, onload: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  responseText = '';
  timeout = 0;
  headers: Record<string, string> = {};
  opened: string[][] = [];
  sent = 0;
  aborted = 0;
  open(method: string, url: string) {
    this.opened.push([method, url]);
  }
  send() {
    this.sent += 1;
  }
  abort() {
    this.aborted += 1;
    this.onabort?.();
  }
  getResponseHeader(name: string) {
    return this.headers[name.toLowerCase()] ?? null;
  }
}
const fakeXhr = () => new FakeXhr();
const run = () => {
  const xhr = fakeXhr();
  const events = { progress: [] as number[], sent: 0 };
  const upload = sendFlash(
    '/es/swipe/api/flash',
    new FormData(),
    { onProgress: (f) => events.progress.push(f), onSent: () => (events.sent += 1) },
    () => xhr,
  );
  return { xhr, events, ...upload };
};
const answer = (xhr: ReturnType<typeof fakeXhr>, status: number, text: string) => {
  xhr.status = status;
  xhr.responseText = text;
  xhr.onload!();
};

describe('sending a Flash', () => {
  it('posts to the given path and reports the progress, then the end of the body', async () => {
    const { xhr, events, done } = run();
    expect(xhr.opened).toEqual([['POST', '/es/swipe/api/flash']]);
    xhr.upload.onprogress!({ loaded: 25, total: 100, lengthComputable: true });
    xhr.upload.onprogress!({ loaded: 0, total: 0, lengthComputable: false });
    xhr.upload.onload!();
    answer(xhr, 201, '{"id":"abc"}');
    expect(await done).toEqual({ kind: 'ok', id: 'abc' });
    expect(events).toEqual({ progress: [0.25], sent: 1 });
  });

  it('reads a refusal by its code and its wait', async () => {
    const { xhr, done } = run();
    xhr.upload.onload!();
    xhr.headers['retry-after'] = '5';
    answer(xhr, 503, '{"code":"FLASH_BUSY"}');
    expect(await done).toEqual({
      kind: 'refused',
      status: 503,
      code: 'FLASH_BUSY',
      retryAfter: 5,
    });
  });

  it.each([
    [429, '<html>Too many requests</html>', '7', 7],
    [413, '<html>Request Entity Too Large</html>', null, undefined],
  ])(
    'reads a %i from Nginx, a page that is not our JSON, as a refusal by status',
    async (status, page, wait, after) => {
      const { xhr, done } = run();
      xhr.upload.onload!();
      if (wait) xhr.headers['retry-after'] = wait;
      answer(xhr, status, page);
      expect(await done).toEqual({ kind: 'refused', status, code: undefined, retryAfter: after });
    },
  );

  it('is a safe retry when the connection breaks before the body is out', async () => {
    const { xhr, done } = run();
    xhr.onerror!();
    expect(await done).toEqual({ kind: 'failedBefore' });
  });

  it.each([
    ['a network error', (x: ReturnType<typeof fakeXhr>) => x.onerror!()],
    ['a timeout', (x: ReturnType<typeof fakeXhr>) => x.ontimeout!()],
    ['a 502', (x: ReturnType<typeof fakeXhr>) => answer(x, 502, '{"code":"UNAVAILABLE"}')],
    ['a 504', (x: ReturnType<typeof fakeXhr>) => answer(x, 504, '')],
    ['a page that is not JSON', (x: ReturnType<typeof fakeXhr>) => answer(x, 200, '<html>')],
    ['a success with no id', (x: ReturnType<typeof fakeXhr>) => answer(x, 201, '{}')],
  ])('is a lost answer, to look up, after the body is out: %s', async (_name, how) => {
    const { xhr, done } = run();
    xhr.upload.onload!();
    how(xhr);
    expect(await done).toEqual({ kind: 'lost' });
  });

  it('cancels until the body is out and not after', async () => {
    const first = run();
    first.cancel();
    expect(first.xhr.aborted).toBe(1);
    expect(await first.done).toEqual({ kind: 'aborted' });
    const second = run();
    second.xhr.upload.onload!();
    second.cancel();
    expect(second.xhr.aborted).toBe(0);
  });

  it('takes the first outcome only', async () => {
    const { xhr, done } = run();
    xhr.upload.onload!();
    answer(xhr, 201, '{"id":"a"}');
    xhr.onerror!();
    expect(await done).toEqual({ kind: 'ok', id: 'a' });
  });
});

describe('what an answer means', () => {
  it('reads ids and codes and nothing else', () => {
    expect(readAnswer(201, '{"id":"a"}')).toEqual({ ok: true, id: 'a' });
    expect(readAnswer(409, '{"code":"X","retryAfter":3}')).toEqual({
      ok: false,
      code: 'X',
      retryAfter: 3,
    });
    expect(readAnswer(409, '{"code":7}')).toEqual({
      ok: false,
      code: undefined,
      retryAfter: undefined,
    });
    expect(readAnswer(200, 'nope')).toBeUndefined();
    expect(readAnswer(200, 'null')).toBeUndefined();
  });
});

describe('finding the Flash after a lost answer', () => {
  const now = Date.parse('2026-12-19T10:00:00Z');
  const day = 24 * 60 * 60 * 1000;
  it('finds one that ends a day after the press, give or take a minute', () => {
    expect(
      publishedBy([{ id: 'a', expiresAt: new Date(now + day - 30_000).toISOString() }], now)?.id,
    ).toBe('a');
  });
  it('does not take an older Flash for the new one', () => {
    expect(
      publishedBy([{ id: 'old', expiresAt: new Date(now + day - 120_000).toISOString() }], now),
    ).toBeUndefined();
    expect(publishedBy([], now)).toBeUndefined();
  });
});

describe('the place of a Flash in the multipart', () => {
  const box = { x: 0.5, y: 0.78, w: 0.3, h: 0.05, rot: 0 };
  const fields = (form: FormData) =>
    [...form.keys()].filter((name) => name.startsWith('place')).toSorted();

  it('sends none of the place fields for a Flash with no place', () => {
    expect(fields(buildFlashForm(photo, choice))).toEqual([]);
  });

  it('sends a picked place as its token and the five of the box, never a text', () => {
    const form = buildFlashForm(photo, {
      ...choice,
      place: { choice: { kind: 'token', token: 'tok', issuedAt: 1 }, box },
    });
    expect(fields(form)).toEqual([
      'placeH',
      'placeRot',
      'placeToken',
      'placeW',
      'placeX',
      'placeY',
    ]);
    expect(form.get('placeToken')).toBe('tok');
    expect(form.get('placeX')).toBe('0.500000');
  });

  it('sends a label as its text and the box, never a token', () => {
    const form = buildFlashForm(photo, {
      ...choice,
      place: { choice: { kind: 'label', text: 'Home' }, box },
    });
    expect(fields(form)).toEqual(['placeH', 'placeRot', 'placeText', 'placeW', 'placeX', 'placeY']);
  });
});
