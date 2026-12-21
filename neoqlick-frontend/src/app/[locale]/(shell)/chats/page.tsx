import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { InboxView } from '@/components/inbox/InboxView';
import styles from '@/components/shell/Shell.module.css';
import { Button } from '@/components/ui/Button';
import { Page } from '@/components/ui/Page';
import { PageHeader } from '@/components/ui/PageHeader';
import { resolveCruisingLocale } from '@/i18n/locale';
import { requireUser } from '@/lib/auth/session';
import {
  conversationPath,
  enteredApps,
  itemApp,
  parseInboxFilter,
  type InboxApp,
} from '@/lib/inbox';
import { loadInbox } from '@/lib/inbox-load';
import { CHATS_HREF } from '@/lib/shell-bar';
import { SHELL_HOME } from '@/lib/shell-host';

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** Where an app's new terms are accepted and its suspension is explained: its own gate. */
const GATE: Readonly<Record<InboxApp, string>> = {
  swipe: '/swipe/deck',
  cruising: '/cruising/me',
};

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Shell.chats' });
  return { title: t('title') };
}

/**
 * Chats: the person's conversations of the apps they have entered, in one list, read from the API
 * on every request and never cached. With one app it is a plain list: no filter, no app on the rows
 * and nothing in the page about the other one; with none it names none. A row opens its
 * conversation on this host. Rows are never joined and no text of a message is shown.
 */
export default async function ChatsPage({ params, searchParams }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  const here = `/${locale}${CHATS_HREF}`;
  await requireUser(locale, here);
  let filter = parseInboxFilter(await searchParams);
  let page = await loadInbox(filter, locale, here);
  const entered = page ? enteredApps(page.apps) : [];
  const byApp = entered.length > 1;
  // Nothing on the page filters a person of one app: a filter in the address is not obeyed either.
  if (page && !byApp && (filter.app || filter.unread)) {
    filter = { app: null, unread: false, cursor: null };
    page = await loadInbox(filter, locale, here);
  }
  const t = await getTranslations({ locale, namespace: 'Shell.chats' });
  const audience: InboxApp | 'both' | 'none' = byApp ? 'both' : (entered.at(0) ?? 'none');
  // With every app behind its new terms or a suspension, the lines above say why nothing is listed.
  const blocked =
    page !== null &&
    entered.length > 0 &&
    !Object.values(page.apps).some((state) => state === 'OK');

  return (
    <Page width="narrow" className={styles.page}>
      <PageHeader title={t('title')} lead={t('lead')} />
      {await InboxView({
        locale,
        page,
        filter,
        base: CHATS_HREF,
        rowHref: (item) => `/${locale}/${itemApp(item)}${conversationPath(itemApp(item), item.id)}`,
        appHref: (app) => `/${locale}${GATE[app]}`,
        byApp,
        empty: blocked
          ? null
          : {
              title: t('emptyTitle'),
              body: t(`empty.${audience}`),
              action:
                audience === 'none' ? (
                  <Button href={`/${locale}${SHELL_HOME}`} external>
                    {t('discover')}
                  </Button>
                ) : undefined,
            },
        errorTitle: t('errorTitle'),
      })}
    </Page>
  );
}
