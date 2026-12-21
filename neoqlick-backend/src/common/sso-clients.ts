import { WEBAPPS } from './webapps.js';

/**
 * The hosts that get their sessions from the account host by single sign-on: the three apps, `app`
 * (the app host, `app.neoqlick.com`, with the signed-in screens of the three) and the admin panel
 * (`admin.neoqlick.com`). A client's name is its host's first label. The account host itself is not a client: it is where people sign in. The portal has no session.
 */
export const SSO_CLIENTS = [...WEBAPPS, 'app', 'admin'] as const;
export type SsoClient = (typeof SSO_CLIENTS)[number];

export function isSsoClient(value: unknown): value is SsoClient {
  return typeof value === 'string' && (SSO_CLIENTS as readonly string[]).includes(value);
}
