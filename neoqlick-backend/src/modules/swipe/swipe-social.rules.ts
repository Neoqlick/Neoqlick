/** Pure rules of Swipe's social features. */
import { slugify } from '../cruising/cruising.rules.js';

/** A Now city's id: `<countryCode>-<slug>`, the slug made as Cruising makes its city slugs. */
export function nowCityId(countryCode: string, name: string): string | null {
  const slug = slugify(name, 80);
  return slug ? `${countryCode}-${slug}` : null;
}
