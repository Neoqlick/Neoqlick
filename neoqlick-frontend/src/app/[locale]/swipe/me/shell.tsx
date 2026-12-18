import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { MeShell } from '@/components/app/MeShell';
import { resolveCruisingLocale } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import { getSwipeStatus, type SwipeStatus } from '@/lib/api/swipe';
import { requireUser } from '@/lib/auth/session';
import { SWIPE_ME_SECTIONS, swipeMeHref, type SwipeMeSection } from '@/lib/swipe-me';
import { appPath } from '@/lib/webapp-request';
import { SwipeGate } from '../Gate';

/** Behind the account: kept out of search results. */
export const ME_ROBOTS: Metadata['robots'] = { index: false, follow: false };

/** A page title from the section's name (the home has the page's own title). */
export async function swipeMeMetadata(
  params: Promise<{ locale: string }>,
  section?: SwipeMeSection,
): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Swipe.me' });
  return { title: section ? t(`sections.${section}.title`) : t('title'), robots: ME_ROBOTS };
}

export type SwipeMeContext =
  | { ok: false; gate: ReactNode }
  | {
      ok: true;
      locale: AppLocale;
      status: SwipeStatus & { profile: NonNullable<SwipeStatus['profile']> };
    };

/**
 * What every page of "My profile" starts with: the signed-in person, then Swipe's gate (the entry,
 * a suspension). Without a profile the person has not entered yet: the deck is the entry.
 */
export async function loadSwipeMe(
  params: Promise<{ locale: string }>,
  section?: SwipeMeSection,
): Promise<SwipeMeContext> {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale, `/${locale}${swipeMeHref(section)}`);
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return { ok: false, gate };
  if (!status.profile) redirect(await appPath(`/${locale}/swipe/deck`, locale));
  return { ok: true, locale, status: { ...status, profile: status.profile } };
}

/** The frame of a section's page: the title, the sub-navigation at the left and the content. */
export async function SwipeMeFrame({
  locale,
  section,
  children,
}: {
  locale: AppLocale;
  section: SwipeMeSection;
  children: ReactNode;
}) {
  const t = await getTranslations({ locale, namespace: 'Swipe.me' });
  const items = [
    { href: swipeMeHref(), label: t('overview'), current: false },
    ...SWIPE_ME_SECTIONS.map((id) => ({
      href: swipeMeHref(id),
      label: t(`sections.${id}.title`),
      current: id === section,
    })),
  ];
  return (
    <MeShell
      title={t(`sections.${section}.title`)}
      lead={t(`sections.${section}.lead`)}
      nav={{ label: t('navLabel'), items }}
    >
      {children}
    </MeShell>
  );
}
