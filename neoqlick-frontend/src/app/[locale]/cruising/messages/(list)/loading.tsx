import styles from '@/components/cruising/Cruising.module.css';
import card from '@/components/cruising/CruisingCard.module.css';
import { LoadingRegion, Skeleton, SkeletonTitle } from '@/components/ui/Skeleton';

/** A list of conversation cards. */
export default function Loading() {
  return (
    <LoadingRegion>
      <SkeletonTitle />
      <ul className={styles.convList}>
        {[0, 1, 2, 3].map((row) => (
          <li key={row} className={card.card}>
            <div className={styles.convHead}>
              <Skeleton width="9rem" height="1.3rem" />
              <Skeleton width="6rem" height="1rem" />
            </div>
            <Skeleton width="min(24rem, 85%)" height="1.2rem" />
          </li>
        ))}
      </ul>
    </LoadingRegion>
  );
}
