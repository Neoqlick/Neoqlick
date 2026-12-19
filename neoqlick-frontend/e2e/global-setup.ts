import { request } from '@playwright/test';
import { ADMIN, anonymousIp, API_URL, totp } from './helpers';

/*
 * Signs the admin in once for the whole run (the API allows 5 logins per minute and per IP): the
 * tests reuse the token for API set-up and as the admin's session cookie in the browser.
 *
 * Against an API that requires two-step verification of admins (production's setting) and with
 * E2E_ENABLE_ADMIN_2FA=1 (only CI's second run sets it), the seeded admin turns it on first: the API checks it on every admin call, so the token of this login keeps
 * working once it is on.
 */
export default async function globalSetup() {
  const context = await request.newContext();
  const response = await context.post(`${API_URL}/auth/login`, {
    data: ADMIN,
    headers: anonymousIp(),
  });
  if (!response.ok()) throw new Error(`Admin login failed: ${response.status()}`);
  const { accessToken } = (await response.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };

  // Only when asked for (CI's second run): never turn two-step on for a developer's own admin.
  const probe =
    process.env.E2E_ENABLE_ADMIN_2FA === '1'
      ? await context.get(`${API_URL}/admin/users`, { headers })
      : undefined;
  if (probe?.status() === 403 && (await probe.text()).includes('Two-step verification')) {
    const setup = await context.post(`${API_URL}/auth/2fa/setup`, { headers });
    if (!setup.ok()) throw new Error(`Admin two-step setup failed: ${setup.status()}`);
    const { secret } = (await setup.json()) as { secret: string };
    const enabled = await context.post(`${API_URL}/auth/2fa/enable`, {
      headers,
      data: { code: totp(secret) },
    });
    if (!enabled.ok()) throw new Error(`Admin two-step enable failed: ${enabled.status()}`);
    // The tests sign the admin in again when their token is old: with the code from this secret.
    process.env.E2E_ADMIN_TOTP_SECRET = secret;
  }

  process.env.E2E_ADMIN_TOKEN = accessToken;
  process.env.E2E_ADMIN_TOKEN_AT = String(Date.now());
  await context.dispose();
}
