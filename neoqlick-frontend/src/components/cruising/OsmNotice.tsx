import { getTranslations } from 'next-intl/server';
import type { AppLocale } from '@/i18n/routing';
import { OSM_DATA_PATH, OSM_WEBSITE_REL, osmElementUrl, osmWebsite, type SpotOsm } from '@/lib/osm';
import { webappOrigin } from '@/lib/webapp-seo';
import adult from '@/components/adult/adult.module.css';
import { OsmCredit } from './OsmCredit';
import styles from './Cruising.module.css';

/** The link to the open file (Cruising's host, no language in the address). */
function DataFileLink({ label }: { label: string }) {
  return (
    <p>
      <a
        href={`${webappOrigin('cruising')}${OSM_DATA_PATH}`}
        className={`${adult.inlineLink} link-alone`}
      >
        {label}
      </a>
    </p>
  );
}

/**
 * The notice of a spot (or a list, a city) that carries OpenStreetMap data: the credit its licence
 * asks for and the open file. With `osm` it is the spot's own page: also the element at
 * OpenStreetMap, so a visitor can correct it at the source.
 */
export async function OsmNotice({ locale, osm }: { locale: AppLocale; osm?: SpotOsm | null }) {
  const t = await getTranslations({ locale, namespace: 'Cruising.osm' });
  const element = osmElementUrl(osm);
  return (
    <aside className={styles.osmNotice} aria-label={t('noticeLabel')} data-osm-notice="">
      <OsmCredit template={t.raw('credit') as string} />
      {element ? (
        <p>
          <a
            href={element}
            className={`${adult.inlineLink} link-alone`}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('elementLink')}
          </a>
        </p>
      ) : null}
      <DataFileLink label={t('dataFile')} />
    </aside>
  );
}

/** The venue's own website, as a plain link to its host name; nothing when there is none. */
export async function OsmWebsite({ locale, osm }: { locale: AppLocale; osm: SpotOsm | null }) {
  const site = osmWebsite(osm);
  if (!site) return null;
  const t = await getTranslations({ locale, namespace: 'Cruising.osm' });
  return (
    <p className={styles.osmWebsite} data-osm-website="">
      {t('website')}:{' '}
      <a href={site.href} className={adult.inlineLink} target="_blank" rel={OSM_WEBSITE_REL}>
        {site.host}
      </a>
    </p>
  );
}

/** The footer line of the places pages: the credit and the open file, whatever is on the page. */
export async function OsmFooter({ locale }: { locale: AppLocale }) {
  const t = await getTranslations({ locale, namespace: 'Cruising.osm' });
  return (
    <aside className={styles.osmNotice} aria-label={t('noticeLabel')} data-osm-footer="">
      <p>{t('footerNote')}</p>
      <OsmCredit template={t.raw('credit') as string} />
      <DataFileLink label={t('dataFile')} />
    </aside>
  );
}
