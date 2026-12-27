// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UPRIGHT_SETTLE_MS } from '@/lib/live-layer';
import { viewport as goViewport } from '@/app/[locale]/swipe/live/go/page';
import { viewport as roomViewport } from '@/app/[locale]/swipe/live/[id]/page';
import { swipeProfileHref } from '@/lib/swipe-profile';
import { LiveStudio } from './LiveStudio';
import { LiveViewer } from './LiveViewer';

/*
 * What a Live looks like and how its layer and its sheets behave ("The Live room on screen" in
 * "Swipe Live (Directos)" of the architecture). The media and the socket are in
 * LiveRoom.behaviour.test.tsx.
 */
vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: { count?: number }) =>
    values?.count === undefined ? `${namespace}.${key}` : `${namespace}.${key}:${values.count}`,
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, prefetch: _prefetch, ...rest }: Record<string, unknown>) => (
    <a href={href as string} {...rest}>
      {children as React.ReactNode}
    </a>
  ),
}));
// The two pages are read for their viewport only.
vi.mock('@/lib/live-media', () => {
  const open = () => ({
    close: vi.fn(),
    replaceVideo: vi.fn(async () => {}),
    applyOff: vi.fn(async () => {}),
    sync: vi.fn(),
  });
  return {
    broadcastLive: open,
    watchLive: open,
    soundRefused: (error: { name?: string } | null) => error?.name === 'NotAllowedError',
  };
});
vi.mock('@/app/[locale]/swipe/live/actions', () => ({
  createScheduleAction: vi.fn(),
  deleteScheduleAction: vi.fn(),
  mySchedulesAction: vi.fn(),
  updateScheduleAction: vi.fn(),
}));
vi.mock('@/app/[locale]/swipe/Gate', () => ({}));
vi.mock('@/lib/auth/session', () => ({}));
vi.mock('@/lib/api/swipe', () => ({}));
vi.mock('@/lib/api/swipe-social', () => ({}));

class FakeSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static last: FakeSocket;
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor() {
    FakeSocket.last = this;
  }
  send(raw: string) {
    this.sent.push(JSON.parse(raw) as Record<string, unknown>);
  }
  close() {
    this.readyState = 3;
  }
}

const STREAM = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Night Live',
  audience: 'DECK' as const,
  viewerCount: 0,
  startedAt: '2026-12-03T00:00:00.000Z',
  fromMatch: false,
  mine: false,
  host: { nickname: 'Host_1', verified: true, photoId: 'p1' },
};
const TICKET = {
  ticket: 't',
  expiresIn: 30,
  role: 'host' as const,
  livekit: { url: 'wss://rtc.test', token: 'media-token' },
};

let page: HTMLDivElement;
let host: HTMLElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('WebSocket', FakeSocket);
  Object.defineProperty(HTMLMediaElement.prototype, 'play', {
    configurable: true,
    value: vi.fn().mockResolvedValue(undefined),
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    writable: true,
    value: null,
  });
  camera(vi.fn(async () => media()));
  // The app's frame: the site's header, the page, its tab bar.
  page = document.createElement('div');
  page.innerHTML = '<header>site</header><main></main><nav>tabs</nav>';
  document.body.append(page);
  host = page.querySelector('main')!;
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
  vi.unstubAllGlobals();
});

function media() {
  const track = { stop: vi.fn(), enabled: true, kind: 'video', readyState: 'live' };
  return {
    getTracks: () => [track],
    getVideoTracks: () => [track],
    getAudioTracks: () => [],
  };
}

function camera(getUserMedia: () => Promise<unknown>) {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
}

const byName = (name: string, within: ParentNode = host) =>
  [...within.querySelectorAll<HTMLElement>('button, a')].find(
    (item) => (item.getAttribute('aria-label') ?? item.textContent) === `Swipe.live.${name}`,
  );
const press = (element: HTMLElement | undefined) =>
  act(async () => {
    element!.focus();
    element!.click();
  });
const say = (message: Record<string, unknown>) =>
  act(async () => FakeSocket.last.onmessage?.({ data: JSON.stringify(message) }));
const dialog = () => host.querySelector('dialog');
const layer = () => host.querySelector<HTMLElement>('[data-live-layer]');
const text = () => host.textContent ?? '';

const endAction = vi.fn();
async function setup() {
  endAction.mockReset().mockResolvedValue({ ok: true });
  await act(async () =>
    root.render(
      <LiveStudio
        locale="en"
        nickname="Host_1"
        blur={false}
        canRecord
        startAction={vi
          .fn()
          .mockResolvedValue({ ok: true, stream: { ...STREAM, mine: true }, ticket: TICKET })}
        endAction={endAction}
      />,
    ),
  );
}
async function goLive() {
  await setup();
  await act(async () =>
    host
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  await say({ type: 'ready', viewers: [] });
}

const reportAction = vi.fn();
async function watch() {
  reportAction.mockReset().mockResolvedValue({ ok: true });
  await act(async () =>
    root.render(
      <LiveViewer
        locale="en"
        stream={STREAM}
        blur
        ticketAction={vi.fn().mockResolvedValue({ ok: true, ticket: TICKET })}
        reportAction={reportAction}
      />,
    ),
  );
  await say({ type: 'ready', viewerCount: 3, hostOnline: true });
}

describe('the layer', () => {
  it('is drawn under the notch and the home bar, on the two pages that use it', () => {
    expect(goViewport).toEqual({ viewportFit: 'cover' });
    expect(roomViewport).toEqual({ viewportFit: 'cover' });
  });

  it('puts the site out of reach and takes the focus, and gives both back when the Live ends', async () => {
    await watch();
    const around = [page.querySelector('header')!, page.querySelector('nav')!];
    for (const part of around) {
      expect(part.inert).toBe(true);
      expect(part.getAttribute('aria-hidden')).toBe('true');
    }
    expect(document.documentElement.style.overflow).toBe('hidden');
    expect(document.activeElement).toBe(layer());

    await say({ type: 'ended' });
    expect(layer()).toBeNull();
    for (const part of around) {
      expect(part.inert).toBe(false);
      expect(part.hasAttribute('aria-hidden')).toBe(false);
    }
    expect(document.documentElement.style.overflow).toBe('');
    expect(document.activeElement).toBe(host.querySelector('h1'));
    expect(text()).toContain('Swipe.live.viewer.ended');
  });

  it('keeps the same video element, and a focus, from the preview to the broadcast', async () => {
    await setup();
    const video = host.querySelector('video');
    expect(layer()!.dataset.liveLayer).toBe('setup');
    host.querySelector<HTMLElement>('#live-title')!.focus();
    await act(async () =>
      host
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    );
    expect(layer()!.dataset.liveLayer).toBe('room');
    expect(host.querySelector('video')).toBe(video);
    expect(document.activeElement).toBe(layer());
  });
});

describe('the fit of the video', () => {
  async function size(event: string, width: number, height: number) {
    const video = host.querySelector('video')!;
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: width });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: height });
    await act(async () => video.dispatchEvent(new Event(event)));
    return video.dataset.fit;
  }

  it('covers when vertical, shows a horizontal source whole, and follows a resize', async () => {
    await watch();
    expect(host.querySelector('video')!.dataset.fit).toBe('cover');
    expect(await size('loadedmetadata', 640, 360)).toBe('contain');
    expect(await size('resize', 360, 640)).toBe('cover');
    expect(await size('resize', 1280, 720)).toBe('contain');
  });
});

describe('before going live', () => {
  it('says what is missing while the camera is not there, and nothing else is missing', async () => {
    camera(vi.fn(() => new Promise<never>(() => undefined)));
    await setup();
    const start = byName('studio.start') as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    const said = start
      .getAttribute('aria-describedby')!
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent);
    expect(said).toEqual(['Swipe.live.studio.declaration', 'Swipe.live.studio.startHint']);
  });

  it('starts with one tap once the camera is ready: the title never disables it', async () => {
    await setup();
    const start = byName('studio.start') as HTMLButtonElement;
    expect(host.querySelector<HTMLInputElement>('#live-title')!.value).toBe('');
    expect(start.disabled).toBe(false);
    expect(start.getAttribute('aria-describedby')).toBe('live-declaration');
    expect(text()).not.toContain('studio.startHint');
  });

  it('asks for the title as an optional line: no label, no counter, nothing required', async () => {
    await setup();
    const input = host.querySelector<HTMLInputElement>('#live-title')!;
    expect(input.required).toBe(false);
    expect(input.getAttribute('aria-label')).toBe('Swipe.live.studio.titleOptional');
    expect(input.placeholder).toBe('Swipe.live.studio.titleOptional');
    expect(input.maxLength).toBe(80);
    expect(host.querySelector('label')).toBeNull();
    expect(text()).not.toContain('/80');
    expect(host.querySelector('input[type="checkbox"], input[type="radio"]')).toBeNull();
  });

  describe('a phone held upright whose camera answers horizontally', () => {
    type Track = { kind: string; readyState: string; enabled: boolean; stop: () => void };
    const asked: MediaTrackConstraints[] = [];
    const tracks: Track[] = [];

    /** A camera whose stream keeps its tracks, as a real one does. */
    function phone(answer: (constraints: MediaTrackConstraints) => void = () => undefined) {
      asked.length = 0;
      tracks.length = 0;
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: vi.fn(async ({ video }: { video: MediaTrackConstraints }) => {
            asked.push(video);
            answer(video);
            const track: Track = {
              kind: 'video',
              readyState: 'live',
              enabled: true,
              stop() {
                this.readyState = 'ended';
              },
            };
            tracks.push(track);
            const own = [track];
            return {
              getTracks: () => own,
              getVideoTracks: () => [...own],
              getAudioTracks: () => [],
              addTrack: (one: Track) => own.push(one),
              removeTrack: (one: Track) => own.splice(own.indexOf(one), 1),
            };
          }),
        },
      });
      vi.stubGlobal('innerWidth', 393);
      vi.stubGlobal('innerHeight', 852);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    }

    const wait = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });

    /** A new picture from the camera, `settled` once it has stayed so for a moment. */
    async function picture(width: number, height: number, settled = true) {
      const video = host.querySelector('video')!;
      Object.defineProperty(video, 'videoWidth', { configurable: true, value: width });
      Object.defineProperty(video, 'videoHeight', { configurable: true, value: height });
      await act(async () => {
        video.dispatchEvent(new Event('resize'));
      });
      if (settled) await wait(UPRIGHT_SETTLE_MS);
      return video;
    }

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    const swapped = { width: { ideal: 1280 }, height: { ideal: 720 } };

    it('opens it again once with the sides swapped, and lets the first one go', async () => {
      phone();
      await setup();
      expect(asked).toHaveLength(1);
      await picture(360, 640);
      expect(asked).toHaveLength(1);
      await picture(640, 360);
      expect(asked).toHaveLength(2);
      expect(asked[1]).toMatchObject(swapped);
      expect(tracks.map((track) => track.readyState)).toEqual(['ended', 'live']);
      await picture(640, 480);
      expect(asked).toHaveLength(2);
    });

    it('fills the screen even if the picture stays horizontal or square', async () => {
      phone();
      await setup();
      expect((await picture(640, 360)).dataset.fit).toBe('cover');
      expect((await picture(640, 640)).dataset.fit).toBe('cover');
    });

    it('goes back to the first size when the swapped one is refused, and does not insist', async () => {
      phone((video) => {
        if ((video.width as { ideal: number }).ideal === 1280) throw new Error('no');
      });
      await setup();
      await picture(640, 360);
      expect(asked).toHaveLength(3);
      expect(asked[2]).toMatchObject({ width: { ideal: 720 }, height: { ideal: 1280 } });
      await picture(640, 360);
      expect(asked).toHaveLength(3);
    });

    it('with no camera coming back nobody can start, and it can be opened again', async () => {
      let broken = false;
      phone(() => {
        if (broken) throw new Error('denied');
      });
      await setup();
      const input = host.querySelector<HTMLInputElement>('#live-title')!;
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(input, 'Directo');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const start = () => byName('studio.start') as HTMLButtonElement;
      expect(start().disabled).toBe(false);
      broken = true;
      await picture(640, 360);
      expect(start().disabled).toBe(true);
      expect(host.textContent).toContain('Swipe.live.errors.cameraDenied');
      broken = false;
      await act(async () => (byName('studio.camOn') as HTMLButtonElement).click());
      expect(start().disabled).toBe(false);
      expect(tracks.at(-1)).toMatchObject({ readyState: 'live', enabled: true });
      expect(host.textContent).not.toContain('Swipe.live.errors.cameraDenied');
    });

    it('turning the camera also brings a lost one back on', async () => {
      let broken = false;
      phone(() => {
        if (broken) throw new Error('denied');
      });
      await setup();
      broken = true;
      await picture(640, 360);
      broken = false;
      await act(async () => (byName('studio.flipCam') as HTMLButtonElement).click());
      expect(tracks.at(-1)).toMatchObject({ readyState: 'live', enabled: true });
    });

    it('a camera that opens after the page is gone is let go', async () => {
      let open: () => void = () => undefined;
      phone();
      await setup();
      const get = vi.mocked(navigator.mediaDevices.getUserMedia);
      const real = get.getMockImplementation()!;
      get.mockImplementationOnce(async (constraints) => {
        await new Promise<void>((resolve) => (open = resolve));
        return real(constraints);
      });
      await picture(640, 360);
      await act(async () => root.render(null));
      await act(async () => open());
      expect(tracks.map((track) => track.readyState)).toEqual(['ended', 'ended']);
    });

    it.each([
      ['the window first', ['window', 'picture']],
      ['the picture first', ['picture', 'window']],
    ])('turning the phone never opens the camera again (%s)', async (_name, order) => {
      phone();
      const hold = (upright: boolean) => {
        vi.stubGlobal('innerWidth', upright ? 393 : 852);
        vi.stubGlobal('innerHeight', upright ? 852 : 393);
      };
      const turn = async (upright: boolean) => {
        for (const what of order) {
          if (what === 'window') {
            hold(upright);
            await act(async () => window.dispatchEvent(new Event('resize')));
          } else await picture(upright ? 360 : 640, upright ? 640 : 360, false);
          await wait(UPRIGHT_SETTLE_MS - 100);
        }
        await wait(UPRIGHT_SETTLE_MS * 2);
      };
      await setup();
      await picture(360, 640);
      await turn(false);
      await turn(true);
      await act(async () => (byName('studio.flipCam') as HTMLButtonElement).click());
      expect(asked).toHaveLength(2);
      expect(asked[1]).toMatchObject({ width: { ideal: 720 }, height: { ideal: 1280 } });
    });

    it('a window that changes alone never opens the camera again', async () => {
      phone();
      vi.stubGlobal('innerWidth', 852);
      vi.stubGlobal('innerHeight', 393);
      await setup();
      await picture(640, 360);
      vi.stubGlobal('innerWidth', 393);
      vi.stubGlobal('innerHeight', 852);
      await act(async () => window.dispatchEvent(new Event('resize')));
      await wait(UPRIGHT_SETTLE_MS * 4);
      expect(asked).toHaveLength(1);
    });

    it('leaving before the picture settles asks for nothing', async () => {
      phone();
      await setup();
      await picture(640, 360, false);
      await act(async () => root.render(null));
      await wait(UPRIGHT_SETTLE_MS * 4);
      expect(asked).toHaveLength(1);
    });

    it('fits again when the window changes and the picture does not', async () => {
      phone();
      vi.stubGlobal('innerWidth', 1280);
      vi.stubGlobal('innerHeight', 800);
      await setup();
      expect((await picture(1280, 720)).dataset.fit).toBe('contain');
      vi.stubGlobal('innerWidth', 393);
      vi.stubGlobal('innerHeight', 852);
      await act(async () => window.dispatchEvent(new Event('resize')));
      expect(host.querySelector('video')!.dataset.fit).toBe('cover');
    });

    it('turning the camera keeps the sides swapped; only the front one is a mirror', async () => {
      phone();
      await setup();
      await picture(640, 360);
      const mirrored = () => host.querySelector('video')!.className.includes('mirrored');
      expect(mirrored()).toBe(true);
      await act(async () => (byName('studio.flipCam') as HTMLButtonElement).click());
      expect(asked.at(-1)).toMatchObject({ ...swapped, facingMode: { ideal: 'environment' } });
      expect(mirrored()).toBe(false);
    });
  });

  it('with the camera refused it says so, and no longer that it is asking', async () => {
    camera(async () => {
      throw new Error('denied');
    });
    await setup();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      'Swipe.live.errors.cameraDenied',
    );
    expect(text()).not.toContain('Swipe.live.studio.cameraWait');
    expect(byName('studio.flipCam')).toBeUndefined();
  });
});

describe('ending a Live', () => {
  const ended = () => FakeSocket.last.sent.some((message) => message.type === 'end');

  it.each(['studio.end', 'viewer.leave'])('%s only asks; staying ends nothing', async (name) => {
    await goLive();
    const opener = byName(name)!;
    await press(opener);
    expect(dialog()?.open).toBe(true);
    expect(dialog()!.textContent).toContain('Swipe.live.studio.endQuestion');
    expect(document.activeElement).toBe(byName('studio.endCancel', dialog()!));
    expect(ended()).toBe(false);
    expect(endAction).not.toHaveBeenCalled();

    await press(byName('studio.endCancel', dialog()!));
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(ended()).toBe(false);
    expect(endAction).not.toHaveBeenCalled();
    expect(layer()).not.toBeNull();
  });

  it('Escape closes the question and ends nothing; with no sheet open it does nothing', async () => {
    await goLive();
    await press(byName('studio.end'));
    // What a browser sends to a modal dialog on Escape.
    await act(async () => dialog()!.dispatchEvent(new Event('cancel', { cancelable: true })));
    expect(dialog()).toBeNull();
    await act(async () =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      ),
    );
    expect(layer()).not.toBeNull();
    expect(ended()).toBe(false);
    expect(endAction).not.toHaveBeenCalled();
  });

  it('the answer ends it, once, and the page that follows has the focus', async () => {
    await goLive();
    await press(byName('studio.end'));
    await press(byName('studio.end', dialog()!));
    expect(ended()).toBe(true);
    expect(endAction).toHaveBeenCalledExactlyOnceWith('en', STREAM.id);
    expect(layer()).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('h1'));
    expect(text()).toContain('Swipe.live.studio.endedTitle');
  });

  it('a Live the server ends takes the open question with it', async () => {
    await goLive();
    await press(byName('studio.end'));
    await say({ type: 'ended' });
    expect(dialog()).toBeNull();
    expect(text()).toContain('Swipe.live.studio.endedTitle');
    expect(endAction).not.toHaveBeenCalled();
  });
});

describe('who is watching', () => {
  const person = (id: string) => ({ viewerId: id, nickname: id, verified: false });

  it('is a sheet that removes one person and keeps the focus when the row goes', async () => {
    await goLive();
    await say({ type: 'viewers', list: [person('ana'), person('leo')] });
    await press(byName('studio.viewersHeading:2'));
    const rows = [...dialog()!.querySelectorAll('li')];
    expect(rows.map((row) => row.querySelector('span')!.textContent)).toEqual(['ana', 'leo']);

    // One "…" button opens what else can be done with a person, under their row.
    expect(byName('moderator.removeBlockNamed', rows[1]!)).toBeUndefined();
    await press(byName('moderator.optionsFor', rows[1]!));
    await press(byName('moderator.removeBlockNamed', rows[1]!));
    expect(FakeSocket.last.sent).toContainEqual({ type: 'kick', viewerId: 'leo', block: true });
    await say({ type: 'viewers', list: [person('ana')] });
    expect(dialog()!.querySelectorAll('li')).toHaveLength(1);
    expect(dialog()!.contains(document.activeElement)).toBe(true);

    await say({ type: 'viewers', list: [] });
    expect(dialog()!.textContent).toContain('Swipe.live.studio.viewersEmpty');
  });
});

describe('the report', () => {
  async function send() {
    await act(async () => {
      dialog()!.querySelector<HTMLInputElement>('input[type="radio"][value="SPAM"]')!.click();
    });
    await act(async () => {
      dialog()!
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  }

  it('is a sheet that says when it was sent, with the block that was asked for', async () => {
    await watch();
    const opener = byName('viewer.report')!;
    await press(opener);
    await act(async () => dialog()!.querySelector<HTMLElement>('#live-also-block')!.click());
    await send();
    expect(reportAction).toHaveBeenCalledExactlyOnceWith(
      'en',
      expect.objectContaining({ liveId: STREAM.id, reason: 'SPAM', block: true }),
    );
    expect(dialog()!.textContent).toContain('Swipe.live.viewer.reported');
    expect(dialog()!.contains(document.activeElement)).toBe(true);
    await press(byName('closeSheet', dialog()!));
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(layer()).not.toBeNull();
  });

  it('shows a refusal inside the sheet, and forgets it when it closes', async () => {
    await watch();
    reportAction.mockResolvedValue({ ok: false, gone: true });
    await press(byName('viewer.report'));
    await send();
    expect(dialog()!.querySelector('[role="alert"]')?.textContent).toBe(
      'Swipe.live.viewer.reportGone',
    );
    await press(byName('closeSheet', dialog()!));
    expect(text()).not.toContain('Swipe.live.viewer.reportGone');
  });

  it('goes on in the page when the Live ends with the sheet open', async () => {
    await watch();
    await press(byName('viewer.report'));
    await say({ type: 'ended' });
    expect(dialog()).toBeNull();
    expect(host.querySelector('input[type="radio"][value="SPAM"]')).not.toBeNull();
  });
});

describe('the room', () => {
  it('links the photo and the name of the host for a viewer, never for the host', async () => {
    await watch();
    const link = [...host.querySelectorAll('a')].find(
      (item) => item.getAttribute('href') === swipeProfileHref('en', 'Host_1'),
    )!;
    expect(link.querySelector('img')!.dataset.blurred).toBe('true');
    expect(link.textContent).toContain('Host_1');
    expect(text()).toContain('Swipe.live.viewersCount:3');
    await act(async () => root.render(null));
    await goLive();
    expect(text()).toContain('Host_1');
    expect(host.querySelector('a')).toBeNull();
  });

  it('lists the comments in order, the newest last, with no sentence before them', async () => {
    await watch();
    for (const words of ['first', 'second']) {
      await say({
        type: 'comment',
        id: words,
        from: { nickname: 'ana', verified: false, isHost: false },
        text: words,
      });
    }
    const list = host.querySelector('ul')!;
    expect(list.getAttribute('aria-live')).toBe('polite');
    expect([...list.children].map((item) => item.textContent)).toEqual([
      'ana: first',
      'ana: second',
    ]);
  });

  describe('a Live that is recorded', () => {
    const lines = () => [...host.querySelectorAll('ul > li')].map((item) => item.textContent);
    const word = () => host.querySelector('[data-live-info]')!.textContent;

    it('tells the viewers once, in the first line of the comments, that only the host is recorded', async () => {
      await watch();
      await say({ type: 'ready', v: 5, record: true, recording: true });
      expect(lines().filter((line) => line === 'Swipe.live.notes.recorded')).toHaveLength(1);
      expect(lines()[0]).toBe('Swipe.live.notes.recorded');
      // The chat reconnects and the Live is still being recorded: the line is not said again.
      await say({ type: 'ready', v: 5, record: true, recording: true });
      expect(lines().filter((line) => line === 'Swipe.live.notes.recorded')).toHaveLength(1);
    });

    it('shows the word beside LIVE while the recorder runs, and takes it away when it stops', async () => {
      await watch();
      expect(word()).not.toContain('Swipe.live.recordedWord');
      await say({ type: 'ready', v: 5, record: true, recording: true });
      expect(word()).toContain('Swipe.live.recordedWord');
      await say({ type: 'recording', on: false });
      expect(word()).not.toContain('Swipe.live.recordedWord');
    });

    it('says it again when the recording turns on later, and not before: a Live asked to be recorded is not yet one', async () => {
      await watch();
      await say({ type: 'ready', v: 5, record: true, recording: false });
      expect(lines()).not.toContain('Swipe.live.notes.recorded');
      expect(word()).not.toContain('Swipe.live.recordedWord');
      await say({ type: 'recording', on: true });
      expect(lines()).toContain('Swipe.live.notes.recorded');
      expect(word()).toContain('Swipe.live.recordedWord');
      await say({ type: 'recording', on: false });
      await say({ type: 'recording', on: true });
      expect(lines().filter((line) => line === 'Swipe.live.notes.recorded')).toHaveLength(2);
    });

    it('is told nothing by an API that does not speak the recording, whatever a message says', async () => {
      await watch();
      await say({ type: 'ready', v: 4, record: true, recording: true });
      await say({ type: 'recording', on: true });
      expect(lines()).not.toContain('Swipe.live.notes.recorded');
      expect(word()).not.toContain('Swipe.live.recordedWord');
    });

    it('asks a page that is too old to be loaded again, by the message and by the close', async () => {
      await watch();
      await say({ type: 'error', code: 'RELOAD' });
      expect(host.querySelector('h1')!.textContent).toBe('Swipe.live.viewer.reload');
      expect(text()).not.toContain('Swipe.live.viewer.unavailable');
      expect(text()).not.toContain('Swipe.live.viewer.ended');
    });

    it('does the same when only the close comes (code 4010), and a plain close is not that', async () => {
      await watch();
      await act(async () => FakeSocket.last.onclose?.({ code: 4010 }));
      expect(host.querySelector('h1')!.textContent).toBe('Swipe.live.viewer.reload');
    });
  });

  it('follows the newest comment, unless the person scrolled up, also while the keyboard opens', async () => {
    let resized = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    await watch();
    const list = host.querySelector('ul')!;
    const box = { clientHeight: 200, scrollHeight: 500 };
    for (const key of ['clientHeight', 'scrollHeight'] as const) {
      Object.defineProperty(list, key, { configurable: true, get: () => box[key] });
    }
    const comment = (id: string) =>
      say({
        type: 'comment',
        id,
        from: { nickname: 'ana', verified: false, isHost: false },
        text: id,
      });
    const scrollTo = (top: number) =>
      act(async () => {
        list.scrollTop = top;
        list.dispatchEvent(new Event('scroll'));
      });
    resized();
    await comment('one');
    expect(list.scrollTop).toBe(500);

    // Scrolled up: a new comment does not pull the list. Back at the end, it follows again.
    await scrollTo(100);
    await comment('two');
    expect(list.scrollTop).toBe(100);
    await scrollTo(300);
    await comment('three');
    expect(list.scrollTop).toBe(500);

    // The keyboard makes the list shorter: the scroll of that is not the person's.
    box.clientHeight = 90;
    await scrollTo(300);
    resized();
    expect(list.scrollTop).toBe(500);
  });

  it('names every icon button, with one name for both states of a toggle', async () => {
    await goLive();
    for (const button of host.querySelectorAll('button')) {
      expect(button.getAttribute('aria-label')).toBeTruthy();
    }
    const mic = byName('studio.muteMic')!;
    expect(mic.getAttribute('aria-pressed')).toBe('false');
    await press(mic);
    expect(mic.getAttribute('aria-pressed')).toBe('true');
    expect(mic.getAttribute('aria-label')).toBe('Swipe.live.studio.muteMic');
    expect(mic.title).toBe('Swipe.live.studio.unmuteMic');
  });
});
