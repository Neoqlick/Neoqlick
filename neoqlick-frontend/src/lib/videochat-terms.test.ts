import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import de from '@/messages/de.json';
import fr from '@/messages/fr.json';
import itMessages from '@/messages/it.json';
import pt from '@/messages/pt.json';
import ptBr from '@/messages/pt-br.json';
import { NEOQLICK_TEXTS } from '@/content/legal/neoqlick-texts';
import { VIDEOCHAT_TERMS_VERSION } from './videochat-terms';

describe('Videochat terms version', () => {
  it("is the API's own: otherwise nobody could accept the rules", () => {
    const api = readFileSync('../neoqlick-backend/src/common/terms-versions.ts', 'utf8');
    expect(api).toContain(`VIDEOCHAT_TERMS_VERSION = '${VIDEOCHAT_TERMS_VERSION}'`);
  });

  it('is dated the same day the rules show, in every language', () => {
    expect(en.Videochat.rules.updated).toBe('Version of 2 January 2027');
    expect(es.Videochat.rules.updated).toBe('Versión del 2 de enero de 2027');
    expect(de.Videochat.rules.updated).toBe('Fassung vom 2. Januar 2027');
    expect(fr.Videochat.rules.updated).toBe('Version du 2 janvier 2027');
    expect(itMessages.Videochat.rules.updated).toBe('Versione del 2 gennaio 2027');
    expect(pt.Videochat.rules.updated).toBe('Versão de 2 de janeiro de 2027');
    expect(ptBr.Videochat.rules.updated).toBe('Versão de 2 de janeiro de 2027');
  });

  it('is the one that says the media server forwards the call, and that it is not end to end', () => {
    expect(VIDEOCHAT_TERMS_VERSION).toBe('2027-01-02.1');
    // Only the first sentence of the privacy section changed: the rest is what it was.
    expect(
      en.Videochat.rules.sections[4]!.body.startsWith(
        "Video and audio go through Neoqlick's own media server, which only forwards them. They are encrypted between your device and that server, not end to end. The other person never sees your IP address, and video and audio are never recorded. Nobody sees your real name or email.",
      ),
    ).toBe(true);
    expect(
      es.Videochat.rules.sections[4]!.body.startsWith(
        'El vídeo y el audio pasan por el servidor de medios propio de Neoqlick, que solo los reenvía. Van cifrados entre tu dispositivo y ese servidor, no de extremo a extremo. La otra persona nunca ve tu dirección IP, y el vídeo y el audio no se graban. ',
      ),
    ).toBe(true);
  });

  it('no language of the rules says a relay carries the call any more, and all say it is not end to end', () => {
    const ends = {
      en: /not end to end/,
      es: /no de extremo a extremo/,
      de: /nicht Ende-zu-Ende/,
      fr: /pas de bout en bout/,
      it: /non da un capo all’altro/,
      pt: /não de ponta a ponta/,
      'pt-br': /não de ponta a ponta/,
    };
    const all = { en, es, de, fr, it: itMessages, pt, 'pt-br': ptBr };
    for (const [locale, messages] of Object.entries(all)) {
      const privacy = messages.Videochat.rules.sections[4]!.body;
      const first = privacy.slice(0, privacy.indexOf('. ', privacy.indexOf('. ') + 1) + 1);
      expect(first, locale).not.toMatch(/relay|relais|retransmis|retransmiss/i);
      expect(first, locale).toMatch(ends[locale as keyof typeof ends]);
    }
  });

  it('the country sentence is still there', () => {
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
