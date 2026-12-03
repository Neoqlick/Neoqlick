import { useTranslations } from 'next-intl';
import {
  AD_FRAME_SANDBOX,
  AD_FRAME_SIZE,
  SWIPE_AD_ZONES,
  VIDEOCHAT_AD_ZONES,
  exoclickFrameUrl,
  type SwipeAdZone,
  type VideochatAdZone,
} from '@/lib/videochat-ads';
import styles from './AdZone.module.css';

type AdZoneProps = { className?: string } & (
  { app?: 'videochat'; zone: VideochatAdZone } | { app: 'swipe'; zone: SwipeAdZone }
);

/**
 * One ExoClick banner zone (300x250), labelled, in ExoClick's own iframe invocation: a
 * cross-origin document whose code cannot read this page, our cookies or the camera (the frame
 * has no `allow` attribute, so no camera, microphone or screen; its `sandbox` has no top
 * navigation). `allow-same-origin` there is the ad network's own origin, not ours. No ExoClick
 * script runs in this page. Renders nothing while the zone has no ID. Only on landing and feed
 * pages, never on settings, profile or verification pages (see `src/lib/ad-placement.test.ts`).
 */
export function AdZone(props: AdZoneProps) {
  const { className } = props;
  const t = useTranslations('Videochat');
  const zoneId =
    props.app === 'swipe' ? SWIPE_AD_ZONES[props.zone] : VIDEOCHAT_AD_ZONES[props.zone];

  if (!zoneId) return null;
  return (
    <aside
      className={className ? `${styles.ad} ${className}` : styles.ad}
      aria-label={t('adLabel')}
    >
      <span className={styles.label}>{t('adLabel')}</span>
      <iframe
        className={styles.frame}
        src={exoclickFrameUrl(zoneId)}
        title={t('adLabel')}
        width={AD_FRAME_SIZE.width}
        height={AD_FRAME_SIZE.height}
        sandbox={AD_FRAME_SANDBOX}
        referrerPolicy="strict-origin"
        loading="lazy"
      />
    </aside>
  );
}
