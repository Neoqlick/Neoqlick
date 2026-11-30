import card from '@/components/cruising/CruisingCard.module.css';
import places from '@/components/cruising/CruisingPlaces.module.css';
import { LoadingRegion, Skeleton, SkeletonTitle } from '@/components/ui/Skeleton';

/** Cities per country block, the biggest first. */
const COUNTRIES = [4, 3, 3, 2, 2, 2];

/** The countries' blocks of city tiles. */
export default function Loading() {
  return (
    <LoadingRegion>
      <SkeletonTitle />
      <ul className={places.countries}>
        {COUNTRIES.map((tiles, index) => (
          <li key={index} className={places.country}>
            <Skeleton width="12rem" height="1.4rem" />
            <ul className={places.tiles}>
              {Array.from({ length: tiles }, (_, tile) => (
                <li key={tile} className={`${card.card} ${places.tile}`}>
                  <Skeleton width="70%" height="1.2rem" />
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </LoadingRegion>
  );
}
