import { expect, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import { API_URL } from '../e2e/helpers';

/*
 * What the real-browser realtime tests share. Nothing here needs a hook in the product's code: an
 * init script wraps `RTCPeerConnection` and `WebSocket` in the page to collect the instances the
 * product creates, and the tests read their state and their `getStats()` from outside.
 */

type SocketMessage = { socket: number; type: string };
type Probe = { pcs: RTCPeerConnection[]; sockets: WebSocket[]; messages: SocketMessage[] };
declare global {
  interface Window {
    __rt?: Probe;
  }
}

export type PeerSummary = {
  /** `RTCPeerConnection.connectionState`. */
  state: string;
  /** Type of the local candidate of the selected pair: `relay` when the media goes through TURN. */
  localType: string | null;
  /** Type of the remote candidate of the selected pair. */
  remoteType: string | null;
  /** Video frames decoded from the partner (0 for a connection that only sends). */
  framesDecoded: number;
};

/**
 * Collects every peer connection and WebSocket of the page (and the `type` of every message a
 * socket receives). With `forceRelay` the peer connections are also built with
 * `iceTransportPolicy: 'relay'`, which the video chat does not ask for itself yet (Swipe Live
 * already does): the test then proves the media really crosses coturn.
 */
export async function installProbe(context: BrowserContext, options: { forceRelay: boolean }) {
  await context.addInitScript((forceRelay: boolean) => {
    const probe: Probe = { pcs: [], sockets: [], messages: [] };
    window.__rt = probe;

    const NativePc = window.RTCPeerConnection;
    class ProbedPc extends NativePc {
      constructor(configuration?: RTCConfiguration) {
        super(forceRelay ? { ...configuration, iceTransportPolicy: 'relay' } : configuration);
        probe.pcs.push(this);
      }
    }
    window.RTCPeerConnection = ProbedPc;

    const NativeWs = window.WebSocket;
    class ProbedWs extends NativeWs {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        const index = probe.sockets.push(this) - 1;
        this.addEventListener('message', (event) => {
          try {
            const message = JSON.parse(String(event.data)) as { type?: unknown };
            if (typeof message.type === 'string') {
              probe.messages.push({ socket: index, type: message.type });
            }
          } catch {
            // Not JSON: not one of ours.
          }
        });
      }
    }
    window.WebSocket = ProbedWs;
  }, options.forceRelay);
}

/** State, selected candidate pair and decoded video frames of every peer connection still open. */
export function peers(page: Page): Promise<PeerSummary[]> {
  return page.evaluate(async () => {
    const open = (window.__rt?.pcs ?? []).filter((pc) => pc.connectionState !== 'closed');
    return Promise.all(
      open.map(async (pc): Promise<PeerSummary> => {
        const stats = new Map<string, Record<string, unknown>>();
        (await pc.getStats()).forEach((entry) => stats.set(String(entry.id), entry));
        const all = [...stats.values()];
        // The selected pair: the transport's pointer, else the nominated pair that succeeded.
        const transport = all.find((entry) => entry.type === 'transport');
        const pair =
          stats.get(String(transport?.selectedCandidatePairId ?? '')) ??
          all.find(
            (entry) =>
              entry.type === 'candidate-pair' &&
              entry.nominated === true &&
              entry.state === 'succeeded',
          );
        const type = (id: unknown) => {
          const candidate = stats.get(String(id ?? ''));
          return typeof candidate?.candidateType === 'string' ? candidate.candidateType : null;
        };
        const framesDecoded = all
          .filter((entry) => entry.type === 'inbound-rtp' && entry.kind === 'video')
          .reduce((sum, entry) => sum + Number(entry.framesDecoded ?? 0), 0);
        return {
          state: pc.connectionState,
          localType: type(pair?.localCandidateId),
          remoteType: type(pair?.remoteCandidateId),
          framesDecoded,
        };
      }),
    );
  });
}

/** Waits until at least `count` peer connections are `connected` and returns them. */
export async function connectedPeers(page: Page, count = 1): Promise<PeerSummary[]> {
  await expect
    .poll(async () => (await peers(page)).filter((peer) => peer.state === 'connected').length, {
      message: 'peer connections that reach connected',
      timeout: 60_000,
    })
    .toBeGreaterThanOrEqual(count);
  return peers(page);
}

/** Total decoded video frames over the page's peer connections. */
export async function framesDecoded(page: Page): Promise<number> {
  return (await peers(page)).reduce((sum, peer) => sum + peer.framesDecoded, 0);
}

/** Waits until the page has decoded more than `above` video frames and returns the count. */
export async function waitForFrames(page: Page, above = 0): Promise<number> {
  await expect
    .poll(() => framesDecoded(page), { message: 'decoded video frames', timeout: 30_000 })
    .toBeGreaterThan(above);
  return framesDecoded(page);
}

/** The session cookie the website's server reads, set directly: no login, so no login limit. */
export async function signInWithToken(context: BrowserContext, base: string, token: string) {
  await context.addCookies([{ name: 'cq_at', value: token, url: base, httpOnly: true }]);
}

/** Enters Swipe (the rules and the consent) through the API, as the entry form does. */
export async function onboardSwipe(request: APIRequestContext, token: string) {
  const headers = { Authorization: `Bearer ${token}` };
  const status = await request.get(`${API_URL}/swipe/me`, { headers });
  expect(status.ok()).toBeTruthy();
  const { termsVersion } = (await status.json()) as { termsVersion: string };
  const entered = await request.put(`${API_URL}/swipe/me`, {
    headers,
    data: { acceptTerms: true, consentSpecialData: true, termsVersion },
  });
  expect(entered.ok()).toBeTruthy();
}

/**
 * Where the browser's Live socket goes. In production the page opens `wss://<host>/ws` and Nginx
 * forwards it to the API; `next start` has no such route, and the page's own fallback (the API on
 * :4000 of the same host) is outside the page's CSP. So the page's `/ws` socket is bridged to the
 * API here, which is what Nginx does. The stack must therefore not run on port 3000.
 */
export async function bridgeLiveSocket(context: BrowserContext, apiUrl: string) {
  const target = apiUrl.replace(/^http/, 'ws').replace(/\/v1\/?$/, '/v1/swipe/ws');
  await context.routeWebSocket(/\/ws$/, (page) => {
    // No Origin header: the API accepts that outside production.
    const upstream = new WebSocket(target);
    const waiting: string[] = [];
    upstream.addEventListener('open', () => {
      for (const message of waiting.splice(0)) upstream.send(message);
    });
    upstream.addEventListener('message', (event) => page.send(String(event.data)));
    upstream.addEventListener('close', (event) => page.close({ code: event.code }));
    page.onMessage((message) => {
      if (upstream.readyState === WebSocket.OPEN) upstream.send(String(message));
      else waiting.push(String(message));
    });
    page.onClose(() => upstream.close());
  });
}

/** How many times the page's sockets received a message of this type, from any of them. */
export function received(page: Page, type: string): Promise<number> {
  return page.evaluate(
    (wanted) => (window.__rt?.messages ?? []).filter((message) => message.type === wanted).length,
    type,
  );
}
