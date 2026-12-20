import { describe, expect, it } from 'vitest';
import type { AccountLocale } from '../../common/schemas/common.schemas.js';
import { ADULT_UNCONFIRMED, adultNoticeEmail } from './adult-emails.js';

const LOCALES: AccountLocale[] = ['en', 'es', 'fr', 'de', 'it', 'pt', 'pt-br'];
const send = (locale: AccountLocale, note: string | null) =>
  adultNoticeEmail('a@example.com', locale, 'suspended', note, 'https://neoqlick.com');

describe('adultNoticeEmail with the unconfirmed-adult reason', () => {
  it('says a sentence in the language of the account, never the code', () => {
    const texts = new Set<string>();
    for (const locale of LOCALES) {
      const mail = send(locale, ADULT_UNCONFIRMED);
      expect(mail.text).not.toContain(ADULT_UNCONFIRMED);
      expect(mail.html).not.toContain(ADULT_UNCONFIRMED);
      texts.add(mail.text);
    }
    expect(texts.size).toBe(7);
    expect(send('es', ADULT_UNCONFIRMED).text).toContain('no pudo confirmar');
    // Brazil reads você and equipe, Portugal tu and equipa.
    expect(send('pt-br', ADULT_UNCONFIRMED).text).toContain('A equipe não conseguiu confirmar');
    expect(send('pt', ADULT_UNCONFIRMED).text).toContain('A equipa não conseguiu confirmar');
  });

  it('shows a reason an admin typed as it is', () => {
    expect(send('es', 'Texto del equipo').text).toContain('Texto del equipo');
  });
});
