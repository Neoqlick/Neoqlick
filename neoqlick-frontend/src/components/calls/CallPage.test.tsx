// @vitest-environment happy-dom
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallActions, CallEvent, OpenCall } from '@/lib/calls';

const mocks = vi.hoisted(() => ({
  onEvent: null as null | ((event: unknown) => void),
  streamOn: false,
  join: vi.fn(),
  camera: {} as Record<string, unknown>,
}));
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
}));
vi.mock('@/i18n/webapp-context', () => ({ useOwnHost: () => true }));
vi.mock('@/components/ui/Button', () => ({
  Button: ({
    children,
    href,
    external: _external,
    iconOnly: _iconOnly,
    onDark: _onDark,
    variant: _variant,
    size: _size,
    ...rest
  }: Record<string, unknown> & { children?: React.ReactNode; href?: string }) =>
    href ? (
      <a href={href}>{children}</a>
    ) : (
      <button type="button" {...(rest as React.ButtonHTMLAttributes<HTMLButtonElement>)}>
        {children}
      </button>
    ),
}));
vi.mock('@/components/ui/Icon', () => ({ Icon: () => null }));
vi.mock('@/components/layout/ErrorReporter', () => ({ reportBrowserError: vi.fn() }));
vi.mock('@/components/notifications/busy', () => ({ useRealtimeBusy: () => undefined }));
vi.mock('@/lib/wake-lock', () => ({ useScreenWakeLock: () => undefined }));
vi.mock('@/lib/full-screen-layer', () => ({ useFullScreenLayer: () => undefined }));
vi.mock('./use-call-stream', () => ({
  useCallStream: (_endpoint: string, onEvent: (event: unknown) => void, enabled: boolean) => {
    mocks.onEvent = onEvent;
    mocks.streamOn = enabled;
  },
}));
vi.mock('./use-call-camera', () => ({ useCallCamera: () => mocks.camera }));
vi.mock('@/lib/call-media', () => ({ joinCall: mocks.join }));
vi.mock('@/components/videochat/CallMenuView', () => ({ CallMenuView: () => null }));
vi.mock('./CallReport', () => ({ CallReport: () => null, CallBlock: () => null }));

import { CallPage } from './CallPage';

const CALL = '7b2f6f39-7a43-4f0d-9e2c-5d3b1a9c1e11';
const TIE = '0f8f2d7a-3a0e-4d6b-8d0a-2c4f5a6b7c8d';
const OTHER_TIE = '22222222-2222-4222-8222-222222222222';
const soon = () => new Date(Date.now() + 30_000).toISOString();

const open = (over: Partial<OpenCall> = {}): OpenCall => ({
  id: CALL,
  tieId: TIE,
  role: 'CALLER',
  state: 'RINGING',
  name: 'Ana',
  ringExpiresAt: soon(),
  answeredAt: null,
  ...over,
});

describe('the call page', () => {
  let host: HTMLDivElement;
  let root: Root;
  let actions: { [K in keyof CallActions]: ReturnType<typeof vi.fn> };
  const assign = vi.fn();

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mocks.onEvent = null;
    mocks.join.mockReset().mockReturnValue({ close: vi.fn(), sync: vi.fn() });
    mocks.camera = {
      status: 'idle',
      notice: null,
      micOn: true,
      camOn: true,
      hasVideo: true,
      facing: 'user',
      busy: false,
      cameras: [],
      microphones: [],
      cameraId: '',
      microphoneId: '',
      canFlip: false,
      source: { tracks: () => [], isOff: () => false },
      bindVideo: () => undefined,
      open: vi.fn(),
      stop: vi.fn(),
      toggleMic: vi.fn(),
      toggleCam: vi.fn(),
      flip: vi.fn(),
      selectCamera: vi.fn(),
      selectMicrophone: vi.fn(),
      retryCamera: vi.fn(),
    };
    actions = {
      start: vi.fn().mockResolvedValue({ ok: true, id: CALL, ringExpiresAt: soon() }),
      accept: vi.fn().mockResolvedValue({ ok: true }),
      decline: vi.fn().mockResolvedValue({ ok: true }),
      cancel: vi.fn().mockResolvedValue({ ok: true }),
      end: vi.fn().mockResolvedValue({ ok: true }),
      block: vi.fn().mockResolvedValue({ ok: true }),
      token: vi.fn().mockResolvedValue({ ok: true, url: 'wss://rtc.example', token: 't1' }),
      report: vi.fn().mockResolvedValue({ ok: true }),
      current: vi.fn().mockResolvedValue({ ok: true, call: null }),
    };
    assign.mockReset();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { assign, href: `http://localhost/en/matches/${TIE}/call` },
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  const draw = (start: boolean, strict = false) =>
    act(async () => {
      const page = (
        <CallPage
          app="swipe"
          locale="en"
          tieId={TIE}
          name="Ana"
          start={start}
          actions={actions as unknown as CallActions}
          reasons={['MINOR', 'OTHER']}
        />
      );
      root.render(strict ? <StrictMode>{page}</StrictMode> : page);
    });
  const send = (event: CallEvent) =>
    act(async () => (mocks.onEvent as (e: CallEvent) => void)(event));

  it('says the call is over when a push opens it and there is none', async () => {
    await draw(false);
    expect(host.textContent).toContain('ended.gone');
    expect(actions.start).not.toHaveBeenCalled();
    const back = [...host.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    // A plain link to the chat: a whole document load.
    expect(back).toContain(`/en/matches/${TIE}`);
  });

  it('starts one call when the button sent it here, even drawn twice, and forgets ?new=1', async () => {
    const replace = vi.spyOn(window.history, 'replaceState');
    await draw(true, true);
    expect(actions.start).toHaveBeenCalledTimes(1);
    expect(actions.start).toHaveBeenCalledWith({ tieId: TIE });
    expect(replace).toHaveBeenCalledWith(null, '', `/en/matches/${TIE}/call`);
    expect(host.textContent).toContain('screen.calling');
    expect(host.textContent).toContain('screen.noRecording');
  });

  it('never starts a second one when it is reloaded with a call open: it resumes', async () => {
    actions.current.mockResolvedValue({ ok: true, call: open() });
    await draw(true);
    expect(actions.start).not.toHaveBeenCalled();
    expect(host.textContent).toContain('screen.calling');
  });

  it('tells a person in another call where it is, and why not, without saying more', async () => {
    actions.current.mockResolvedValue({ ok: true, call: open({ tieId: OTHER_TIE }) });
    await draw(true);
    expect(host.textContent).toContain('ended.busy');
    expect(host.querySelector(`a[href="/en/matches/${OTHER_TIE}/call"]`)).not.toBeNull();
    expect(actions.start).not.toHaveBeenCalled();
  });

  it.each([
    ['later', 'ended.later'],
    ['unavailable', 'ended.unavailable'],
    ['busy', 'ended.busy'],
    ['notAllowed', 'ended.notAllowed'],
  ] as const)('says %s when the server refuses the start', async (error, text) => {
    actions.start.mockResolvedValue({ ok: false, error });
    await draw(true);
    expect(host.textContent).toContain(text);
  });

  it('shows the caller a call nobody answered the same way whatever the reason', async () => {
    actions.current.mockResolvedValue({ ok: true, call: open() });
    await draw(false);
    await send({ type: 'ended', id: CALL, reason: 'missed' });
    expect(host.textContent).toContain('ended.noAnswer');
    expect(host.textContent).not.toContain('declined');
  });

  it('shows the caller the same when a snapshot finds no call (the end was missed)', async () => {
    actions.current.mockResolvedValue({ ok: true, call: open() });
    await draw(false);
    await send({ type: 'snapshot', call: null });
    expect(host.textContent).toContain('ended.noAnswer');
  });

  it('cancels a ring when the caller hangs up, and goes back to the chat', async () => {
    actions.current.mockResolvedValue({ ok: true, call: open() });
    await draw(false);
    const hang = host.querySelector('button[aria-label="screen.hangUp"]') as HTMLButtonElement;
    await act(async () => hang.click());
    expect(actions.cancel).toHaveBeenCalledWith({ id: CALL });
    expect(actions.end).not.toHaveBeenCalled();
    expect(assign).toHaveBeenCalledWith(`/en/matches/${TIE}`);
  });

  it('lets the person called accept once, and only then opens the camera and joins', async () => {
    actions.current.mockResolvedValue({
      ok: true,
      call: open({ role: 'CALLEE' }),
    });
    await draw(false);
    expect(host.textContent).toContain('screen.ringing');
    expect(mocks.camera.open).not.toHaveBeenCalled();
    expect(actions.token).not.toHaveBeenCalled();
    await act(async () => {
      const accept = [...host.querySelectorAll('button')].find(
        (b) => b.textContent === 'screen.accept',
      )!;
      accept.click();
      accept.click();
    });
    expect(actions.accept).toHaveBeenCalledTimes(1);
    expect(mocks.camera.open).toHaveBeenCalled();
  });

  it('asks for a token and joins when the call is active and the microphone is there', async () => {
    mocks.camera.status = 'ready';
    actions.current.mockResolvedValue({ ok: true, call: open({ state: 'ACTIVE' }) });
    await draw(false);
    expect(actions.token).toHaveBeenCalledWith({ id: CALL });
    expect(mocks.join).toHaveBeenCalledTimes(1);
    expect(mocks.join.mock.calls[0]![0]).toEqual({ url: 'wss://rtc.example', token: 't1' });
  });

  it('ends at once when the token says the call is over, without joining', async () => {
    mocks.camera.status = 'ready';
    actions.token.mockResolvedValue({ ok: false, error: 'ended' });
    actions.current.mockResolvedValue({ ok: true, call: open({ state: 'ACTIVE' }) });
    await draw(false);
    expect(mocks.join).not.toHaveBeenCalled();
    expect(host.textContent).toContain('ended.ended');
  });

  it('says so when the same call is taken over in another window', async () => {
    mocks.camera.status = 'ready';
    actions.current.mockResolvedValue({ ok: true, call: open({ state: 'ACTIVE' }) });
    await draw(false);
    const events = mocks.join.mock.calls[0]![3] as { onLost: (why: string) => void };
    await act(async () => events.onLost('replaced'));
    expect(host.textContent).toContain('ended.replaced');
  });

  it('asks for a new token when the connection drops, and keeps the call', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      mocks.camera.status = 'ready';
      actions.current.mockResolvedValue({ ok: true, call: open({ state: 'ACTIVE' }) });
      actions.token
        .mockResolvedValueOnce({ ok: true, url: 'wss://rtc.example', token: 't1' })
        .mockResolvedValueOnce({ ok: true, url: 'wss://rtc.example', token: 't2' });
      await draw(false);
      const events = mocks.join.mock.calls[0]![3] as { onLost: (why: string) => void };
      await act(async () => events.onLost('dropped'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1100);
      });
      expect(actions.token).toHaveBeenCalledTimes(2);
      expect(mocks.join.mock.calls[1]![0]).toEqual({ url: 'wss://rtc.example', token: 't2' });
      expect(host.textContent).not.toContain('ended.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends a live call with end, not cancel', async () => {
    mocks.camera.status = 'ready';
    actions.current.mockResolvedValue({ ok: true, call: open({ state: 'ACTIVE' }) });
    await draw(false);
    const hang = host.querySelector('button[aria-label="screen.hangUp"]') as HTMLButtonElement;
    await act(async () => hang.click());
    expect(actions.end).toHaveBeenCalledWith({ id: CALL });
    expect(actions.cancel).not.toHaveBeenCalled();
  });

  it('listens to the stream only while there is a call to hear of', async () => {
    await draw(false);
    expect(mocks.streamOn).toBe(false);
    await act(async () => root.unmount());
    root = createRoot(host);
    actions.current.mockResolvedValue({ ok: true, call: open() });
    await draw(false);
    expect(mocks.streamOn).toBe(true);
  });

  it('asks the server again when the ring is over by the clock, and shows no answer', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    try {
      actions.current.mockResolvedValue({ ok: true, call: open() });
      await draw(false);
      actions.current.mockResolvedValue({ ok: true, call: null });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(33_000);
      });
      expect(actions.current.mock.calls.length).toBeGreaterThan(1);
      expect(host.textContent).toContain('ended.noAnswer');
    } finally {
      vi.useRealTimers();
    }
  });
});
