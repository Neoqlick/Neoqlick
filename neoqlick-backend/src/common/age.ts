import { BadRequestException, ForbiddenException } from '@nestjs/common';

/** The minimum age on Neoqlick (declared, checked once at sign-up: architecture 5.5). */
export const MIN_AGE = 18;
/** A date of birth older than this is a typo. */
export const MAX_AGE = 120;

/** Age in whole years on `today` of someone born on `birthDate` (both YYYY-MM-DD, UTC). */
export function ageOn(birthDate: string, today: Date): number {
  const [year, month, day] = birthDate.split('-').map(Number) as [number, number, number];
  let age = today.getUTCFullYear() - year;
  const beforeBirthday =
    today.getUTCMonth() + 1 < month ||
    (today.getUTCMonth() + 1 === month && today.getUTCDate() < day);
  if (beforeBirthday) age -= 1;
  return age;
}

/**
 * The year to keep for a declared date of birth (architecture 5.5): 403 under 18 (nothing is
 * stored by the caller), 400 on `birthDate` over 120. The date itself is never kept or logged.
 */
export function birthYearOf(birthDate: string, now: Date = new Date()): number {
  const age = ageOn(birthDate, now);
  if (age < MIN_AGE) throw new ForbiddenException('Neoqlick is only for people aged 18 or over');
  if (age > MAX_AGE) {
    throw new BadRequestException({
      errors: [{ path: 'birthDate', message: 'Check the date of birth' }],
    });
  }
  return Number(birthDate.slice(0, 4));
}
