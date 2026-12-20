import { LoadingRegion, SkeletonCards, SkeletonTitle } from '@/components/ui/Skeleton';

/** Meetups: a card for each. */
export default function Loading() {
  return (
    <LoadingRegion>
      <SkeletonTitle />
      <SkeletonCards count={3} lines={2} />
    </LoadingRegion>
  );
}
