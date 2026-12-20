import { LoadingRegion, SkeletonCards, SkeletonTitle } from '@/components/ui/Skeleton';

/** My spots: a card for each. */
export default function Loading() {
  return (
    <LoadingRegion>
      <SkeletonTitle />
      <SkeletonCards count={3} lines={1} />
    </LoadingRegion>
  );
}
