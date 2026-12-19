import type { AppLocale } from '@/i18n/routing';

/**
 * Where the browser posts a Flash: the one helper, so no component builds the string by hand. It is
 * the route's own folder address on every host (like Cruising's media upload), because
 * `src/proxy.ts` leaves it out of its matcher: a body this size must not be buffered there.
 */
export function flashUploadPath(locale: AppLocale | string): string {
  return `/${locale}/swipe/api/flash`;
}
