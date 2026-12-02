import appStyles from '@/components/app/app.module.css';
import { LoadingRegion, Skeleton } from '@/components/ui/Skeleton';

/** Videochat My Profile skeleton: overview card and section list. */
export default function Loading() {
  return (
    <LoadingRegion>
      <div className={appStyles.stack}>
        <Skeleton width="40%" height="2rem" />
        <Skeleton height="10rem" shape="lg" />
        <Skeleton height="4.5rem" />
        <Skeleton height="4.5rem" />
        <Skeleton height="4.5rem" />
      </div>
    </LoadingRegion>
  );
}
