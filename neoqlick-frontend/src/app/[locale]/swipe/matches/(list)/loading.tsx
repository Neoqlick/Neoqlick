import adult from '@/components/adult/adult.module.css';
import styles from '@/components/swipe/Swipe.module.css';
import { LoadingRegion, Skeleton } from '@/components/ui/Skeleton';
import { Page } from '@/components/ui/Page';

/** Matches: an avatar, a name and the last message, in rows. */
export default function Loading() {
  return (
    <LoadingRegion>
      <Page as="section" width="narrow" className={styles.chat}>
        <div className={adult.pageTitle}>
          <Skeleton width="min(14rem, 70%)" height="1.15em" />
        </div>
        <Skeleton width="min(26rem, 90%)" height="1.4em" />
        <ul className={styles.matchList}>
          {[0, 1, 2, 3].map((row) => (
            <li key={row} className={styles.matchItem}>
              <Skeleton width="56px" height="56px" shape="round" style={{ flex: 'none' }} />
              <span className={styles.matchText}>
                <Skeleton width="9rem" height="1.1rem" />
                <Skeleton width="min(16rem, 80%)" height="1rem" />
              </span>
            </li>
          ))}
        </ul>
      </Page>
    </LoadingRegion>
  );
}
