import { describe, expect, it } from 'vitest';
import { routing, type AppLocale } from '@/i18n/routing';
import { NEOQLICK_TEXTS } from './neoqlick-texts';

/**
 * The account privacy policy says that every request is recorded with the IP address, the browser
 * and the time, for security, and kept 14 days (the logs' retention). Each language says it with
 * its own words; a reworded sentence must be reworded here on purpose.
 */
const SENTENCES: Record<AppLocale, string> = {
  en: '- **Server logs:** every request to our servers is recorded with the IP address, the address requested (the page or content opened), the browser and the time, for security and to stop abuse, and kept 14 days; passwords, access codes and what you type or send are never written to them.',
  es: '- **Registros de los servidores:** cada petición a nuestros servidores se registra con la dirección IP, la dirección solicitada (la página o el contenido abierto), el navegador y la hora, por seguridad y para evitar abusos, y se conserva 14 días; las contraseñas, los códigos de acceso y lo que escribes o envías nunca se escriben en ellos.',
  fr: '- **Journaux des serveurs :** chaque requête adressée à nos serveurs est enregistrée avec l’adresse IP, l’adresse demandée (la page ou le contenu ouvert), le navigateur et l’heure, pour la sécurité et pour empêcher les abus, et conservée 14 jours ; les mots de passe, les codes d’accès et ce que vous saisissez ou envoyez n’y sont jamais inscrits.',
  de: '- **Server-Protokolle:** Jede Anfrage an unsere Server wird mit der IP-Adresse, der angeforderten Adresse (der geöffneten Seite oder dem geöffneten Inhalt), dem Browser und der Uhrzeit protokolliert, zur Sicherheit und um Missbrauch zu verhindern, und 14 Tage aufbewahrt; Passwörter, Zugangscodes und das, was du eingibst oder sendest, werden nie darin gespeichert.',
  it: '- **Registri dei server:** ogni richiesta ai nostri server viene registrata con l’indirizzo IP, l’indirizzo richiesto (la pagina o il contenuto aperto), il browser e l’ora, per sicurezza e per prevenire gli abusi, e conservata per 14 giorni; le password, i codici di accesso e ciò che scrivi o invii non vi vengono mai scritti.',
  pt: '- **Registos dos servidores:** cada pedido aos nossos servidores é registado com o endereço IP, o endereço pedido (a página ou o conteúdo aberto), o navegador e a hora, por segurança e para evitar abusos, e conservado durante 14 dias; as palavras-passe, os códigos de acesso e o que escreves ou envias nunca são escritos neles.',
};

describe('the account privacy policy on server logs', () => {
  it.each(routing.locales)('says in %s that requests keep the IP for 14 days', (locale) => {
    const body = NEOQLICK_TEXTS[locale].privacy.sections.map(([, text]) => text).join('\n');
    expect(body).toContain(SENTENCES[locale]);
    expect(body.split(SENTENCES[locale])).toHaveLength(2);
  });

  it('is dated 19 December 2026 in every language', () => {
    expect(NEOQLICK_TEXTS.en.updated).toBe('19 December 2026');
    for (const locale of routing.locales) expect(NEOQLICK_TEXTS[locale].updated).toMatch(/^19\b/);
  });
});
