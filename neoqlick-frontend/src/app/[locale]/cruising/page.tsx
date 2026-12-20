import type { Metadata } from 'next';
import { Suspense } from 'react';
import { PageHeader } from '@/components/ui/PageHeader';
import { getTranslations } from 'next-intl/server';
import { Button } from '@/components/ui/Button';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { TopCities } from '@/components/cruising/TopCities';
import { webappMetadata } from '@/lib/webapp-seo';
import adult from '@/components/adult/adult.module.css';
import { CruisingArt } from '@/components/landing/CruisingArt';
import {
  AdultNotice,
  LandingHero,
  LandingPage,
  LandingPoints,
  LandingSteps,
  landingStyles,
} from '@/components/landing/LandingParts';

type PageProps = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Cruising' });
  return webappMetadata({
    app: 'cruising',
    locale,
    title: t('metaTitle'),
    description: t('metaDescription'),
  });
}

/** cruising.neoqlick.com: what it is, the adults-only notice, how it stays safe, the way in. */
export default async function CruisingLandingPage({ params }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Cruising.landing' });
  const app = await getTranslations({ locale, namespace: 'Cruising' });
  const steps = (['1', '2', '3'] as const).map((n) => ({
    title: t(`how${n}Title`),
    body: t(`how${n}`),
  }));
  const safety = (['1', '2', '3', '4'] as const).map((n) => t(`safety${n}`));

  return (
    <LandingPage>
      <LandingHero art={<CruisingArt />}>
        <PageHeader
          variant="hero"
          eyebrow={t('eyebrow')}
          title={t('title')}
          lead={t('lead')}
          actions={
            <>
              <Button href="/cruising/map">{t('openMap')}</Button>
              <Button href="/cruising/places" variant="secondary">
                {t('browsePlaces')}
              </Button>
              <a className={adult.leaveLink} href="https://www.google.com" rel="noreferrer">
                {t('leave')}
              </a>
            </>
          }
        >
          <AdultNotice badge={app('adultBadge')} title={t('warningTitle')}>
            {t('warning')} <Link href="/cruising/rules">{t('rulesLink')}</Link>
          </AdultNotice>
        </PageHeader>
      </LandingHero>

      <LandingSteps title={t('howTitle')} steps={steps} />
      <LandingPoints title={t('safetyTitle')} points={safety} />
      <Suspense fallback={null}>
        <TopCities locale={locale} id="cruising-top-cities" />
      </Suspense>

      <section className={landingStyles.join}>
        <h2 className={landingStyles.title}>{t('joinTitle')}</h2>
        <p>{t('join')}</p>
        <Button href="/cruising/new" variant="secondary">
          {t('propose')}
        </Button>
      </section>
    </LandingPage>
  );
}
