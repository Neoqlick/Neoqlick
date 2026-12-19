import type { Metadata } from 'next';
import { PageHeader } from '@/components/ui/PageHeader';
import { getTranslations } from 'next-intl/server';
import { JsonLd } from '@/components/seo/JsonLd';
import { Button } from '@/components/ui/Button';
import { LandingAccountButtons } from '@/components/adult/LandingAccountButtons';
import { OnlineNow } from '@/components/videochat/OnlineNow';
import { AdZone } from '@/components/videochat/AdZone';
import { InstallApp } from '@/components/videochat/InstallApp';
import { resolveCruisingLocale } from '@/i18n/locale';
import { getVideochatOnline } from '@/lib/api/videochat';
import { getCurrentUser } from '@/lib/auth/session';
import { hasAdultLabel } from '@/lib/adult-label';
import { webappMetadata, webappOrigin, webappUrl } from '@/lib/webapp-seo';
import adult from '@/components/adult/adult.module.css';
import { VideochatArt } from '@/components/landing/VideochatArt';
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
import styles from './videochat.module.css';

type PageProps = { params: Promise<{ locale: string }> };
type Feature = { title: string; body: string };
type Question = { q: string; a: string };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Videochat' });
  return webappMetadata({
    app: 'videochat',
    locale,
    title: t('metaTitle'),
    description: t('metaDescription'),
    siteName: t('metaSuffix'),
    adult: hasAdultLabel('videochat', ''),
  });
}

/** What search engines read about the video chat: the app, who runs it, and the FAQ shown below. */
function structuredData(locale: string, name: string, description: string, faq: Question[]) {
  const url = webappUrl('videochat', locale);
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebApplication',
        '@id': `${url}#app`,
        name,
        description,
        url,
        inLanguage: locale,
        applicationCategory: 'SocialNetworkingApplication',
        operatingSystem: 'Web, Android, iOS, Windows, macOS',
        browserRequirements: 'A camera and a modern browser (WebRTC)',
        isFamilyFriendly: false,
        audience: { '@type': 'PeopleAudience', suggestedMinAge: 18 },
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' },
        publisher: { '@id': `${webappOrigin('videochat')}#org` },
      },
      {
        '@type': 'Organization',
        '@id': `${webappOrigin('videochat')}#org`,
        name: 'Neoqlick',
        url: webappOrigin('videochat'),
      },
      {
        '@type': 'FAQPage',
        '@id': `${url}#faq`,
        inLanguage: locale,
        mainEntity: faq.map(({ q, a }) => ({
          '@type': 'Question',
          name: q,
          acceptedAnswer: { '@type': 'Answer', text: a },
        })),
      },
    ],
  };
}

/** videochat.neoqlick.com: what it is, the adult-content notice, and the way in. */
export default async function VideochatLandingPage({ params }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Videochat.landing' });
  const user = await getCurrentUser();
  const room = `/${locale}/videochat/room`;
  const online = await getVideochatOnline();
  const meta = await getTranslations({ locale, namespace: 'Videochat' });
  const features = t.raw('features') as Feature[];
  const faq = t.raw('faq') as Question[];
  const steps = (['1', '2', '3'] as const).map((n) => ({
    title: t(`how${n}Title`),
    body: t(`how${n}`),
  }));
  const safety = (['1', '2', '3', '4'] as const).map((n) => t(`safety${n}`));

  return (
    <LandingPage>
      <JsonLd data={structuredData(locale, meta('metaSuffix'), meta('metaDescription'), faq)} />
      <LandingHero art={<VideochatArt />}>
        <PageHeader
          variant="hero"
          eyebrow={t('eyebrow')}
          status={<OnlineNow count={online} label={t('online', { count: online ?? 0 })} />}
          title={t('title')}
          lead={t('lead')}
          actions={
            <>
              {user ? (
                <Button href="/videochat/room">{t('enter')}</Button>
              ) : (
                <LandingAccountButtons
                  registerLabel={t('createAccount')}
                  signInLabel={t('signIn')}
                  registerHref={`/register?next=${encodeURIComponent(room)}`}
                  signInHref={`/login?next=${encodeURIComponent(room)}`}
                />
              )}
              <a className={adult.leaveLink} href="https://www.google.com" rel="noreferrer">
                {t('leave')}
              </a>
            </>
          }
        >
          <AdultNotice badge={meta('adultBadge')} title={t('warningTitle')}>
            {t('warning')}
          </AdultNotice>
        </PageHeader>
        {user ? null : <p className={landingStyles.note}>{t('accountNote')}</p>}
        <InstallApp className={styles.install} />
      </LandingHero>

      <LandingSteps title={t('howTitle')} steps={steps} />
      <LandingPoints title={t('safetyTitle')} points={safety} />
      <LandingFeatures title={t('featuresTitle')} features={features} />
      <LandingFaq title={t('faqTitle')} questions={faq} />
      <AdZone zone="pages" />
    </LandingPage>
  );
}
