import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { routing } from '@/i18n/routing';
import { callsAndSafetySections } from './adult-safety';
import { cruisingLegalDocument } from './cruising';
import { neoqlickLegalDocument } from './neoqlick';
import { swipeLegalDocument } from './swipe';

const OWNER = { name: 'Owner Name', taxId: 'X1234567Z', address: 'Calle 1, Madrid' };
const MAIL = 'hello@neoqlick.com';
const LINK = `[${MAIL}](mailto:${MAIL})`;

describe("the 'Safety across Neoqlick's 18+ apps' section", () => {
  it.each(routing.locales)('exists in %s for the terms and the privacy policy', (locale) => {
    for (const kind of ['terms', 'privacy'] as const) {
      const section = callsAndSafetySections(kind, locale, MAIL);
      expect(section.startsWith('## ')).toBe(true);
      expect(section).not.toContain('${');
    }
    const privacy = callsAndSafetySections('privacy', locale, MAIL);
    // Art. 6.1.f and 9.2.a GDPR, however each language writes them.
    expect(privacy).toMatch(/\b6\b/);
    expect(privacy).toMatch(/\b9\b/);
    expect(privacy).toContain('HMAC');
    expect(privacy).toContain(MAIL);
  });

  it.each(routing.locales)("closes Cruising's terms and privacy in %s", (locale) => {
    for (const page of ['cruising-terms', 'cruising-privacy'] as const) {
      const document = cruisingLegalDocument(page, OWNER, locale);
      const kind = page === 'cruising-terms' ? 'terms' : 'privacy';
      expect(document.markdown.endsWith(callsAndSafetySections(kind, locale, LINK))).toBe(true);
      expect(document.updated).toMatch(/^\d{1,2}[^0-9].*202[67]$/);
      // Only a proposed place is reviewed first: reviews, photos and videos go up at once.
      if (page === 'cruising-terms') {
        expect(document.markdown).not.toMatch(
          /contribute, which we review|que revisamos antes de publicarla|que nous vérifions avant|wir prüfen es vor|che esaminiamo prima|que revemos antes/,
        );
      }
    }
  });

  it.each(['en', 'es'] as const)("closes Swipe's terms and privacy in %s", (locale) => {
    for (const page of ['swipe-terms', 'swipe-privacy'] as const) {
      const document = swipeLegalDocument(page, OWNER, locale);
      const kind = page === 'swipe-terms' ? 'terms' : 'privacy';
      expect(document.markdown).toContain(callsAndSafetySections(kind, locale, LINK));
      expect(document.markdown).not.toContain('«Swipe» y la fecha');
    }
  });

  it.each([
    ['en', 'except a photo that is hidden or has an open report or removal request'],
    ['es', 'salvo una foto oculta o con una denuncia o solicitud de retirada abierta'],
  ] as const)(
    'says in %s that a hidden or reported photo is kept for the team, at most 30 days',
    (locale, except) => {
      const privacy = swipeLegalDocument('swipe-privacy', OWNER, locale).markdown;
      expect(privacy).toContain(except);
      expect(privacy).toContain('30');
    },
  );

  it("says Cruising's approved verification photo is now kept, in every language", () => {
    const text = cruisingLegalDocument('cruising-privacy', OWNER, 'en').markdown;
    expect(text).not.toContain('deleted as soon as it is reviewed');
    expect(text).toContain('kept privately while you have the account and the verification stands');
    for (const locale of routing.locales) {
      const privacy = cruisingLegalDocument('cruising-privacy', OWNER, locale).markdown;
      expect(privacy).toContain('Neoqlick');
      // The three facts of the photo: how long, who and the quarantine of a possible minor.
      expect(privacy).toContain('90');
      expect(privacy).toContain('24');
    }
  });

  const PAPER =
    /\b(paper|papel|papier|zettel|foglio)\b|holding a|sujetando|tenant un|mit einem Zettel|con un papel/i;

  it.each(routing.locales)('names no paper to hold in any legal text of %s', (locale) => {
    const texts: string[] = [];
    for (const kind of ['terms', 'privacy'] as const) {
      texts.push(callsAndSafetySections(kind, locale, MAIL));
    }
    for (const page of ['cruising-terms', 'cruising-privacy'] as const) {
      texts.push(cruisingLegalDocument(page, OWNER, locale).markdown);
    }
    for (const page of ['swipe-terms', 'swipe-privacy'] as const) {
      texts.push(swipeLegalDocument(page, OWNER, locale).markdown);
    }
    for (const page of ['privacy', 'terms'] as const) {
      texts.push(neoqlickLegalDocument(page, OWNER, locale).markdown);
    }
    for (const text of texts) {
      // The old method is gone, except where the retention rules say earlier approvals keep them.
      const stripped = text.replace(
        /[^.]*\b(otro tipo|different kind|autre type|andere Art|altro tipo|outro tipo)[^.]*\./gi,
        '',
      );
      expect(stripped).not.toMatch(PAPER);
    }
  });

  it("keeps the consent version of the verification equal to the API's", () => {
    const api = readFileSync(
      new URL('../../../../neoqlick-backend/src/common/terms-versions.ts', import.meta.url),
      'utf8',
    );
    const ours = readFileSync(new URL('../../lib/verification.ts', import.meta.url), 'utf8');
    const version = /VERIFICATION_CONSENT_VERSION = '([^']+)'/.exec(ours)?.[1];
    expect(version).toBeTruthy();
    expect(api).toContain(`export const VERIFICATION_CONSENT_VERSION = '${version}';`);
  });

  it.each([
    ['en', 'so that it applies in the three; and the name you saw for the blocked person'],
    ['es', 'para que valga en las tres; y el nombre con el que viste a la persona bloqueada'],
    [
      'fr',
      "pour qu'il s'applique dans les trois ; et le nom sous lequel tu as vu la personne bloquée",
    ],
    ['de', 'damit sie in allen dreien gilt; und der Name, unter dem du die gesperrte Person'],
    ['it', 'perché valga in tutte e tre; e il nome con cui hai visto la persona bloccata'],
    ['pt', 'para que valha nas três; e o nome com que viste a pessoa bloqueada'],
  ] as const)(
    'says in %s that a block applies in the three, and then that it keeps the name',
    (locale, phrase) => {
      expect(callsAndSafetySections('privacy', locale, MAIL)).toContain(phrase);
    },
  );
});
