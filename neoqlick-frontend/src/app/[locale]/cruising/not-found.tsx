import { getLocale, getTranslations } from 'next-intl/server';
import { Button } from '@/components/ui/Button';
import { cruisingLocaleOrDefault } from '@/i18n/locale';
import adult from '@/components/adult/adult.module.css';

/**
 * A city, a country or a spot that does not exist, inside Cruising's own frame (so the page has its
 * `lang`, header and footer). The status is 404; the page's metadata
 * (`webappMissingMetadata`) leaves out the canonical and the alternates, and Next.js writes the
 * one `noindex`.
 */
export default async function CruisingNotFound() {
  const locale = cruisingLocaleOrDefault(await getLocale());
  const t = await getTranslations({ locale, namespace: 'NotFound' });
  const tc = await getTranslations({ locale, namespace: 'Cruising.landing' });
  return (
    <section className={adult.panel}>
      <p className={adult.muted}>{t('eyebrow')}</p>
      <h1 className={adult.pageTitle}>{t('title')}</h1>
      <p className={adult.muted}>{t('body')}</p>
      <p>
        <Button href="/cruising/places">{tc('browsePlaces')}</Button>{' '}
        <Button href="/cruising" variant="secondary">
          {t('cta')}
        </Button>
      </p>
    </section>
  );
}
