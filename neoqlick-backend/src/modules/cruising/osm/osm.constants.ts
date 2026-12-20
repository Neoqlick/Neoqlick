/** Fixed values of the OpenStreetMap import: the extract table, the allow-lists and the thresholds. */

/** The `User-Agent` of every request to the extract server: the product's contact, no personal data. */
export const OSM_USER_AGENT = 'Neoqlick/1.0 (+https://neoqlick.com; hello@neoqlick.com)';

/**
 * The extract files of each country, as paths under the extract server. A country missing here is
 * refused. A country too large for one file (over `OSM_MAX_EXTRACT_BYTES`: France, Germany, the
 * United States, Brazil) or shared with another country (the Dominican Republic, whose file is
 * Haiti's too) is added when its sub-region files have been checked against the server's
 * index; until then it is not importable. Paths are the server's `-latest` addresses, which
 * redirect (to the same host) and are followed by hand.
 */
export const OSM_COUNTRY_FILES: Readonly<Record<string, readonly string[]>> = {
  ES: ['europe/spain-latest.osm.pbf'],
  MX: ['north-america/mexico-latest.osm.pbf'],
  AR: ['south-america/argentina-latest.osm.pbf'],
  CO: ['south-america/colombia-latest.osm.pbf'],
  CL: ['south-america/chile-latest.osm.pbf'],
  PE: ['south-america/peru-latest.osm.pbf'],
  VE: ['south-america/venezuela-latest.osm.pbf'],
  EC: ['south-america/ecuador-latest.osm.pbf'],
  BO: ['south-america/bolivia-latest.osm.pbf'],
  PY: ['south-america/paraguay-latest.osm.pbf'],
  UY: ['south-america/uruguay-latest.osm.pbf'],
  GT: ['central-america/guatemala-latest.osm.pbf'],
  CU: ['central-america/cuba-latest.osm.pbf'],
  HN: ['central-america/honduras-latest.osm.pbf'],
  SV: ['central-america/el-salvador-latest.osm.pbf'],
  NI: ['central-america/nicaragua-latest.osm.pbf'],
  CR: ['central-america/costa-rica-latest.osm.pbf'],
  PA: ['central-america/panama-latest.osm.pbf'],
  BE: ['europe/belgium-latest.osm.pbf'],
  CH: ['europe/switzerland-latest.osm.pbf'],
  AT: ['europe/austria-latest.osm.pbf'],
  IT: ['europe/italy-latest.osm.pbf'],
  PT: ['europe/portugal-latest.osm.pbf'],
  NL: ['europe/netherlands-latest.osm.pbf'],
  GB: ['europe/great-britain-latest.osm.pbf'],
};

/** Hosts besides the extract server's own that a redirect may go to (https only); none observed. */
export const OSM_MIRROR_HOSTS: readonly string[] = [];

/** Most redirects followed for one file. */
export const OSM_MAX_REDIRECTS = 3;
/** An extract larger than this is refused. */
export const OSM_MAX_EXTRACT_BYTES = 4 * 1024 ** 3;
/**
 * The whole run's time limit: 60 minutes, enough for a 2 GB extract at a modest 1 MB/s (about 35
 * minutes) plus filtering and reconciling. The sweep below marks a run that outlives its process.
 */
export const OSM_RUN_TIMEOUT_MS = 60 * 60 * 1000;
/** A run still RUNNING after this is marked FAILED by the sweep. */
export const OSM_RUN_STUCK_MS = 2 * 60 * 60 * 1000;
/** A country is fetched for a real run at most this often (counted from its last DONE or UNCHANGED). */
export const OSM_RERUN_WAIT_MS = 24 * 60 * 60 * 1000;
/** A run's qualifying count must be at least this share of the last good run's. */
export const OSM_SHRINK_RATIO = 0.5;

/** The only tags that are kept. Anything else is dropped before the write. */
export const OSM_ALLOWED_TAGS = [
  'name',
  'lgbtq',
  'gay',
  'amenity',
  'leisure',
  'wheelchair',
  'opening_hours',
  'website',
  'contact:website',
  'addr:city',
] as const;
/** Longest value of a kept tag. */
export const OSM_TAG_MAX = 300;

/** `building=` values of a home: never imported. */
export const OSM_RESIDENTIAL_BUILDINGS: readonly string[] = [
  'house',
  'detached',
  'semidetached_house',
  'terrace',
  'apartments',
  'residential',
  'bungalow',
  'dormitory',
];
/** Prefixes behind which a tag is not in force. */
export const OSM_LIFECYCLE_PREFIXES: readonly string[] = [
  'disused',
  'abandoned',
  'was',
  'demolished',
];

/** Same venue: at most this far apart (metres). */
export const OSM_MATCH_METERS = 75;
/** Same venue: names at least this similar (Dice coefficient of letter pairs). */
export const OSM_NAME_SIMILARITY = 0.6;
/** A school, kindergarten, childcare or playground this close flags a candidate (metres). */
export const OSM_NEAR_SCHOOL_METERS = 100;
/** A pin that moved this little from the approved position is applied without asking (metres). */
export const OSM_AUTO_MOVE_METERS = 25;
/** The nearest town is looked for this far (metres). */
export const OSM_CITY_RADIUS_METERS = 15_000;
/** Most rows of a bulk action. */
export const OSM_BULK_MAX = 50;
/** Rows of the queue's page. */
export const OSM_PAGE_SIZE = 50;
/** Candidates a dry run lists. */
export const OSM_DRY_RUN_CANDIDATES = 50;
/** Longest opening hours text kept. */
export const OSM_HOURS_MAX = 200;
/** Longest website kept. */
export const OSM_WEBSITE_MAX = 300;

/** Hosts of social networks and link aggregators: a profile more often than a venue's site. */
export const OSM_SOCIAL_HOSTS: readonly string[] = [
  'facebook.com',
  'fb.com',
  'fb.me',
  'instagram.com',
  'twitter.com',
  'x.com',
  't.co',
  'tiktok.com',
  'snapchat.com',
  'telegram.me',
  't.me',
  'telegram.org',
  'wa.me',
  'whatsapp.com',
  'linktr.ee',
  'linktree.com',
  'beacons.ai',
  'bio.link',
  'lnk.bio',
  'allmylinks.com',
  'carrd.co',
  'onlyfans.com',
  'fansly.com',
  'threads.net',
  'bsky.app',
  'vk.com',
  'linkedin.com',
  'pinterest.com',
  'tumblr.com',
  'discord.gg',
  'discord.com',
];
