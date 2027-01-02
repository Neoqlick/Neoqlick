// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveCard } from '@/lib/api/swipe-social';
import { LIVE_POLL_MS } from '@/lib/swipe-live';
import { LiveDirectory } from './LiveDirectory';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: { count?: number }) =>
    values?.count === undefined ? key : `${key}:${values.count}`,
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const card = (viewerCount: number): LiveCard => ({
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Hello',
  audience: 'DECK',
  viewerCount,
  startedAt: '2026-12-02T18:00:00.000Z',
  fromMatch: false,
  mine: false,
  host: { nickname: 'Luna_22', verified: true, photoId: null },
});

let host: HTMLElement;
let root: Root;
let visible: DocumentVisibilityState;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  visible = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const show = (refreshAction: () => Promise<{ ok: true; items: LiveCard[] } | { ok: false }>) =>
  act(async () =>
    root.render(
      <LiveDirectory locale="en" initial={[card(1)]} blur={false} refreshAction={refreshAction} />,
    ),
  );

describe('the way to the recordings', () => {
  const link = () => host.querySelector<HTMLAnchorElement>('a[href="/swipe/recordings"]');

  it('is a quiet link under the lead for a person who has recordings, and for nobody else', async () => {
    await show(vi.fn());
    expect(link()).toBeNull();
    await act(async () =>
      root.render(
        <LiveDirectory
          locale="en"
          initial={[card(1)]}
          blur={false}
          refreshAction={vi.fn()}
          hasRecordings
        />,
      ),
    );
    expect(link()!.textContent).toBe('recording.link');
    // Under the lead, not among the buttons.
    expect(link()!.previousElementSibling!.textContent).toBe('lead');
  });
});

describe('the list of Lives keeps its viewer counts fresh', () => {
  it('asks every three seconds, and not while the page is hidden', async () => {
    const refresh = vi.fn(async () => ({ ok: true as const, items: [card(5)] }));
    await show(refresh);
    expect(host.textContent).toContain('viewersCount:1');
    expect(LIVE_POLL_MS).toBe(3_000);
    await wait(LIVE_POLL_MS);
    expect(host.textContent).toContain('viewersCount:5');
    visible = 'hidden';
    await wait(LIVE_POLL_MS * 5);
    expect(refresh).toHaveBeenCalledTimes(1);
    // Back on the page: at once.
    visible = 'visible';
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('never has two questions in the air, and goes on after one that failed', async () => {
    let fail = (_error: Error) => {};
    const refresh = vi
      .fn(async () => ({ ok: true as const, items: [card(9)] }))
      .mockImplementationOnce(() => new Promise<never>((_resolve, reject) => (fail = reject)));
    await show(refresh);
    await wait(LIVE_POLL_MS * 4);
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => fail(new Error('offline')));
    await wait(LIVE_POLL_MS);
    expect(host.textContent).toContain('viewersCount:9');
  });
});

describe('a card of a Live with and without a title', () => {
  const link = 'a[href="/swipe/live/11111111-1111-4111-8111-111111111111"]';

  it('shows the nickname and LIVE and no empty line when there is no title', async () => {
    await act(async () =>
      root.render(
        <LiveDirectory
          locale="en"
          initial={[{ ...card(1), title: '' }]}
          blur={false}
          refreshAction={vi.fn()}
        />,
      ),
    );
    const body = host.querySelector(link)!;
    expect(body.textContent).toContain('Luna_22');
    expect(body.textContent).toContain('liveBadge');
    expect(body.querySelectorAll('p')).toHaveLength(0);
  });

  it('draws a title as a line of its own', async () => {
    await show(vi.fn());
    expect(host.querySelector(`${link} p`)!.textContent).toBe('Hello');
  });
});
