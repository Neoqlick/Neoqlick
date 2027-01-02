// @vitest-environment happy-dom
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markCall, type CallActions, type CallEvent, type OpenCall } from '@/lib/calls';

const mocks = vi.hoisted(() => ({
  onEvent: null as null | ((event: unknown) => void),
  streamOn: false,
  join: vi.fn(),
  camera: {} as Record<string, unknown>,
  reportMounts: 0,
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
vi.mock('./CallReport', async () => {
  const { useEffect } = await import('react');
  return {
    // Counts how often the report dialog is made: a hang-up must not make it again.
    CallReport: () => {
      useEffect(() => {
        mocks.reportMounts += 1;
      }, []);
      return null;
    },
    CallBlock: () => null,
  };
});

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
    window.sessionStorage.clear();
    mocks.reportMounts = 0;
    mocks.join.mockReset().mockReturnValue({ close: vi.fn(), sync: vi.fn(), unmute: vi.fn() });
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
      retryMicrophone: vi.fn(),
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
    actions.current.mockResolvedValue({ ok: true, call: null });
    await send({ type: 'snapshot', call: null });
    expect(host.textContent).toContain('ended.noAnswer');
  });

  it('does not end the ring on a snapshot with no call that the server does not confirm', async () => {
    actions.current.mockResolvedValue({ ok: true, call: open() });
    await draw(false);
    await send({ type: 'snapshot', call: null });
    expect(host.textContent).toContain('screen.calling');
    expect(host.textContent).not.toContain('ended.');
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
    markCall(CALL);
    actions.current.mockResolvedValue({ ok: true, call: open({ state: 'ACTIVE' }) });
    await draw(false);
    expect(actions.token).toHaveBeenCalledWith({ id: CALL });
    expect(mocks.join).toHaveBeenCalledTimes(1);
    expect(mocks.join.mock.calls[0]![0]).toEqual({ url: 'wss://rtc.example', token: 't1' });
  });

  it('ends at once when the token says the call is over, without joining', async () => {
    mocks.camera.status = 'ready';
    markCall(CALL);
    actions.token.mockResolvedValue({ ok: false, error: 'ended' });
    actions.current.mockResolvedValue({ ok: true, call: open({ state: 'ACTIVE' }) });
    await draw(false);
    expect(mocks.join).not.toHaveBeenCalled();
    expect(host.textContent).toContain('ended.ended');
  });

  it('says so when the same call is taken over in another window', async () => {
    mocks.camera.status = 'ready';
    markCall(CALL);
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
      markCall(CALL);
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
    markCall(CALL);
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
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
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

  const press = (label: string) =>
    act(async () => {
      [...host.querySelectorAll('button')].find((b) => b.textContent === label)!.click();
    });
  const hangUp = () =>
    act(async () => {
      (host.querySelector('button[aria-label="screen.hangUp"]') as HTMLButtonElement).click();
    });

  describe('answering on this very page (the push path)', () => {
    const ringingFor = () =>
      actions.current.mockResolvedValue({ ok: true, call: open({ role: 'CALLEE' }) });

    it('does not end itself when the server says the call ended because it was answered', async () => {
      mocks.camera.status = 'ready';
      ringingFor();
      await draw(false);
      let finish!: (value: { ok: true }) => void;
      actions.accept.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      await press('screen.accept');
      // The API sends the answer's own "ended" to every stream of the person, this page included.
      actions.current.mockResolvedValue({
        ok: true,
        call: open({ role: 'CALLEE', state: 'ACTIVE' }),
      });
      await send({ type: 'ended', id: CALL, reason: 'ended' });
      await act(async () => finish({ ok: true }));
      expect(host.textContent).not.toContain('ended.');
      expect(actions.token).toHaveBeenCalledWith({ id: CALL });
      // Just after the answer too: the event can come after the server's reply.
      await send({ type: 'ended', id: CALL, reason: 'ended' });
      expect(host.textContent).not.toContain('ended.');
    });

    it('still ends when the server itself says there is no call any more', async () => {
      ringingFor();
      await draw(false);
      await press('screen.accept');
      actions.current.mockResolvedValue({ ok: true, call: null });
      await send({ type: 'ended', id: CALL, reason: 'ended' });
      expect(host.textContent).toContain('ended.ended');
    });

    it('believes an end that comes long after the answer, as it is the other person hanging up', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        mocks.camera.status = 'ready';
        ringingFor();
        await draw(false);
        await press('screen.accept');
        vi.setSystemTime(Date.now() + 10_000);
        await send({ type: 'ended', id: CALL, reason: 'ended' });
        expect(host.textContent).toContain('ended.ended');
      } finally {
        vi.useRealTimers();
      }
    });

    it('goes on when the answer of Accept was lost but the server took the call', async () => {
      ringingFor();
      await draw(false);
      actions.accept.mockRejectedValue(new Error('network'));
      actions.current.mockResolvedValue({
        ok: true,
        call: open({ role: 'CALLEE', state: 'ACTIVE' }),
      });
      await press('screen.accept');
      expect(host.textContent).not.toContain('ended.');
      expect(host.textContent).toContain('screen.connecting');
    });
  });

  describe('a window that did not answer', () => {
    it('opens no camera and no room for a call that is active on another device', async () => {
      mocks.camera.status = 'idle';
      actions.current.mockResolvedValue({
        ok: true,
        call: open({ role: 'CALLEE', state: 'ACTIVE' }),
      });
      await draw(false);
      expect(host.textContent).toContain('screen.elsewhere');
      expect(mocks.camera.open).not.toHaveBeenCalled();
      expect(actions.token).not.toHaveBeenCalled();
      expect(host.querySelector('button[aria-label="screen.hangUp"]')).toBeNull();
    });

    it('joins, and opens its camera, only when the person says "join here"', async () => {
      actions.current.mockResolvedValue({
        ok: true,
        call: open({ role: 'CALLEE', state: 'ACTIVE' }),
      });
      await draw(false);
      await press('screen.joinHere');
      expect(mocks.camera.open).toHaveBeenCalled();
      expect(host.textContent).toContain('screen.connecting');
    });

    it('does not join a ring it only showed when another device answers it', async () => {
      actions.current.mockResolvedValue({ ok: true, call: open({ role: 'CALLEE' }) });
      await draw(false);
      await send({ type: 'snapshot', call: open({ role: 'CALLEE', state: 'ACTIVE' }) });
      expect(host.textContent).toContain('screen.elsewhere');
      expect(mocks.camera.open).not.toHaveBeenCalled();
    });

    it('is one with the mark of this tab after a reload', async () => {
      markCall(CALL);
      mocks.camera.status = 'ready';
      actions.current.mockResolvedValue({
        ok: true,
        call: open({ role: 'CALLEE', state: 'ACTIVE' }),
      });
      await draw(false);
      expect(host.textContent).not.toContain('screen.elsewhere');
      expect(actions.token).toHaveBeenCalled();
    });
  });

  describe('hanging up', () => {
    it('stops the camera and the room and changes the screen before the server is asked', async () => {
      mocks.camera.status = 'ready';
      markCall(CALL);
      const close = vi.fn();
      mocks.join.mockReturnValue({ close, sync: vi.fn(), unmute: vi.fn() });
      actions.current.mockResolvedValue({ ok: true, call: open({ state: 'ACTIVE' }) });
      actions.end.mockReturnValue(new Promise(() => undefined));
      await draw(false);
      await hangUp();
      expect(mocks.camera.stop).toHaveBeenCalled();
      expect(close).toHaveBeenCalled();
      expect(host.textContent).toContain('screen.hangingUp');
      expect(assign).not.toHaveBeenCalled();
    });

    it('goes back to the chat after three seconds even when the server never answers', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        mocks.camera.status = 'ready';
        markCall(CALL);
        actions.current.mockResolvedValue({ ok: true, call: open({ state: 'ACTIVE' }) });
        actions.end.mockReturnValue(new Promise(() => undefined));
        await draw(false);
        await hangUp();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3_100);
        });
        expect(assign).toHaveBeenCalledWith(`/en/matches/${TIE}`);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('the start on its way', () => {
    it('forgets ?new=1 before the start is sent', async () => {
      const replace = vi.spyOn(window.history, 'replaceState');
      let order = '';
      replace.mockImplementation(() => {
        order += 'replace,';
      });
      actions.start.mockImplementation(async () => {
        order += 'start,';
        return { ok: true, id: CALL, ringExpiresAt: soon() };
      });
      await draw(true);
      expect(order).toBe('replace,start,');
      replace.mockRestore();
    });

    it('hangs up a start that has not answered yet: it waits for the id and cancels it', async () => {
      let done!: (value: unknown) => void;
      actions.start.mockReturnValue(new Promise((resolve) => (done = resolve)));
      await draw(true);
      await hangUp();
      // No link and no button until the cancel has been sent.
      expect(host.textContent).toContain('screen.hangingUp');
      expect(host.querySelectorAll('a')).toHaveLength(0);
      expect(actions.cancel).not.toHaveBeenCalled();
      await act(async () => done({ ok: true, id: CALL, ringExpiresAt: soon() }));
      expect(actions.cancel).toHaveBeenCalledTimes(1);
      expect(actions.cancel).toHaveBeenCalledWith({ id: CALL });
      expect(assign).toHaveBeenCalledWith(`/en/matches/${TIE}`);
    });

    it('opens what the server says when both call each other at once (busy)', async () => {
      actions.start.mockResolvedValue({ ok: false, error: 'busy' });
      actions.current
        .mockResolvedValueOnce({ ok: true, call: null })
        .mockResolvedValue({ ok: true, call: open({ role: 'CALLEE' }) });
      await draw(true);
      expect(host.textContent).not.toContain('ended.busy');
      expect(host.textContent).toContain('screen.ringing');
    });

    it('follows a start whose answer was lost, when the server has the call', async () => {
      actions.start.mockRejectedValue(new Error('network'));
      actions.current
        .mockResolvedValueOnce({ ok: true, call: null })
        .mockResolvedValue({ ok: true, call: open() });
      await draw(true);
      expect(host.textContent).toContain('screen.calling');
    });
  });

  describe('the sound', () => {
    it('is played inside the tap that asks for it', async () => {
      mocks.camera.status = 'ready';
      markCall(CALL);
      const unmute = vi.fn();
      const sync = vi.fn();
      mocks.join.mockReturnValue({ close: vi.fn(), sync, unmute });
      actions.current.mockResolvedValue({ ok: true, call: open({ state: 'ACTIVE' }) });
      await draw(false);
      const events = mocks.join.mock.calls[0]![3] as {
        onState: (state: string) => void;
        onSoundBlocked: () => void;
      };
      await act(async () => {
        events.onState('live');
        events.onSoundBlocked();
      });
      await press('screen.tapToHear');
      expect(unmute).toHaveBeenCalledTimes(1);
      expect(sync).not.toHaveBeenCalled();
    });
  });

  describe('the media server being busy', () => {
    it('waits and asks again on a rejoin, but gives up at once on the first join', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        mocks.camera.status = 'ready';
        markCall(CALL);
        actions.current.mockResolvedValue({ ok: true, call: open({ state: 'ACTIVE' }) });
        actions.token
          .mockResolvedValueOnce({ ok: true, url: 'wss://rtc.example', token: 't1' })
          .mockResolvedValueOnce({ ok: false, error: 'unavailable' })
          .mockResolvedValue({ ok: true, url: 'wss://rtc.example', token: 't3' });
        await draw(false);
        const events = mocks.join.mock.calls[0]![3] as { onLost: (why: string) => void };
        await act(async () => events.onLost('dropped'));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1_100);
        });
        expect(host.textContent).not.toContain('ended.');
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2_100);
        });
        expect(mocks.join).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('says it is unavailable when the first token is refused so', async () => {
      mocks.camera.status = 'ready';
      markCall(CALL);
      actions.token.mockResolvedValue({ ok: false, error: 'unavailable' });
      actions.current.mockResolvedValue({ ok: true, call: open({ state: 'ACTIVE' }) });
      await draw(false);
      expect(host.textContent).toContain('ended.unavailable');
    });
  });

  describe('after the call is over', () => {
    it('keeps Report and Block for a call that was answered, without making the dialog again', async () => {
      mocks.camera.status = 'ready';
      markCall(CALL);
      actions.current.mockResolvedValue({ ok: true, call: open({ state: 'ACTIVE' }) });
      await draw(false);
      expect(mocks.reportMounts).toBe(1);
      await send({ type: 'ended', id: CALL, reason: 'ended' });
      expect(host.textContent).toContain('ended.ended');
      const labels = [...host.querySelectorAll('button')].map((b) => b.textContent);
      expect(labels).toContain('menu.report');
      expect(labels).toContain('menu.block');
      expect(mocks.reportMounts).toBe(1);
    });

    it('offers neither for a call nobody answered', async () => {
      actions.current.mockResolvedValue({ ok: true, call: open() });
      await draw(false);
      await send({ type: 'ended', id: CALL, reason: 'missed' });
      expect(host.textContent).not.toContain('menu.report');
    });
  });

  describe('a microphone that stopped, and a page that comes back from the cache', () => {
    it('offers to try the microphone again', async () => {
      mocks.camera.status = 'ready';
      mocks.camera.micStopped = true;
      markCall(CALL);
      actions.current.mockResolvedValue({ ok: true, call: open({ state: 'ACTIVE' }) });
      await draw(false);
      expect(host.textContent).toContain('screen.micStopped');
      await press('screen.retry');
      expect(mocks.camera.retryMicrophone).toHaveBeenCalled();
    });

    it('asks for the microphone again with a tap, which leaves the closed state', async () => {
      mocks.camera.status = 'blocked';
      markCall(CALL);
      actions.current.mockResolvedValue({ ok: true, call: open({ state: 'ACTIVE' }) });
      await draw(false);
      await press('screen.retry');
      expect(mocks.camera.open).toHaveBeenCalledWith(true);
    });

    it('loads again when the browser shows it from its cache', async () => {
      const reload = vi.fn();
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: { assign, reload, href: '' },
      });
      await draw(false);
      const event = new Event('pageshow') as Event & { persisted: boolean };
      event.persisted = false;
      await act(async () => window.dispatchEvent(event));
      expect(reload).not.toHaveBeenCalled();
      const restored = new Event('pageshow') as Event & { persisted: boolean };
      restored.persisted = true;
      await act(async () => window.dispatchEvent(restored));
      expect(reload).toHaveBeenCalled();
    });
  });

  describe('the second round of review', () => {
    it('hanging up before the page has read the call sends no start', async () => {
      let read!: (value: unknown) => void;
      actions.current.mockReturnValue(new Promise((resolve) => (read = resolve)));
      await act(async () => {
        root.render(
          <CallPage
            app="swipe"
            locale="en"
            tieId={TIE}
            name="Ana"
            start
            actions={actions as unknown as CallActions}
            reasons={['MINOR']}
          />,
        );
      });
      await hangUp();
      await act(async () => read({ ok: true, call: null }));
      expect(actions.start).not.toHaveBeenCalled();
      expect(assign).toHaveBeenCalledWith(`/en/matches/${TIE}`);
    });

    it("hanging up before the read cancels the ring the read then says is this person's", async () => {
      let read!: (value: unknown) => void;
      actions.current.mockReturnValue(new Promise((resolve) => (read = resolve)));
      await draw(false);
      await hangUp();
      await act(async () => read({ ok: true, call: open() }));
      expect(actions.cancel).toHaveBeenCalledWith({ id: CALL });
    });

    it('a start that answers after five seconds is still cancelled', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        let done!: (value: unknown) => void;
        actions.start.mockReturnValue(new Promise((resolve) => (done = resolve)));
        await draw(true);
        await hangUp();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5_100);
        });
        expect(assign).toHaveBeenCalled();
        await act(async () => done({ ok: true, id: CALL, ringExpiresAt: soon() }));
        expect(actions.cancel).toHaveBeenCalledWith({ id: CALL });
        expect(window.sessionStorage.getItem('nq-call-mine')).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('waits for the cancel of a start that answered after the hang-up, but never longer than three seconds', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        let done!: (value: unknown) => void;
        actions.start.mockReturnValue(new Promise((resolve) => (done = resolve)));
        actions.cancel.mockReturnValue(new Promise(() => undefined));
        await draw(true);
        await hangUp();
        await act(async () => done({ ok: true, id: CALL, ringExpiresAt: soon() }));
        expect(actions.cancel).toHaveBeenCalledWith({ id: CALL });
        expect(assign).not.toHaveBeenCalled();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3_100);
        });
        expect(assign).toHaveBeenCalledWith(`/en/matches/${TIE}`);
      } finally {
        vi.useRealTimers();
      }
    });

    it('cancels the ringing call that a start whose answer was lost made, when the person hung up', async () => {
      let lost!: (value: unknown) => void;
      actions.start.mockReturnValue(new Promise((resolve) => (lost = resolve)));
      actions.current
        .mockResolvedValueOnce({ ok: true, call: null })
        .mockResolvedValue({ ok: true, call: open() });
      await draw(true);
      await hangUp();
      await act(async () => lost({ ok: false, error: 'failed' }));
      expect(actions.cancel).toHaveBeenCalledWith({ id: CALL });
      expect(window.sessionStorage.getItem('nq-call-mine')).toBeNull();
    });

    it('does not cancel a call of another conversation, or one that is not ringing, after such a hang-up', async () => {
      let lost!: (value: unknown) => void;
      actions.start.mockReturnValue(new Promise((resolve) => (lost = resolve)));
      actions.current
        .mockResolvedValueOnce({ ok: true, call: null })
        .mockResolvedValue({ ok: true, call: open({ tieId: OTHER_TIE }) });
      await draw(true);
      await hangUp();
      await act(async () => lost({ ok: false, error: 'busy' }));
      expect(actions.cancel).not.toHaveBeenCalled();
    });

    it('forgets ?new=1 when the person hangs up before the page has read the call', async () => {
      const replace = vi.spyOn(window.history, 'replaceState');
      actions.current.mockReturnValue(new Promise(() => undefined));
      await draw(true);
      await hangUp();
      expect(replace).toHaveBeenCalledWith(null, '', `/en/matches/${TIE}/call`);
      replace.mockRestore();
    });

    it('a cancel refused because the call was just answered ends the call instead', async () => {
      actions.current.mockResolvedValue({ ok: true, call: open() });
      actions.cancel.mockResolvedValue({ ok: false, error: 'ended' });
      await draw(false);
      await hangUp();
      expect(actions.end).toHaveBeenCalledWith({ id: CALL });
    });

    it('a window of the caller that did not start the call opens no camera, and joining opens it', async () => {
      actions.current.mockResolvedValue({ ok: true, call: open() });
      await draw(false);
      expect(host.textContent).toContain('screen.calling');
      expect(mocks.camera.open).not.toHaveBeenCalled();
      await send({ type: 'accepted', id: CALL });
      expect(host.textContent).toContain('screen.elsewhere');
      expect(mocks.camera.open).not.toHaveBeenCalled();
      await press('screen.joinHere');
      expect(mocks.camera.open).toHaveBeenCalledWith(true);
      expect(host.textContent).toContain('screen.connecting');
    });

    it('the window that started the call opens its camera while it rings', async () => {
      await draw(true);
      expect(mocks.camera.status).toBe('idle');
      expect(host.textContent).toContain('screen.calling');
      expect(mocks.camera.open).toHaveBeenCalled();
    });

    it('marks the call only when Accept is won: a refusal leaves no mark and shows the call elsewhere', async () => {
      actions.current.mockResolvedValue({ ok: true, call: open({ role: 'CALLEE' }) });
      await draw(false);
      actions.accept.mockResolvedValue({ ok: false, error: 'ended' });
      actions.current.mockResolvedValue({
        ok: true,
        call: open({ role: 'CALLEE', state: 'ACTIVE' }),
      });
      await press('screen.accept');
      expect(window.sessionStorage.getItem('nq-call-mine')).toBeNull();
      expect(host.textContent).toContain('screen.elsewhere');
      expect(mocks.camera.open).not.toHaveBeenCalled();
    });

    it('does not believe the stream while its own answer is on its way, and marks at the win', async () => {
      actions.current.mockResolvedValue({ ok: true, call: open({ role: 'CALLEE' }) });
      await draw(false);
      let finish!: (value: { ok: true }) => void;
      actions.accept.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      await press('screen.accept');
      await send({
        type: 'snapshot',
        call: open({ role: 'CALLEE', state: 'ACTIVE' }),
      });
      expect(window.sessionStorage.getItem('nq-call-mine')).toBeNull();
      expect(host.textContent).toContain('screen.ringing');
      await act(async () => finish({ ok: true }));
      expect(window.sessionStorage.getItem('nq-call-mine')).toBe(CALL);
      expect(host.textContent).toContain('screen.connecting');
    });

    it('a busy start marks only a ringing call this person made', async () => {
      actions.start.mockResolvedValue({ ok: false, error: 'busy' });
      actions.current
        .mockResolvedValueOnce({ ok: true, call: null })
        .mockResolvedValue({ ok: true, call: open({ role: 'CALLEE' }) });
      await draw(true);
      expect(host.textContent).toContain('screen.ringing');
      expect(window.sessionStorage.getItem('nq-call-mine')).toBeNull();
    });

    it('a busy start that finds the call active elsewhere joins nothing', async () => {
      actions.start.mockResolvedValue({ ok: false, error: 'busy' });
      actions.current
        .mockResolvedValueOnce({ ok: true, call: null })
        .mockResolvedValue({ ok: true, call: open({ state: 'ACTIVE' }) });
      await draw(true);
      expect(host.textContent).toContain('screen.elsewhere');
      expect(window.sessionStorage.getItem('nq-call-mine')).toBeNull();
    });

    it('a busy start that finds its own ringing call marks it and keeps the camera', async () => {
      actions.start.mockResolvedValue({ ok: false, error: 'busy' });
      actions.current
        .mockResolvedValueOnce({ ok: true, call: null })
        .mockResolvedValue({ ok: true, call: open() });
      await draw(true);
      expect(window.sessionStorage.getItem('nq-call-mine')).toBe(CALL);
      expect(host.textContent).toContain('screen.calling');
    });

    it('shows a microphone notice and a camera notice together', async () => {
      mocks.camera.status = 'ready';
      mocks.camera.micStopped = true;
      mocks.camera.notice = 'interrupted';
      markCall(CALL);
      actions.current.mockResolvedValue({ ok: true, call: open({ state: 'ACTIVE' }) });
      await draw(false);
      expect(host.textContent).toContain('screen.micStopped');
      expect(host.textContent).toContain('screen.cameraStopped');
    });

    it('asks the server again a second later when its check after its own answer fails', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        actions.current.mockResolvedValue({ ok: true, call: open({ role: 'CALLEE' }) });
        await draw(false);
        await press('screen.accept');
        const before = actions.current.mock.calls.length;
        actions.current.mockRejectedValueOnce(new Error('net'));
        await send({ type: 'ended', id: CALL, reason: 'ended' });
        expect(actions.current.mock.calls.length).toBe(before + 1);
        actions.current.mockResolvedValue({
          ok: true,
          call: open({ role: 'CALLEE', state: 'ACTIVE' }),
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1_100);
        });
        expect(actions.current.mock.calls.length).toBe(before + 2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('shows an answer on another device the same way by event as by snapshot', async () => {
      actions.current.mockResolvedValue({ ok: true, call: open({ role: 'CALLEE' }) });
      await draw(false);
      actions.current.mockResolvedValue({
        ok: true,
        call: open({ role: 'CALLEE', state: 'ACTIVE' }),
      });
      await send({ type: 'ended', id: CALL, reason: 'ended' });
      expect(host.textContent).toContain('screen.elsewhere');
      expect(host.textContent).not.toContain('ended.');
    });

    it('keeps showing a ring that the server says still rings when the count is over', async () => {
      vi.useFakeTimers({
        toFake: [
          'setTimeout',
          'clearTimeout',
          'setInterval',
          'clearInterval',
          'Date',
          'performance',
        ],
      });
      try {
        actions.current.mockResolvedValue({
          ok: true,
          call: open({
            role: 'CALLEE',
            ringExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          }),
        });
        await draw(false);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(31_000);
        });
        expect(host.textContent).toContain('screen.ringing');
        expect(host.textContent).toContain('"seconds":');
        expect(host.textContent).not.toContain('"seconds":0');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('counts a ring from its arrival when the device clock is an hour ahead', async () => {
    actions.current.mockResolvedValue({
      ok: true,
      call: open({ role: 'CALLEE', ringExpiresAt: new Date(Date.now() - 3_600_000).toISOString() }),
    });
    await draw(false);
    expect(host.textContent).toContain('"seconds":30');
  });
});
