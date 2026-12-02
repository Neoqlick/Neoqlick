import styles from '@/components/swipe/Flash.module.css';
import { LoadingRegion, Skeleton } from '@/components/ui/Skeleton';

/** Create Flash skeleton: form column and explanation panel. */
export default function Loading() {
  return (
    <LoadingRegion>
      <div className={styles.createLayout}>
        <Skeleton height="14rem" shape="lg" />
        <div className={styles.form}>
          <Skeleton height="5rem" shape="lg" />
          <Skeleton height="7rem" />
          <Skeleton height="7rem" />
          <Skeleton height="2.75rem" shape="pill" />
        </div>
      </div>
    </LoadingRegion>
  );
}
