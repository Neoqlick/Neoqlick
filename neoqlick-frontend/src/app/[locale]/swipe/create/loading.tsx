import { LoadingRegion, Skeleton } from '@/components/ui/Skeleton';

/** The composer's skeleton: the 9:16 frame and its shutter row. */
export default function Loading() {
  return (
    <LoadingRegion>
      <Skeleton height="28rem" shape="lg" />
      <Skeleton height="3rem" shape="pill" />
    </LoadingRegion>
  );
}
