import styles from '@/components/swipe/Swipe.module.css';
import { LoadingRegion, Skeleton } from '@/components/ui/Skeleton';
import { Page } from '@/components/ui/Page';

/** The card: its photo, two lines and the buttons. */
export default function Loading() {
  return (
    <LoadingRegion>
      <Page width="narrow">
        <div className={styles.deckColumn}>
          <div className={styles.deck}>
            <div className={styles.card}>
              <Skeleton
                height="auto"
                shape="lg"
                style={{ aspectRatio: '3 / 4', maxHeight: '70dvh' }}
              />
              <div className={styles.cardInfo}>
                <Skeleton width="45%" height="1.6rem" />
                <Skeleton width="80%" height="1.1rem" />
              </div>
              <div className={styles.buttons}>
                <Skeleton width="64px" height="64px" shape="round" />
                <Skeleton width="48px" height="48px" shape="round" />
                <Skeleton width="64px" height="64px" shape="round" />
              </div>
            </div>
          </div>
        </div>
      </Page>
    </LoadingRegion>
  );
}
