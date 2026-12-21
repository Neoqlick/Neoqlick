/** The apps with a WebSocket of their own in the API (`/v1/<app>/ws`). */
export const SOCKET_APPS = ['videochat', 'swipe'] as const;
export type SocketApp = (typeof SOCKET_APPS)[number];

/**
 * The path a page opens its app's WebSocket at, on the host that serves it (Nginx maps it to the
 * API's `/v1/<app>/ws`): `/ws` on the app's own host. The app host has the sockets of both apps, so
 * there each is under its app's name, with no language: `/videochat/ws`, `/swipe/ws`.
 */
export function appSocketPath(app: SocketApp, ownHost: boolean): string {
  return ownHost ? '/ws' : `/${app}/ws`;
}
