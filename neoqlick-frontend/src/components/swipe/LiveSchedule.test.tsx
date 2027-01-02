// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSchedule } from '@/lib/api/swipe-social';
import { LiveScheduleSheet, type ScheduleApi } from './LiveScheduleSheet';
import { LiveStudio } from './LiveStudio';

process.env.TZ = 'Europe/Madrid';

/*
 * "Schedule a Live": the sheet of the host's own, and "More" that opens it. The words are the keys.
 */
vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    values ? `${namespace}.${key} ${JSON.stringify(values)}` : `${namespace}.${key}`,
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, prefetch: _prefetch, ...rest }: Record<string, unknown>) => (
    <a href={href as string} {...rest}>
      {children as React.ReactNode}
    </a>
  ),
}));
vi.mock('@/lib/live-media', () => ({
  broadcastLive: () => ({
    close: vi.fn(),
    replaceVideo: vi.fn(async () => {}),
    applyOff: vi.fn(async () => {}),
    sync: vi.fn(),
  }),
  watchLive: () => ({}),
  soundRefused: () => false,
}));

class FakeSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  readyState = 1;
  send() {}
  close() {
    this.readyState = 3;
  }
}

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const at = (iso: string): LiveSchedule['startsAt'] => iso;
const mine = (id: string, title: string, startsAt: string): LiveSchedule => ({
  id,
  title,
  startsAt: at(startsAt),
});

const api = {
  mine: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
};
const scheduleApi = api as unknown as ScheduleApi;

let host: HTMLElement;
let root: Root;
const NOW = Date.parse('2026-12-30T10:00:00.000Z');

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  vi.stubGlobal('WebSocket', FakeSocket);
  Object.defineProperty(HTMLMediaElement.prototype, 'play', {
    configurable: true,
    value: vi.fn().mockResolvedValue(undefined),
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    writable: true,
    value: null,
  });
  const track = { stop: vi.fn(), enabled: true, kind: 'video', readyState: 'live' };
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => ({
        getTracks: () => [track],
        getVideoTracks: () => [track],
        getAudioTracks: () => [],
      })),
    },
  });
  api.mine.mockReset().mockResolvedValue({ ok: true, items: [], next: null });
  api.create.mockReset();
  api.update.mockReset();
  api.remove.mockReset().mockResolvedValue({ ok: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const byName = (name: string, within: ParentNode = host) =>
  [...within.querySelectorAll<HTMLElement>('button, a')].find((item) =>
    (item.getAttribute('aria-label') ?? item.textContent)?.startsWith(`Swipe.live.${name}`),
  );
const press = (element: HTMLElement | undefined) =>
  act(async () => {
    element!.focus();
    element!.click();
  });
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const dialog = () => host.querySelector('dialog')!;
const when = () => dialog().querySelector<HTMLInputElement>('input[type="datetime-local"]')!;
const title = () => dialog().querySelector<HTMLInputElement>('input:not([type])')!;
const stored = () => dialog().querySelector('output')!.textContent;
const submit = () => dialog().querySelector<HTMLButtonElement>('button[type="submit"]')!;

async function sheet(close = vi.fn()) {
  await act(async () =>
    root.render(<LiveScheduleSheet locale="en" api={scheduleApi} onClose={close} />),
  );
  return close;
}

describe('the "Schedule a Live" sheet', () => {
  it('with none of the host’s own has only the two lines and the button', async () => {
    await sheet();
    expect(dialog().querySelector('ul')).toBeNull();
    expect(title()).not.toBeNull();
    expect(when()).not.toBeNull();
    expect(submit().textContent).toBe('Swipe.live.schedule.schedule');
    expect(submit().disabled).toBe(true);
  });

  it('shows the host’s own, soonest first, each with one "…" and no other button', async () => {
    api.mine.mockResolvedValue({
      ok: true,
      items: [
        mine(ID_B, '', '2027-01-02T20:00:00.000Z'),
        mine(ID_A, 'Late show', '2027-01-01T20:00:00.000Z'),
      ],
      next: null,
    });
    await sheet();
    const rows = [...dialog().querySelectorAll('li')];
    expect(rows.map((row) => row.querySelector('time')?.getAttribute('datetime'))).toEqual([
      '2027-01-01T20:00:00.000Z',
      '2027-01-02T20:00:00.000Z',
    ]);
    expect(rows[0]!.textContent).toContain('Late show');
    // The title over the time, with no separator hanging between them; without a title, the time.
    expect(rows[0]!.textContent).not.toContain('·');
    expect(rows[0]!.querySelectorAll('span > span')).toHaveLength(1);
    expect(rows[1]!.querySelectorAll('span > span')).toHaveLength(0);
    expect(rows[1]!.querySelector('time')!.textContent).not.toBe('');
    expect(rows[0]!.querySelectorAll('button')).toHaveLength(1);
    expect(rows[0]!.querySelector('button')!.getAttribute('aria-expanded')).toBe('false');
  });

  it('saves the instant the picker means in the host’s zone, and lists it', async () => {
    api.create.mockImplementation(async (_l: string, input: { startsAt: string }) => ({
      ok: true,
      item: mine(ID_A, 'Hola', input.startsAt),
    }));
    await sheet();
    await type(title(), '  Hola ');
    await type(when(), '2026-12-31T21:30');
    expect(submit().disabled).toBe(false);
    await press(submit());
    // 21:30 in Madrid in winter is 20:30 UTC.
    expect(api.create).toHaveBeenCalledWith('en', {
      title: 'Hola',
      startsAt: '2026-12-31T20:30:00.000Z',
    });
    expect(dialog().querySelectorAll('li')).toHaveLength(1);
    expect(when().value).toBe('');
    expect(title().value).toBe('');
  });

  it('brings the new row into sight, with the lines clean again and the button still there', async () => {
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scroll,
    });
    api.mine.mockResolvedValue({
      ok: true,
      items: Array.from({ length: 50 }, (_, n) =>
        mine(
          `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
          '',
          `2027-02-${String((n % 27) + 1).padStart(2, '0')}T20:00:00.000Z`,
        ),
      ),
      next: null,
    });
    api.create.mockImplementation(async (_l: string, input: { startsAt: string }) => ({
      ok: true,
      item: mine(ID_A, 'New one', input.startsAt),
    }));
    await sheet();
    await type(title(), 'New one');
    await type(when(), '2027-01-05T21:30');
    await press(submit());
    expect(dialog().querySelectorAll('li')).toHaveLength(51);
    const row = dialog().querySelector(`#schedule-row-${ID_A}`)!;
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.contexts[0]).toBe(row);
    // The new row is the first (soonest); the list has a height of its own, the form is after it.
    expect(dialog().querySelector('ul')!.firstElementChild).toBe(row);
    expect(title().value).toBe('');
    expect(submit()).not.toBeNull();
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  });

  it('shows under the picker the time that will be stored, also for an hour that does not exist', async () => {
    vi.setSystemTime(Date.parse('2027-03-01T10:00:00.000Z'));
    await sheet();
    await type(when(), '2027-03-28T02:30');
    // That hour does not exist in Madrid: the clock goes from 02:00 to 03:00.
    expect(stored()).toContain('03:30');
    expect(stored()).toContain('CEST');
    expect(stored()).toContain('schedule.storedAs');
  });

  it('shows, for an hour that happens twice, its first with the zone that tells which', async () => {
    vi.setSystemTime(Date.parse('2026-10-01T10:00:00.000Z'));
    await sheet();
    await type(when(), '2026-10-25T02:30');
    expect(stored()).toContain('CEST');
    await press(submit());
    expect(api.create).toHaveBeenCalledWith('en', { startsAt: '2026-10-25T00:30:00.000Z' });
  });

  it('refuses a time out of range before asking, and says so under the picker', async () => {
    await sheet();
    await type(when(), '2026-12-30T11:02');
    expect(submit().disabled).toBe(true);
    expect(stored()).toContain('schedule.timeRange');
    await type(when(), '2029-01-01T11:00');
    expect(submit().disabled).toBe(true);
    expect(api.create).not.toHaveBeenCalled();
  });

  it('says what the API refused, keeps what was typed, and lets the host try again', async () => {
    api.create.mockResolvedValueOnce({ ok: false, field: 'title', message: 'refused' });
    await sheet();
    await type(title(), 'bad');
    await type(when(), '2026-12-31T21:30');
    await press(submit());
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe('refused');
    expect(title().value).toBe('bad');
    api.create.mockRejectedValueOnce(new TypeError('fetch failed'));
    await press(submit());
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe('Swipe.live.errors.generic');
    expect(submit().disabled).toBe(false);
  });

  it('changes one of the own: "…" opens Change and Cancel, Change fills the lines and saves', async () => {
    api.mine.mockResolvedValue({
      ok: true,
      items: [mine(ID_A, 'Late show', '2027-01-01T20:00:00.000Z')],
      next: null,
    });
    api.update.mockImplementation(
      async (_l: string, id: string, input: { startsAt: string; title: string }) => ({
        ok: true,
        item: mine(id, input.title, input.startsAt),
      }),
    );
    await sheet();
    await press(dialog().querySelector<HTMLElement>('li button')!);
    const options = [...dialog().querySelectorAll('li button')].map(
      (b) => (b.getAttribute('aria-label') ?? '').split(' ')[0],
    );
    expect(options.join(' ')).toContain('Swipe.live.schedule.changeNamed');
    expect(options.join(' ')).toContain('Swipe.live.schedule.cancelNamed');
    await press(byName('schedule.changeNamed', dialog()));
    // Only the two lines and the two buttons, and the sheet says it is a change.
    expect(dialog().querySelector('ul')).toBeNull();
    expect(dialog().querySelector('[aria-expanded]')).toBeNull();
    expect(dialog().querySelector('h2')?.textContent).toBe('Swipe.live.schedule.changeTitle');
    expect(
      [...dialog().querySelectorAll('button')].map((b) => b.textContent).filter(Boolean),
    ).toEqual(['Swipe.live.schedule.save', 'Swipe.live.schedule.back']);
    expect(title().value).toBe('Late show');
    expect(when().value).toBe('2027-01-01T21:00');
    expect(submit().textContent).toBe('Swipe.live.schedule.save');
    await type(when(), '2027-01-01T22:00');
    await press(submit());
    expect(api.update).toHaveBeenCalledWith('en', ID_A, {
      title: 'Late show',
      startsAt: '2027-01-01T21:00:00.000Z',
    });
    expect(dialog().querySelectorAll('li')).toHaveLength(1);
    expect(submit().textContent).toBe('Swipe.live.schedule.schedule');
    // The list is back and the focus is on that row's "…".
    expect(document.activeElement).toBe(dialog().querySelector('li button'));
  });

  it('leaves a change with "Back": nothing is saved and the focus goes back to that row', async () => {
    api.mine.mockResolvedValue({
      ok: true,
      items: [mine(ID_A, 'Late show', '2027-01-01T20:00:00.000Z')],
      next: null,
    });
    await sheet();
    await press(dialog().querySelector<HTMLElement>('li button')!);
    await press(byName('schedule.changeNamed', dialog()));
    await press(byName('schedule.back', dialog()));
    expect(api.update).not.toHaveBeenCalled();
    expect(dialog().querySelectorAll('li')).toHaveLength(1);
    expect(document.activeElement).toBe(dialog().querySelector('li button'));
    expect(title().value).toBe('');
    // "Cancel" names what it does, and is not in the change.
    await press(dialog().querySelector<HTMLElement>('li button')!);
    expect(byName('schedule.cancelNamed', dialog())!.textContent).toBe(
      'Swipe.live.schedule.cancelLive',
    );
  });

  it('forgets a schedule that already started when the change answers that it is gone', async () => {
    api.mine.mockResolvedValue({
      ok: true,
      items: [mine(ID_A, '', '2027-01-01T20:00:00.000Z')],
      next: null,
    });
    api.update.mockResolvedValue({ ok: false, gone: true, message: 'gone' });
    await sheet();
    await press(dialog().querySelector<HTMLElement>('li button')!);
    await press(byName('schedule.changeNamed', dialog()));
    await press(submit());
    expect(dialog().querySelector('li')).toBeNull();
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe('gone');
  });

  it('cancels one of the own, and keeps it when the cancel is lost', async () => {
    api.mine.mockResolvedValue({
      ok: true,
      items: [mine(ID_A, '', '2027-01-01T20:00:00.000Z')],
      next: null,
    });
    await sheet();
    api.remove.mockRejectedValueOnce(new TypeError('fetch failed'));
    await press(dialog().querySelector<HTMLElement>('li button')!);
    await press(byName('schedule.cancelNamed', dialog()));
    expect(dialog().querySelectorAll('li')).toHaveLength(1);
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe('Swipe.live.errors.generic');
    await press(dialog().querySelector<HTMLElement>('li button')!);
    await press(byName('schedule.cancelNamed', dialog()));
    expect(api.remove).toHaveBeenLastCalledWith(ID_A);
    expect(dialog().querySelector('li')).toBeNull();
  });

  it('does not repeat a row that a later page brings again', async () => {
    api.mine
      .mockResolvedValueOnce({
        ok: true,
        items: [mine(ID_A, '', '2027-01-01T20:00:00.000Z')],
        next: 'c1',
      })
      .mockResolvedValueOnce({
        ok: true,
        items: [
          mine(ID_A, '', '2027-01-01T20:00:00.000Z'),
          mine(ID_B, '', '2027-01-03T20:00:00.000Z'),
        ],
        next: null,
      });
    await sheet();
    await press(byName('share.showMore', dialog()));
    expect(dialog().querySelectorAll('li')).toHaveLength(2);
  });

  it('keeps a row that was just made when a slow first answer comes after it', async () => {
    let answer: (value: unknown) => void = () => {};
    api.mine.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    api.create.mockImplementation(async (_l: string, input: { startsAt: string }) => ({
      ok: true,
      item: mine(ID_A, 'Made', input.startsAt),
    }));
    await sheet();
    await type(when(), '2026-12-31T21:30');
    await press(submit());
    expect(dialog().querySelectorAll('li')).toHaveLength(1);
    await act(async () =>
      answer({ ok: true, items: [mine(ID_B, '', '2027-01-03T20:00:00.000Z')], next: null }),
    );
    expect(dialog().querySelectorAll('li')).toHaveLength(2);
    expect(dialog().textContent).toContain('Made');
  });

  it('says so when the own list cannot be read, instead of looking as if there were none', async () => {
    api.mine.mockResolvedValueOnce({ ok: false });
    await sheet();
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe('Swipe.live.errors.generic');
    expect(submit()).not.toBeNull();
  });

  it('says so when the own list never arrives (the network drops)', async () => {
    api.mine.mockRejectedValueOnce(new TypeError('fetch failed'));
    await sheet();
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe('Swipe.live.errors.generic');
  });

  it('saves a change of the title alone without the time, also with the time already past', async () => {
    vi.setSystemTime(Date.parse('2027-01-01T21:00:00.000Z'));
    api.mine.mockResolvedValue({
      ok: true,
      items: [mine(ID_A, 'Late show', '2027-01-01T20:58:00.000Z')],
      next: null,
    });
    api.update.mockImplementation(async (_l: string, id: string, input: { title: string }) => ({
      ok: true,
      item: mine(id, input.title, '2027-01-01T20:58:00.000Z'),
    }));
    await sheet();
    await press(dialog().querySelector<HTMLElement>('li button')!);
    await press(byName('schedule.changeNamed', dialog()));
    expect(submit().disabled).toBe(false);
    expect(dialog().textContent).not.toContain('schedule.timeRange');
    await type(title(), 'Renamed');
    await press(submit());
    expect(api.update).toHaveBeenCalledWith('en', ID_A, { title: 'Renamed' });
  });

  it('shows the hour that is kept when it is the second of two repeated ones', async () => {
    // 01:30 UTC is the second 02:30 of that night in Madrid: the field shows it as the first one.
    const second = '2027-10-31T01:30:00.000Z';
    api.mine.mockResolvedValue({ ok: true, items: [mine(ID_A, '', second)], next: null });
    await sheet();
    await press(dialog().querySelector<HTMLElement>('li button')!);
    await press(byName('schedule.changeNamed', dialog()));
    expect(when().value).toBe('2027-10-31T02:30');
    expect(stored()).toMatch(/02:30.*CET/);
    expect(stored()).not.toContain('CEST');
  });

  it('sends the time when it is the time that changed, and then it is checked', async () => {
    api.mine.mockResolvedValue({
      ok: true,
      items: [mine(ID_A, '', '2027-01-01T20:00:00.000Z')],
      next: null,
    });
    api.update.mockResolvedValue({ ok: true, item: mine(ID_A, '', '2027-01-02T20:00:00.000Z') });
    await sheet();
    await press(dialog().querySelector<HTMLElement>('li button')!);
    await press(byName('schedule.changeNamed', dialog()));
    await type(when(), '2026-12-30T10:01');
    expect(submit().disabled).toBe(true);
    await type(when(), '2027-01-02T21:00');
    await press(submit());
    expect(api.update).toHaveBeenCalledWith('en', ID_A, {
      title: '',
      startsAt: '2027-01-02T20:00:00.000Z',
    });
  });

  it('pages the own list: "Show more" asks for the next page', async () => {
    api.mine
      .mockResolvedValueOnce({
        ok: true,
        items: [mine(ID_A, '', '2027-01-01T20:00:00.000Z')],
        next: 'c1',
      })
      .mockResolvedValueOnce({
        ok: true,
        items: [mine(ID_B, '', '2027-01-03T20:00:00.000Z')],
        next: null,
      });
    await sheet();
    await press(byName('share.showMore', dialog()));
    expect(api.mine).toHaveBeenLastCalledWith('c1');
    expect(dialog().querySelectorAll('li')).toHaveLength(2);
    expect(byName('share.showMore', dialog())).toBeUndefined();
  });

  it('closes with Escape and says nothing after it is closed', async () => {
    let answer: (value: unknown) => void = () => {};
    api.mine.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const close = await sheet();
    await act(async () => {
      dialog().dispatchEvent(new Event('cancel', { cancelable: true }));
    });
    expect(close).toHaveBeenCalled();
    await act(async () => root.render(<div />));
    await act(async () => answer({ ok: true, items: [], next: null }));
    expect(host.textContent).toBe('');
  });
});

describe('"More" in the setup', () => {
  type Props = Partial<React.ComponentProps<typeof LiveStudio>>;
  async function studio(props: Props = {}) {
    await act(async () =>
      root.render(
        <LiveStudio
          locale="en"
          nickname="Host_1"
          blur={false}
          startAction={vi.fn()}
          endAction={vi.fn()}
          goAction={vi.fn()}
          cardAction={vi.fn()}
          {...props}
        />,
      ),
    );
  }
  const choices = () =>
    [...dialog().querySelectorAll('button')].map((b) => b.textContent).filter(Boolean);

  it('is not drawn when the API takes neither a practice nor a schedule', async () => {
    await studio();
    expect(byName('practice.more')).toBeUndefined();
  });

  it('has only "Schedule a Live" when the API takes schedules and no practice', async () => {
    await studio({ scheduleApi });
    await press(byName('practice.more'));
    expect(choices()).toEqual(['Swipe.live.schedule.title']);
  });

  it('has only "Practice" when the API takes a practice and no schedule', async () => {
    await studio({ canPractice: true });
    await press(byName('practice.more'));
    expect(choices()).toEqual(['Swipe.live.practice.start']);
  });

  it('has both, and "Schedule a Live" opens its sheet and gives the focus back to "More"', async () => {
    await studio({ canPractice: true, scheduleApi });
    const more = byName('practice.more')!;
    await press(more);
    expect(choices()).toEqual(['Swipe.live.practice.start', 'Swipe.live.schedule.title']);
    await press(byName('schedule.title', dialog()));
    expect(dialog().querySelector('input[type="datetime-local"]')).not.toBeNull();
    expect(api.mine).toHaveBeenCalledTimes(1);
    await act(async () => {
      dialog().dispatchEvent(new Event('cancel', { cancelable: true }));
    });
    expect(host.querySelector('dialog')).toBeNull();
    expect(document.activeElement).toBe(more);
  });
});
