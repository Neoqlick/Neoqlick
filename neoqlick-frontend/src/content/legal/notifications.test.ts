import { describe, expect, it } from 'vitest';
import { routing } from '@/i18n/routing';
import { adultSafetySection } from './adult-safety';
import { cruisingLegalDocument } from './cruising';
import { neoqlickLegalDocument } from './neoqlick';
import { swipeLegalDocument } from './swipe';

const OWNER = { name: 'Owner Name', taxId: 'X1234567Z', address: 'Calle 1, Madrid' };
const MAIL = 'hello@neoqlick.com';

/**
 * What the notification centre promises in every privacy policy: 30 days, read or not, a push
 * that never names the app, a person or the content, and the device that may still show the
 * site. Each text is written by hand in each language it exists in.
 */
describe('the notification centre in the privacy policies', () => {
  it.each(routing.locales)("is in Cruising's and the account's policy in %s", (locale) => {
    for (const markdown of [
      cruisingLegalDocument('cruising-privacy', OWNER, locale).markdown,
      neoqlickLegalDocument('privacy', OWNER, locale).markdown,
    ]) {
      expect(markdown).toContain('30');
      expect(markdown).toMatch(/\*\*[^*]*30[^*]*\*\*/);
      // The sentence about the device, in bold, as the others that must not be missed.
      expect(markdown).toMatch(/\*\*[^*]*(sitio|site|Website|sito)[^*]*\*\*/i);
      expect(markdown).not.toContain('${');
      expect(markdown).not.toMatch(/codeqlick/i);
    }
  });

  it.each(['en', 'es'] as const)("is in Swipe's policy in %s", (locale) => {
    const markdown = swipeLegalDocument('swipe-privacy', OWNER, locale).markdown;
    expect(markdown).toMatch(/\*\*[^*]*30[^*]*\*\*/);
    expect(markdown).toMatch(/\*\*[^*]*(sitio|site)[^*]*\*\*/i);
  });

  it.each(routing.locales)(
    'says in %s that a block removes the pending notifications',
    (locale) => {
      const privacy = adultSafetySection('privacy', locale, MAIL);
      const blocks = privacy
        .split('\n')
        .find((line) => /^- \*\*(Blocks|Bloqueos|Blocages|Sperren|Blocchi|Bloqueios)/.test(line));
      expect(blocks).toMatch(/notific|Benachrichtigung/i);
      expect(adultSafetySection('terms', locale, MAIL)).not.toMatch(/notific|Benachrichtigung/i);
    },
  );
});
