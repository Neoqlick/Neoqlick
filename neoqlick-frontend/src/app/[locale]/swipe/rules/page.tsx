import { BRAND } from '@/lib/brand';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { webappMetadata } from '@/lib/webapp-seo';
import { fitDescription, fitTitle } from '@/lib/seo-text';
import adult from '@/components/adult/adult.module.css';
import { Page } from '@/components/ui/Page';

type PageProps = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Swipe.rules' });
  return webappMetadata({
    app: 'swipe',
    locale,
    path: '/rules',
    title: fitTitle([t('title')], BRAND.name),
    description: fitDescription([t('lead')]),
  });
}

const RULES = ['1', '2', '3', '4', '5', '6', '7', '8'] as const;

/** Swipe's rules, accepted on entry (Swipe.rules; version SWIPE_TERMS_VERSION in the API). */
export default async function SwipeRulesPage({ params }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Swipe.rules' });
  const tl = await getTranslations({ locale, namespace: 'Swipe.legal' });
  return (
    <Page as="article" width="narrow" className={adult.rules}>
      <h1 className={adult.pageTitle}>{t('title')}</h1>
      <p className={adult.muted}>{t('lead')}</p>
      <ol>
        {RULES.map((n) => (
          <li key={n}>
            <strong>{t(`rule${n}Title`)}.</strong> {t(`rule${n}`)}
          </li>
        ))}
      </ol>
      <h2 className={adult.sectionTitle}>{t('declarationTitle')}</h2>
      <p>{t('declaration')}</p>
      <h2 className={adult.sectionTitle}>{t('recordingTitle')}</h2>
      <p>{t('recording')}</p>
      <h2 className={adult.sectionTitle}>{t('privacyTitle')}</h2>
      <p>{t('privacy')}</p>
      <p>
        <Link href="/swipe/terms-of-use" className={adult.inlineLink}>
          {tl('terms')}
        </Link>
        {' · '}
        <Link href="/swipe/privacy-policy" className={adult.inlineLink}>
          {tl('privacy')}
        </Link>
      </p>
      <h2 className={adult.sectionTitle}>{t('takedownTitle')}</h2>
      <p>
        {t('takedown')}{' '}
        <Link href="/swipe/takedown" className={adult.inlineLink}>
          {t('takedownLink')}
        </Link>
      </p>
    </Page>
  );
}
