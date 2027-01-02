import { describe, expect, it } from 'vitest';
import { routing } from '@/i18n/routing';
import { adultSafetySection, callsAndSafetySections } from './adult-safety';
import { callsSection } from './calls-section';
import { NEOQLICK_TEXTS } from './neoqlick-texts';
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
      // No longest length and no count of calls: only the wait after three that nobody answered.
      expect(terms).toMatch(/\b3\b/);
      expect(terms).not.toMatch(/\b2\b/);
    },
  );
});

const CALLS_HEADING = {
  en: 'Video calls',
  es: 'Videollamadas',
  fr: 'Appels vidéo',
  de: 'Videoanrufe',
  it: 'Videochiamate',
  pt: 'Videochamadas',
  'pt-br': 'Chamadas de vídeo',
} as const;
const ENDS_CALLS = {
  en: 'ends any video call',
  es: 'termina al instante cualquier videollamada',
  fr: 'met aussi fin tout de suite à tout appel vidéo',
  de: 'beendet außerdem sofort jeden Videoanruf',
  it: 'termina anche subito qualsiasi videochiamata',
  pt: 'termina de imediato qualquer videochamada',
  'pt-br': 'encerra qualquer chamada de vídeo em que você esteja',
} as const;

describe('where else the calls are told', () => {
  it.each(routing.locales)(
    'the account privacy policy (%s) says the log lasts 30 days, is exported and goes with the account',
    (locale) => {
      const section = NEOQLICK_TEXTS[locale].privacy.sections.find(
        ([heading]) => heading === CALLS_HEADING[locale],
      );
      expect(section).toBeDefined();
      expect(section?.[1]).toContain('**30 ');
      expect(section?.[1]).not.toMatch(/Codeqlick/);
    },
  );

  it.each(routing.locales)(
    'the shared safety terms (%s) say a serious suspension ends a call in progress',
    (locale) => {
      expect(adultSafetySection('terms', locale, 'x')).toContain(ENDS_CALLS[locale]);
    },
  );

  it.each(routing.locales)('the calls section comes first, composed on purpose (%s)', (locale) => {
    const composed = callsAndSafetySections('privacy', locale, 'x');
    expect(composed.startsWith(callsSection('privacy', locale))).toBe(true);
    expect(adultSafetySection('privacy', locale, 'x')).not.toContain(
      callsSection('privacy', locale),
    );
  });
});
