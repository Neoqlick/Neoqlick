import { parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { describe, expect, it } from 'vitest';
import { neoqlickLegalDocument } from '@/content/legal/neoqlick';
import { routing } from '@/i18n/routing';
import { VIDEOCHAT_FIELD_TEXT, VIDEOCHAT_GAPS, VIDEOCHAT_ME_SECTIONS } from '@/lib/videochat-me';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import it_ from './it.json';
import pt from './pt.json';

type Tree = { [key: string]: string | Tree };

function leaves(node: string | Tree, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  return Object.entries(node).flatMap(([key, value]) =>
    leaves(value, prefix ? `${prefix}.${key}` : key),
  );
}

/** The values a message asks for (`{count}`, `{max}`…) and its tags (`<link>`). */
function needs(message: string): string[] {
  const found = new Set<string>();
  const walk = (elements: ReturnType<typeof parse>) => {
    for (const element of elements) {
      if ('value' in element && element.type !== TYPE.literal) {
        found.add(`${element.type}:${String(element.value)}`);
      }
      if ('children' in element) walk(element.children);
      if ('options' in element) {
        for (const option of Object.values(element.options)) walk(option.value);
      }
    }
  };
  walk(parse(message));
  return [...found].toSorted();
}

describe('Videochat’s “My profile” texts, English and Spanish', () => {
  const english = leaves(en.Videochat.me as Tree);

  it('has the same keys in both languages, none empty, asking for the same values', () => {
    const spanish = leaves(es.Videochat.me as Tree);
    expect(spanish.map(([key]) => key)).toEqual(english.map(([key]) => key));
    expect(english.length).toBeGreaterThan(80);
    const map = new Map(spanish);
    for (const [key, value] of english) {
      expect(value.trim(), key).not.toBe('');
      expect(map.get(key)!.trim(), key).not.toBe('');
      expect(needs(map.get(key)!), key).toEqual(needs(value));
    }
  });

  it('has a title and a lead for each section, words for each gap and for each field refused', () => {
    for (const { me } of [en.Videochat, es.Videochat]) {
      for (const section of VIDEOCHAT_ME_SECTIONS) {
        expect(me.sections[section].title).toBeTruthy();
        expect(me.sections[section].lead).toBeTruthy();
      }
      expect(Object.keys(me.gaps).toSorted()).toEqual(Object.keys(VIDEOCHAT_GAPS).toSorted());
      expect(Object.keys(me.save.errors).toSorted()).toEqual(
        Object.values(VIDEOCHAT_FIELD_TEXT).toSorted(),
      );
    }
  });

  it('says in Privacy what showing the name means and what hiding it does not change', () => {
    expect(en.Videochat.me.privacy.showNameHint).toMatch(/whom you don't know/);
    expect(en.Videochat.me.privacy.showNameHint).toMatch(
      /same name you have in Cruising and Swipe/,
    );
    expect(en.Videochat.me.privacy.openCall).toMatch(/does not change a call that is open/);
    expect(es.Videochat.me.privacy.showNameHint).toMatch(/que no conoces/);
    expect(es.Videochat.me.privacy.showNameHint).toMatch(
      /mismo nombre que tienes en Cruising y Swipe/,
    );
    expect(es.Videochat.me.privacy.openCall).toMatch(/No cambia una llamada abierta/);
  });

  it('says that the real name and the email are never shown, and to try again in a few minutes', () => {
    expect(en.Videochat.me.lead).toContain('We never show your real name or email.');
    expect(es.Videochat.me.lead).toContain('Nunca mostramos tu nombre real ni tu correo.');
    expect(en.Videochat.me.save.tryLater).toMatch(/few minutes/);
    expect(es.Videochat.me.save.tryLater).toMatch(/unos minutos/);
  });

  it('tells a member who has not accepted the current rules, with the way to the entry', () => {
    for (const { me } of [en.Videochat, es.Videochat]) {
      expect(needs(me.rulesNotice)).toContain(`${TYPE.tag}:link`);
      expect(me.notifications.afterAccepting.trim()).not.toBe('');
    }
    expect(en.Videochat.me.rulesNotice).toMatch(/not accepted the current rules/);
    expect(es.Videochat.me.rulesNotice).toMatch(/aceptado las normas actuales/);
    expect(en.Videochat.me.notifications.afterAccepting).toMatch(/starts once you accept/);
    expect(es.Videochat.me.notifications.afterAccepting).toMatch(/empieza cuando aceptes/);
  });

  it('calls the menu entry “My profile”, and has no text of the old page left', () => {
    expect(en.Videochat.meLink).toBe('My profile');
    expect(es.Videochat.meLink).toBe('Mi perfil');
    for (const catalogue of [en.Videochat, es.Videochat]) {
      expect(catalogue).not.toHaveProperty('settings');
      expect(catalogue).not.toHaveProperty('settingsLink');
    }
  });
});

describe('no text still says that the name is hidden until it is shown', () => {
  it('the landing: the real name and the email, and who sees the username', () => {
    expect(en.Videochat.landing.safety4).toMatch(
      /^Nobody sees your real name or email\. .*username/,
    );
    expect(es.Videochat.landing.safety4).toMatch(
      /^Nadie ve tu nombre real ni tu correo\. .*nombre de usuario/,
    );
    expect(en.Videochat.landing.faq[3]!.a).toMatch(/username .* unless you hide it in Privacy/);
    expect(es.Videochat.landing.faq[3]!.a).toMatch(
      /nombre de usuario .* salvo que lo ocultes en Privacidad/,
    );
  });

  it('Videochat’s texts never promise that nobody sees the name', () => {
    for (const [catalogue, wrong] of [
      [en, /Off by default|sees your name or email|no name until/i],
      [es, /Desactivado al principio|ve tu nombre ni|ningún nombre hasta/i],
    ] as const) {
      expect(JSON.stringify(catalogue.Videochat)).not.toMatch(wrong);
    }
  });

  it.each([
    ['en', en, 'in Videochat you can hide it'],
    ['es', es, 'en Videochat puedes ocultarlo'],
    ['fr', fr, 'dans Videochat, tu peux le masquer'],
    ['de', de, 'in Videochat kannst du ihn verbergen'],
    ['it', it_, 'in Videochat puoi nasconderlo'],
    ['pt', pt, 'no Videochat podes ocultá-lo'],
  ] as const)('the account’s username hint (%s)', (_locale, catalogue, text) => {
    expect(catalogue.Account.username.hint).toContain(`(${text})`);
  });

  it.each(routing.locales)(
    'the portal’s privacy policy (%s) says who sees the username, dated',
    (locale) => {
      const words = {
        en: 'the people you talk to see it unless it is hidden',
        es: 'lo ven las personas con las que hablas, salvo que esté oculto',
        fr: 'les personnes avec qui vous parlez le voient, sauf s’il est masqué',
        de: 'sehen ihn die Personen, mit denen du sprichst, außer er ist',
        it: 'lo vedono le persone con cui parli, a meno che non sia nascosto',
        pt: 'as pessoas com quem falas veem-no, a não ser que esteja oculto',
        'pt-br': 'as pessoas com quem você conversa o veem, a menos que ele esteja oculto',
      } as const;
      const document = neoqlickLegalDocument('privacy', { name: 'Owner' }, locale);
      expect(document.markdown).toContain(words[locale]);
      expect(document.updated).toMatch(
        /^\d{1,2}(er|\.)? .*(December|diciembre|décembre|Dezember|dicembre|dezembro).*2026$/,
      );
    },
  );
});
