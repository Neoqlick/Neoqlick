import { describe, expect, it } from 'vitest';
import { swipeLegalDocument } from '@/content/legal/swipe';
import { SWIPE_TERMS_VERSION } from './swipe-terms';

const OWNER = { name: 'Owner Name', taxId: 'X1234567Z', address: 'Calle 1, Madrid' };

describe('Swipe terms version', () => {
  it("is the API's new version, the one of the age and the country on a profile", () => {
    expect(SWIPE_TERMS_VERSION).toBe('2026-12-01.2');
  });

  it('is dated the same day the legal texts show as their last update', () => {
    const [year, month, day] = SWIPE_TERMS_VERSION.split('.')[0]!.split('-').map(Number);
    const months = {
      en: [
        'January',
        'February',
        'March',
        'April',
        'May',
        'June',
        'July',
        'August',
        'September',
        'October',
        'November',
        'December',
      ],
      es: [
        'enero',
        'febrero',
        'marzo',
        'abril',
        'mayo',
        'junio',
        'julio',
        'agosto',
        'septiembre',
        'octubre',
        'noviembre',
        'diciembre',
      ],
    } as const;
    for (const page of ['swipe-terms', 'swipe-privacy'] as const) {
      expect(swipeLegalDocument(page, OWNER, 'en').updated).toBe(
        `${day} ${months.en[month! - 1]} ${year}`,
      );
      expect(swipeLegalDocument(page, OWNER, 'es').updated).toBe(
        `${day} de ${months.es[month! - 1]} de ${year}`,
      );
    }
  });
});
