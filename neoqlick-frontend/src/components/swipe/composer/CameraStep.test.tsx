// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CameraStep } from './CameraStep';

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
      { rich: (key: string) => `${namespace}.${key}` },
    ),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const getUserMedia = vi.fn();
const picked: File[] = [];

function track(extra: Record<string, unknown> = {}) {
  return { stop: vi.fn(), addEventListener: vi.fn(), getCapabilities: undefined, ...extra };
}
function stream(tracks = [track()]) {
  return { getTracks: () => tracks, getVideoTracks: () => tracks } as unknown as MediaStream;
}
const flush = () => act(async () => {});

async function render(props: Partial<Parameters<typeof CameraStep>[0]> = {}) {
  await act(async () =>
    root.render(
      <CameraStep
        active
        liveCount={0}
        failure={null}
        busy={false}
        onClose={() => {}}
        onCaptured={() => {}}
        onPicked={(file) => picked.push(file)}
        {...props}
      />,
    ),
  );
  await flush();
}

beforeEach(() => {
  picked.length = 0;
  getUserMedia.mockReset();
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia, enumerateDevices: async () => [] },
    configurable: true,
  });
  HTMLMediaElement.prototype.play = vi.fn(async () => {});
  // happy-dom checks the type of a stream; these tests hand it plain objects.
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    get() {
      return (this as { _src?: unknown })._src ?? null;
    },
    set(value) {
      (this as { _src?: unknown })._src = value;
    },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const shutter = () =>
  container.querySelector<HTMLButtonElement>('button[aria-label$="camera.shutter"]')!;
const gallery = () =>
  [...container.querySelectorAll('button')].find(
    (b) => b.textContent === 'FlashComposer.camera.gallery',
  )!;

describe('the camera step', () => {
  it('asks for the camera with no microphone, plays it muted and inline, and enables the shutter', async () => {
    getUserMedia.mockResolvedValue(stream());
    await render();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(getUserMedia.mock.calls[0]![0].audio).toBe(false);
    const video = container.querySelector('video')!;
    expect(video.muted).toBe(true);
    expect(video.playsInline).toBe(true);
    expect(shutter().disabled).toBe(false);
  });

  it('says so when the camera is blocked, keeps the gallery, and disables the shutter', async () => {
    getUserMedia.mockRejectedValue(Object.assign(new Error('x'), { name: 'NotAllowedError' }));
    await render();
    expect(container.textContent).toContain('FlashComposer.camera.denied');
    expect(shutter().disabled).toBe(true);
    expect(gallery().disabled).toBe(false);
    expect(container.textContent).toContain('FlashComposer.camera.retry');
  });

  it('hands a chosen file to the page and takes nothing from the camera', async () => {
    getUserMedia.mockRejectedValue(Object.assign(new Error('x'), { name: 'NotFoundError' }));
    await render();
    const input = container.querySelector<HTMLInputElement>('input[type=file]')!;
    expect(input.accept).toBe('image/*');
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    expect(picked).toEqual([file]);
  });

  it('does not open the camera at all at three live Flashes, and points to My Flashes', async () => {
    await render({ liveCount: 3 });
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(container.textContent).toContain('FlashComposer.camera.liveFull {"count":3}');
    expect(container.querySelector('a[href="/swipe/my-flashes"]')).not.toBeNull();
    expect(shutter().disabled).toBe(true);
  });

  it('stops every track when the step ends', async () => {
    const t = track();
    getUserMedia.mockResolvedValue(stream([t]));
    await render();
    await act(async () => root.render(<></>));
    expect(t.stop).toHaveBeenCalled();
  });

  it('stops a stream that arrives after the step was left', async () => {
    const t = track();
    let resolve!: (value: MediaStream) => void;
    getUserMedia.mockReturnValue(new Promise<MediaStream>((r) => (resolve = r)));
    await render();
    await act(async () => root.render(<></>));
    await act(async () => resolve(stream([t])));
    expect(t.stop).toHaveBeenCalled();
  });

  it('stops the camera when the tab is hidden', async () => {
    const t = track();
    getUserMedia.mockResolvedValue(stream([t]));
    await render();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(t.stop).toHaveBeenCalled();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });

  it('shows the torch only where the track has one', async () => {
    getUserMedia.mockResolvedValue(stream([track({ getCapabilities: () => ({ torch: true }) })]));
    await render();
    expect(container.querySelector('[aria-label$="camera.torch"]')).not.toBeNull();
  });

  it('has no torch button on a track without the capability', async () => {
    getUserMedia.mockResolvedValue(stream());
    await render();
    expect(container.querySelector('[aria-label$="camera.torch"]')).toBeNull();
  });

  it('tells a failed photo, with its own words and as an alert', async () => {
    getUserMedia.mockResolvedValue(stream());
    await render({ failure: 'tooSmall' });
    const alert = container.querySelector('[role=alert]')!;
    expect(alert.textContent).toContain('FlashComposer.photo.tooSmall');
  });
});
