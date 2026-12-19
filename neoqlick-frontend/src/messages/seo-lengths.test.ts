import { describe, expect, it } from 'vitest';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import itMessages from './it.json';
import pt from './pt.json';
import { NEOQLICK_TAGLINE } from '@/lib/neoqlick-tagline';
import { DESCRIPTION_MAX, TITLE_MAX } from '@/lib/seo-text';

const CATALOGUES: Record<string, Record<string, unknown>> = {
  en,
  es,
  fr,
  de,
  it: itMessages,
  pt,
};

function at(catalogue: Record<string, unknown>, path: string): string {
  let node: unknown = catalogue;
  for (const key of path.split('.')) node = (node as Record<string, unknown>)?.[key];
  if (typeof node !== 'string') throw new Error(`${path} is not a string`);
  return node;
}

// The titles and descriptions the apps' layouts and the portal write as they are (no values to fill).
const PAGES: { title: string; description: string; tagline?: boolean }[] = [
  { title: 'Cruising.metaTitle', description: 'Cruising.metaDescription' },
  { title: 'Videochat.metaTitle', description: 'Videochat.metaDescription' },
  { title: 'Swipe.metaTitle', description: 'Swipe.metaDescription' },
  // The portal's description is followed by the tagline in the page's metadata.
  { title: 'Metadata.defaultTitle', description: 'Metadata.description', tagline: true },
  { title: 'Videochat.rules.metaTitle', description: 'Videochat.rules.metaDescription' },
];

describe.each(Object.keys(CATALOGUES))(
  'the titles and descriptions of the landings in %s',
  (locale) => {
    const catalogue = CATALOGUES[locale]!;

    it.each(PAGES)('$title fits what a search result shows', ({ title, description, tagline }) => {
      expect(at(catalogue, title).length, title).toBeLessThanOrEqual(TITLE_MAX);
      const text = tagline
        ? `${at(catalogue, description)} ${NEOQLICK_TAGLINE}`
        : at(catalogue, description);
      expect(text.length, description).toBeLessThanOrEqual(DESCRIPTION_MAX);
      expect(text.length, description).toBeGreaterThan(60);
    });

    it('says on the video chat’s landing and in its description that an account is needed', () => {
      const account = /account|cuenta|compte|Konto|conta/i;
      expect(at(catalogue, 'Videochat.metaDescription')).toMatch(account);
      expect(at(catalogue, 'Videochat.landing.lead')).toMatch(account);
    });

    it('has a Videochat title with its own intent, not the brand of another service', () => {
      const title = at(catalogue, 'Videochat.metaTitle');
      expect(title).toMatch(/video ?chat|chat vidéo|Videochat/i);
      expect(title).toMatch(/18/);
    });

    it('names what the portal and the Cruising home are in their h1', () => {
      expect(at(catalogue, 'Neoqlick.heroTitle')).toMatch(/cruising/i);
      expect(at(catalogue, 'Cruising.landing.title')).toMatch(/cruising|drague|Cruising/i);
      expect(at(catalogue, 'Cruising.places.heading')).toMatch(/cruising|drague/i);
    });

    it('keeps Swipe’s title longer than the name and the age', () => {
      expect(at(catalogue, 'Swipe.metaTitle').length).toBeGreaterThan(25);
    });
  },
);
