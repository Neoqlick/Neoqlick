import { describe, expect, it } from 'vitest';
import { routing, type AppLocale } from '@/i18n/routing';
import { NEOQLICK_TEXTS } from './neoqlick-texts';

/**
 * The account privacy policy says that every request is recorded with the IP address, the browser
 * and the time, for security, and kept 14 days (the logs' retention). Each language says it with
 * its own words; a reworded sentence must be reworded here on purpose.
 */
const SENTENCES: Record<AppLocale, string> = {
  en: '- **Server logs:** every request to our servers is recorded with the IP address, the address requested (the page or content opened), the browser and the time, for security and to stop abuse, and kept 14 days; passwords and what you write or send in forms and messages are never written to them; a search typed on the map is part of the address requested.',
  es: '- **Registros de los servidores:** cada petición a nuestros servidores se registra con la dirección IP, la dirección solicitada (la página o el contenido abierto), el navegador y la hora, por seguridad y para evitar abusos, y se conserva 14 días; las contraseñas y lo que escribes o envías en formularios y mensajes nunca se escriben en ellos; una búsqueda escrita en el mapa forma parte de la dirección solicitada.',
  fr: '- **Journaux des serveurs :** chaque requête adressée à nos serveurs est enregistrée avec l’adresse IP, l’adresse demandée (la page ou le contenu ouvert), le navigateur et l’heure, pour la sécurité et pour empêcher les abus, et conservée 14 jours ; les mots de passe et ce que vous écrivez ou envoyez dans les formulaires et les messages n’y sont jamais inscrits ; une recherche saisie sur la carte fait partie de l’adresse demandée.',
  de: '- **Server-Protokolle:** Jede Anfrage an unsere Server wird mit der IP-Adresse, der angeforderten Adresse (der geöffneten Seite oder dem geöffneten Inhalt), dem Browser und der Uhrzeit protokolliert, zur Sicherheit und um Missbrauch zu verhindern, und 14 Tage aufbewahrt; Passwörter und das, was du in Formularen und Nachrichten schreibst oder sendest, werden nie darin gespeichert; eine auf der Karte eingegebene Suche gehört zur angeforderten Adresse.',
  it: '- **Registri dei server:** ogni richiesta ai nostri server viene registrata con l’indirizzo IP, l’indirizzo richiesto (la pagina o il contenuto aperto), il browser e l’ora, per sicurezza e per prevenire gli abusi, e conservata per 14 giorni; le password e ciò che scrivi o invii nei moduli e nei messaggi non vi vengono mai scritti; una ricerca digitata sulla mappa fa parte dell’indirizzo richiesto.',
  pt: '- **Registos dos servidores:** cada pedido aos nossos servidores é registado com o endereço IP, o endereço pedido (a página ou o conteúdo aberto), o navegador e a hora, por segurança e para evitar abusos, e conservado durante 14 dias; as palavras-passe e o que escreves ou envias em formulários e mensagens nunca são escritos neles; uma pesquisa escrita no mapa faz parte do endereço pedido.',
  'pt-br':
    '- **Registros dos servidores:** cada pedido aos nossos servidores é registrado com o endereço IP, o endereço pedido (a página ou o conteúdo aberto), o navegador e a hora, por segurança e para evitar abusos, e conservado durante 14 dias; as senhas e o que você escreve ou você envia em formulários e mensagens nunca são escritos neles; uma pesquisa escrita no mapa faz parte do endereço pedido.',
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
