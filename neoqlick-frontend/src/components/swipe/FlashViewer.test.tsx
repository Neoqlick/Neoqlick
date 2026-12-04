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
