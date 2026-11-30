import { PageHeader } from '@/components/ui/PageHeader';
import { getTranslations } from 'next-intl/server';
import { Button } from '@/components/ui/Button';
import { LandingAccountButtons } from '@/components/adult/LandingAccountButtons';
import { AdZone } from '@/components/videochat/AdZone';
import { Link } from '@/i18n/navigation';
import { resolveLocale } from '@/i18n/locale';
import { getCurrentUser } from '@/lib/auth/session';
import adult from '@/components/adult/adult.module.css';
import styles from '../videochat/videochat.module.css';

type Feature = { title: string; body: string };
type Question = { q: string; a: string };

type PageProps = { params: Promise<{ locale: string }> };

/** swipe.neoqlick.com: what it is, the adult-content warning, and the way in. */
export default async function SwipeLandingPage({ params }: PageProps) {
  const locale = resolveLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Swipe.landing' });
  const user = await getCurrentUser();
  const deck = `/${locale}/swipe/deck`;
  const features = t.raw('features') as Feature[];
  const faq = t.raw('faq') as Question[];

  return (
    <div className={adult.landing}>
      <section>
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
          <div className={adult.warning} role="note">
            <strong>{t('warningTitle')}.</strong> {t('warning')}
          </div>
        </PageHeader>
      </section>

      <section className={adult.columns}>
        <div>
          <h2 className={adult.sectionTitle}>{t('howTitle')}</h2>
          <ol className={adult.steps}>
            {(['1', '2', '3'] as const).map((n) => (
              <li key={n}>
                <strong>{t(`how${n}Title`)}</strong>
                <span>{t(`how${n}`)}</span>
              </li>
            ))}
          </ol>
        </div>
        <div>
          <h2 className={adult.sectionTitle}>{t('safetyTitle')}</h2>
          <ul className={adult.safety}>
            {(['1', '2', '3', '4'] as const).map((n) => (
              <li key={n}>{t(`safety${n}`)}</li>
            ))}
          </ul>
          <p className={adult.afterList}>
            <Link href="/swipe/takedown" className={adult.inlineLink}>
              {t('takedownLink')}
            </Link>
          </p>
        </div>
      </section>

      <section>
        <h2 className={adult.sectionTitle}>{t('featuresTitle')}</h2>
        <ul className={styles.features}>
          {features.map((feature) => (
            <li key={feature.title}>
              <h3 className={styles.featureTitle}>{feature.title}</h3>
              <p>{feature.body}</p>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2 className={adult.sectionTitle}>{t('faqTitle')}</h2>
        <div className={styles.faq}>
          {faq.map(({ q, a }) => (
            <details key={q} className={styles.faqItem}>
              <summary>{q}</summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </section>
      <AdZone app="swipe" zone="pages" />
    </div>
  );
}
