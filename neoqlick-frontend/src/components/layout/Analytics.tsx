import { headers } from 'next/headers';
import { env } from '@/lib/env';

/**
 * Umami's tracker (cookieless, no personal data), served from this site through /api/stats.
 * Only where the site is really served (not the admin host), and not for visitors who ask not to be
 * tracked. The tag carries the
 * response's CSP nonce (architecture 6.4).
 */
export async function Analytics() {
  const websiteId = env.UMAMI_WEBSITE_ID;
  const siteUrl = env.SITE_URL;
  if (!env.UMAMI_URL || !websiteId) return null;
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <script
      nonce={nonce}
      defer
      src="/api/stats/script.js"
      data-website-id={websiteId}
      data-host-url="/api/stats"
      data-domains={new URL(siteUrl).hostname}
      data-do-not-track="true"
    />
  );
}
