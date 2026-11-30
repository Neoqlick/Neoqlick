import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import { THEMES } from '@/lib/theme';
import { setThemeAction } from '@/lib/theme-actions';
import { getTheme } from '@/lib/theme-server';
import styles from './ThemeChoice.module.css';

/**
 * System / Light / Dark: three buttons of one form, so it works without JavaScript. The pressed
 * one is the current choice; the server keeps it in a cookie and renders the page again.
 */
export async function ThemeChoice({
  locale,
  className,
}: {
  locale: AppLocale;
  className?: string;
}) {
  const t = await getTranslations({ locale, namespace: 'Theme' });
  const current = await getTheme();

  return (
    <form action={setThemeAction} className={[styles.form, className ?? ''].join(' ').trim()}>
      <fieldset className={styles.group}>
        <legend className={styles.legend}>{t('label')}</legend>
        <div className={styles.options}>
          {THEMES.map((theme) => (
            <button
              key={theme}
              type="submit"
              name="theme"
              value={theme}
              className={styles.option}
              aria-pressed={theme === current}
            >
              {t(theme)}
            </button>
          ))}
        </div>
      </fieldset>
    </form>
  );
}
