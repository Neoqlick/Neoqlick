import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CreateList } from '@/components/shell/CreateList';
import styles from '@/components/shell/Shell.module.css';
import { Page } from '@/components/ui/Page';
import { PageHeader } from '@/components/ui/PageHeader';
import { resolveCruisingLocale } from '@/i18n/locale';
import { requireUser } from '@/lib/auth/session';

type PageProps = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Shell.create' });
  return { title: t('title') };
}

/** Create without JavaScript: the bar's sheet as a page, with the same three links. */
export default async function CreatePage({ params }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale, `/${locale}/create`);
  const t = await getTranslations({ locale, namespace: 'Shell.create' });
  return (
    <Page width="narrow" className={styles.page}>
      <PageHeader title={t('title')} lead={t('lead')} />
      <CreateList />
    </Page>
  );
}
