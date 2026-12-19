import adult from '@/components/adult/adult.module.css';
import { LoadingRegion, Skeleton } from '@/components/ui/Skeleton';
import styles from '../videochat.module.css';
import { Page } from '@/components/ui/Page';

/** The contacts' rows: a name, a line and the call buttons. */
export default function Loading() {
  return (
    <LoadingRegion>
      <Page as="section" width="narrow" className={adult.panel}>
        <div className={adult.pageTitle}>
          <Skeleton width="min(14rem, 70%)" height="1.15em" />
        </div>
        <Skeleton width="min(26rem, 90%)" height="1.4em" />
        <ul className={styles.contacts}>
          {[0, 1, 2].map((row) => (
            <li key={row} className={styles.contact}>
              <div className={styles.contactMain}>
                <Skeleton width="10rem" height="1.2rem" />
              </div>
              <div className={styles.contactActions}>
                <Skeleton width="5rem" height="2.5rem" shape="pill" />
                <Skeleton width="5rem" height="2.5rem" shape="pill" />
              </div>
            </li>
          ))}
        </ul>
      </Page>
    </LoadingRegion>
  );
}
