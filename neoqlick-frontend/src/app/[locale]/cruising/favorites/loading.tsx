import { LoadingRegion, SkeletonCards, SkeletonTitle } from '@/components/ui/Skeleton';

/** Favourite spots: a card for each. */
export default function Loading() {
  return (
    <LoadingRegion>
      <SkeletonTitle />
      <SkeletonCards count={4} lines={1} />
    </LoadingRegion>
  );
}
