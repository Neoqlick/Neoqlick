// @vitest-environment happy-dom
import { act, useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mounted } from './test-support';
import { usePlacePosition, type PlacePosition } from './usePlacePosition';

const state = mounted();
type Api = ReturnType<typeof usePlacePosition>;
let api: Api;

function Probe() {
  const hook = usePlacePosition();
  useEffect(() => {
    api = hook;
  });
  return <output>{JSON.stringify(hook.state)}</output>;
}

type Success = (position: { coords: { latitude: number; longitude: number } }) => void;
type Failure = () => void;
let getCurrentPosition: ReturnType<typeof vi.fn>;
let succeed: Success;
let fail: Failure;

beforeEach(async () => {
  vi.useFakeTimers();
  getCurrentPosition = vi.fn((ok: Success, no: Failure) => {
    succeed = ok;
    fail = no;
  });
  Object.defineProperty(navigator, 'geolocation', {
    value: { getCurrentPosition },
    configurable: true,
  });
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  await act(async () => state.root.render(<Probe />));
});
afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'geolocation');
});

const phase = () => api.state.phase;
const ask = () => act(async () => api.ask());

describe('the position of the Location sticker', () => {
  it('asks the browser for nothing until the tap', () => {
    expect(getCurrentPosition).not.toHaveBeenCalled();
    expect(phase()).toBe('idle');
  });

  it('asks once per tap, with no high accuracy, no cache and a timeout', async () => {
    await ask();
    await ask();
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(getCurrentPosition.mock.calls[0]![2]).toEqual({
      enableHighAccuracy: false,
      timeout: 120_000,
      maximumAge: 0,
    });
    expect(phase()).toBe('asking');
  });

  it('rounds to three decimals before keeping it: the raw value is in no state', async () => {
    await ask();
    await act(async () => succeed({ coords: { latitude: 40.41683123, longitude: -3.70379456 } }));
    expect(api.state).toEqual({ phase: 'ready', position: { lat: 40.417, lon: -3.704 } });
    const html = state.container.innerHTML;
    expect(html).not.toMatch(/40\.4168|3\.7037/);
    expect(JSON.stringify(api.state)).not.toMatch(/40\.4168|3\.7037/);
  });

  it('ends as off when refused, with no second ask', async () => {
    await ask();
    await act(async () => fail());
    expect(phase()).toBe('off');
    await ask();
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
  });

  it('says off when the browser is slow, and still takes a position that comes while the sheet is open', async () => {
    await ask();
    await act(async () => {
      vi.advanceTimersByTime(8500);
    });
    expect(phase()).toBe('off');
    // The person was reading the permission prompt: the answer comes late and is welcome.
    await act(async () => succeed({ coords: { latitude: 40.41683, longitude: -3.70379 } }));
    expect(api.state).toEqual({ phase: 'ready', position: { lat: 40.417, lon: -3.704 } });
  });

  it('ignores an answer that comes after the sheet was closed', async () => {
    await ask();
    await act(async () => {
      vi.advanceTimersByTime(8500);
    });
    await act(async () => api.reset());
    await act(async () => succeed({ coords: { latitude: 1.2345, longitude: 2.3456 } }));
    expect(phase()).toBe('idle');
  });

  it('is off, and asks nothing, where the browser has no geolocation or the page is not secure', async () => {
    Reflect.deleteProperty(navigator, 'geolocation');
    await ask();
    expect(phase()).toBe('off');
    expect(getCurrentPosition).not.toHaveBeenCalled();
    await act(async () => api.reset());
    Object.defineProperty(navigator, 'geolocation', {
      value: { getCurrentPosition },
      configurable: true,
    });
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
    await ask();
    expect(phase()).toBe('off');
    expect(getCurrentPosition).not.toHaveBeenCalled();
  });

  it('is off for a position that is not one', async () => {
    await ask();
    await act(async () => succeed({ coords: { latitude: 95, longitude: 0 } }));
    expect(phase()).toBe('off');
  });

  it('forgets the position on reset, ignores an answer still on its way and can ask again', async () => {
    await ask();
    await act(async () => api.reset());
    expect(phase()).toBe('idle');
    await act(async () => succeed({ coords: { latitude: 40.417, longitude: -3.704 } }));
    expect(phase()).toBe('idle');
    await ask();
    expect(getCurrentPosition).toHaveBeenCalledTimes(2);
    await act(async () => succeed({ coords: { latitude: 40.417, longitude: -3.704 } }));
    const ready: PlacePosition = { phase: 'ready', position: { lat: 40.417, lon: -3.704 } };
    expect(api.state).toEqual(ready);
    await act(async () => api.reset());
    expect(phase()).toBe('idle');
  });

  it('ignores an answer that arrives after the component is gone', async () => {
    await ask();
    await act(async () => state.root.unmount());
    expect(() => succeed({ coords: { latitude: 40.417, longitude: -3.704 } })).not.toThrow();
    state.root = (await import('react-dom/client')).createRoot(state.container);
  });
});
