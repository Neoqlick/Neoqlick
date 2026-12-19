import { PageHeader } from '@/components/ui/PageHeader';
import { getTranslations } from 'next-intl/server';
import { Button } from '@/components/ui/Button';
import { LandingAccountButtons } from '@/components/adult/LandingAccountButtons';
import { AdZone } from '@/components/videochat/AdZone';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { getCurrentUser } from '@/lib/auth/session';
import adult from '@/components/adult/adult.module.css';
import { SwipeArt } from '@/components/landing/SwipeArt';
import {
  AdultNotice,
  LandingFaq,
  LandingFeatures,
  LandingHero,
  LandingPage,
  LandingPoints,
  LandingSteps,
  landingStyles,
} from '@/components/landing/LandingParts';

type Feature = { title: string; body: string };
type Question = { q: string; a: string };

type PageProps = { params: Promise<{ locale: string }> };

/** swipe.neoqlick.com: what it is, the adult-content notice, and the way in. */
export default async function SwipeLandingPage({ params }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Swipe.landing' });
  const app = await getTranslations({ locale, namespace: 'Swipe' });
  const user = await getCurrentUser();
  const deck = `/${locale}/swipe/deck`;
  const features = t.raw('features') as Feature[];
  const faq = t.raw('faq') as Question[];
  const steps = (['1', '2', '3'] as const).map((n) => ({
    title: t(`how${n}Title`),
    body: t(`how${n}`),
  }));
  const safety = (['1', '2', '3', '4'] as const).map((n) => t(`safety${n}`));

  return (
    <LandingPage>
      <LandingHero art={<SwipeArt />}>
        <PageHeader
          variant="hero"
          eyebrow={t('eyebrow')}
          title={t('title')}
          lead={t('lead')}
          actions={
            <>
              {user ? (
                <Button href="/swipe/deck">{t('enter')}</Button>
              ) : (
                <LandingAccountButtons
                  registerLabel={t('createAccount')}
                  signInLabel={t('signIn')}
                  registerHref={`/register?next=${encodeURIComponent(deck)}`}
                  signInHref={`/login?next=${encodeURIComponent(deck)}`}
                />
              )}
              <a className={adult.leaveLink} href="https://www.google.com" rel="noreferrer">
                {t('leave')}
              </a>
            </>
          }
        >
          <AdultNotice badge={app('adultBadge')} title={t('warningTitle')}>
            {t('warning')}
          </AdultNotice>
        </PageHeader>
      </LandingHero>

      <LandingSteps title={t('howTitle')} steps={steps} />
      <LandingPoints title={t('safetyTitle')} points={safety}>
        <p className={landingStyles.takedown}>
          <Link href="/swipe/takedown">{t('takedownLink')}</Link>
        </p>
      </LandingPoints>
      <LandingFeatures title={t('featuresTitle')} features={features} />
      <LandingFaq title={t('faqTitle')} questions={faq} />
      <AdZone app="swipe" zone="pages" />
    </LandingPage>
  );
}
