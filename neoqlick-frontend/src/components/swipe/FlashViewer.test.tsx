// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const openFlashMock = vi.hoisted(() => vi.fn());
const reactFlashMock = vi.hoisted(() => vi.fn());
const replyFlashMock = vi.hoisted(() => vi.fn());
const reportFlashMock = vi.hoisted(() => vi.fn());
const blockFlashMock = vi.hoisted(() => vi.fn());

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
}));

vi.mock('@/app/[locale]/swipe/flash/[id]/actions', () => ({
  openFlashAction: openFlashMock,
  reactFlashAction: reactFlashMock,
  replyFlashAction: replyFlashMock,
  reportFlashAction: reportFlashMock,
  blockFlashAction: blockFlashMock,
}));

import { FlashViewer } from './FlashViewer';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.clearAllMocks();
});

describe('FlashViewer', () => {
  it('shows the gone state when flash is null', async () => {
    await act(async () => {
      root.render(<FlashViewer locale="en" flash={null} matchId={null} backHref="/en/deck" />);
    });
    expect(container.textContent).toContain('Swipe.flash.viewer.gone');
    const link = container.querySelector('a[href="/en/deck"]');
    expect(link).not.toBeNull();
  });

  describe('author mode (mine: true)', () => {
    const ID = '11111111-1111-4111-8111-111111111111';
    const render = async (once: boolean) => {
      await act(async () => {
        root.render(
          <FlashViewer
            locale="en"
            flash={{
              id: ID,
              nickname: null,
              verified: false,
              once,
              seen: false,
              fromMatch: false,
              mine: true,
            }}
            matchId={null}
            backHref="/en/deck"
            ownFileBaseHref="/en/flash-file/own"
          />,
        );
      });
    };

    it('shows the own file in the 9:16 frame at once, never calling the view action', async () => {
      await render(true);
      const img = container.querySelector<HTMLImageElement>('img')!;
      expect(img.getAttribute('src')).toBe(`/en/flash-file/own/${ID}`);
      expect(img.parentElement!.style.aspectRatio.replaceAll(' ', '')).toBe('9/16');
      expect(container.textContent).toContain('Swipe.flash.viewer.ownCaption');
      expect(container.querySelector('button[type="submit"]')).toBeNull();
      expect(openFlashMock).not.toHaveBeenCalled();
    });

    it('shows no warning, no ONCE gate, no reactions, report or block', async () => {
      await render(true);
      const text = container.textContent ?? '';
      for (const key of ['listedNotice', 'onceWarning', 'reactionNotice', 'report', 'block']) {
        expect(text, key).not.toContain(`Swipe.flash.viewer.${key}`);
      }
      expect(container.querySelector('fieldset')).toBeNull();
    });

    it('drops the image on pagehide and leaves on Escape, as the viewer does', async () => {
      await render(true);
      const assign = vi.fn();
      vi.stubGlobal('location', { ...window.location, assign, reload: vi.fn() });
      try {
        await act(async () => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        });
        expect(assign).toHaveBeenCalledWith('/en/deck');
        await act(async () => {
          window.dispatchEvent(new Event('pagehide'));
        });
        expect(container.querySelector('img')).toBeNull();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('says so when the file cannot be loaded', async () => {
      await render(false);
      await act(async () => {
        container.querySelector('img')!.dispatchEvent(new Event('error'));
      });
      expect(container.textContent).toContain('Swipe.flash.viewer.ownImageError');
      expect(container.querySelector('img')).toBeNull();
    });
  });

  it('shows closed state with ONCE warning and focused Open button', async () => {
    await act(async () => {
      root.render(
        <FlashViewer
          locale="en"
          flash={{
            id: '11111111-1111-4111-8111-111111111111',
            nickname: 'alex_90',
            verified: true,
            once: true,
            seen: false,
            fromMatch: true,
            mine: false,
          }}
          matchId="22222222-2222-4222-8222-222222222222"
          backHref="/en/deck"
        />,
      );
    });
    expect(container.textContent).toContain('Swipe.flash.viewer.onceWarning');
    const btn = container.querySelector('button[type="submit"]');
    expect(btn).not.toBeNull();
    expect(document.activeElement).toBe(btn);
  });

  it.each([
    ['4:3', 1600, 1200],
    ['9:16', 900, 1600],
    ['3:4', 900, 1200],
  ])(
    'shows a %s Flash in a 9:16 frame, cropped from the centre, with no bars',
    async (_n, w, h) => {
      openFlashMock.mockResolvedValueOnce({
        status: 'showing',
        opened: {
          token: 'a'.repeat(43),
          expiresIn: 60,
          width: w,
          height: h,
          once: false,
          myReaction: null,
        },
      });
      await act(async () => {
        root.render(
          <FlashViewer
            locale="en"
            flash={{
              id: '11111111-1111-4111-8111-111111111111',
              nickname: 'alex_90',
              verified: false,
              once: false,
              seen: false,
              fromMatch: true,
              mine: false,
            }}
            matchId="22222222-2222-4222-8222-222222222222"
            backHref="/en/deck"
          />,
        );
      });
      await act(async () => {
        container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
      });
      const frame = container.querySelector<HTMLElement>('img')!.parentElement!;
      expect(frame.style.aspectRatio.replaceAll(' ', '')).toBe('9/16');
    },
  );

  describe('the frame is sized to the room under the headers', () => {
    const observers: { callback: () => void; observed: Element[]; disconnect: () => void }[] = [];
    let innerHeight = 800;
    let navTop: number | null = null;
    let header: HTMLElement;
    let nav: HTMLElement | null = null;
    const removed: string[] = [];

    const rect = (top: number) =>
      ({ top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top }) as DOMRect;
    const frame = () => container.querySelector('img')!.parentElement!;
    const fit = () => frame().style.getPropertyValue('--flash-photo-max');

    async function show() {
      openFlashMock.mockResolvedValueOnce({
        status: 'showing',
        opened: {
          token: 'c'.repeat(43),
          expiresIn: 60,
          width: 900,
          height: 1600,
          once: true,
          myReaction: null,
        },
      });
      await act(async () => {
        root.render(
          <FlashViewer
            locale="en"
            flash={{
              id: '11111111-1111-4111-8111-111111111111',
              nickname: 'alex_90',
              verified: false,
              once: true,
              seen: false,
              fromMatch: false,
              mine: false,
            }}
            matchId={null}
            backHref="/en/deck"
          />,
        );
      });
      await act(async () => {
        container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
      });
    }

    beforeEach(() => {
      innerHeight = 800;
      navTop = null;
      observers.length = 0;
      removed.length = 0;
      vi.stubGlobal('innerHeight', innerHeight);
      Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => innerHeight });
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: HTMLElement,
      ) {
        const stage = container.querySelector('img')?.parentElement?.parentElement;
        if (this === stage) return rect(100);
        if (this === nav) return rect(navTop ?? 0);
        return rect(0);
      });
      vi.stubGlobal(
        'ResizeObserver',
        class {
          entry = { callback: () => {}, observed: [] as Element[], disconnect: () => {} };
          constructor(callback: () => void) {
            this.entry.callback = callback;
            this.entry.disconnect = () => removed.push('observer');
            observers.push(this.entry);
          }
          observe(element: Element) {
            this.entry.observed.push(element);
          }
          disconnect() {
            this.entry.disconnect();
          }
        },
      );
      const originalRemove = window.removeEventListener.bind(window);
      vi.spyOn(window, 'removeEventListener').mockImplementation(((
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | EventListenerOptions,
      ) => {
        removed.push(type);
        originalRemove(type, listener, options);
      }) as typeof window.removeEventListener);
      header = document.createElement('header');
      document.body.append(header);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      header.remove();
      nav?.remove();
      nav = null;
    });

    it('sets the height left under the headers, and again on a resize', async () => {
      await show();
      // 800 - 100 (where the photo starts) - 12 (the gap under it)
      expect(fit()).toBe('688px');
      innerHeight = 600;
      await act(async () => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(fit()).toBe('488px');
    });

    it('stops above a bar fixed to the bottom of the screen', async () => {
      nav = document.createElement('nav');
      nav.style.position = 'fixed';
      document.body.append(nav);
      navTop = 736;
      await show();
      expect(fit()).toBe('624px');
    });

    it('never squeezes the frame under 160 px', async () => {
      innerHeight = 200;
      await show();
      expect(fit()).toBe('160px');
    });

    it('measures again when a header changes height with no window resize, and lets go on unmount', async () => {
      await show();
      expect(observers).toHaveLength(1);
      expect(observers[0]!.observed).toContain(header);
      innerHeight = 500;
      await act(async () => observers[0]!.callback());
      expect(fit()).toBe('388px');
      await act(async () => root.unmount());
      expect(removed).toContain('resize');
      expect(removed).toContain('observer');
      root = createRoot(container);
    });

    it('works where ResizeObserver does not exist', async () => {
      vi.stubGlobal('ResizeObserver', undefined);
      await show();
      expect(fit()).toBe('688px');
    });
  });

  it('opens the image via POST action and drops it on pagehide', async () => {
    openFlashMock.mockResolvedValueOnce({
      status: 'showing',
      opened: {
        token: 'a'.repeat(43),
        expiresIn: 60,
        width: 800,
        height: 1000,
        once: false,
        myReaction: null,
      },
    });
    await act(async () => {
      root.render(
        <FlashViewer
          locale="en"
          flash={{
            id: '11111111-1111-4111-8111-111111111111',
            nickname: 'alex_90',
            verified: false,
            once: false,
            seen: false,
            fromMatch: true,
            mine: false,
          }}
          matchId="22222222-2222-4222-8222-222222222222"
          backHref="/en/deck"
        />,
      );
    });

    const btn = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await act(async () => {
      btn.click();
    });

    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toContain('/en/swipe/flash-file/');
    expect(container.textContent).toContain('Swipe.flash.viewer.reactionNotice');

    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(container.querySelector('img')).toBeNull();
  });

  it('sends reactions and match replies and closes subpanels on Escape', async () => {
    openFlashMock.mockResolvedValueOnce({
      status: 'showing',
      opened: {
        token: 'b'.repeat(43),
        expiresIn: 60,
        width: 800,
        height: 1000,
        once: false,
        myReaction: null,
      },
    });
    reactFlashMock.mockResolvedValueOnce({ ok: true });
    replyFlashMock.mockResolvedValueOnce({ ok: true });

    await act(async () => {
      root.render(
        <FlashViewer
          locale="en"
          flash={{
            id: '11111111-1111-4111-8111-111111111111',
            nickname: 'alex_90',
            verified: false,
            once: false,
            seen: false,
            fromMatch: true,
            mine: false,
          }}
          matchId="22222222-2222-4222-8222-222222222222"
          backHref="/en/deck"
          fileBaseHref="/en/flash-file"
          chatHref="/en/matches/22222222-2222-4222-8222-222222222222"
        />,
      );
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    });
    expect(container.querySelector('img')?.getAttribute('src')).toContain('/en/flash-file/');

    const heartBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Swipe.flash.viewers.reactions.HEART"]',
    )!;
    await act(async () => {
      heartBtn.click();
    });
    expect(reactFlashMock).toHaveBeenCalledWith(
      'en',
      '11111111-1111-4111-8111-111111111111',
      'HEART',
    );

    const blockToggle = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Swipe.flash.viewer.block',
    )!;
    await act(async () => {
      blockToggle.click();
    });
    expect(container.textContent).toContain('Swipe.flash.viewer.blockConfirm');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(container.textContent).not.toContain('Swipe.flash.viewer.blockConfirm');
  });

  it('Escape typed in a field or composed by an IME does not close the open panel', async () => {
    openFlashMock.mockResolvedValueOnce({
      status: 'showing',
      opened: {
        token: 'c'.repeat(43),
        expiresIn: 60,
        width: 800,
        height: 1000,
        once: false,
        myReaction: null,
      },
    });
    await act(async () => {
      root.render(
        <FlashViewer
          locale="en"
          flash={{
            id: '11111111-1111-4111-8111-111111111111',
            nickname: 'alex_90',
            verified: false,
            once: false,
            seen: false,
            fromMatch: true,
            mine: false,
          }}
          matchId="22222222-2222-4222-8222-222222222222"
          backHref="/en/deck"
          fileBaseHref="/en/flash-file"
        />,
      );
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    });
    const blockToggle = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Swipe.flash.viewer.block',
    )!;
    await act(async () => {
      blockToggle.click();
    });
    expect(container.textContent).toContain('Swipe.flash.viewer.blockConfirm');

    const field = document.createElement('textarea');
    container.appendChild(field);
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.textContent).toContain('Swipe.flash.viewer.blockConfirm');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true }));
    });
    expect(container.textContent).toContain('Swipe.flash.viewer.blockConfirm');

    // Outside a field it still closes the panel.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(container.textContent).not.toContain('Swipe.flash.viewer.blockConfirm');
  });
});
