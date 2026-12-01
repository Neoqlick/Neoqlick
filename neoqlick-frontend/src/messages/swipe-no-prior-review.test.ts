import { describe, expect, it } from 'vitest';
import { swipeLegalDocument } from '@/content/legal/swipe';
import en from './en.json';
import es from './es.json';

/**
 * Swipe publishes photos at once (owner's decision, 2026-12-01): nothing is looked at before, what
 * is reported is looked at by a person, and the verification only gives the badge. No text may say
 * the opposite, and none may say that being verified comes before uploading.
 */
type Language = 'en' | 'es';

/** "We review every photo", "reviewed before it goes live", "in review"... the old promises. */
const PRIOR_REVIEW: Record<Language, RegExp[]> = {
  en: [
    /\b(review|check|approve)s?\b[^.]{0,30}\b(every|each|all)\b[^.]{0,20}\bphotos?/i,
    /\b(every|each) (one|photo)\b[^.]{0,40}\b(reviewed|checked|approved)\b/i,
    /\b(reviewed|checked|approved)\b[^.]{0,40}\bbefore (it|they|being|going|publi|goes?|you)/i,
    /\b(for|in) review\b|\breviewed first\b|\breview (them|it|each|every)[^.]{0,10}\bfirst\b/i,
    /\b(until|unless)\b[^.]{0,30}\b(checked|reviewed|approved)\b|\bgoes? live until\b/i,
  ],
  es: [
    /\brevis(amos|a|an)\s+(cada|todas?|todo)\b/i,
    /\b(cada|todas las) fotos?\b[^.]{0,40}\b(revisad|comprobad|aprobad)/i,
    /\b(revisad|comprobad|aprobad|revisarl|revisamos)\w*\b[^.]{0,40}\bantes de (publicar|que se publi)/i,
    /\bpara revisar\b|\ben revisión\b|\brevisión previa\b|\b(la|las|lo|los) revisamos\b/i,
    /\bse publica\b[^.]{0,30}\bhasta que\b|\bhasta que\b[^.]{0,40}\bla ha (revisado|aprobado|comprobado)/i,
    /\bla revisión del equipo\b|\bpasa por la revisión\b/i,
  ],
};

/** "Verify first", "once approved you can upload", "verified people"... */
const VERIFY_BEFORE_UPLOAD: Record<Language, RegExp[]> = {
  en: [
    /\b(verif\w*|approv\w*)\b[^.]{0,60}\b(before|first)\b[^.]{0,40}\bupload/i,
    /\b(before|first)\b[^.]{0,40}\b(upload\w*|share)\b[^.]{0,60}\b(verif|approv)/i,
    /\b(to upload|can upload|upload photos|upload them)\b[^.]{0,60}\b(verif|approv)/i,
    /\bonce (we|the team)[^.]{0,20}approve\b/i,
    /\b(real|verified) (and verified )?people\b|\beveryone\b[^.]{0,30}\bverified\b/i,
  ],
  es: [
    /\b(verific\w*|aprob\w*)\b[^.]{0,60}\b(antes|primero)\b[^.]{0,40}\bsubir/i,
    /\b(antes|primero)\b[^.]{0,40}\b(subir|compartir)\b[^.]{0,60}\b(verific|aprob)/i,
    /\b(para subir|puedes subir|podrás subir|subir fotos)\b[^.]{0,60}\b(verific|aprob)/i,
    /\bcuando (la )?(aprobemos|aprobamos)\b/i,
    /\bpersonas (reales y )?verificadas\b/i,
  ],
};

/** Where a sentence about the verification is right to speak of the team looking at a photo. */
const VERIFICATION_PARTS = ['verification', 'verifications'];

type Json = string | Json[] | { [key: string]: Json };

/** Every string of a catalogue branch with its path, minus the verification's own texts. */
function strings(value: Json, path: string[] = []): Array<[string, string]> {
  if (typeof value === 'string') return [[path.join('.'), value]];
  const entries = Array.isArray(value)
    ? value.map((item, index) => [String(index), item] as const)
    : Object.entries(value);
  return entries
    .filter(([key]) => !VERIFICATION_PARTS.includes(key))
    .flatMap(([key, item]) => strings(item, [...path, key]));
}

const OWNER = { name: 'Owner Name', taxId: 'X1234567Z', address: 'Calle 1, Madrid' };

function texts(language: Language): Array<[string, string]> {
  const messages = language === 'en' ? en : es;
  const own = [
    ...strings(messages.Swipe as Json, ['Swipe']),
    ...strings(messages.AdminSwipe as Json, ['AdminSwipe']),
  ]
    // An API from before the change may still send PENDING: it is shown as it always was.
    .filter(([path]) => !path.endsWith('.PENDING'));
  const legal = (['swipe-terms', 'swipe-privacy'] as const).map(
    (page) => [page, swipeLegalDocument(page, OWNER, language).markdown] as [string, string],
  );
  return [...own, ...legal];
}

describe.each(['en', 'es'] as const)('Swipe texts in %s', (language) => {
  it('promise no review before a photo is published', () => {
    for (const [path, text] of texts(language)) {
      for (const claim of PRIOR_REVIEW[language]) {
        expect(text, `${path} (${claim})`).not.toMatch(claim);
      }
    }
  });

  it('do not ask for the verification before uploading', () => {
    for (const [path, text] of texts(language)) {
      for (const claim of VERIFY_BEFORE_UPLOAD[language]) {
        expect(text, `${path} (${claim})`).not.toMatch(claim);
      }
    }
  });

  it('say the facts: nothing looked at before, reports looked at by a person, hidden at once', () => {
    const swipe = (language === 'en' ? en : es).Swipe;
    const facts =
      language === 'en'
        ? {
            before: /nothing is looked at before it is published/i,
            person: /reported is looked at by a person/i,
            hidden: /minor, without consent or stolen[^.]*hidden at once/i,
            age: /age is declared by each person/i,
            badge: /without the .{0,3}verified.{0,3} badge has not been checked by the team/i,
          }
        : {
            before: /nada se mira antes de publicarse/i,
            person: /se denuncia lo mira una persona/i,
            hidden:
              /(menor de edad, falta de consentimiento o robo|como menor, sin consentimiento o robadas) se ocultan? al momento/i,
            age: /edad la declara cada persona/i,
            badge: /sin la insignia de .{0,3}verificado.{0,3} no ha sido comprobado por el equipo/i,
          };
    // The rules page, where people accept them, says all of it.
    expect(swipe.rules.rule7).toMatch(facts.before);
    expect(swipe.rules.rule7).toMatch(facts.person);
    expect(swipe.rules.rule7).toMatch(facts.hidden);
    expect(swipe.rules.rule7).toMatch(facts.age);
    expect(swipe.rules.rule7).toMatch(facts.badge);
    // So do the landing's safety point and the form where photos are uploaded.
    expect(swipe.landing.safety1).toMatch(facts.before);
    expect(swipe.landing.safety1).toMatch(facts.person);
    expect(swipe.me.photos.rules).toMatch(facts.before);
    expect(swipe.me.photos.rules).toMatch(facts.hidden);
    expect(swipe.landing.faq.some((item) => facts.badge.test(item.a))).toBe(true);
  });

  it('keep the verification as an optional badge, with what it gives', () => {
    const swipe = (language === 'en' ? en : es).Swipe;
    expect(swipe.verification.title).toMatch(/optional|opcional/i);
    expect(swipe.verification.gives).toMatch(/Cruising/);
    expect(swipe.verification.gives).toMatch(/Videochat/);
    for (const status of ['NONE', 'PENDING', 'REJECTED', 'APPROVED'] as const) {
      expect(swipe.verification.status[status]).toBeTruthy();
    }
  });
});

describe('the claim patterns do catch the old promises', () => {
  it.each([
    ['en', 'We review every photo before it goes live.'],
    ['en', 'Every photo reviewed'],
    ['en', 'No photo goes live until a person on the team has checked it.'],
    ['en', 'Send for review'],
    ['es', 'Revisamos cada foto antes de publicarla.'],
    ['es', 'Cada foto, revisada'],
    ['es', 'Ninguna foto se publica hasta que una persona del equipo la ha revisado.'],
    ['es', 'Enviar para revisar'],
  ] as const)('%s: %s', (language, text) => {
    expect(PRIOR_REVIEW[language].some((claim) => claim.test(text))).toBe(true);
  });

  it.each([
    ['en', 'Before anyone can upload photos they send a verification photo.'],
    ['en', 'Once we approve it you can upload up to 10 photos.'],
    ['en', 'You can upload photos once we approve your verification photo.'],
    ['en', 'Real, verified people'],
    ['es', 'Antes de subir fotos, cada persona envía una foto de verificación.'],
    ['es', 'Cuando la aprobemos, podrás subir hasta 10 fotos.'],
    ['es', 'Personas reales y verificadas'],
  ] as const)('%s: %s', (language, text) => {
    expect(VERIFY_BEFORE_UPLOAD[language].some((claim) => claim.test(text))).toBe(true);
  });
});
