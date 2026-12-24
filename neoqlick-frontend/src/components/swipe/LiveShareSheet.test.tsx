// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShareTarget } from '@/app/[locale]/swipe/live/actions';
import { LiveShareSheet } from './LiveShareSheet';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({ targets: vi.fn(), share: vi.fn() }));
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));
vi.mock('@/app/[locale]/swipe/live/actions', () => ({
  shareTargetsAction: () => api.targets(),
  shareLiveAction: (match: string, live: string) => api.share(match, live),
}));

const target = (n: number): ShareTarget => ({
  id: `m${n}`,
  nickname: `nick${n}`,
  verified: false,
  photoId: null,
});
const many = (count: number) => Array.from({ length: count }, (_, index) => target(index + 1));

let container: HTMLDivElement;
let root: Root;

async function show(items: ShareTarget[] | 'fail') {
  api.targets.mockResolvedValue(items === 'fail' ? { ok: false } : { ok: true, items });
  await act(async () => {
    root.render(<LiveShareSheet locale="en" liveId="L1" blur={false} />);
  });
}
const rows = () => [...container.querySelectorAll('li')];
const sendOf = (n: number) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label$='{"nickname":"nick${n}"}']`)!;
const more = () =>
  [...container.querySelectorAll('button')].find((b) => b.textContent === 'showMore');

beforeEach(() => {
  api.targets.mockReset();
  api.share.mockReset().mockResolvedValue({ ok: true });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('the share sheet of a Live', () => {
  it('says "No matches yet" when there are none, and nothing else', async () => {
    await show([]);
    expect(container.textContent).toBe('empty');
    expect(container.querySelector('button')).toBeNull();
  });

  it('says it could not load them, as an alert, and shows no list', async () => {
    await show('fail');
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('loadError');
    expect(container.querySelector('ul')).toBeNull();
  });

  it('shows 30 matches at a time, each named by who it sends to, and more on "Show more"', async () => {
    await show(many(70));
    expect(rows()).toHaveLength(30);
    expect(sendOf(1).getAttribute('aria-label')).toBe('sendTo {"nickname":"nick1"}');
    await act(async () => more()!.click());
    expect(rows()).toHaveLength(60);
    await act(async () => more()!.click());
    expect(rows()).toHaveLength(70);
    expect(more()).toBeUndefined();
    expect(rows().map((row) => row.textContent)).toEqual(
      many(70).map((one) => expect.stringContaining(one.nickname)),
    );
  });

  it('has no "Show more" for 30 matches or fewer', async () => {
    await show(many(30));
    expect(rows()).toHaveLength(30);
    expect(more()).toBeUndefined();
  });

  it('sends the Live to that match, and "Send" turns into "Sent" and stays', async () => {
    await show(many(2));
    await act(async () => sendOf(1).click());
    expect(api.share).toHaveBeenCalledWith('m1', 'L1');
    const sent = container.querySelector<HTMLButtonElement>(
      `button[aria-label='sentTo {"nickname":"nick1"}']`,
    )!;
    expect(sent.textContent).toBe('sent');
    // Not `disabled`: the focus stays on it.
    expect(sent.getAttribute('aria-disabled')).toBe('true');
    expect(sent.disabled).toBe(false);
    // The other match is still to send, and the first is not sent again.
    expect(sendOf(2).textContent).toBe('send');
    await act(async () => sent.click());
    expect(api.share).toHaveBeenCalledTimes(1);
  });

  it('sends once for a double tap, also while the answer has not come', async () => {
    await show(many(1));
    let answer: (value: { ok: boolean }) => void = () => {};
    api.share.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const button = sendOf(1);
    await act(async () => {
      button.click();
      button.click();
    });
    expect(api.share).toHaveBeenCalledTimes(1);
    await act(async () => answer({ ok: true }));
    expect(api.share).toHaveBeenCalledTimes(1);
  });

  it('says on that row that it was not sent, and it can be tried again', async () => {
    await show(many(2));
    api.share.mockResolvedValueOnce({ ok: false });
    await act(async () => sendOf(1).click());
    const alerts = container.querySelectorAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.textContent).toBe('sendError');
    expect(rows()[0]!.contains(alerts[0]!)).toBe(true);
    expect(sendOf(1).textContent).toBe('send');
    await act(async () => sendOf(1).click());
    expect(api.share).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(sendOf(1).getAttribute('aria-label')).toBe('sentTo {"nickname":"nick1"}');
    expect(sendOf(1).getAttribute('aria-disabled')).toBe('true');
  });

  it('treats a call that throws as a failure of that row, not of the sheet', async () => {
    await show(many(1));
    api.share.mockRejectedValueOnce(new Error('network'));
    await act(async () => sendOf(1).click());
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('sendError');
    expect(rows()).toHaveLength(1);
  });
});
