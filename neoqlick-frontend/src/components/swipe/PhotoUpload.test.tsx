// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UploadResult } from '@/app/[locale]/swipe/actions';
import { PhotoUpload } from './PhotoUpload';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next-intl', () => ({
  useTranslations: () =>
    Object.assign((key: string) => key, {
      rich: (key: string, parts: Record<string, (chunks: string) => React.ReactNode>) => [
        key,
        ...Object.values(parts).map((part, index) => <span key={index}>{part('the terms')}</span>),
      ],
    }),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
const compressed = vi.hoisted(() => [] as File[]);
const size = vi.hoisted(() => ({
  shown: { width: 1600, height: 1200 },
  sent: { width: 1600, height: 1200 },
}));
vi.mock('./compress', () => ({
  // The shrunk photo is a new file, so the measure tells it from the picked one.
  compressPhoto: async (file: File) => {
    compressed.push(file);
    return new File(['s'], 'small.jpg', { type: 'image/jpeg' });
  },
  readPhotoSize: async (file: File) => (file.name === 'small.jpg' ? size.sent : size.shown),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('PhotoUpload', () => {
  let container: HTMLDivElement;
  let root: Root;
  const action = vi.fn<(form: FormData) => Promise<UploadResult>>();

  async function mount(crop: boolean, tick = true) {
    await act(async () => {
      root.render(
        <PhotoUpload
          action={action}
          label="Photo"
          consentLabel={tick ? 'I agree' : undefined}
          submitLabel="Upload"
          sentLabel="It is live"
          crop={crop}
        />,
      );
    });
  }

  beforeEach(async () => {
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} });
    refresh.mockReset();
    action.mockReset();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <PhotoUpload
          action={action}
          label="Photo"
          consentLabel="I agree"
          submitLabel="Upload"
          sentLabel="It is live"
        />,
      );
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  async function upload() {
    const [picker, consent] = [...container.querySelectorAll('input')];
    Object.defineProperty(picker, 'files', {
      configurable: true,
      value: [new File(['x'], 'x.webp', { type: 'image/webp' })],
    });
    await act(async () => {
      picker!.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => consent!.click());
    await act(async () => container.querySelector('button')!.click());
  }

  it('says that the photo is live once it is uploaded, and empties the form', async () => {
    action.mockResolvedValue({ ok: true });
    await upload();
    expect(action).toHaveBeenCalledTimes(1);
    expect(container.querySelector('output')?.textContent).toBe('It is live');
    expect(container.querySelector('img')).toBeNull();
    expect((container.querySelector('button') as HTMLButtonElement).disabled).toBe(true);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('says why when it is refused, and keeps the photo picked', async () => {
    action.mockResolvedValue({ ok: false, message: 'No' });
    await upload();
    expect(container.querySelector('output')?.textContent).toBe('No');
    expect(container.querySelector('img')).not.toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });

  describe('the verification photo (it keeps its tick)', () => {
    it('shows the tick, keeps the button off until it is ticked, and sends consent', async () => {
      action.mockResolvedValue({ ok: true });
      const tick = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      expect(tick).not.toBeNull();
      expect(container.querySelector('label')!.parentElement!.textContent).toContain('I agree');
      expect(container.querySelector('a[href="/swipe/terms-of-use"]')).toBeNull();
      const picker = container.querySelector<HTMLInputElement>('input[type="file"]')!;
      Object.defineProperty(picker, 'files', {
        configurable: true,
        value: [new File(['x'], 'x.webp', { type: 'image/webp' })],
      });
      await act(async () => {
        picker.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const button = container.querySelector('button')!;
      expect(button.disabled).toBe(true);
      await act(async () => tick.click());
      expect(button.disabled).toBe(false);
      await act(async () => button.click());
      expect(action.mock.calls[0]![0].get('consent')).toBe('on');
    });
  });

  describe('a profile photo (no tick: the terms carry the declaration)', () => {
    async function pick() {
      const picker = container.querySelector<HTMLInputElement>('input[type="file"]')!;
      Object.defineProperty(picker, 'files', {
        configurable: true,
        value: [new File(['x'], 'x.webp', { type: 'image/webp' })],
      });
      await act(async () => {
        picker.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }

    it('has no checkbox and says, with a link, that uploading confirms the declaration', async () => {
      await mount(true, false);
      expect(container.querySelector('input[type="checkbox"]')).toBeNull();
      expect(container.textContent).toContain('declaration');
      expect(container.querySelector('a[href="/swipe/terms-of-use"]')).not.toBeNull();
      // The line sits right under the file button, before the preview and the send button.
      const html = container.innerHTML;
      expect(html.indexOf('type="file"')).toBeLessThan(html.indexOf('declaration'));
      expect(html.indexOf('declaration')).toBeLessThan(html.indexOf('<button'));
    });

    it('can be sent as soon as a photo is picked, and sends no consent', async () => {
      action.mockResolvedValue({ ok: true });
      await mount(true, false);
      await pick();
      const button = [...container.querySelectorAll('button')].at(-1)!;
      expect(button.disabled).toBe(false);
      await act(async () => button.click());
      expect(action).toHaveBeenCalledTimes(1);
      expect(action.mock.calls[0]![0].has('consent')).toBe(false);
    });
  });

  describe('with a crop', () => {
    async function pickAndConsent() {
      const picker = container.querySelector<HTMLInputElement>('input[type="file"]')!;
      Object.defineProperty(picker, 'files', {
        configurable: true,
        value: [new File(['x'], 'x.webp', { type: 'image/webp' })],
      });
      await act(async () => {
        picker.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await act(async () =>
        container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
      );
    }
    const sendButton = () => [...container.querySelectorAll('button')].at(-1)!;
    const window = () => container.querySelector<HTMLElement>('[data-testid="crop-window"]')!;

    it('shows a named 3:4 window with instructions and a labelled zoom slider', async () => {
      await mount(true);
      expect(container.querySelector('[data-testid="crop-window"]')).toBeNull();
      await pickAndConsent();
      expect(window().getAttribute('aria-label')).toBe('cropArea');
      expect(window().getAttribute('tabindex')).toBe('0');
      // A profile photo stays 3:4.
      expect(window().style.getPropertyValue('--crop-w')).toBe('3');
      expect(window().style.getPropertyValue('--crop-h')).toBe('4');
      const help = container.querySelector(
        '#' + CSS.escape(window().getAttribute('aria-describedby')!),
      );
      expect(help?.textContent).toBe('cropHelp');
      const slider = container.querySelector<HTMLInputElement>('input[type="range"]')!;
      expect(container.querySelector(`label[for="${slider.id}"]`)?.textContent).toContain(
        'cropZoom',
      );
    });

    it('sends the consent and the centred crop of the photo as it is shown', async () => {
      action.mockResolvedValue({ ok: true });
      await mount(true);
      await pickAndConsent();
      await act(async () => sendButton().click());
      const form = action.mock.calls[0]![0];
      expect(form.get('consent')).toBe('on');
      const crop = JSON.parse(String(form.get('crop')));
      // 1600x1200: the 3:4 window is 900x1200, centred.
      expect(crop.w).toBeCloseTo(0.5625, 5);
      expect(crop.h).toBe(1);
      expect(crop.x).toBeCloseTo(0.21875, 5);
      expect(crop.y).toBe(0);
    });

    it('sends where the arrow keys moved the photo to, and the zoom keys', async () => {
      action.mockResolvedValue({ ok: true });
      await mount(true);
      await pickAndConsent();
      await act(async () => {
        window().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        window().dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
      });
      await act(async () => sendButton().click());
      const crop = JSON.parse(String(action.mock.calls[0]![0].get('crop')));
      expect(crop.w).toBeCloseTo(0.5625 / 1.25, 5);
      expect(crop.h).toBeCloseTo(1 / 1.25, 5);
      // The photo moved left (as when dragged left), so the window shows more of its right.
      expect(crop.x + crop.w / 2).toBeGreaterThan(0.5);
    });

    it('caps the zoom by the size of the shrunk photo, and sends that photo', async () => {
      action.mockResolvedValue({ ok: true });
      const keep = { shown: size.shown, sent: size.sent };
      Object.assign(size, {
        shown: { width: 4000, height: 3000 },
        sent: { width: 1024, height: 768 },
      });
      try {
        await mount(true);
        await pickAndConsent();
        const slider = container.querySelector<HTMLInputElement>('input[type="range"]')!;
        const max = Number(slider.max);
        expect(max).toBeCloseTo((1024 * 0.5625) / (300 * 1.02), 5);
        expect(slider.getAttribute('aria-valuetext')).toBe('100%');
        // Zoom to the cap with the key, then send: the crop still has 300x400 of the sent photo.
        for (let i = 0; i < 20; i += 1) {
          await act(async () => {
            window().dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
          });
        }
        await act(async () => sendButton().click());
        const form = action.mock.calls[0]![0];
        expect((form.get('file') as File).name).toBe('small.jpg');
        const crop = JSON.parse(String(form.get('crop')));
        expect(crop.w * 1024).toBeGreaterThanOrEqual(300);
        expect(crop.h * 768).toBeGreaterThanOrEqual(400);
      } finally {
        Object.assign(size, keep);
      }
    });

    it('does not send a photo smaller than the API takes, and says why', async () => {
      Object.assign(size, {
        shown: { width: 400, height: 300 },
        sent: { width: 400, height: 300 },
      });
      try {
        await mount(true);
        await pickAndConsent();
        expect(container.textContent).toContain('cropTooSmall');
        expect(sendButton().disabled).toBe(true);
      } finally {
        Object.assign(size, {
          shown: { width: 1600, height: 1200 },
          sent: { width: 1600, height: 1200 },
        });
      }
    });

    it('does not shrink a photo at pick time when it is not cropped: once, at send', async () => {
      action.mockResolvedValue({ ok: true });
      await mount(false);
      compressed.length = 0;
      await pickAndConsent();
      expect(compressed).toHaveLength(0);
      await act(async () => sendButton().click());
      expect(compressed).toHaveLength(1);
    });

    it('sends no crop for a photo that is not a profile photo (the verification)', async () => {
      action.mockResolvedValue({ ok: true });
      await mount(false);
      await upload();
      expect(action.mock.calls[0]![0].has('crop')).toBe(false);
    });
  });
});
