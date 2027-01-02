// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ path: '/en/matches', ownHost: true }));
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
}));
vi.mock('next/navigation', () => ({ usePathname: () => state.path }));
vi.mock('@/i18n/webapp-context', () => ({ useOwnHost: () => state.ownHost }));
vi.mock('@/components/ui/Button', () => ({
  Button: ({
    children,
    ...rest
  }: { children: React.ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" {...rest}>
      {children}
    </button>
  ),
}));

import { IncomingCall } from './IncomingCall';

const CALL = '7b2f6f39-7a43-4f0d-9e2c-5d3b1a9c1e11';
const TIE = '0f8f2d7a-3a0e-4d6b-8d0a-2c4f5a6b7c8d';

/** The browser's EventSource, kept where the test can speak through it. */
class FakeSource {
  static all: FakeSource[] = [];
  static readonly CLOSED = 2;
  readyState = 1;
  onerror: (() => void) | null = null;
  listeners = new Map<string, (event: MessageEvent<string>) => void>();
  constructor(public url: string) {
    FakeSource.all.push(this);
  }
  addEventListener(name: string, listener: (event: MessageEvent<string>) => void) {
    this.listeners.set(name, listener);
  }
  close() {
    this.readyState = 2;
  }
  emit(name: string, data: unknown) {
    this.listeners.get(name)?.({ data: JSON.stringify(data) } as MessageEvent<string>);
  }
}

const ringing = (over: Record<string, unknown> = {}) => ({
  call: {
    id: CALL,
    tieId: TIE,
    role: 'CALLEE',
    state: 'RINGING',
    name: 'Ana',
    ringExpiresAt: new Date(Date.now() + 30_000).toISOString(),
    answeredAt: null,
    ...over,
  },
});

describe('the ring of an incoming call', () => {
  let host: HTMLDivElement;
  let root: Root;
  const accept = vi.fn();
  const decline = vi.fn();
  const current = vi.fn();
  const assign = vi.fn();

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('EventSource', FakeSource);
    FakeSource.all = [];
    state.path = '/en/matches';
    state.ownHost = true;
    accept.mockReset().mockResolvedValue({ ok: true });
    decline.mockReset().mockResolvedValue({ ok: true });
    current.mockReset().mockResolvedValue({ ok: true, call: null });
    assign.mockReset();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { assign, href: 'http://localhost/en/matches' },
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const draw = () =>
    act(async () =>
      root.render(<IncomingCall app="swipe" locale="en" actions={{ accept, decline, current }} />),
    );
  const speak = (name: string, data: unknown) =>
    act(async () => FakeSource.all.at(-1)!.emit(name, data));
  const press = (label: string) =>
    act(async () => {
      [...host.querySelectorAll('button')].find((button) => button.textContent === label)!.click();
    });

  it('listens to the route of its own host, or of the app host', async () => {
    await draw();
    expect(FakeSource.all.at(-1)!.url).toBe('/en/api/calls/events');
    await act(async () => root.unmount());
    root = createRoot(host);
    state.ownHost = false;
    await draw();
    expect(FakeSource.all.at(-1)!.url).toBe('/en/swipe/api/calls/events');
  });

  it('rings for a call the snapshot says is ringing for this person, with Accept in focus', async () => {
    await draw();
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    await speak('call.snapshot', ringing());
    expect(host.querySelector('[role="alertdialog"]')!.textContent).toContain('Ana');
    expect(document.activeElement?.textContent).toBe('accept');
  });

  it('does not ring for a call this person made, or one that is answered', async () => {
    await draw();
    await speak('call.snapshot', ringing({ role: 'CALLER' }));
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    await speak('call.snapshot', ringing({ state: 'ACTIVE' }));
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it('rings for an event, and stops when that call ends or is answered elsewhere', async () => {
    await draw();
    await speak('call.ringing', {
      id: CALL,
      tieId: TIE,
      name: 'Ana',
      ringExpiresAt: new Date(Date.now() + 30_000).toISOString(),
    });
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
    await speak('call.ended', { id: '11111111-1111-4111-8111-111111111111', reason: 'ended' });
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
    await speak('call.ended', { id: CALL, reason: 'cancelled' });
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it('accepts once however many times it is pressed, then loads the call page whole', async () => {
    let finish!: (value: { ok: true }) => void;
    accept.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await draw();
    await speak('call.snapshot', ringing());
    // Three taps before React draws the button as busy: a real double tap.
    await act(async () => {
      const button = [...host.querySelectorAll('button')].find((b) => b.textContent === 'accept')!;
      button.click();
      button.click();
      button.click();
    });
    expect(accept).toHaveBeenCalledTimes(1);
    expect(accept).toHaveBeenCalledWith({ id: CALL });
    expect(assign).not.toHaveBeenCalled();
    await act(async () => finish({ ok: true }));
    expect(assign).toHaveBeenCalledWith(`/en/matches/${TIE}/call`);
  });

  it('goes to the call page of the app host inside the app folder', async () => {
    state.ownHost = false;
    await draw();
    await speak('call.snapshot', ringing());
    await press('accept');
    expect(assign).toHaveBeenCalledWith(`/en/swipe/matches/${TIE}/call`);
  });

  it('drops a ring that was answered or cancelled meanwhile, and lets a failed one be tried again', async () => {
    await draw();
    await speak('call.snapshot', ringing());
    accept.mockResolvedValueOnce({ ok: false, error: 'failed' });
    await press('accept');
    expect(host.textContent).toContain('failed');
    expect(assign).not.toHaveBeenCalled();
    accept.mockResolvedValueOnce({ ok: false, error: 'ended' });
    await press('accept');
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it('declines, and the ring goes', async () => {
    await draw();
    await speak('call.snapshot', ringing());
    await press('decline');
    expect(decline).toHaveBeenCalledWith({ id: CALL });
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it('stays out of a call page: the page has its own ring and stream', async () => {
    state.path = `/en/matches/${TIE}/call`;
    await draw();
    expect(FakeSource.all).toHaveLength(0);
    expect(host.innerHTML).toBe('');
  });

  it('counts a ring from its arrival when the device clock is an hour ahead', async () => {
    await draw();
    await speak(
      'call.snapshot',
      ringing({ ringExpiresAt: new Date(Date.now() - 3_600_000).toISOString() }),
    );
    expect(host.querySelector('[role="alertdialog"]')!.textContent).toContain('"seconds":30');
  });

  it('counts down from the arrival and is gone when the time is up, asking the server', async () => {
    vi.useFakeTimers();
    try {
      await draw();
      await speak('call.snapshot', ringing());
      expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });
      expect(host.querySelector('[role="alertdialog"]')).toBeNull();
      expect(current).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves the focus where the person is typing and announces the ring instead', async () => {
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    await draw();
    await speak('call.snapshot', ringing());
    expect(document.activeElement).toBe(field);
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Ana');
    field.remove();
  });

  it('does not let a snapshot with no call end a ring the server still has', async () => {
    current.mockResolvedValue({ ok: true, call: ringing().call });
    await draw();
    await speak('call.snapshot', ringing());
    await speak('call.snapshot', { call: null });
    expect(current).toHaveBeenCalled();
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
    current.mockResolvedValue({ ok: true, call: null });
    await speak('call.snapshot', { call: null });
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it('goes to the call page when the answer of Accept was lost but the server took the call', async () => {
    accept.mockRejectedValue(new Error('network'));
    current.mockResolvedValue({ ok: true, call: ringing({ state: 'ACTIVE' }).call });
    await draw();
    await speak('call.snapshot', ringing());
    await press('accept');
    expect(assign).toHaveBeenCalledWith(`/en/matches/${TIE}/call`);
  });

  it('marks this tab as the one that answered before it opens the call page', async () => {
    await draw();
    await speak('call.snapshot', ringing());
    await press('accept');
    expect(window.sessionStorage.getItem('nq-call-mine')).toBe(CALL);
  });
});

describe('the ring, the second round of review', () => {
  // The harness of the first describe is local to it: a small one of its own.
  let host: HTMLDivElement;
  let root: Root;
  const accept = vi.fn();
  const current = vi.fn();
  const assign = vi.fn();

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('EventSource', FakeSource);
    FakeSource.all = [];
    state.path = '/en/matches';
    state.ownHost = true;
    window.sessionStorage.clear();
    accept.mockReset().mockResolvedValue({ ok: true });
    current.mockReset().mockResolvedValue({ ok: true, call: null });
    assign.mockReset();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { assign, href: 'http://localhost/en/matches' },
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const draw = () =>
    act(async () =>
      root.render(
        <IncomingCall app="swipe" locale="en" actions={{ accept, decline: vi.fn(), current }} />,
      ),
    );
  const speak = (name: string, data: unknown) =>
    act(async () => FakeSource.all.at(-1)!.emit(name, data));

  it('leaves no mark when Accept is refused', async () => {
    accept.mockResolvedValue({ ok: false, error: 'ended' });
    await draw();
    await speak('call.snapshot', ringing());
    await act(async () => {
      [...host.querySelectorAll('button')].find((b) => b.textContent === 'accept')!.click();
    });
    expect(window.sessionStorage.getItem('nq-call-mine')).toBeNull();
    expect(assign).not.toHaveBeenCalled();
  });

  it('keeps a ring that the server still says rings when its count is over', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
    });
    // A device clock that is ahead: the ring's own end is long past by it.
    const call = ringing({ ringExpiresAt: new Date(Date.now() - 3_600_000).toISOString() }).call;
    current.mockResolvedValue({ ok: true, call });
    await draw();
    await speak('call.snapshot', { call });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
    current.mockResolvedValue({ ok: true, call: null });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it('asks again a second later when the check of the ring fails', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
    });
    const call = ringing().call;
    current.mockRejectedValueOnce(new Error('net')).mockResolvedValue({ ok: true, call: null });
    await draw();
    await speak('call.snapshot', { call });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_600);
    });
    expect(current).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_100);
    });
    expect(current).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  });
});

describe('the layer of the ring', () => {
  it('is above the full-screen layers of Flash and Lives, which sit at the overlay layer', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const css = (file: string) => readFileSync(join(import.meta.dirname, file), 'utf8');
    expect(css('IncomingCall.module.css')).toContain('z-index: var(--z-call)');
    const tokens = readFileSync(join(import.meta.dirname, '../../styles/tokens.css'), 'utf8');
    const level = (name: string) => Number(new RegExp(`--${name}:\\s*(\\d+)`).exec(tokens)![1]);
    expect(level('z-call')).toBeGreaterThan(level('z-overlay'));
    const swipe = join(import.meta.dirname, '../swipe');
    expect(readFileSync(join(swipe, 'LiveRoom.module.css'), 'utf8')).toContain('var(--z-overlay)');
  });
});
