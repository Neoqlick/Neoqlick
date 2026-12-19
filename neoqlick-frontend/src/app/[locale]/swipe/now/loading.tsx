import styles from '@/components/swipe/Now.module.css';
import { LoadingRegion, Skeleton } from '@/components/ui/Skeleton';
import { Page } from '@/components/ui/Page';

/** Now list skeleton: heading, status card and candidate cards. */
export default function Loading() {
  return (
    <LoadingRegion>
      <Page width="default" className={styles.page}>
        <Skeleton width="40%" height="2rem" />
        <Skeleton height="9rem" shape="lg" />
        <Skeleton height="12rem" shape="lg" />
        <Skeleton height="12rem" shape="lg" />
      </Page>
    </LoadingRegion>
  );
}
