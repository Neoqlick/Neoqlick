import { getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import { Breadcrumb } from '@/components/seo/Breadcrumb';
import { JsonLd } from '@/components/seo/JsonLd';
import { LandingAccountButtons } from '@/components/adult/LandingAccountButtons';
import { AdultNotice, LandingFaq } from '@/components/landing/LandingParts';
import { Button } from '@/components/ui/Button';
import { Card, CardLink } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { Page } from '@/components/ui/Page';
import adult from '@/components/adult/adult.module.css';
import { resolveCruisingLocale } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import { BRAND } from '@/lib/brand';
import { env } from '@/lib/env';
import { getCurrentUser } from '@/lib/auth/session';
import { fitDescription, fitTitle } from '@/lib/seo-text';
import { videochatPageJsonLd } from '@/lib/structured-data';
import {
  VIDEOCHAT_PAGES,
  VIDEOCHAT_PAGE_PATH,
  videochatPageHref,
  type VideochatPage,
} from '@/lib/videochat-pages';
import { webappMetadata, webappUrl } from '@/lib/webapp-seo';
import styles from './SupportPage.module.css';

type Section = { title: string; body: string };
type Question = { q: string; a: string };

/** The metadata of one supporting page: its own title and description, canonical and hreflang. */
export async function supportPageMetadata(
  page: VideochatPage,
  rawLocale: string,
): Promise<Metadata> {
  const locale = resolveCruisingLocale(rawLocale);
  const t = await getTranslations({ locale, namespace: `Videochat.pages.${page}` });
  return webappMetadata({
    app: 'videochat',
    locale,
    path: VIDEOCHAT_PAGE_PATH[page],
    title: fitTitle([t('metaTitle')], BRAND.name),
    description: fitDescription([t('metaDescription')]),
  });
}

type Guide = { id: string; href: string; title: string; body: string };

/**
 * The cards of the video chat's other pages: the landing and the other two supporting pages on a
 * supporting page, the three supporting pages on the landing.
 */
async function loadGuides(locale: AppLocale, current?: VideochatPage) {
  const shared = await getTranslations({ locale, namespace: 'Videochat.pages' });
  const cards: Guide[] = await Promise.all(
    VIDEOCHAT_PAGES.filter((page) => page !== current).map(async (page) => {
      const t = await getTranslations({ locale, namespace: `Videochat.pages.${page}` });
      return {
        id: page,
        href: videochatPageHref(page),
        title: t('linkTitle'),
        body: t('linkBody'),
      };
    }),
  );
  if (current) {
    cards.unshift({
      id: 'landing',
      href: '/videochat',
      title: shared('landingLinkTitle'),
      body: shared('landingLinkBody'),
    });
  }
  return { heading: shared('guidesTitle'), cards };
}

function Guides({ heading, cards }: { heading: string; cards: Guide[] }) {
  return (
    <section className={styles.guides} aria-labelledby="videochat-guides">
      <h2 id="videochat-guides">{heading}</h2>
      {/* oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role when list-style is none */}
      <ul className={styles.cards} role="list">
        {cards.map((card) => (
          <Card as="li" key={card.id} compact interactive bordered>
            <h3>
              <CardLink href={card.href}>{card.title}</CardLink>
            </h3>
            <p>{card.body}</p>
          </Card>
        ))}
      </ul>
    </section>
  );
}

/** The landing's block of cards: the three supporting pages. */
export async function VideochatGuides({ locale }: { locale: AppLocale }) {
  return <Guides {...await loadGuides(locale)} />;
}

/**
 * One of the video chat's supporting pages (`/random-video-chat`, `/safe-video-chat`,
 * `/gay-video-chat`): text for people who search the intent, the 18+ notice, the FAQ and the way in.
 */
export async function SupportPage({ page, rawLocale }: { page: VideochatPage; rawLocale: string }) {
  const locale = resolveCruisingLocale(rawLocale);
  const t = await getTranslations({ locale, namespace: `Videochat.pages.${page}` });
  const shared = await getTranslations({ locale, namespace: 'Videochat.pages' });
  const meta = await getTranslations({ locale, namespace: 'Videochat' });
  const landing = await getTranslations({ locale, namespace: 'Videochat.landing' });
  const guides = await loadGuides(locale, page);
  const user = await getCurrentUser();
  const room = `/${locale}/videochat/room`;
  const sections = t.raw('sections') as Section[];
  const faq = t.raw('faq') as Question[];
  const crumbs = [{ name: shared('homeCrumb'), href: '/videochat' }, { name: t('crumb') }];
  const url = webappUrl('videochat', locale, VIDEOCHAT_PAGE_PATH[page]);
  const ways = user ? (
    <Button href="/videochat/room">{landing('enter')}</Button>
  ) : (
    <LandingAccountButtons
      registerLabel={landing('createAccount')}
      signInLabel={landing('signIn')}
      registerHref={`/register?next=${encodeURIComponent(room)}`}
      signInHref={`/login?next=${encodeURIComponent(room)}`}
    />
  );

  return (
    <Page as="article" width="narrow" className={adult.flow}>
      <JsonLd
        data={videochatPageJsonLd({
          site: env.SITE_URL,
          url,
          landingUrl: webappUrl('videochat', locale),
          locale,
          name: t('title'),
          description: t('metaDescription'),
          organization: BRAND.name,
          crumbs: crumbs.map((crumb) => ({
            name: crumb.name,
            url: crumb.href ? webappUrl('videochat', locale) : url,
          })),
          faq,
        })}
      />
      <Breadcrumb label={shared('breadcrumbLabel')} items={crumbs} />
      <PageHeader title={t('title')} lead={t('lead')} actions={ways}>
        <AdultNotice badge={meta('adultBadge')} title={shared('adultTitle')}>
          {shared('adultBody')}
        </AdultNotice>
      </PageHeader>
      <div className={styles.body}>
        {sections.map((section) => (
          <section key={section.title} className={styles.section}>
            <h2>{section.title}</h2>
            {section.body.split('\n\n').map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
          </section>
        ))}
      </div>
      <div className={styles.faq}>
        <LandingFaq title={shared('faqTitle')} questions={faq} />
      </div>
      <section className={styles.cta} aria-labelledby="videochat-cta">
        <h2 id="videochat-cta">{shared('ctaTitle')}</h2>
        <p>{shared('ctaBody')}</p>
        <div className={styles.actions}>{ways}</div>
      </section>
      <Guides {...guides} />
    </Page>
  );
}
