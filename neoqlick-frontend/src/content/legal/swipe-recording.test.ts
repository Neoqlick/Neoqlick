import { describe, expect, it } from 'vitest';
import { routing } from '@/i18n/routing';
import { SWIPE_TERMS_VERSION } from '@/lib/swipe-terms';
import { callsSection } from './calls-section';
import { swipeLegalDocument } from './swipe';

const OWNER = { name: 'Test Owner', taxId: 'X1234', address: 'Calle Falsa 1' };
const LOCALES = routing.locales;

/** What the terms and the policy said before Lives were recorded, in each language. */
const OLD_SENTENCES: Record<string, string[]> = {
  en: [
    'We never record or store your live video or audio.',
    'and nothing is recorded',
    'with zero video or audio recorded',
  ],
  es: [
    'Nunca grabamos ni almacenamos el vídeo ni el audio del directo.',
    'no se graba nada',
    'sin grabar vídeo ni audio',
  ],
  fr: [
    'Nous n’enregistrons ni ne conservons jamais la vidéo ni le son de ton direct.',
    'rien n’est enregistré',
    'sans aucun enregistrement de vidéo ni de son',
  ],
  de: [
    'Wir zeichnen dein Live-Video oder deinen Live-Ton nie auf und speichern sie nicht.',
    'nichts wird aufgezeichnet',
    'ohne dass Video oder Ton aufgezeichnet werden',
  ],
  it: [
    'Non registriamo né conserviamo mai il video o l’audio della tua diretta.',
    'nulla viene registrato',
    'senza alcun video o audio registrato',
  ],
  pt: [
    'Nunca gravamos nem guardamos o teu vídeo ou áudio em direto.',
    'não se grava nada',
    'sem gravar nada de vídeo nem de áudio',
  ],
  'pt-br': [
    'Nunca gravamos nem armazenamos seu vídeo ou áudio ao vivo.',
    'nada é gravado',
    'sem nenhum vídeo ou áudio gravado',
  ],
};

/** What the new text tells, in each language: the days and the one who opens it, once each. */
const NEW_PARTS: Record<string, { terms: string; privacy: string }> = {
  en: {
    terms: "A Live is recorded to the host's private archive for 30 days",
    privacy: '**Live recordings:**',
  },
  es: {
    terms: 'Un directo se graba durante 30 días en el archivo privado de quien emite',
    privacy: '**Grabaciones de Directos:**',
  },
  fr: {
    terms: 'Un direct est enregistré pendant 30 jours dans l’archive privée',
    privacy: '**Enregistrements de Directs :**',
  },
  de: {
    terms: 'Ein Live wird 30 Tage lang im privaten Archiv der sendenden Person aufgezeichnet',
    privacy: '**Live-Aufzeichnungen:**',
  },
  it: {
    terms: 'Una diretta viene registrata per 30 giorni nell’archivio privato',
    privacy: '**Registrazioni delle dirette:**',
  },
  pt: {
    terms: 'Um direto é gravado durante 30 dias no arquivo privado',
    privacy: '**Gravações de direto:**',
  },
  'pt-br': {
    terms: 'Uma Live é gravada por 30 dias no arquivo privado',
    privacy: '**Gravações de Lives:**',
  },
};

describe('the recording of Lives in the terms and the privacy policy', () => {
  it.each(LOCALES)('%s no longer says that nothing is recorded', (locale) => {
    for (const page of ['swipe-terms', 'swipe-privacy'] as const) {
      const text = swipeLegalDocument(page, OWNER, locale).markdown;
      for (const old of OLD_SENTENCES[locale]!) expect(text, `${page} ${old}`).not.toContain(old);
    }
  });

  it.each(LOCALES)('%s tells in the terms that a Live is recorded, and for how long', (locale) => {
    const terms = swipeLegalDocument('swipe-terms', OWNER, locale).markdown;
    expect(terms).toContain(NEW_PARTS[locale]!.terms);
    // The recording is once in the terms: one paragraph, in the part of the Lives.
    expect(terms.split(NEW_PARTS[locale]!.terms)).toHaveLength(2);
  });

  it.each(LOCALES)('%s lists the recordings among the data, once', (locale) => {
    const privacy = swipeLegalDocument('swipe-privacy', OWNER, locale).markdown;
    expect(privacy.split(NEW_PARTS[locale]!.privacy)).toHaveLength(2);
    const item = privacy.split('\n').find((line) => line.includes(NEW_PARTS[locale]!.privacy))!;
    // 30 days, and 30 minutes after the Live ends; the basis is the host's consent.
    expect(item).toContain('30');
    expect(item).toMatch(/6\.1\.a|6\.º, n\.º 1, alínea a|lit\. a/);
    expect(item.match(/30/g)!.length).toBeGreaterThanOrEqual(2);
  });

  it('says in English what is and is not recorded, who opens it, and how it is deleted', () => {
    const privacy = swipeLegalDocument('swipe-privacy', OWNER, 'en').markdown;
    const item = privacy.split('\n').find((line) => line.startsWith('- **Live recordings:**'))!;
    for (const part of [
      "only the host's camera and microphone, never the viewers, never guests (apart from a voice that the host's speaker plays), and never comments, questions or hearts",
      "The purpose is the host's own archive and safety.",
      'The team opens it only while it is held: because the Live was reported, because the team ended it or suspended the account, or because an order requires it; each opening is logged before the first byte.',
      'While it is held the host can neither see nor delete it, and it is kept until the team releases it; once released, the host has it for at least 7 more days, unless they had already deleted it. Otherwise it is kept for 30 days.',
      'We do not scan or analyse it.',
      'It stays on our own server and is not in the backups.',
      'Unless it is held, the host can delete it at any time, and deleting your account deletes it; a recording you delete is hidden at once and removed from the server within minutes, and never before 30 minutes have passed since the Live ended',
      "The lawful basis is the host's consent, given at each start (article 6.1.a).",
      "which we process only on the host's explicit consent, given at the same moment (article 9.2.a)",
    ]) {
      expect(item, part).toContain(part);
    }
    const terms = swipeLegalDocument('swipe-terms', OWNER, 'en').markdown;
    for (const part of [
      "unless the host turns the recording off before starting. Only the host's camera and microphone are recorded",
      'Only the host opens a recording. The team opens one only while it is held: because the Live was reported, because the team ended it or suspended the account, or because an order requires it. While it is held, the host can neither see nor delete it; once the team releases it, the host has it for at least 7 more days, unless they had already deleted it.',
      "The host may download it and must not share what shows another person without that person's consent.",
      'Unless it is held, the host may delete it at any time.',
    ]) {
      expect(terms, part).toContain(part);
    }
  });

  it('says the same in Spanish', () => {
    const privacy = swipeLegalDocument('swipe-privacy', OWNER, 'es').markdown;
    expect(privacy).toContain('una grabación que borras se oculta al instante');
    expect(privacy).toContain(
      'La base legal es el consentimiento de quien emite, dado en cada inicio',
    );
    const terms = swipeLegalDocument('swipe-terms', OWNER, 'es').markdown;
    expect(terms).toContain(
      'Solo quien emite abre una grabación. El equipo solo abre una mientras está retenida: porque se denunció el Directo, porque el equipo lo terminó o suspendió la cuenta, o porque lo exige una orden. Mientras está retenida, quien emite no puede verla ni borrarla; cuando el equipo la libera, quien emite la tiene al menos 7 días más, salvo que ya la hubiera borrado.',
    );
    expect(privacy).toContain('(artículo 9.2.a)');
    expect(privacy).toContain(
      'nunca antes de que hayan pasado 30 minutos desde que terminó el Directo',
    );
  });

  it.each(LOCALES)(
    '%s dates both texts the day of their last change, and the version members accept is still the one of the recording',
    (locale) => {
      const dates = {
        en: '2 January 2027',
        es: '2 de enero de 2027',
        fr: '2 janvier 2027',
        de: '2. Januar 2027',
        it: '2 gennaio 2027',
        pt: '2 de janeiro de 2027',
        'pt-br': '2 de janeiro de 2027',
      } as const;
      expect(swipeLegalDocument('swipe-terms', OWNER, locale).updated).toBe(dates[locale]);
      expect(swipeLegalDocument('swipe-privacy', OWNER, locale).updated).toBe(dates[locale]);
      expect(SWIPE_TERMS_VERSION).toBe('2026-12-27.1');
    },
  );

  it.each(LOCALES)(
    '%s says the same of the hold in both texts, and no longer "at any time" alone',
    (locale) => {
      const terms = swipeLegalDocument('swipe-terms', OWNER, locale).markdown;
      const privacy = swipeLegalDocument('swipe-privacy', OWNER, locale).markdown;
      // Seven days after a release, in the terms and in the policy.
      expect(terms.match(/\b7\b/g)!.length).toBeGreaterThanOrEqual(1);
      const item = privacy.split('\n').find((line) => line.includes(NEW_PARTS[locale]!.privacy))!;
      expect(item).toContain('7');
      // The explicit consent of article 9, as the policy has it for photos.
      expect(item).toMatch(/9\.2\.a|9\.º, n\.º 2, alínea a|9 Abs\. 2 lit\. a/);
      // The old reasons are gone: a report or an order alone, and "longer only while a case is open".
      expect(item).not.toMatch(
        /case about it|caso abierto|dossier à son sujet|Fall dazu|caso che la riguarda|caso aberto/,
      );
    },
  );

  it('keeps video calls as never recorded: the recording is of Lives only', () => {
    expect(callsSection('terms', 'en')).toContain('which we never record');
    expect(callsSection('terms', 'en')).toContain('Neoqlick does not record calls.');
    expect(callsSection('privacy', 'en')).toContain(
      'We never record, store or analyse the video or the audio of a call.',
    );
    for (const locale of LOCALES) {
      expect(callsSection('privacy', locale)).not.toContain('30 minutes');
      expect(callsSection('privacy', locale)).not.toContain('Live recordings');
    }
  });
});
