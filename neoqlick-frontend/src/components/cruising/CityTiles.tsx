import { Link } from '@/i18n/navigation';
import { placeHref } from '@/lib/cruising';
import card from './CruisingCard.module.css';
import places from './CruisingPlaces.module.css';

/** A country's cities as tiles: the whole tile is the link, with the number of spots. */
export function CityTiles({
  countryCode,
  cities,
  spotsLabel,
}: {
  countryCode: string;
  cities: { city: string; citySlug: string; count: number }[];
  spotsLabel: (count: number) => string;
}) {
  return (
    <ul className={places.tiles}>
      {cities.map((city) => (
        <li key={city.citySlug} className={`${card.card} ${places.tile}`}>
          <Link
            href={placeHref(countryCode, city.citySlug)}
            className={`${places.cover} ${places.tileName}`}
          >
            {city.city}
          </Link>
          <span className={places.tileCount}>{spotsLabel(city.count)}</span>
        </li>
      ))}
    </ul>
  );
}
