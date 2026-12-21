import type { MetadataRoute } from 'next';
import { headers } from 'next/headers';
import { env } from '@/lib/env';
import { classifyHost } from '@/lib/hosts';
import { webappForHost } from '@/lib/webapps';
import { webappOrigin } from '@/lib/webapp-seo';
import { robotsDisallow } from '@/lib/robots-rules';

/**
 * robots.txt of the host asking. The portal lists its own sitemap; the account and admin hosts
 * are never for search; the app host (every answer of it is `noindex`) blocks nothing, because a
 * crawler that may not read a page never sees its header, and has no sitemap; each app's host lists its own sitemap and keeps its account-only pages out.
 */
export default async function robots(): Promise<MetadataRoute.Robots> {
  const host = (await headers()).get('host');
  const { kind } = classifyHost(host);
  if (kind === 'account' || kind === 'admin') {
    return { rules: [{ userAgent: '*', disallow: '/' }] };
  }
  if (kind === 'shell') return { rules: [{ userAgent: '*', allow: '/' }] };
  const app = webappForHost(host);
  if (app) {
    return {
      rules: [
        {
          userAgent: '*',
          allow: '/',
          disallow: robotsDisallow(app),
        },
      ],
      sitemap: `${webappOrigin(app)}/sitemap.xml`,
    };
  }
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: robotsDisallow(null) }],
    sitemap: `${env.SITE_URL}/sitemap.xml`,
  };
}
