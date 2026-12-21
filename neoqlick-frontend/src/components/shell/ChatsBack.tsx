import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import type { AppLocale } from '@/i18n/routing';
import { CHATS_HREF } from '@/lib/shell-bar';
import { onShellHost } from '@/lib/shell-request';

/**
 * The way back from an open conversation on the app host, where the bar is hidden: to Chats, a page
 * load of its own. On the other hosts it is whatever the page had (`children`), or nothing.
 */
export async function ChatsBack({
  locale,
  children = null,
}: {
  locale: AppLocale;
  children?: ReactNode;
}) {
  if (!(await onShellHost())) return children;
  const t = await getTranslations({ locale, namespace: 'Shell.chats' });
  return (
    <p>
      <a href={`/${locale}${CHATS_HREF}`} className="link-alone">
        {t('back')}
      </a>
    </p>
  );
}
