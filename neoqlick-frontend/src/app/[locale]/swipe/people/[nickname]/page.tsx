import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { AlsoOnRow } from '@/components/adult/AlsoOnRow';
import adult from '@/components/adult/adult.module.css';
import { PersonPage } from '@/components/swipe/PersonPage';
import { Button } from '@/components/ui/Button';
import { resolveCruisingLocale } from '@/i18n/locale';
import { isApiError } from '@/lib/api/errors';
import { getSwipePerson, getSwipeStatus } from '@/lib/api/swipe';
import { requireUser } from '@/lib/auth/session';
import { isNickname, normalizeNickname } from '@/lib/cruising';
import { profileHref } from '@/lib/profile-address';
import { requestWebapp } from '@/lib/webapp-request';
import { webappOrigin } from '@/lib/webapp-seo';
import { blockPersonAction, reportAction, voteAction } from '../../actions';
import { SwipeGate } from '../../Gate';
import { Page } from '@/components/ui/Page';

type PageProps = { params: Promise<{ locale: string; nickname: string }> };

/**
 * Members only: kept out of search results, and no name is looked up to write them. The canonical
 * is the short address, which has no language and so no `hreflang`; a name that
 * equals a page's address has none.
 */
export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale: rawLocale, nickname: rawNickname } = await params;
  const locale = resolveCruisingLocale(rawLocale);
  const t = await getTranslations({ locale, namespace: 'Swipe.profileView' });
  const { href, short } = profileHref('swipe', normalizeNickname(rawNickname));
  return {
    title: t('pageTitle'),
    robots: { index: false, follow: false },
    alternates: short ? { canonical: `${webappOrigin('swipe')}${href}` } : undefined,
  };
}

/**
 * A person's page, `swipe.neoqlick.com/<username>`: their live photos, badge,
 * age, gender, country, interests and bio, with no ad on it. Signed-out people sign in first,
 * before any name is looked up; then the gate of the app. Every "no" (a name nobody has, a person
 * who is hidden, blocked, reported, suspended or has no photo) is the same 404 page, and once the
 * day's names that found nobody are spent every name answers the same "too many" page.
 */
export default async function SwipePersonPage({ params }: PageProps) {
  const { locale: rawLocale, nickname: rawNickname } = await params;
  const locale = resolveCruisingLocale(rawLocale);
  const nickname = normalizeNickname(rawNickname);
  await requireUser(locale, `/${locale}/swipe/people/${nickname}`);
  // A text that cannot be a username is the same 404, with nothing asked of the API.
  if (!isNickname(nickname)) notFound();
  const status = await getSwipeStatus();
  const gate = await SwipeGate({ locale, status });
  if (gate) return gate;

  let person;
  try {
    person = await getSwipePerson(nickname);
  } catch (error) {
    if (isApiError(error) && error.status === 404) notFound();
    if (isApiError(error) && error.status === 429) {
      const t = await getTranslations({ locale, namespace: 'Swipe.profileView' });
      return (
        <Page as="section" width="card" className={adult.panel}>
          <h1 className={adult.pageTitle}>{t('tooManyTitle')}</h1>
          <p>{t('tooManyBody')}</p>
          <Button href="/swipe/deck">{t('backToDeck')}</Button>
        </Page>
      );
    }
    throw error;
  }

  return (
    <PersonPage
      locale={locale}
      person={person}
      base={(await requestWebapp()) === 'swipe' ? `/${locale}` : `/${locale}/swipe`}
      blur={status.profile?.blurPhotos ?? false}
      superLikesLeft={status.superLikesLeft}
      voteAction={voteAction}
      reportAction={reportAction}
      blockAction={blockPersonAction}
      alsoOn={
        <AlsoOnRow
          locale={locale}
          page="swipe"
          alsoOn={person.alsoOn}
          mine={person.mine === true}
        />
      }
    />
  );
}
