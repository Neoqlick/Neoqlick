import appStyles from '@/components/app/app.module.css';
import { LoadingRegion, Skeleton } from '@/components/ui/Skeleton';

/** Videochat room skeleton: video stage and control bar. */
export default function Loading() {
  return (
    <LoadingRegion>
      <div className={appStyles.stack}>
        <Skeleton height="24rem" shape="lg" />
        <Skeleton height="3rem" shape="pill" />
      </div>
    </LoadingRegion>
  );
}
