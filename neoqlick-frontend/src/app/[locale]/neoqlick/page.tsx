import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import styles from '@/components/neoqlick/neoqlick.module.css';
import { PortalCities } from '@/components/neoqlick/PortalCities';
import { JsonLd } from '@/components/seo/JsonLd';
import { Button } from '@/components/ui/Button';
import { Icon, type IconName } from '@/components/ui/Icon';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { BRAND, BRAND_COLORS, CONTACT_EMAIL } from '@/lib/brand';
import { NEOQLICK_TAGLINE } from '@/lib/neoqlick-tagline';
import { TRADE_NAME, env, legalOwner } from '@/lib/env';
import { portalJsonLd } from '@/lib/structured-data';
import { pageMetadata } from '@/lib/seo';
import { neoqlickAccountUrl, shellUrl } from '@/lib/portal-links';
import { webappUrl } from '@/lib/webapp-seo';
import { NEOQLICK_APPS } from '@/lib/webapps';
import { localeFor } from '@/lib/locales';

type PageProps = { params: Promise<{ locale: string }> };

const APP_ICONS: Record<string, IconName> = {
  cruising: 'spot',
  swipe: 'swipe',
  videochat: 'video',
};

/** The brand device: the logo's two circles. */
function Circles({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 64 36" aria-hidden="true" focusable="false">
      <circle cx="24" cy="18" r="18" fill={BRAND_COLORS.white} />
      <circle cx="40" cy="18" r="18" fill={BRAND_COLORS.coral} />
    </svg>
  );
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Metadata' });
  const base = pageMetadata({
    locale,
    title: t('defaultTitle'),
    description: `${t('description')} ${NEOQLICK_TAGLINE}`,
  });
  // The share card names the product with its tagline; Twitter shows the same words and image.
  const shareTitle = `Neoqlick — ${NEOQLICK_TAGLINE}`;
  const shareImages = [{ ...BRAND.ogImage, alt: shareTitle }];
  return {
    ...base,
    openGraph: { ...base.openGraph, title: shareTitle, images: shareImages },
    twitter: { ...base.twitter, title: shareTitle, images: shareImages },
    title: { absolute: t('defaultTitle') },
    robots: { index: true, follow: true },
  };
}

/** The portal's home: the three apps, safety, the account and the company. */
export default async function PortalHomePage({ params }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Neoqlick' });
  const tapps = await getTranslations({ locale, namespace: 'AppSwitcher' });
  const accent = (chunks: ReactNode) => <span className={styles.accent}>{chunks}</span>;

  const safety: { key: 'verify' | 'checkin' | 'block'; icon: IconName }[] = [
    { key: 'verify', icon: 'verified' },
    { key: 'checkin', icon: 'checkin' },
    { key: 'block', icon: 'block' },
  ];

  return (
    <>
      <JsonLd
        data={portalJsonLd({
          site: env.SITE_URL,
          locale,
          name: BRAND.name,
          logoPath: '/neoqlick/png/neoqlick-symbol-512.png',
          email: CONTACT_EMAIL,
        })}
      />
      <section className={styles.hero} data-clip="decor" data-bleed aria-labelledby="portal-title">
        <Circles className={styles.circles} />
        <div className={styles.wrap}>
          <p className={styles.eyebrow}>{t('heroEyebrow')}</p>
          <h1 id="portal-title" className={styles.heroTitle}>
            {t.rich('heroTitle', { accent })}
          </h1>
          <p className={styles.lead}>{t('heroLead')}</p>
          <p className={styles.heroAction}>
            <Button href={shellUrl(locale)} external size="lg" className={styles.heroButton}>
              {t('openApp', { app: BRAND.name })}
            </Button>
          </p>
          <ul className={styles.cards} aria-label={t('appsLabel')}>
            {NEOQLICK_APPS.map((app) => {
              const name = tapps(`apps.${app}.name`);
              return (
                <li key={app}>
                  <div className={`${styles.card} ${styles.appCard}`}>
                    <span className={styles.cardIcon}>
                      <Icon name={APP_ICONS[app]!} size="xl" />
                    </span>
                    <h2 className={styles.cardTitle}>
                      <a
                        href={webappUrl(app, localeFor(app, locale))}
                        className={styles.cardLink}
                        aria-label={t('openApp', { app: name })}
                      >
                        {name}
                      </a>
                    </h2>
                    <p className={styles.cardBody}>{t(`apps.${app}`)}</p>
                    <span className={styles.open} aria-hidden="true">
                      {t('open')} →
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
          <p className={styles.eyebrow} style={{ marginTop: 'var(--space-6)', marginBottom: 0 }}>
            {t('adultNote')}
          </p>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="portal-safety">
        <div className={styles.wrap}>
          <p className={styles.sectionEyebrow}>{t('safety.eyebrow')}</p>
          <h2 id="portal-safety" className={styles.sectionTitle}>
            {t.rich('safety.title', { accent })}
          </h2>
          <ul className={styles.cards}>
            {safety.map(({ key, icon }) => (
              <li key={key}>
                <div className={`${styles.card} ${styles.safetyCard}`}>
                  <span className={styles.cardIcon}>
                    <Icon name={icon} size="lg" />
                  </span>
                  <h3 className={styles.cardTitle}>{t(`safety.${key}.title`)}</h3>
                  <p className={styles.cardBody}>{t(`safety.${key}.body`)}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <PortalCities locale={locale} />

      <section
        className={styles.band}
        data-clip="decor"
        data-bleed
        aria-labelledby="portal-account"
      >
        <Circles className={`${styles.circles} ${styles.circlesLight}`} />
        <div className={styles.wrap}>
          <p className={styles.bandTagline} lang="en">
            {NEOQLICK_TAGLINE}
          </p>
          <h2 id="portal-account">{t('accountTitle')}</h2>
          <p>{t('accountBody')}</p>
          <Button href={neoqlickAccountUrl(locale)} external>
            {t('accountCta')}
          </Button>
        </div>
      </section>

      <section className={styles.section} aria-labelledby="portal-company">
        <div className={`${styles.wrap} ${styles.company}`}>
          <div>
            <h2 id="portal-company">{t('companyTitle')}</h2>
            <p>{t('operator', { name: TRADE_NAME })}</p>
            {legalOwner ? (
              <p>
                <Link href="/legal" className="link-alone">
                  {t('legalLink')}
                </Link>
              </p>
            ) : null}
          </div>
          <div>
            <h2>{t('contactTitle')}</h2>
            <p>{t('contactBody', { email: CONTACT_EMAIL })}</p>
            <p>
              <a href={`mailto:${CONTACT_EMAIL}`} className="link-alone">
                {CONTACT_EMAIL}
              </a>
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
