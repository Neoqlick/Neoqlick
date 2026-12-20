import { describe, expect, it, vi } from 'vitest';
import { adultReasonText } from './adult';
import { getAdultReasonText } from './adult-reason';
import es from '@/messages/es.json';

vi.mock('next-intl/server', () => ({
  getTranslations:
    async ({ namespace }: { namespace: string }) =>
    (key: string) =>
      namespace === 'AdultReasons' ? (es.AdultReasons as Record<string, string>)[key]! : key,
}));

describe('adultReasonText', () => {
  const translate = (code: string) => `[${code}]`;

  it('translates the code and the sentence older rows stored', () => {
    expect(adultReasonText('ADULT_UNCONFIRMED', translate)).toBe('[ADULT_UNCONFIRMED]');
    expect(
      adultReasonText(
        'The team could not confirm that the person in your verification photo is an adult.',
        translate,
      ),
    ).toBe('[ADULT_UNCONFIRMED]');
  });

  it('shows a reason an admin typed as it is', () => {
    expect(adultReasonText('Reported twice', translate)).toBe('Reported twice');
  });

  it('gives Spanish text in the Spanish app, never the code or English', async () => {
    const text = (await getAdultReasonText('es'))('ADULT_UNCONFIRMED');
    expect(text).toMatch(/no pudo confirmar/);
    expect(text).not.toMatch(/ADULT_UNCONFIRMED|could not/);
  });
});
