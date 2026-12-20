import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import { adultReasonText } from './adult';

/** Server side: turns a suspension's reason into text in the viewer's language. */
export async function getAdultReasonText(locale: AppLocale): Promise<(reason: string) => string> {
  const t = await getTranslations({ locale, namespace: 'AdultReasons' });
  return (reason) => adultReasonText(reason, (code) => t(code as never));
}
