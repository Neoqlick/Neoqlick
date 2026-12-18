import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/app/PageHeader';
import styles from '@/components/app/app.module.css';
import { Alert } from '@/components/ui/Alert';
import { Checkbox } from '@/components/ui/Field';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { resolveCruisingLocale } from '@/i18n/locale';
import { siteLocale } from '@/i18n/routing';
import { getAdultLinks } from '@/lib/api/adult';
import { requireUser } from '@/lib/auth/session';
import {
  API_LINK_APP,
  LINK_APPS,
  LINKS_TEXT_VERSION,
  linkState,
  otherLinkApp,
  parseLinkResult,
  type AdultLinks,
  type LinkApp,
} from '@/lib/linked-profiles';
import { webappUrl } from '@/lib/webapp-seo';
import { linkedProfileAction } from './actions';
import own from './linked-profiles.module.css';

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ result?: string | string[] }>;
};

/** The switches name the apps a person uses: never indexed (the response is never cached either). */
export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'LinkedProfiles.page' });
  return { title: t('nav'), robots: { index: false, follow: false } };
}

/**
 * Linked profiles: one switch per app, each with its own sentence (the consent) and the plain
 * words about who will see it. Works without JavaScript: each switch is a form with a real
 * checkbox posting a Server Action. The apps' pages only link here.
 */
export default async function LinkedProfilesPage({ params, searchParams }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  await requireUser(locale);
  const result = parseLinkResult((await searchParams).result);
  const t = await getTranslations({ locale, namespace: 'LinkedProfiles.page' });
  const tc = await getTranslations({ locale, namespace: 'Common' });
  const names = await getTranslations({ locale, namespace: 'AppSwitcher.apps' });
  const row = await getTranslations({ locale, namespace: 'LinkedProfiles.row' });
  const links: AdultLinks | null = await getAdultLinks().catch(() => null);
  const appName = (app: LinkApp) => names(`${app}.name`);

  return (
    <div className={styles.stack}>
      <PageHeader title={t('title')} lead={t('lead')} />

      <section className={own.who} aria-labelledby="links-who">
        <h2 id="links-who">{t('whoTitle')}</h2>
        <p>{t('whoBody')}</p>
        <p>{t('bothNeeded')}</p>
      </section>

      {/* What the last switch did: a polite status, or an alert for a refusal. */}
      {result === 'saved' ? <Alert tone="success">{tc('saved')}</Alert> : null}
      {result === 'error' ? <Alert tone="error">{tc('genericError')}</Alert> : null}
      {result && result !== 'saved' && result !== 'error' ? (
        <Alert tone="error">{t(`errors.${result}`)}</Alert>
      ) : null}

      {links === null ? <Alert tone="error">{t('loadError')}</Alert> : null}

      {links
        ? LINK_APPS.map((app) => {
            const other = otherLinkApp(app);
            const state = linkState(links, app);
            const entry = links.apps.find((candidate) => candidate.app === API_LINK_APP[app]);
            const enabled = entry?.enabled ?? false;
            const href = webappUrl(app, app === 'cruising' ? locale : siteLocale(locale));
            return (
              <section
                key={app}
                className={styles.panel}
                aria-labelledby={`links-${app}`}
                data-state={state}
              >
                <h2 id={`links-${app}`} className={styles.panelTitle}>
                  {appName(app)}
                </h2>
                <p className={own.consent}>
                  {t('consent', { app: appName(app), other: appName(other) })}
                </p>
                <form
                  action={linkedProfileAction.bind(null, locale)}
                  className={`${styles.form} ${styles.formNarrow}`}
                >
                  <input type="hidden" name="app" value={app} />
                  {/* The version of the sentence above, which the API checks on a turn-on. */}
                  <input type="hidden" name="textVersion" value={LINKS_TEXT_VERSION} />
                  <Checkbox
                    id={`links-${app}-switch`}
                    name="enabled"
                    label={t('switch', { app: appName(app), other: appName(other) })}
                    defaultChecked={enabled}
                    disabled={state === 'notEntered'}
                  />
                  <div className={styles.actions}>
                    <SubmitButton pendingLabel={tc('saving')} disabled={state === 'notEntered'}>
                      {tc('save')}
                    </SubmitButton>
                  </div>
                </form>
                <p className={own.state}>
                  {t(`state.${state}`, { app: appName(app), other: appName(other) })}
                </p>
                {state === 'notEntered' ? (
                  <p>
                    <a href={href}>{t('openApp', { app: appName(app) })}</a>
                  </p>
                ) : (
                  <p className={own.sample}>
                    <span>{t('sample', { app: appName(app) })}</span>
                    <span className={own.sampleChip}>
                      {row('label')} {appName(other)}
                    </span>
                  </p>
                )}
              </section>
            );
          })
        : null}

      <p className={styles.muted}>{t('stored')}</p>
    </div>
  );
}
