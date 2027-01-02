import { getTranslations } from 'next-intl/server';
import { Button } from '@/components/ui/Button';
import type { AppLocale } from '@/i18n/routing';

/**
 * The way through a list the API pages: "Show more" while there is a next page, and a way back to
 * the newest from a later one. Small buttons sized to their text.
 */
export async function PagedLinks({
  locale,
  nextHref,
  firstHref,
}: {
  locale: AppLocale;
  /** The next page; none on the last one. */
  nextHref: string | null;
  /** The first page; none while on it. */
  firstHref: string | null;
}) {
  if (!nextHref && !firstHref) return null;
  const t = await getTranslations({ locale, namespace: 'Cruising.paging' });
  return (
    <p>
      {nextHref ? (
        <Button href={nextHref} variant="secondary" size="sm">
          {t('more')}
        </Button>
      ) : null}
      {nextHref && firstHref ? ' ' : null}
      {firstHref ? (
        <Button href={firstHref} variant="link">
          {t('first')}
        </Button>
      ) : null}
    </p>
  );
}
