import { getTranslations } from 'next-intl/server';
import { AlbumGrantsPanel } from '@/components/cruising/AlbumShare';
import card from '@/components/cruising/CruisingCard.module.css';
import styles from '@/components/cruising/CruisingProfile.module.css';
import { MediaManager } from '@/components/cruising/MediaManager';
import { Alert } from '@/components/ui/Alert';
import { getMyCruisingMedia } from '@/lib/api/cruising';
import { getCruisingAlbumGrants } from '@/lib/api/cruising-rooms';
import { NO_GRANTS } from '@/lib/cruising-rooms';
import { requestWebapp } from '@/lib/webapp-request';
import { loadMe, MeFrame, meMetadata } from '../shell';

export const generateMetadata = ({ params }: { params: Promise<{ locale: string }> }) =>
  meMetadata(params, 'media');

/** My photos and videos, and who can see my private album. */
export default async function CruisingMeMediaPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const context = await loadMe(params, 'media');
  if (!context.ok) return context.gate;
  const { locale, status } = context;
  const t = await getTranslations({ locale, namespace: 'Cruising.me' });
  const tm = await getTranslations({ locale, namespace: 'Cruising.media' });
  const ta = await getTranslations({ locale, namespace: 'Cruising.album' });
  const onHost = (await requestWebapp()) === 'cruising';
  const [media, grants] = await Promise.all([
    getMyCruisingMedia().catch(() => null),
    getCruisingAlbumGrants().catch(() => NO_GRANTS),
  ]);
  const panel = `${card.card} ${card.panel}`;

  return (
    <MeFrame
      locale={locale}
      status={status}
      section="media"
      title={t('sections.media')}
      lead={t('sectionLeads.media')}
    >
      <section className={panel} aria-labelledby="me-media">
        <h2 id="me-media" className={card.title}>
          {tm('title')}
        </h2>
        <p className={styles.muted}>{tm('lead')}</p>
        {media ? (
          <MediaManager locale={locale} onHost={onHost} items={media.items} limits={media.limits} />
        ) : (
          <Alert tone="error">{tm('loadError')}</Alert>
        )}
      </section>
      <section className={panel} aria-labelledby="me-album">
        <h2 id="me-album" className={card.title}>
          {ta('title')}
        </h2>
        <p className={styles.muted}>{ta('lead')}</p>
        <AlbumGrantsPanel locale={locale} grants={grants} />
      </section>
    </MeFrame>
  );
}
