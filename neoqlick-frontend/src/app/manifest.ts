import type { MetadataRoute } from 'next';
import { headers } from 'next/headers';
import { NEOQLICK_APP_ICONS, BRAND } from '@/lib/brand';
import { classifyHost } from '@/lib/hosts';
import { NEOQLICK_TAGLINE } from '@/lib/neoqlick-tagline';
import { webappForHost, type Webapp } from '@/lib/webapps';

type AppManifest = Omit<
  MetadataRoute.Manifest,
  'background_color' | 'theme_color' | 'icons' | 'scope' | 'lang' | 'display'
>;

/**
 * The identity of the installed app: the portal, the account host and the admin host shared one
 * manifest with no `id`, which browsers read as the start URL (`/en`) and installs keep under
 * that id. Changing it would turn an installed app into a second one, so it stays (an id belongs
 * to its origin, so the three hosts do not clash). The app hosts keep the ids they had.
 */
const PORTAL_ID = '/en';

/**
 * What each host installs as. The names and descriptions are English (a manifest is one file per
 * host) and the pages negotiate the person's own language, so `start_url` is the host's root and
 * the proxy adds the language. Every app is "Neoqlick <app>" for the long name and the app's own
 * word for the home screen.
 */
const APPS: Record<Webapp, AppManifest> = {
  videochat: {
    id: '/videochat',
    name: 'Neoqlick Videochat',
    short_name: 'Videochat',
    description: 'Random 1:1 video chat for adults.',
    start_url: '/',
    orientation: 'portrait',
  },
  // Cruising opens the map full screen.
  cruising: {
    id: '/cruising',
    name: 'Neoqlick Cruising',
    short_name: 'Cruising',
    description: 'Cruising spots on a map, for adults (18+).',
    start_url: '/map',
  },
  swipe: {
    id: '/swipe',
    name: 'Neoqlick Swipe',
    short_name: 'Swipe',
    description: 'Swipe (18+).',
    start_url: '/',
    orientation: 'portrait',
  },
};

/** The app host: the one app to install. It names none of the three, and opens Discover. */
const SHELL: AppManifest = {
  id: '/neoqlick',
  name: 'Neoqlick',
  short_name: 'Neoqlick',
  description: 'Neoqlick, for adults only (18+).',
  start_url: '/',
};

const ACCOUNT: AppManifest = {
  id: PORTAL_ID,
  name: 'Neoqlick Account',
  short_name: 'Account',
  description: 'Your Neoqlick account: profile, security, notifications and privacy.',
  start_url: '/',
};

const ADMIN: AppManifest = {
  id: PORTAL_ID,
  name: 'Neoqlick Admin',
  short_name: 'Admin',
  description: 'The Neoqlick moderation panel.',
  start_url: '/',
};

const PORTAL: AppManifest = {
  id: PORTAL_ID,
  name: 'Neoqlick',
  short_name: 'Neoqlick',
  description: `Apps for adults (18+). ${NEOQLICK_TAGLINE}`,
  start_url: '/',
};

/**
 * The installable app's description, per host: each app on its own host, the account and the
 * admin panel on theirs, and Neoqlick's own everywhere else. The colours come from the brand: the
 * window is violet, the splash is the light surface (the site is light only), and the icons are
 * the mark on night. The app host is the one people are asked to install.
 */
export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const incoming = await headers();
  const host = incoming.get('x-forwarded-host')?.split(',')[0]?.trim() || incoming.get('host');
  const app = webappForHost(host);
  const kind = classifyHost(host).kind;
  const own = app
    ? APPS[app]
    : kind === 'shell'
      ? SHELL
      : kind === 'account'
        ? ACCOUNT
        : kind === 'admin'
          ? ADMIN
          : PORTAL;
  return {
    ...own,
    scope: '/',
    lang: 'en',
    display: 'standalone',
    background_color: BRAND.backgroundColor,
    theme_color: BRAND.themeColor,
    icons: [...NEOQLICK_APP_ICONS],
  };
}
