import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import { BRAND } from '@/lib/brand';
import { shellUrl } from '@/lib/portal-links';
import { OldAppNotice } from './OldAppNotice';

/** The notice of the older installed apps, for the frames of their hosts and of the portal. */
export async function OldAppSlot({ locale }: { locale: AppLocale }) {
  const t = await getTranslations({ locale, namespace: 'Install' });
  const tn = await getTranslations({ locale, namespace: 'Neoqlick' });
  const ts = await getTranslations({ locale, namespace: 'Shell.create' });
  return (
    <OldAppNotice
      href={shellUrl(locale)}
      texts={{
        notice: t('old'),
        open: tn('openApp', { app: BRAND.name }),
        close: ts('close'),
      }}
    />
  );
}
