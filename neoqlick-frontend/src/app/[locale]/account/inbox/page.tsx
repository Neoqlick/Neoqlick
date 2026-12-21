import { getTranslations } from 'next-intl/server';
import { InboxView } from '@/components/inbox/InboxView';
import { PageHeader } from '@/components/app/PageHeader';
import styles from '@/components/app/app.module.css';
import { resolveCruisingLocale } from '@/i18n/locale';
import { accountPath } from '@/lib/account-links';
import { requireUser } from '@/lib/auth/session';
import { conversationPath, itemApp, parseInboxFilter } from '@/lib/inbox';
import { inboxAppUrl } from '@/lib/inbox-links';
import { loadInbox } from '@/lib/inbox-load';

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * One list of the person's conversations from Swipe and Cruising. A Server Component that reads
 * the API on every request (nothing is cached, and the page is `noindex` through the account
 * layout): no route handler, no polling, no reply box. Each row is a plain link to the
 * conversation on its app's own host. Rows of two apps are never joined, and no text is shown.
 */
export default async function AccountInboxPage({ params, searchParams }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale);
  const filter = parseInboxFilter(await searchParams);
  const t = await getTranslations({ locale, namespace: 'AccountSite.inbox' });
  const page = await loadInbox(filter, locale, `/${locale}/account/inbox`);

  return (
    <div className={styles.stack}>
      <PageHeader title={t('title')} lead={t('lead')} />
      {await InboxView({
        locale,
        page,
        filter,
        base: accountPath('/inbox'),
        rowHref: (item) =>
          inboxAppUrl(itemApp(item), locale, conversationPath(itemApp(item), item.id)),
        appHref: (app) => inboxAppUrl(app, locale),
        empty: { title: t('emptyTitle'), body: t('emptyBody') },
        errorTitle: t('errorTitle'),
      })}
    </div>
  );
}
