// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveVideo } from './LiveRoomParts';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));

describe('the fit of a picture that is tiled for a while', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  const draw = (tiled: boolean) =>
    act(async () => root.render(<LiveVideo videoRef={() => undefined} muted tiled={tiled} />));

  it('keeps the real fit: a landscape host is whole again when the last guest leaves', async () => {
    await draw(false);
    const video = host.querySelector('video')!;
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 640 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 360 });
    await act(async () => video.dispatchEvent(new Event('loadedmetadata')));
    expect(video.dataset.fit).toBe('contain');
    // A guest comes: every picture covers its tile.
    await draw(true);
    expect(video.dataset.fit).toBe('cover');
    // And a size that is told while tiled is not forgotten either.
    await act(async () => video.dispatchEvent(new Event('resize')));
    expect(video.dataset.fit).toBe('cover');
    // The last guest leaves, with no new picture and no resize: the host is whole again.
    await draw(false);
    expect(video.dataset.fit).toBe('contain');
  });
});
