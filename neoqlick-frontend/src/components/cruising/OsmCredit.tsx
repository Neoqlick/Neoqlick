import { Fragment } from 'react';
import { creditParts, ODBL_URL, OSM_COPYRIGHT_URL } from '@/lib/osm';

/** "Venue data © OpenStreetMap contributors · ODbL" in a client component (no server messages). */
export function OsmCredit({ template, className }: { template: string; className?: string }) {
  return (
    <p className={className}>
      {creditParts(template).map((part, index) =>
        'text' in part ? (
          <Fragment key={index}>{part.text}</Fragment>
        ) : (
          <a
            key={index}
            href={part.link === 'osm' ? OSM_COPYRIGHT_URL : ODBL_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            {part.label}
          </a>
        ),
      )}
    </p>
  );
}
