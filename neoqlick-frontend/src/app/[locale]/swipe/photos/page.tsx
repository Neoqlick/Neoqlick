import { redirect } from 'next/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { swipeMeHref } from '@/lib/swipe-me';
import { appPath } from '@/lib/webapp-request';

/**
 * The old page of my photos and settings, which mails, pushes and bookmarks still link to: it is
 * `/swipe/me` now. A temporary redirect (HTTP 307) with no fragment: the browser keeps its own, and the
 * home's script moves the old anchors to the pages that hold them.
 */
export default async function SwipePhotosRedirect({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const locale = resolveCruisingLocale((await params).locale);
  redirect(await appPath(`/${locale}${swipeMeHref()}`, locale));
}
