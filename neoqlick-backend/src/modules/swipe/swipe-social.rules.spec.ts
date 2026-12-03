import { describe, expect, it } from 'vitest';
import { nowCityId } from './swipe-social.rules.js';

describe('Now city ids', () => {
  it('are the country and the slug', () => {
    expect(nowCityId('ES', 'Málaga')).toBe('ES-malaga');
    expect(nowCityId('MX', '  Ciudad de México ')).toBe('MX-ciudad-de-mexico');
  });

  it('are null for a name with no letters or digits', () => {
    expect(nowCityId('ES', '!!!')).toBeNull();
  });
});
