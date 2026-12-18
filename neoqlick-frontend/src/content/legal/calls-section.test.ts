import { describe, expect, it } from 'vitest';
import { routing } from '@/i18n/routing';
import { callsSection } from './calls-section';
import { cruisingLegalDocument } from './cruising';
import { swipeLegalDocument } from './swipe';

const OWNER = { name: 'Owner Name', taxId: 'X1234567Z', address: 'Calle 1, Madrid' };

const bullets = (text: string) => text.split('\n').filter((line) => line.startsWith('- ')).length;

describe('the "Video calls" section of Swipe and Cruising', () => {
  it.each(routing.locales)('exists in %s with the same shape as the English one', (locale) => {
    for (const kind of ['terms', 'privacy'] as const) {
      const text = callsSection(kind, locale);
      expect(text.startsWith('## ')).toBe(true);
      expect(text).not.toContain('${');
      expect(bullets(text)).toBe(bullets(callsSection(kind, 'en')));
      if (locale !== 'en') expect(text).not.toBe(callsSection(kind, 'en'));
      // No reference product is ever named.
      expect(text.toLowerCase()).not.toContain('codeqlick');
    }
  });

  it.each(routing.locales)(
    'closes both apps terms and privacy in %s, before the safety section',
    (locale) => {
      const pages = [
        swipeLegalDocument('swipe-terms', OWNER, locale),
        swipeLegalDocument('swipe-privacy', OWNER, locale),
        cruisingLegalDocument('cruising-terms', OWNER, locale),
        cruisingLegalDocument('cruising-privacy', OWNER, locale),
      ];
      const kinds = ['terms', 'privacy', 'terms', 'privacy'] as const;
      pages.forEach((page, index) => {
        const section = callsSection(kinds[index]!, locale);
        expect(page.markdown).toContain(section);
        // Nothing between the calls and the safety sections but one blank line and the next heading.
        const after = page.markdown.slice(page.markdown.indexOf(section) + section.length);
        expect(after.startsWith('\n\n## ')).toBe(true);
      });
    },
  );

  it.each(routing.locales)(
    'says in %s that nothing is recorded and the log lasts 30 days',
    (locale) => {
      const privacy = callsSection('privacy', locale);
      expect(privacy).toContain('30');
      expect(privacy).toMatch(/6\D{0,12}1\D{0,12}f/);
      expect(privacy).toMatch(/6\D{0,12}1\D{0,12}b/);
      const terms = callsSection('terms', locale);
      expect(terms).toContain('30');
      expect(terms).toMatch(/\b2\b/);
    },
  );
});
