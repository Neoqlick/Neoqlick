import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { NEOQLICK_TEXTS } from '@/content/legal/neoqlick-texts';
import { VIDEOCHAT_TERMS_VERSION } from './videochat-terms';

describe('Videochat terms version', () => {
  it("is the API's own: otherwise nobody could accept the rules", () => {
    const api = readFileSync(
      '../neoqlick-backend/src/modules/videochat/videochat.schemas.ts',
      'utf8',
    );
    expect(api).toContain(`VIDEOCHAT_TERMS_VERSION = '${VIDEOCHAT_TERMS_VERSION}'`);
  });

  it('is dated the same day the rules show', () => {
    expect(en.Videochat.rules.updated).toBe('Version of 4 December 2026');
    expect(es.Videochat.rules.updated).toBe('Versión del 4 de diciembre de 2026');
  });

  it('is the one that says the country is shown', () => {
    expect(VIDEOCHAT_TERMS_VERSION).toBe('2026-12-04.1');
    expect(en.Videochat.rules.sections[4]!.body).toContain(
      'The people you talk to see the country you connect from, deduced from your connection and not stored.',
    );
    expect(es.Videochat.rules.sections[4]!.body).toContain(
      'Las personas con las que hablas ven el país desde el que te conectas, deducido de tu conexión y sin guardarlo.',
    );
  });

  it('the rules no longer say the profile country is shown', () => {
    expect(en.Videochat.rules.sections[4]!.body).toContain(
      'your gender, language and interests if you give them',
    );
    expect(es.Videochat.rules.sections[4]!.body).toContain(
      'tu género, idioma e intereses si los indicas',
    );
  });

  it('the FAQ answer on who sees what says the country is the one you connect from', () => {
    const answer = (faq: { q: string; a: string }[]) =>
      faq.find((item) => item.a.includes('gender') || item.a.includes('género'))!.a;
    expect(answer(en.Videochat.landing.faq)).toContain(
      'your gender, language and interests if you give them, and the country you connect from.',
    );
    expect(answer(es.Videochat.landing.faq)).toContain(
      'tu género, idioma e intereses si los indicas, y el país desde el que te conectas.',
    );
  });

  it('is said in the privacy policy and credited on the legal notice, in every language', () => {
    for (const [locale, texts] of Object.entries(NEOQLICK_TEXTS)) {
      const privacy = texts.privacy.sections.map(([, body]) => body).join(' ');
      expect(privacy, locale).toMatch(/- \*\*Videochat ?:?\*\*/);
      const legal = texts.legal.sections.map(([, body]) => body).join(' ');
      expect(legal, locale).toContain('IP Geolocation by [DB-IP](https://db-ip.com)');
    }
  });
});
