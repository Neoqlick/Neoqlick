import { expect, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import NodeWebSocket from 'ws';
import { API_URL } from '../e2e/helpers';

/*
 * What the real-browser realtime tests share. Nothing here needs a hook in the product's code: an
 * init script wraps `RTCPeerConnection` and `WebSocket` in the page to collect the instances the
 * product creates, and the tests read their state and their `getStats()` from outside.
 */

type SocketMessage = { socket: number; type: string };
type Probe = {
  pcs: RTCPeerConnection[];
  /** `iceTransportPolicy` the product asked for, per peer connection. */
  requested: Map<RTCPeerConnection, string>;
  /** The addresses of the ICE servers each peer connection was given (`turn:`, `stun:`). */
  servers: Map<RTCPeerConnection, string[]>;
  sockets: WebSocket[];
  messages: SocketMessage[];
};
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
  /** Port of the remote candidate of the selected pair: whose door the media goes through. */
  remotePort: number | null;
  /** `iceTransportPolicy` the product itself asked for (`all` when it set none). */
  requestedPolicy: string;
  /** The `turn:` and `turns:` addresses it was given: a call through the media server has none. */
  relays: string[];
  /** `iceTransportPolicy` the connection really runs with. */
  policy: string;
  /** Video frames decoded from the partner (0 for a connection that only sends). */
  framesDecoded: number;
};

/**
 * Collects every peer connection and WebSocket of the page (and the `type` of every message a
 * socket receives), the `iceTransportPolicy` the product asked for and the ICE servers it gave each
 * connection. Nothing is changed: the calls and the Lives reach the media server's one address, and
 * the tests assert that nothing of the page asks for a relay or hands a `turn:` address to a connection.
 */
export async function installProbe(context: BrowserContext) {
  await context.addInitScript(() => {
    const probe: Probe = {
      pcs: [],
      requested: new Map(),
      servers: new Map(),
      sockets: [],
      messages: [],
    };
    window.__rt = probe;

    const NativePc = window.RTCPeerConnection;
    class ProbedPc extends NativePc {
      constructor(configuration?: RTCConfiguration) {
        super(configuration);
        probe.pcs.push(this);
        probe.requested.set(this, configuration?.iceTransportPolicy ?? 'all');
        probe.servers.set(
          this,
          (configuration?.iceServers ?? []).flatMap((server) =>
            Array.isArray(server.urls) ? server.urls : [server.urls],
          ),
        );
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
  });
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
          requestedPolicy: window.__rt?.requested.get(pc) ?? 'unknown',
          relays: (window.__rt?.servers.get(pc) ?? []).filter((url) => /^turns?:/.test(url)),
          policy: pc.getConfiguration().iceTransportPolicy ?? 'all',
          localType: type(pair?.localCandidateId),
          remoteType: type(pair?.remoteCandidateId),
          remotePort: Number(stats.get(String(pair?.remoteCandidateId ?? ''))?.port ?? 0) || null,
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

/**
 * The moving pictures of the other people in a group call: the frames each of their tiles has played
 * (the first tile is the person's own, and is left out).
 */
export function tileFrames(page: Page): Promise<number[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('ul[data-count] > li:not(:first-child) video')].map(
      (video) => (video as HTMLVideoElement).getVideoPlaybackQuality?.().totalVideoFrames ?? 0,
    ),
  );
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

let addressCounter = Math.floor(Math.random() * 60_000) + 1;

/**
 * A private-looking client address of its own (what Nginx puts in `X-Real-IP`), so that each
 * browser context counts in its own bucket of the API's per-IP socket cap, as separate visitors do.
 */
export function clientAddress(): string {
  addressCounter += 1;
  return `10.77.${(addressCounter >> 8) & 255}.${addressCounter & 255}`;
}

/** Whether a close code may be sent in a close frame (1005, 1006 and 1015 are never on the wire). */
function sendable(code: number | undefined): code is number {
  if (code === undefined) return false;
  return (
    code === 1000 ||
    (code >= 1001 && code <= 1014 && code !== 1004 && code !== 1005 && code !== 1006) ||
    (code >= 3000 && code <= 4999)
  );
}

/** Every upstream socket opened by a bridge and not closed yet: `closeBridges` ends them. */
const upstreams = new Set<NodeWebSocket>();

/** Ends the upstream sockets of every bridge: call it where the browser contexts are closed. */
export function closeBridges() {
  for (const upstream of upstreams) upstream.terminate();
  upstreams.clear();
}

export type SocketBridge = {
  /** Kills the TCP connections to the API without a close frame, as a lost network would. */
  drop(): void;
  /**
   * How many sockets went through this bridge, and how many messages of a type the API sent over
   * them. Playwright's own WebSocket mock replaces the page's `WebSocket`, so the probe's counts
   * (`window.__rt.sockets`, `received`) do not see a bridged page.
   */
  opened(): number;
  received(type: string): number;
};

/**
 * Bridges the page's WebSocket to the API, the way Nginx does for `location = /ws`.
 *
 * Like production: the upstream request carries `Origin` (the page's origin, as Nginx's
 * `proxy_set_header Origin $http_origin`), `X-Real-IP` and `X-Forwarded-For` (the client's own
 * address, given here per browser context), messages (text and binary) and close codes and reasons
 * go through both ways, and an upstream failure ends the page's socket.
 *
 * Unlike production: it is Playwright, in the test process, that connects (`next start` has no
 * `/ws` route, and the page's fallback to the API on :4000 is outside its CSP), so there is no
 * TLS, no `Host` rewrite, no 120 s read timeout and no Nginx ping handling; a failed upstream
 * handshake (Nginx would answer 502, the browser seeing 1006) reaches the page as close 1011.
 */
export async function bridgeSocket(
  context: BrowserContext,
  options: { match: RegExp; target: string; origin: string; ip?: string },
): Promise<SocketBridge> {
  const ip = options.ip ?? clientAddress();
  const mine = new Map<NodeWebSocket, () => void>();
  let opened = 0;
  const types: string[] = [];
  await context.routeWebSocket(options.match, (page) => {
    const upstream = new NodeWebSocket(options.target, {
      headers: { Origin: options.origin, 'X-Real-IP': ip, 'X-Forwarded-For': ip },
    });
    upstreams.add(upstream);
    opened += 1;
    const waiting: (string | Buffer)[] = [];
    let ended = false;
    const forget = () => {
      mine.delete(upstream);
      upstreams.delete(upstream);
    };
    const end = (code?: number, reason?: string) => {
      if (ended) return;
      ended = true;
      forget();
      void page.close(sendable(code) ? { code, reason } : undefined);
    };
    mine.set(upstream, () => {
      // No close frame reaches the API (the TCP connection is destroyed). Playwright's routed
      // socket cannot report 1006 to the page, so the page sees a close with this code instead;
      // the product treats every close the same way (`onclose` → lost), so the outcome matches.
      upstream.terminate();
      end(1006, 'network lost');
    });
    upstream.on('open', () => {
      for (const message of waiting.splice(0)) upstream.send(message);
    });
    upstream.on('message', (data, isBinary) => {
      if (!isBinary) {
        try {
          const message = JSON.parse(data.toString()) as { type?: unknown };
          if (typeof message.type === 'string') types.push(message.type);
        } catch {
          // Not JSON: not one of ours.
        }
      }
      page.send(isBinary ? (data as Buffer) : data.toString());
    });
    upstream.on('close', (code, reason) => end(code, reason.toString()));
    upstream.on('error', () => end(1011, 'upstream error'));
    page.onMessage((message) => {
      if (upstream.readyState === NodeWebSocket.OPEN) upstream.send(message);
      else waiting.push(message);
    });
    page.onClose((code, reason) => {
      ended = true;
      forget();
      if (sendable(code)) upstream.close(code, reason);
      else upstream.close();
    });
  });
  return {
    opened: () => opened,
    received: (type) => types.filter((wanted) => wanted === type).length,
    drop: () => {
      if (mine.size === 0) throw new Error('no socket went through this bridge: nothing to drop');
      for (const drop of Array.from(mine.values())) drop();
    },
  };
}

/**
 * Where the browser's Live socket goes. In production the page opens `wss://<host>/ws` and Nginx
 * forwards it to the API: see `bridgeSocket`, which does the same for this page's `/ws`. The
 * stack must therefore not run on port 3000. Every call is a new visitor (its own address).
 */
export function bridgeLiveSocket(context: BrowserContext, apiUrl: string, origin: string) {
  return bridgeSocket(context, {
    match: /\/ws$/,
    target: apiUrl.replace(/^http/, 'ws').replace(/\/v1\/?$/, '/v1/swipe/ws'),
    origin: new URL(origin).origin,
  });
}

/** How many times the page's sockets received a message of this type, from any of them. */
export function received(page: Page, type: string): Promise<number> {
  return page.evaluate(
    (wanted) => (window.__rt?.messages ?? []).filter((message) => message.type === wanted).length,
    type,
  );
}
