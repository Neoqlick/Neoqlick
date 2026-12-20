import { describe, expect, it } from 'vitest';
import { routing } from '@/i18n/routing';
import { cruisingLegalDocument } from './cruising';

const OWNER = { name: 'Owner Name', taxId: 'X1234567Z', address: 'Calle 1, Madrid' };

describe("Cruising's legal texts in its six languages", () => {
  it.each(routing.locales)('writes the terms and the privacy policy in %s', (locale) => {
    for (const page of ['cruising-terms', 'cruising-privacy'] as const) {
      const document = cruisingLegalDocument(page, OWNER, locale);
      expect(document.title).not.toBe('');
      expect(document.markdown).toContain('Owner Name');
      expect(document.markdown).toContain('X1234567Z');
      expect(document.markdown).toContain('hello@neoqlick.com');
      expect(document.markdown).not.toContain('${');
      if (locale !== 'en') {
        expect(document.markdown).not.toBe(cruisingLegalDocument(page, OWNER, 'en').markdown);
      }
    }
    // The terms link the rules and the removal form in the page's language.
    const terms = cruisingLegalDocument('cruising-terms', OWNER, locale).markdown;
    expect(terms).toContain(`/${locale}/cruising/rules`);
    expect(terms).toContain(`/${locale}/cruising/takedown`);
    // The OpenStreetMap data is under the ODbL and the terms point to its open file.
    expect(terms).toContain('https://opendatacommons.org/licenses/odbl/1-0/');
    expect(terms).toContain('https://cruising.neoqlick.com/osm-data.geojson');
  });
});
