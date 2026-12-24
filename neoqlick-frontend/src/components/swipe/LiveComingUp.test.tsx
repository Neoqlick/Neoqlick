// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveScheduleCard } from '@/lib/api/swipe-social';
import { LiveComingUp } from './LiveComingUp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));

const NOW = Date.parse('2026-12-30T18:00:00.000Z');
const card = (n: number, extra: Partial<LiveScheduleCard> = {}): LiveScheduleCard => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  title: n === 1 ? 'Late show' : '',
  startsAt: new Date(NOW + n * 3_600_000).toISOString(),
  host: { nickname: `host${n}`, verified: n === 1, photoId: null },
  reminded: false,
  ...extra,
});

let container: HTMLDivElement;
let root: Root;
const reminder = vi.fn();
const more = vi.fn();

type Props = Partial<React.ComponentProps<typeof LiveComingUp>>;
async function show(props: Props = {}) {
  await act(async () => {
    root.render(
      <LiveComingUp
        locale="en"
        initial={{ items: [card(1), card(2)], next: null }}
        moreAction={more}
        reminderAction={reminder}
        {...props}
      />,
    );
  });
}
const remindOf = (n: number) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label*="host${n}"]`)!;
const click = (el: HTMLElement) =>
  act(async () => {
    el.click();
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(NOW);
  reminder.mockReset().mockResolvedValue({ ok: true });
  more.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('Coming up', () => {
  it('is not there at all without cards, not even an empty box or a title', async () => {
    await show({ initial: { items: [], next: null } });
    expect(container.innerHTML).toBe('');
    await show({ initial: { items: [], next: 'c1' } });
    expect(container.innerHTML).toBe('');
  });

  it('shows each card with the host as a link, the badge, the title and the time', async () => {
    await show();
    expect(container.querySelector('h2')?.textContent).toBe('schedule.comingUp');
    const cards = [...container.querySelectorAll('li')];
    expect(cards).toHaveLength(2);
    expect(cards[0]!.querySelector('a')?.getAttribute('href')).toContain('host1');
    expect(cards[0]!.textContent).toContain('Late show');
    expect(cards[0]!.querySelector('[title="verified"]')).not.toBeNull();
    expect(cards[1]!.querySelector('[title="verified"]')).toBeNull();
    const time = cards[0]!.querySelector('time')!;
    expect(time.getAttribute('datetime')).toBe(card(1).startsAt);
    expect(time.textContent).not.toBe('');
  });

  it('writes no hour on the server, so that none is a flash of the wrong one', () => {
    const html = renderToString(
      <LiveComingUp
        locale="en"
        initial={{ items: [card(1)], next: null }}
        moreAction={more}
        reminderAction={reminder}
      />,
    );
    expect(html).toContain('<time');
    expect(html).toMatch(/<time[^>]*><\/time>/);
    expect(html).not.toContain('schedule.startingSoon');
  });

  it('turns the time that passes into "Starting soon" by itself, with no poll', async () => {
    await show();
    expect(container.textContent).not.toContain('schedule.startingSoon');
    await act(async () => {
      vi.advanceTimersByTime(3_600_000 + 100);
    });
    const first = container.querySelector('li')!;
    expect(first.querySelector('time')!.textContent).toBe('schedule.startingSoon');
    // The second one, an hour later, still has its hour.
    expect(container.querySelectorAll('li')[1]!.querySelector('time')!.textContent).not.toBe(
      'schedule.startingSoon',
    );
    await act(async () => {
      vi.advanceTimersByTime(3_600_000);
    });
    expect(container.querySelectorAll('li')[1]!.querySelector('time')!.textContent).toBe(
      'schedule.startingSoon',
    );
    expect(more).not.toHaveBeenCalled();
  });

  it('answers "Remind me" at once, a toggle named by host and time', async () => {
    let answer: (value: { ok: true }) => void = () => {};
    reminder.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    await show();
    const button = remindOf(1);
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(button.getAttribute('aria-label')).toContain('"name":"host1"');
    expect(button.textContent).toBe('schedule.remindMe');
    await click(button);
    // Before the server has answered.
    expect(remindOf(1).getAttribute('aria-pressed')).toBe('true');
    expect(remindOf(1).textContent).toBe('schedule.reminderOn');
    expect(container.querySelector('output')?.textContent).toBe('schedule.reminderOn');
    expect(reminder).toHaveBeenCalledWith(card(1).id, true);
    await act(async () => answer({ ok: true }));
    expect(remindOf(1).getAttribute('aria-pressed')).toBe('true');
    // The other one is not touched.
    expect(remindOf(2).getAttribute('aria-pressed')).toBe('false');
  });

  it('takes the reminder back when it is pressed again', async () => {
    await show({ initial: { items: [card(1, { reminded: true })], next: null } });
    expect(remindOf(1).getAttribute('aria-pressed')).toBe('true');
    await click(remindOf(1));
    expect(remindOf(1).getAttribute('aria-pressed')).toBe('false');
    expect(reminder).toHaveBeenCalledWith(card(1).id, false);
  });

  it('goes back when the server refuses, or when the network drops', async () => {
    await show();
    reminder.mockResolvedValueOnce({ ok: false, gone: false });
    await click(remindOf(1));
    expect(remindOf(1).getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelector('output')?.textContent).toBe('');
    // Said where it is seen and heard, not in silence.
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('errors.generic');
    reminder.mockRejectedValueOnce(new TypeError('fetch failed'));
    await click(remindOf(2));
    expect(remindOf(2).getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('errors.generic');
    // The next press takes it away until it fails again.
    await click(remindOf(1));
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('removes the card that is gone, and the whole section with the last one', async () => {
    await show({ initial: { items: [card(1)], next: null } });
    reminder.mockResolvedValueOnce({ ok: false, gone: true });
    await click(remindOf(1));
    expect(container.innerHTML).toBe('');
  });

  it('asks one answer at a time for each card', async () => {
    reminder.mockImplementation(() => new Promise(() => {}));
    await show();
    await click(remindOf(1));
    await click(remindOf(1));
    expect(reminder).toHaveBeenCalledTimes(1);
  });

  it('shows more cards, and looks on past pages that come empty, but not for ever', async () => {
    more
      .mockResolvedValueOnce({ ok: true, items: [], next: 'b' })
      .mockResolvedValueOnce({ ok: true, items: [card(3)], next: null });
    await show({ initial: { items: [card(1)], next: 'a' } });
    const button = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'share.showMore',
    )!;
    await click(button);
    expect(more.mock.calls).toEqual([['a'], ['b']]);
    expect(container.querySelectorAll('li')).toHaveLength(2);
    expect(
      [...container.querySelectorAll('button')].some((b) => b.textContent === 'share.showMore'),
    ).toBe(false);
  });

  it('stops looking after five pages that come empty', async () => {
    more.mockResolvedValue({ ok: true, items: [], next: 'again' });
    await show({ initial: { items: [card(1)], next: 'a' } });
    await click(
      [...container.querySelectorAll('button')].find((b) => b.textContent === 'share.showMore')!,
    );
    expect(more).toHaveBeenCalledTimes(5);
  });

  it('says so when a page of more cards fails, and can be asked again', async () => {
    more.mockRejectedValueOnce(new TypeError('fetch failed'));
    await show({ initial: { items: [card(1)], next: 'a' } });
    const ask = () =>
      click(
        [...container.querySelectorAll('button')].find((b) => b.textContent === 'share.showMore')!,
      );
    await ask();
    expect(container.textContent).toContain('errors.generic');
    more.mockResolvedValueOnce({ ok: true, items: [card(2)], next: null });
    await ask();
    expect(container.querySelectorAll('li')).toHaveLength(2);
    expect(container.textContent).not.toContain('errors.generic');
  });
});
