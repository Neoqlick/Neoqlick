import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { swipeLegalDocument } from '@/content/legal/swipe';
import { SWIPE_TERMS_VERSION } from './swipe-terms';

const OWNER = { name: 'Owner Name', taxId: 'X1234567Z', address: 'Calle 1, Madrid' };

describe('Swipe terms version', () => {
  it("is the API's current version, including Swipe Flash, Now, Live and video calls", () => {
    expect(SWIPE_TERMS_VERSION).toBe('2026-12-19.1');
  });

  it("is the same constant as the API's, which is deployed together with this website", () => {
    const api = readFileSync(
      new URL('../../../neoqlick-backend/src/common/terms-versions.ts', import.meta.url),
      'utf8',
    );
    expect(api).toContain(`export const SWIPE_TERMS_VERSION = '${SWIPE_TERMS_VERSION}';`);
  });

  it('is not older than the version from which the API archives (ARCHIVE_TERMS_FROM): the terms that tell about the archive are the ones accepted or later', () => {
    const rules = readFileSync(
      new URL(
        '../../../neoqlick-backend/src/modules/swipe/swipe-archive.rules.ts',
        import.meta.url,
      ),
      'utf8',
    );
    expect(rules).toContain(
      "export const ARCHIVE_TERMS_FROM_DEFAULT: string | null = '2026-12-04.2';",
    );
    expect(SWIPE_TERMS_VERSION >= '2026-12-04.2').toBe(true);
  });

  it('carries the upload declaration, in both languages, in the terms', () => {
    expect(swipeLegalDocument('swipe-terms', OWNER, 'en').markdown).toContain(
      'By uploading a photo, video or Flash you confirm that only you appear, that you are 18 or older',
    );
    expect(swipeLegalDocument('swipe-terms', OWNER, 'es').markdown).toContain(
      'Al subir una foto, un vídeo o un Flash confirmas que solo apareces tú',
    );
  });

  it('says in the privacy policy that the art. 9 consent is given at entry, with no tick at each photo', () => {
    const en = swipeLegalDocument('swipe-privacy', OWNER, 'en').markdown;
    expect(en).toContain('which you give when you enter Swipe and by filling in your profile.');
    expect(en).not.toContain('consent box when uploading');
    const es = swipeLegalDocument('swipe-privacy', OWNER, 'es').markdown;
    expect(es).toContain('que das al entrar en Swipe y al rellenar tu perfil.');
    expect(es).not.toContain('casilla de consentimiento al subir');
  });

  it('is older than the texts, which changed with the recording of Lives and moved no version', () => {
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
    // The version is the day of the terms a person accepted; the texts were changed later, on the
    // day the recording of Lives began, and the date on the page says so without a new version.
    expect(`${day} ${months.en[month! - 1]} ${year}`).toBe('19 December 2026');
    expect(`${day} de ${months.es[month! - 1]} de ${year}`).toBe('19 de diciembre de 2026');
    for (const locale of ['en', 'es'] as const) {
      expect(swipeLegalDocument('swipe-terms', OWNER, locale).updated).toBe(
        locale === 'en' ? '26 December 2026' : '26 de diciembre de 2026',
      );
      expect(swipeLegalDocument('swipe-privacy', OWNER, locale).updated).toBe(
        locale === 'en' ? '26 December 2026' : '26 de diciembre de 2026',
      );
    }
  });
});
