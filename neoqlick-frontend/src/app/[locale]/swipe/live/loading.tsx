import styles from '@/components/swipe/Live.module.css';
import { LoadingRegion, Skeleton } from '@/components/ui/Skeleton';
import { Page } from '@/components/ui/Page';

/** Live directory skeleton: header and responsive discovery cards. */
export default function Loading() {
  return (
    <LoadingRegion>
      <Page width="wide" className={styles.page}>
        <div className={styles.header}>
          <Skeleton width="35%" height="2rem" />
          <Skeleton width="9rem" height="2.75rem" shape="pill" />
        </div>
        <div className={styles.grid}>
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} height="auto" shape="lg" style={{ aspectRatio: '4 / 5' }} />
          ))}
        </div>
      </Page>
    </LoadingRegion>
  );
}
