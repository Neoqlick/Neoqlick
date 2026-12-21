import { getTranslations } from 'next-intl/server';
import { Button } from '@/components/ui/Button';
import type { AppLocale } from '@/i18n/routing';
import { SHELL_HOME } from '@/lib/shell-host';
import { PortalFrame } from './PortalFrame';
import styles from './neoqlick.module.css';

/**
 * The 404 of every Neoqlick host: the portal's frame and the usual message,
 * never the website's header and footer. `account` shows the header's account link. On the app
 * host (`shell`) it has no app switcher and no footer, and its way home is a page load.
 */
export async function NeoqlickNotFound({
  locale,
  account = true,
  shell = false,
}: {
  locale: AppLocale;
  account?: boolean;
  shell?: boolean;
}) {
  const t = await getTranslations({ locale, namespace: 'NotFound' });
  return (
    <PortalFrame locale={locale} account={account} notFound shell={shell}>
      <section className={styles.notFound}>
        <title>{t('metaTitle')}</title>
        <p className={styles.sectionEyebrow}>{t('eyebrow')}</p>
        <h1>{t('title')}</h1>
        <p>{t('body')}</p>
        {shell ? (
          <Button href={`/${locale}${SHELL_HOME}`} external>
            {t('cta')}
          </Button>
        ) : (
          <Button href="/">{t('cta')}</Button>
        )}
      </section>
    </PortalFrame>
  );
}
