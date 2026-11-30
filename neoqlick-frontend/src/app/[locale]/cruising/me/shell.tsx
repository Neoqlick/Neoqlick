import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { getTranslations } from 'next-intl/server';
import adult from '@/components/adult/adult.module.css';
import styles from '@/components/cruising/CruisingProfile.module.css';
import { MeNav } from '@/components/cruising/MeNav';
import { redirect } from 'next/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import { getCruisingStatus, type CruisingStatus } from '@/lib/api/cruising';
import { requireUser } from '@/lib/auth/session';
import { meHref, meSections, type MeSection } from '@/lib/cruising-profile';
import { appPath } from '@/lib/webapp-request';
import { CruisingGate } from '../Gate';

/** Behind the account: kept out of search results. */
export const ME_ROBOTS: Metadata['robots'] = { index: false, follow: false };

/** A page title from the section's name (the overview has the page's own title). */
export async function meMetadata(
  params: Promise<{ locale: string }>,
  section?: MeSection,
): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Cruising.me' });
  return { title: section ? t(`sections.${section}`) : t('title'), robots: ME_ROBOTS };
}

export type MeContext =
  { ok: false; gate: ReactNode } | { ok: true; locale: AppLocale; status: CruisingStatus };

/**
 * What every page of `/me` starts with: the signed-in person, then Cruising's gate (entry,
 * suspension). The sections that need a username send people without one to the overview.
 */
export async function loadMe(
  params: Promise<{ locale: string }>,
  section?: MeSection,
): Promise<MeContext> {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale, `/${locale}/cruising/me${section ? `/${section}` : ''}`);
  const status = await getCruisingStatus();
  const gate = await CruisingGate({ locale, status });
  if (gate) return { ok: false, gate };
  if (section && !meSections(Boolean(status.profile?.nickname)).includes(section)) {
    redirect(await appPath(`/${locale}/cruising/me`, locale));
  }
  return { ok: true, locale, status };
}

/** The frame of `/me`'s pages: the title, the sub-navigation and the page's content. */
export async function MeFrame({
  locale,
  status,
  section,
  title,
  lead,
  children,
}: {
  locale: AppLocale;
  status: CruisingStatus;
  /** The page's section; none for the overview. */
  section?: MeSection;
  title: string;
  lead?: string;
  children: ReactNode;
}) {
  const t = await getTranslations({ locale, namespace: 'Cruising.me' });
  const items = [
    { href: meHref(), label: t('overview'), current: section === undefined },
    ...meSections(Boolean(status.profile?.nickname)).map((id) => ({
      href: meHref(id),
      label: t(`sections.${id}`),
      current: section === id,
    })),
  ];
  return (
    <div className={styles.page}>
      <div className={styles.pageHead}>
        <h1 className={adult.pageTitle}>{title}</h1>
        {lead ? <p className={styles.muted}>{lead}</p> : null}
      </div>
      <div className={styles.layout}>
        <MeNav label={t('sectionsLabel')} items={items} />
        <div className={styles.meSections}>{children}</div>
      </div>
    </div>
  );
}
