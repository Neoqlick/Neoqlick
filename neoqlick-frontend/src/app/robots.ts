import type { MetadataRoute } from 'next';
import { headers } from 'next/headers';
import { env } from '@/lib/env';
import { classifyHost } from '@/lib/hosts';
import { webappForHost } from '@/lib/webapps';
import { webappOrigin } from '@/lib/webapp-seo';

/** Pages behind the account on every host. */
const ACCOUNT_PAGES = ['/*/admin', '/*/login', '/*/forgot-password', '/*/reset-password'];

/** Account-only pages of each web app. */
const APP_PRIVATE_PAGES = {
  videochat: ['/*/room', '/*/contacts', '/*/me', '/*/settings', '/*/videochat/'],
  swipe: [
    '/*/deck',
    '/*/photos',
    '/*/me',
    '/*/matches',
    '/*/img/',
    '/*/swipe/',
    // Flash, Now and Live: the viewer, its image route and the account-only pages.
    '/*/flash/',
    '/*/flash-file/',
    // Destacados of Flashes and the archive: the viewers, the archive screen and their image routes.
    '/*/highlight/',
    '/*/highlight-file/',
    '/*/highlight-cover/',
    '/*/archive',
    '/*/archive-file/',
    '/*/create',
    '/*/my-flashes',
    '/*/now',
    '/*/live',
    '/*/notices',
    '/*/people',
  ],
  // The map's data route is for the page, not for crawlers.
  cruising: [
    '/*/new',
    '/*/my-spots',
    '/*/me',
    '/*/members',
    '/*/messages',
    '/*/meetups',
    '/*/trips',
    '/*/rooms',
    '/*/api/',
    '/*/media/',
    '/*/cruising/',
  ],
} as const;

/**
 * robots.txt of the host asking. The portal lists its own sitemap; the account and admin hosts
 * are never for search; each app's host lists its own sitemap and keeps its account-only pages out.
 */
export default async function robots(): Promise<MetadataRoute.Robots> {
  const host = (await headers()).get('host');
  const { kind } = classifyHost(host);
  if (kind === 'account' || kind === 'admin') {
    return { rules: [{ userAgent: '*', disallow: '/' }] };
  }
  const app = webappForHost(host);
  if (app) {
    return {
      rules: [
        {
          userAgent: '*',
          allow: '/',
          disallow: [...ACCOUNT_PAGES, '/*/register', ...APP_PRIVATE_PAGES[app]],
        },
      ],
      sitemap: `${webappOrigin(app)}/sitemap.xml`,
    };
  }
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: ['/*/login', '/*/register'] }],
    sitemap: `${env.SITE_URL}/sitemap.xml`,
  };
}
