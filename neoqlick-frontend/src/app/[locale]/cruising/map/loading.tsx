import styles from '@/components/cruising/Cruising.module.css';
import { LoadingRegion, Skeleton } from '@/components/ui/Skeleton';

/** The map's title row, toolbar and map box, in the sizes the page has them. */
export default function Loading() {
  return (
    <LoadingRegion>
      <div className={styles.mapHead}>
        <Skeleton width="10rem" height="1.8rem" />
        <Skeleton width="7rem" height="1.1rem" style={{ margin: '0.75rem 0' }} />
      </div>
      <div className={styles.mapWrap}>
        <div className={styles.mapToolbar}>
          <Skeleton width="min(24rem, 100%)" height="44px" shape="md" />
          <Skeleton width="9rem" height="44px" shape="md" />
          <Skeleton width="7rem" height="44px" shape="md" />
        </div>
        <div className={styles.map}>
          <Skeleton height="100%" shape="lg" />
        </div>
      </div>
    </LoadingRegion>
  );
}
