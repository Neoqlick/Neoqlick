import { redirect } from 'next/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { videochatMeHref } from '@/lib/videochat-me';
import { appPath } from '@/lib/webapp-request';

/**
 * The old page of my profile and filters, which bookmarks still link to: it is `/videochat/me` now.
 * A temporary redirect (HTTP 307) with no fragment: the browser keeps its own, and the home's script
 * moves the old anchors to the pages that hold them.
 */
export default async function VideochatSettingsRedirect({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const locale = resolveCruisingLocale((await params).locale);
  redirect(await appPath(`/${locale}${videochatMeHref()}`, locale));
}
