import type { MetadataRoute } from 'next';
import { headers } from 'next/headers';
import { routing } from '@/i18n/routing';
import { NEOQLICK_APP_ICONS } from '@/lib/brand';
import { NEOQLICK_TAGLINE } from '@/lib/neoqlick-tagline';
import { webappForHost } from '@/lib/webapps';

/**
 * The installable app's description. On the video chat's host it is the video chat (installs as
 * its own app on phones), on Swipe's host Swipe, on Cruising's host
 * Cruising, anywhere else Neoqlick's own.
 */
export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const incoming = await headers();
  const host = incoming.get('x-forwarded-host')?.split(',')[0]?.trim() || incoming.get('host');
  const app = webappForHost(host);
  // Neoqlick's violet and its mark on night.
  const icons = [...NEOQLICK_APP_ICONS];
  if (app === 'videochat') {
    return {
      id: '/videochat',
      name: 'Neoqlick Videochat',
      short_name: 'Videochat',
      description: 'Random 1:1 video chat for adults.',
      start_url: '/',
      scope: '/',
      // The name and description are English; the pages negotiate the person's own language.
      lang: 'en',
      display: 'standalone',
      orientation: 'portrait',
      background_color: '#ffffff',
      theme_color: '#7c3aed',
      icons,
    };
  }
  if (app === 'cruising') {
    // Cruising: opens the map full screen.
    return {
      id: '/cruising',
      name: 'Cruising',
      short_name: 'Cruising',
      description: 'Cruising spots on a map, for adults (18+).',
      start_url: '/map',
      scope: '/',
      // The name and description are English; the pages negotiate the person's own language.
      lang: 'en',
      display: 'standalone',
      background_color: '#ffffff',
      theme_color: '#7c3aed',
      icons,
    };
  }
  if (app === 'swipe') {
    return {
      id: '/swipe',
      name: 'Swipe',
      short_name: 'Swipe',
      description: 'Swipe (18+).',
      start_url: '/',
      scope: '/',
      // The name and description are English; the pages negotiate the person's own language.
      lang: 'en',
      display: 'standalone',
      orientation: 'portrait',
      background_color: '#ffffff',
      theme_color: '#7c3aed',
      icons,
    };
  }
  // The portal, the account host and the admin host: Neoqlick's own name.
  return {
    name: 'Neoqlick',
    short_name: 'Neoqlick',
    description: `Apps for adults (18+). ${NEOQLICK_TAGLINE}`,
    start_url: `/${routing.defaultLocale}`,
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#7c3aed',
    icons,
  };
}
