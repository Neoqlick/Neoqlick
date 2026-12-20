import { Card } from '@/components/ui/Card';
import { Stat, StatGrid } from '@/components/ui/Stat';
import { Link } from '@/i18n/navigation';
import adult from '@/components/adult/adult.module.css';
import { healthAnchor } from '@/lib/cruising-safety';
import type { CityFacts } from '@/lib/city-data';
import type { CruisingSpotType } from '@/lib/cruising';
import styles from './CityData.module.css';

export type CityDataWords = {
  spots: string;
  reviews: string;
  centers: string;
  /** The health page at the city's anchor. */
  centersHref: string;
  /** The name of the list of counts, for assistive technology. */
  label: string;
  type: (type: CruisingSpotType) => string;
  /** The page's own `?type=` filter for a type. */
  typeHref: (type: CruisingSpotType) => string;
};

/**
 * The city in numbers: the spots, the reviews and testing centres (when there are any) and the
 * spots of each type, each type and the centres a link to the page's own filter. Counts of public LIVE data; nothing about people.
 */
export function CitySummary({ facts, words }: { facts: CityFacts; words: CityDataWords }) {
  return (
    <StatGrid label={words.label}>
      <Stat value={facts.total} label={words.spots} />
      {facts.reviews > 0 ? <Stat value={facts.reviews} label={words.reviews} /> : null}
      {facts.centers > 0 ? (
        <Stat value={facts.centers} label={words.centers} href={words.centersHref} />
      ) : null}
      {facts.types.map((entry) => (
        <Stat
          key={entry.type}
          value={entry.count}
          label={words.type(entry.type)}
          href={words.typeHref(entry.type)}
        />
      ))}
    </StatGrid>
  );
}

export type CenterView = {
  id: string;
  name: string;
  address: string;
  /** The ready tags: free, anonymous, rapid tests. */
  tags: string[];
};

/**
 * The testing centres of the city: a line with their number, the first few as cards and one link
 * to the health page, at the city's anchor. With none, or when they could not be read, only a plain
 * link to the health page.
 */
export function CityCenters({
  lead,
  centers,
  link,
  none,
  all,
  countryCode,
  citySlug,
}: {
  /** The sentence with the number; null when there is no list (none, or unreadable). */
  lead: string | null;
  centers: CenterView[];
  /** The link to the city's part of the health page. */
  link: string;
  /** What to say when the city has no centre; null when the list could not be read. */
  none: string | null;
  all: string;
  countryCode: string;
  citySlug: string;
}) {
  return (
    <>
      {lead ? <p>{lead}</p> : null}
      {centers.length > 0 ? (
        <ul className={styles.centers}>
          {centers.map((center) => (
            <Card as="li" key={center.id} bordered compact>
              <h3 className={styles.centerName}>{center.name}</h3>
              <p className={styles.centerLine}>{center.address}</p>
              {center.tags.length > 0 ? (
                <p className={styles.centerLine}>{center.tags.join(' · ')}</p>
              ) : null}
            </Card>
          ))}
        </ul>
      ) : null}
      {centers.length > 0 ? (
        <p>
          <Link
            href={`/cruising/health#${healthAnchor(countryCode, citySlug)}`}
            className={`${adult.inlineLink} ${styles.link}`}
          >
            {link}
          </Link>
        </p>
      ) : (
        <p>
          {none ? `${none} ` : null}
          <Link href="/cruising/health" className={`${adult.inlineLink} ${styles.link}`}>
            {all}
          </Link>
        </p>
      )}
    </>
  );
}
