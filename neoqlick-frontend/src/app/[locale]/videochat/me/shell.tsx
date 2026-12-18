import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { MeShell } from '@/components/app/MeShell';
import { Alert } from '@/components/ui/Alert';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import type { AuthUser } from '@/lib/api/types';
import { getVideochatStatus, type VideochatStatus } from '@/lib/api/videochat';
import { requireUser } from '@/lib/auth/session';
import {
  VIDEOCHAT_ME_SECTIONS,
  videochatMeHref,
  type VideochatMeSection,
} from '@/lib/videochat-me';
import { appPath } from '@/lib/webapp-request';

/** Behind the account: kept out of search results. */
export const ME_ROBOTS: Metadata['robots'] = { index: false, follow: false };

/** A page title from the section's name (the home has the page's own title). */
export async function videochatMeMetadata(
  params: Promise<{ locale: string }>,
  section?: VideochatMeSection,
): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Videochat.me' });
  return { title: section ? t(`sections.${section}.title`) : t('title'), robots: ME_ROBOTS };
}

export type VideochatMeContext = {
  locale: AppLocale;
  user: AuthUser;
  status: VideochatStatus & { profile: NonNullable<VideochatStatus['profile']> };
};

/** The signed-in person and their status, entered or not (Privacy explains itself before). */
export async function readVideochatMe(
  params: Promise<{ locale: string }>,
  section?: VideochatMeSection,
): Promise<{ locale: AppLocale; user: AuthUser; status: VideochatStatus }> {
  const locale = resolveCruisingLocale((await params).locale);
  const user = await requireUser(locale, `/${locale}${videochatMeHref(section)}`);
  return { locale, user, status: await getVideochatStatus() };
}

/**
 * What every page of "My profile" starts with: the signed-in person, then their profile. Without
 * one the person has not entered yet: the room is the entry. There is no other gate.
 */
export async function loadVideochatMe(
  params: Promise<{ locale: string }>,
  section?: VideochatMeSection,
): Promise<VideochatMeContext> {
  const { locale, user, status } = await readVideochatMe(params, section);
  if (!status.profile) redirect(await appPath(`/${locale}/videochat/room`, locale));
  return { locale, user, status: { ...status, profile: status.profile } };
}

/**
 * For a member who entered but has not accepted the rules as they are now: the video chat's pages
 * open without it (settings can be read and changed), but the room, the alerts and the pushes
 * start only after accepting. The entry is the room.
 */
export async function RulesNotice({ locale, accepted }: { locale: AppLocale; accepted: boolean }) {
  if (accepted) return null;
  const t = await getTranslations({ locale, namespace: 'Videochat.me' });
  return (
    <Alert tone="warning">
      {t.rich('rulesNotice', {
        link: (chunks) => (
          <Link href="/videochat/room" prefetch={false}>
            {chunks}
          </Link>
        ),
      })}
    </Alert>
  );
}

/** The way back to the room, at the foot of the home and of every section. */
export async function BackToRoom({ locale }: { locale: AppLocale }) {
  const t = await getTranslations({ locale, namespace: 'Videochat.me' });
  return (
    <p>
      <Link href="/videochat/room">{t('backToRoom')} →</Link>
    </p>
  );
}

/** The frame of a section's page: the title, the sub-navigation at the left and the content. */
export async function VideochatMeFrame({
  locale,
  section,
  accepted,
  children,
}: {
  locale: AppLocale;
  section: VideochatMeSection;
  /** Whether the person accepted the current rules; if not, a notice with the way to the entry. */
  accepted: boolean;
  children: ReactNode;
}) {
  const t = await getTranslations({ locale, namespace: 'Videochat.me' });
  const items = [
    { href: videochatMeHref(), label: t('overview'), current: false },
    ...VIDEOCHAT_ME_SECTIONS.map((id) => ({
      href: videochatMeHref(id),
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
      <RulesNotice locale={locale} accepted={accepted} />
      {children}
      <BackToRoom locale={locale} />
    </MeShell>
  );
}
