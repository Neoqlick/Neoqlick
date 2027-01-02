import { getTranslations } from 'next-intl/server';
import { AdultBlocksList } from '@/components/adult/AdultBlocksList';
import { ActionForm, FormCheckbox } from '@/components/app/ActionForm';
import adult from '@/components/adult/adult.module.css';
import card from '@/components/cruising/CruisingCard.module.css';
import styles from '@/components/cruising/CruisingProfile.module.css';
import { SafetyPanels } from '@/components/cruising/SafetyPanels';
import { Alert } from '@/components/ui/Alert';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { accountUrl } from '@/lib/account-links';
import { listAdultBlocks } from '@/lib/api/adult';
import { firstParam, formatDateTime } from '@/lib/format';
import { callSettingsAction, unblockAction } from '../../actions';
import { loadMe, MeFrame, meMetadata } from '../shell';

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) =>
  meMetadata(params, 'privacy');

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ blocked?: string | string[] }>;
};

/** Sexual health (off unless turned on), the people I blocked, and my data and account. */
export default async function CruisingMePrivacyPage({ params, searchParams }: PageProps) {
  const context = await loadMe(params, 'privacy');
  if (!context.ok) return context.gate;
  const { locale, status } = context;
  const query = await searchParams;
  const t = await getTranslations({ locale, namespace: 'Cruising.me' });
  const tl = await getTranslations({ locale, namespace: 'LinkedProfiles.settings' });
  const tc = await getTranslations({ locale, namespace: 'Calls' });
  const tcm = await getTranslations({ locale, namespace: 'Common' });
  const profile = status.profile;
  const blocks = await listAdultBlocks('CRUISING').catch(() => []);
  const panel = `${card.card} ${card.panel}`;

  return (
    <MeFrame
      locale={locale}
      status={status}
      section="privacy"
      title={t('sections.privacy')}
      lead={t('sectionLeads.privacy')}
    >
      {firstParam(query.blocked) ? <Alert tone="success">{t('blockedDone')}</Alert> : null}
      <SafetyPanels locale={locale} part="health" className={panel} checkInSpot={null} />

      {profile ? (
        <section id="me-blocks" className={panel} aria-labelledby="me-blocks-title">
          <h2 id="me-blocks-title" className={card.title}>
            {t('blocksTitle')}
          </h2>
          {blocks.length === 0 ? (
            <p className={styles.muted}>{t('blocksEmpty')}</p>
          ) : (
            <>
              <p className={styles.muted}>{t('blocksLead')}</p>
              <AdultBlocksList
                blocks={blocks}
                otherApp={t('blockOtherApp')}
                blockedOn={(date) => t('blockedOn', { date })}
                blockedIn={(app, date) => t('blockedOnIn', { app, date })}
                date={(iso) => formatDateTime(iso, locale)}
                action={(block) => (
                  <ActionForm action={unblockAction.bind(null, locale, block.ref)}>
                    <SubmitButton variant="secondary" size="sm" pendingLabel={t('unblocking')}>
                      {t('unblock')}
                    </SubmitButton>
                  </ActionForm>
                )}
              />
            </>
          )}
        </section>
      ) : null}

      {profile ? (
        <section id="me-calls" className={panel} aria-labelledby="me-calls-title">
          <h2 id="me-calls-title" className={card.title}>
            {tc('settings.title')}
          </h2>
          <ActionForm action={callSettingsAction.bind(null, locale)} className={adult.form}>
            <FormCheckbox
              name="callsOn"
              label={tc('settings.callsOn')}
              hint={tc('settings.hint')}
              defaultChecked={status.callsOn ?? true}
            />
            <SubmitButton pendingLabel={tcm('saving')}>{tcm('save')}</SubmitButton>
          </ActionForm>
        </section>
      ) : null}

      <section id="me-links" className={panel} aria-labelledby="me-links-title">
        <h2 id="me-links-title" className={card.title}>
          {tl('title')}
        </h2>
        <p className={styles.muted}>{tl('lead')}</p>
        <p>
          <a href={accountUrl(locale, '/linked-profiles')} className={styles.link}>
            {tl('open')}
          </a>
        </p>
      </section>

      <section id="me-data" className={panel} aria-labelledby="me-data-title">
        <h2 id="me-data-title" className={card.title}>
          {t('dataTitle')}
        </h2>
        <p className={styles.muted}>{t('dataLead')}</p>
        <ul className={styles.linkList}>
          <li>
            <a href={accountUrl(locale, '/export')} className={styles.link}>
              {t('dataExport')}
            </a>
          </li>
          <li>
            <a href={accountUrl(locale)} className={styles.link}>
              {t('accountSettings')}
            </a>
          </li>
        </ul>
      </section>
    </MeFrame>
  );
}
