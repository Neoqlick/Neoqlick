import { describe, expect, it } from 'vitest';
import { routing, type AppLocale } from '@/i18n/routing';
import { NEOQLICK_TEXTS } from './neoqlick-texts';

/**
 * The account privacy policy says that every request is recorded with the IP address, the browser
 * and the time, for security, and kept 14 days (the logs' retention). Each language says it with
 * its own words; a reworded sentence must be reworded here on purpose.
 */
const SENTENCES: Record<AppLocale, string> = {
  en: '- **Server logs:** every request to our servers is recorded with the IP address, the browser and the time, for security and to stop abuse, and kept 14 days.',
  es: '- **Registros de los servidores:** cada petición a nuestros servidores se registra con la dirección IP, el navegador y la hora, por seguridad y para evitar abusos, y se conserva 14 días.',
  fr: '- **Journaux des serveurs :** chaque requête adressée à nos serveurs est enregistrée avec l’adresse IP, le navigateur et l’heure, pour la sécurité et pour empêcher les abus, et conservée 14 jours.',
  de: '- **Server-Protokolle:** Jede Anfrage an unsere Server wird mit der IP-Adresse, dem Browser und der Uhrzeit protokolliert, zur Sicherheit und um Missbrauch zu verhindern, und 14 Tage aufbewahrt.',
  it: '- **Registri dei server:** ogni richiesta ai nostri server viene registrata con l’indirizzo IP, il browser e l’ora, per sicurezza e per prevenire gli abusi, e conservata per 14 giorni.',
  pt: '- **Registos dos servidores:** cada pedido aos nossos servidores é registado com o endereço IP, o navegador e a hora, por segurança e para evitar abusos, e conservado durante 14 dias.',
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
