import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { AppLocale } from '@/i18n/routing';
import type { Gender, Interest } from '@/lib/api/videochat';
import { countryFlag, countryName, languageName } from '@/lib/videochat-options';
import styles from './PublicCard.module.css';

/** What the person I talk to sees of me (the API's `PublicProfile`). */
export type PublicProfile = {
  /** Null: the username is hidden, they see no name. */
  nickname: string | null;
  gender: Gender | null;
  country: string | null;
  language: string | null;
  interests: Interest[];
  verified: boolean;
};

/** My card as the people I talk to see it: the name or that there is none, and nothing else. */
export async function PublicCard({
  locale,
  profile,
  headingId,
  children,
}: {
  locale: AppLocale;
  profile: PublicProfile;
  headingId: string;
  /** What can be done about it, under the card. */
  children?: ReactNode;
}) {
  const t = await getTranslations({ locale, namespace: 'Videochat.me.card' });
  const tv = await getTranslations({ locale, namespace: 'Videochat' });
  const tg = await getTranslations({ locale, namespace: 'Videochat.genders' });
  const ti = await getTranslations({ locale, namespace: 'Videochat.interests' });
  const facts = [
    profile.gender ? tg(profile.gender) : null,
    profile.country
      ? `${countryFlag(profile.country)} ${countryName(profile.country, locale)}`
      : null,
    profile.language ? languageName(profile.language, locale) : null,
  ].filter((fact): fact is string => fact !== null);
  const nothing = facts.length === 0 && profile.interests.length === 0;

  return (
    <article className={styles.card} aria-labelledby={headingId}>
      <p className={styles.label}>{t('label')}</p>
      <h2 id={headingId} className={styles.name}>
        {profile.nickname ?? t('noName')}
        {profile.verified ? <VerifiedBadge label={tv('verified')} /> : null}
      </h2>
      {profile.nickname === null ? <p className={styles.label}>{t('noNameHint')}</p> : null}
      {facts.length > 0 ? <p className={styles.facts}>{facts.join(' · ')}</p> : null}
      {profile.interests.length > 0 ? (
        <ul className={styles.chips}>
          {profile.interests.map((interest) => (
            <li key={interest}>{ti(interest)}</li>
          ))}
        </ul>
      ) : null}
      {nothing ? <p className={styles.label}>{t('nothing')}</p> : null}
      {children}
    </article>
  );
}
