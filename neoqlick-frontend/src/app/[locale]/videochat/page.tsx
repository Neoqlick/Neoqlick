import type { Metadata } from 'next';
import { PageHeader } from '@/components/ui/PageHeader';
import { getTranslations } from 'next-intl/server';
import { JsonLd } from '@/components/seo/JsonLd';
import { BRAND } from '@/lib/brand';
import { env } from '@/lib/env';
import { videochatJsonLd } from '@/lib/structured-data';
import { Button } from '@/components/ui/Button';
import { LandingAccountButtons } from '@/components/adult/LandingAccountButtons';
import { OnlineNow } from '@/components/videochat/OnlineNow';
import { AdZone } from '@/components/videochat/AdZone';
import { InstallApp } from '@/components/videochat/InstallApp';
import { VideochatGuides } from '@/components/videochat/SupportPage';
import { resolveCruisingLocale } from '@/i18n/locale';
import { getVideochatOnline } from '@/lib/api/videochat';
import { getCurrentUser } from '@/lib/auth/session';
import { LIVES_HREF } from '@/lib/shell-bar';
import { onShellHost } from '@/lib/shell-request';
import { webappMetadata, webappUrl } from '@/lib/webapp-seo';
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
  });
}

/** videochat.neoqlick.com: what it is, the adult-content notice, and the way in. */
export default async function VideochatLandingPage({ params }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Videochat.landing' });
  const ts = await getTranslations({ locale, namespace: 'Shell' });
  const onShell = await onShellHost();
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
      <JsonLd
        data={videochatJsonLd({
          site: env.SITE_URL,
          url: webappUrl('videochat', locale),
          locale,
          name: meta('metaSuffix'),
          description: meta('metaDescription'),
          organization: BRAND.name,
          faq,
        })}
      />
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
                <>
                  <Button href="/videochat/room">{t('enter')}</Button>
                  {/* The bar's Live opens this page: the Lives list is one tap from it. */}
                  {onShell ? (
                    <Button href={`/${locale}${LIVES_HREF}`} external variant="secondary">
                      {ts('livesLink')}
                    </Button>
                  ) : null}
                </>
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
        {/* The app host has its own invitation, to install Neoqlick. */}
        {(await onShellHost()) ? null : <InstallApp className={styles.install} />}
      </LandingHero>

      <LandingSteps title={t('howTitle')} steps={steps} />
      <LandingPoints title={t('safetyTitle')} points={safety} />
      <LandingFeatures title={t('featuresTitle')} features={features} />
      <LandingFaq title={t('faqTitle')} questions={faq} />
      <VideochatGuides locale={locale} />
      <AdZone zone="pages" />
    </LandingPage>
  );
}
