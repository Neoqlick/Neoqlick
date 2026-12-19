// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CameraStep } from './CameraStep';

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) =>
    Object.assign((key: string) => `${namespace}.${key}`, {
      rich: (key: string) => `${namespace}.${key}`,
    }),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/*
 * The composer is on the page before React has taken it over. On a slow phone a person can choose
 * a photo in that time: the change event fires with nobody to hear it, and the photo was lost.
 */
const picked: File[] = [];
const props = {
  active: true,
  liveCount: 0,
  failure: null,
  busy: false,
  onClose: () => {},
  onCaptured: () => {},
  onPicked: (file: File) => picked.push(file),
};

afterEach(() => {
  picked.length = 0;
  document.body.innerHTML = '';
});

describe('the camera step while the page loads', () => {
  it('has the gallery off in the page as the server sends it', () => {
    const html = renderToString(<CameraStep {...props} />);
    const page = document.createElement('div');
    page.innerHTML = html;
    const gallery = [...page.querySelectorAll('button')].find((one) =>
      one.textContent?.includes('camera.gallery'),
    );
    expect(gallery?.disabled).toBe(true);
  });

  it('takes a file chosen before React took the page over, and turns the gallery on', async () => {
    const container = document.createElement('div');
    container.innerHTML = renderToString(<CameraStep {...props} />);
    document.body.append(container);
    const input = container.querySelector<HTMLInputElement>('input[type=file]')!;
    const file = new File(['x'], 'early.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });

    await act(async () => {
      hydrateRoot(container, <CameraStep {...props} />);
    });

    expect(picked).toEqual([file]);
    const gallery = [...container.querySelectorAll('button')].find((one) =>
      one.textContent?.includes('camera.gallery'),
    );
    expect(gallery?.disabled).toBe(false);
  });

  it('takes nothing when no file was chosen early', async () => {
    const container = document.createElement('div');
    container.innerHTML = renderToString(<CameraStep {...props} />);
    document.body.append(container);
    await act(async () => {
      hydrateRoot(container, <CameraStep {...props} />);
    });
    expect(picked).toEqual([]);
  });
});
