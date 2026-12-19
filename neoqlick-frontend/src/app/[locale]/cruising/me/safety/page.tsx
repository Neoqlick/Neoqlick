import { getTranslations } from 'next-intl/server';
import adult from '@/components/adult/adult.module.css';
import { ActionForm } from '@/components/app/ActionForm';
import card from '@/components/cruising/CruisingCard.module.css';
import styles from '@/components/cruising/CruisingProfile.module.css';
import { SafetyPanels } from '@/components/cruising/SafetyPanels';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Link } from '@/i18n/navigation';
import { getMyCruisingCheckIn } from '@/lib/api/cruising';
import { spotHref } from '@/lib/cruising';
import { formatDateTime } from '@/lib/format';
import { endCheckInAction } from '../../actions';
import { loadMe, MeFrame, meMetadata } from '../shell';

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) =>
  meMetadata(params, 'safety');

/** My check-in, the "Check on me" timer and my trusted contacts. */
export default async function CruisingMeSafetyPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const context = await loadMe(params, 'safety');
  if (!context.ok) return context.gate;
  const { locale, status } = context;
  const t = await getTranslations({ locale, namespace: 'Cruising.me' });
  const profile = status.profile;
  const checkIn = profile ? await getMyCruisingCheckIn().catch(() => null) : null;
  const panel = `${card.card} ${card.panel}`;

  return (
    <MeFrame
      locale={locale}
      status={status}
      section="safety"
      title={t('sections.safety')}
      lead={t('sectionLeads.safety')}
    >
      {profile ? (
        <section className={panel} aria-labelledby="me-checkin">
          <h2 id="me-checkin" className={card.title}>
            {t('checkInTitle')}
          </h2>
          {checkIn ? (
            <>
              <p>
                {t('checkInActive', { time: formatDateTime(checkIn.expiresAt, locale) })}{' '}
                <Link href={spotHref(checkIn.spot.slug)} className={adult.inlineLink}>
                  {checkIn.spot.name}
                </Link>
                {checkIn.anonymous ? ` · ${t('checkInAnonymous')}` : ''}
              </p>
              <ActionForm action={endCheckInAction.bind(null, locale)}>
                <SubmitButton variant="secondary" size="sm" pendingLabel={t('ending')}>
                  {t('endCheckIn')}
                </SubmitButton>
              </ActionForm>
            </>
          ) : (
            <p className={styles.muted}>{t('checkInNone')}</p>
          )}
        </section>
      ) : null}
      <SafetyPanels
        locale={locale}
        part="safety"
        className={panel}
        checkInSpot={checkIn ? { id: checkIn.spot.id, name: checkIn.spot.name } : null}
      />
    </MeFrame>
  );
}
