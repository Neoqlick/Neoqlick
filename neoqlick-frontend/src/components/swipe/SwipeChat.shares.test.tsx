// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SwipeMessage, SwipeShareCard } from '@/lib/api/swipe';
import { POLL_MS } from './logic';
import { SwipeChat } from './SwipeChat';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
}));
vi.mock('@/i18n/navigation', () => ({ useRouter: () => router }));

type Loaded =
  { ok: true; items: SwipeMessage[]; cards?: SwipeShareCard[] } | { ok: false; gone: boolean };

const message = (id: string, minute: number, extra: Partial<SwipeMessage> = {}): SwipeMessage => ({
  id,
  mine: false,
  text: `text ${id}`,
  createdAt: `2026-12-24T10:0${minute}:00.000Z`,
  ...extra,
});
const share = message('s1', 2, { text: '', liveShare: true });
const live: SwipeShareCard = {
  messageId: 's1',
  state: 'live',
  live: {
    id: 'L1',
    title: 'Late night',
    host: { nickname: 'ana_88', verified: true, photoId: 'p1' },
  },
};
const ended: SwipeShareCard = {
  messageId: 's1',
  state: 'ended',
  live: { host: { nickname: 'ana_88' } },
};
const unavailable: SwipeShareCard = { messageId: 's1', state: 'unavailable' };

let container: HTMLDivElement;
let root: Root;
const scroll = vi.fn();

async function show(props: {
  initial?: SwipeMessage[];
  initialCards?: SwipeShareCard[];
  load?: (matchId: string, after?: string) => Promise<Loaded>;
}) {
  const load = props.load ?? (async () => ({ ok: true as const, items: [] }));
  await act(async () => {
    root.render(
      <SwipeChat
        locale="en"
        matchId="m1"
        nickname="ben"
        bio={null}
        verified={false}
        initial={props.initial ?? [message('a', 1), share]}
        initialCards={props.initialCards}
        loadAction={load}
        sendAction={vi.fn()}
        endAction={vi.fn()}
        reportAction={vi.fn()}
      />,
    );
  });
  return load;
}
const poll = () => act(async () => void (await vi.advanceTimersByTimeAsync(POLL_MS + 10)));
const bubbles = () => [...container.querySelectorAll('ol > li')];
const cardLink = () => container.querySelector<HTMLAnchorElement>('ol a[href*="/live/"]');
const listText = () => container.querySelector('ol')!.textContent;

beforeEach(() => {
  vi.useFakeTimers();
  router.push.mockReset();
  router.refresh.mockReset();
  scroll.mockReset();
  Element.prototype.scrollIntoView = scroll;
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('a Live shared in a chat', () => {
  it('is its card, not an empty bubble: one link named by who is live, a full page load', async () => {
    await show({ initialCards: [live] });
    const link = cardLink()!;
    expect(link.getAttribute('href')).toBe('/en/live/L1');
    expect(link.getAttribute('aria-label')).toBe('Swipe.chat.liveCard.by {"nickname":"ana_88"}');
    expect(link.textContent).toContain('ana_88');
    expect(link.textContent).toContain('Late night');
    expect(container.querySelectorAll('ol a[href*="/live/"]')).toHaveLength(1);
    // A plain message is still a bubble, and the share has none of its own.
    expect(bubbles()[0]!.textContent).toContain('text a');
    expect(bubbles()[1]!.querySelector('[class*="bubble"]')).toBeNull();
  });

  it('is plain text with no link once it ended, and says so', async () => {
    await show({ initialCards: [ended] });
    expect(cardLink()).toBeNull();
    expect(listText()).toContain('ana_88');
    expect(listText()).toContain('Swipe.chat.liveCard.ended');
  });

  it('is "not available" with no name and no link when it is, or has no card at all', async () => {
    for (const cards of [[unavailable], [], undefined]) {
      await show({ initialCards: cards });
      expect(cardLink()).toBeNull();
      expect(listText()).toContain('Swipe.chat.liveCard.unavailable');
      expect(listText()).not.toContain('ana_88');
    }
  });

  it('learns on the next read that it ended, with no refresh of the page and no scroll', async () => {
    const load = await show({
      initialCards: [live],
      load: async () => ({ ok: true, items: [], cards: [ended] }),
    });
    expect(cardLink()).not.toBeNull();
    const scrolled = scroll.mock.calls.length;
    await poll();
    expect(load).toBeDefined();
    expect(cardLink()).toBeNull();
    expect(listText()).toContain('Swipe.chat.liveCard.ended');
    expect(router.refresh).not.toHaveBeenCalled();
    expect(scroll.mock.calls.length).toBe(scrolled);
    expect(bubbles()).toHaveLength(2);
  });

  it('asks after the last message, and takes the cards of a read that brings no message', async () => {
    const calls: (string | undefined)[] = [];
    await show({
      initialCards: [live],
      load: async (_match, after) => {
        calls.push(after);
        return { ok: true, items: [], cards: [ended] };
      },
    });
    await poll();
    expect(calls).toEqual([share.createdAt]);
  });

  it('keeps what is on screen when a read fails or an older API sends no cards', async () => {
    let answer: Loaded = { ok: false, gone: false };
    await show({ initialCards: [live], load: async () => answer });
    await poll();
    expect(cardLink()).not.toBeNull();
    answer = { ok: true, items: [] };
    await poll();
    expect(cardLink()).not.toBeNull();
    answer = {
      ok: true,
      items: [],
      cards: [{ ...live, live: { ...live.live, title: 'New title' } }],
    };
    await poll();
    expect(listText()).toContain('New title');
  });

  it('gives a new share its card when it arrives, and refreshes the list beside the chat once', async () => {
    const second = message('s2', 3, { text: '', liveShare: true });
    let answer: Loaded = { ok: true, items: [] };
    await show({ initial: [message('a', 1)], load: async () => answer });
    answer = {
      ok: true,
      items: [second],
      cards: [{ ...live, messageId: 's2', live: { ...live.live, id: 'L2' } }],
    };
    await poll();
    expect(cardLink()!.getAttribute('href')).toBe('/en/live/L2');
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });
});
