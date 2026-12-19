import { BRAND } from '@/lib/brand';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { resolveCruisingLocale } from '@/i18n/locale';
import { videochatMeHref } from '@/lib/videochat-me';
import { webappMetadata } from '@/lib/webapp-seo';
import { fitDescription, fitTitle } from '@/lib/seo-text';
import adult from '@/components/adult/adult.module.css';
import { Page } from '@/components/ui/Page';

type PageProps = { params: Promise<{ locale: string }> };
/** `link`: the words of a link to Privacy, after the section that says what others see. */
type Section = { title: string; body: string; link?: string };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Videochat.rules' });
  return webappMetadata({
    app: 'videochat',
    locale,
    path: '/rules',
    title: fitTitle([t('metaTitle')], BRAND.name),
    description: fitDescription([t('metaDescription')]),
  });
}

/** The rules people accept before entering (version VIDEOCHAT_TERMS_VERSION in the API). */
export default async function VideochatRulesPage({ params }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Videochat.rules' });
  const sections = t.raw('sections') as Section[];

  return (
    <Page as="article" width="narrow" className={adult.rules}>
      <h1 className={adult.pageTitle}>{t('title')}</h1>
      <p className={adult.muted}>{t('updated')}</p>
      <p>{t('intro')}</p>
      {sections.map((section) => (
        <section key={section.title}>
          <h2 className={adult.sectionTitle}>{section.title}</h2>
          <p>{section.body}</p>
          {section.link ? (
            <p>
              <Link href={videochatMeHref('privacy')} prefetch={false} className={adult.inlineLink}>
                {section.link}
              </Link>
            </p>
          ) : null}
        </section>
      ))}
    </Page>
  );
}
