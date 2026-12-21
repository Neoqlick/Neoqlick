import { afterEach, describe, expect, it, vi } from 'vitest';
import { swipeLiveWsUrl } from './swipe-live';

/** The browser's address, as the function reads it. */
function at(host: string, protocol = 'https:') {
  const [hostname, port = ''] = host.split(':');
  vi.stubGlobal('window', { location: { protocol, host, hostname, port } });
}

afterEach(() => vi.unstubAllGlobals());

describe('where Swipe opens its WebSocket', () => {
  it('is /ws on Swipe’s host, and under the app’s name on the app host', () => {
    at('swipe.neoqlick.com');
    expect(swipeLiveWsUrl(null, true)).toBe('wss://swipe.neoqlick.com/ws');
    at('app.neoqlick.com');
    expect(swipeLiveWsUrl(null, false)).toBe('wss://app.neoqlick.com/swipe/ws');
  });

  it('is the API’s own port in local development', () => {
    at('app.neoqlick.localhost:3000', 'http:');
    expect(swipeLiveWsUrl(null, false)).toBe('ws://app.neoqlick.localhost:4000/v1/swipe/ws');
  });
});
