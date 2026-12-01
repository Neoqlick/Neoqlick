import { describe, expect, it } from 'vitest';
import { meFragmentTarget, meFragmentUrl, type MeFragmentMap } from './me-fragments';

const map: MeFragmentMap = {
  'app-photos': { section: 'photos' },
  'app-album': { section: '', search: 'tab=album', anchor: 'app-album' },
  'app-push': { section: 'notifications', anchor: 'app-push' },
};
const all = ['photos', 'notifications'];
const nothing = () => false;

describe('where an old anchor leads (the map is the app’s own)', () => {
  it('moves a known fragment to its section, its query and its anchor', () => {
    expect(meFragmentTarget(map, '#app-photos', nothing, all)).toBe('/photos');
    expect(meFragmentTarget(map, '#app-push', nothing, all)).toBe('/notifications#app-push');
    expect(meFragmentTarget(map, '#app-album', nothing, all)).toBe('?tab=album#app-album');
  });

  it('stays when the fragment is empty, unknown or not an own property of the map', () => {
    for (const hash of ['', '#', '#nothing', '#toString', '#__proto__', '#constructor']) {
      expect(meFragmentTarget(map, hash, nothing, all), hash).toBeNull();
    }
  });

  it('stays when the page already has that element', () => {
    expect(meFragmentTarget(map, '#app-album', (id) => id === 'app-album', all)).toBeNull();
  });

  it('stays when the person cannot open that section, or it would bounce them back here', () => {
    expect(meFragmentTarget(map, '#app-push', nothing, ['photos'])).toBeNull();
    // The home is always open.
    expect(meFragmentTarget(map, '#app-album', nothing, [])).toBe('?tab=album#app-album');
  });

  it('stays on a malformed fragment instead of throwing', () => {
    expect(meFragmentTarget(map, '#%E0%A4%A', nothing, all)).toBeNull();
    expect(meFragmentTarget(map, '#app%2Dphotos', nothing, all)).toBe('/photos');
  });

  it('writes the address from the page’s own path, with or without a trailing slash', () => {
    const at = (pathname: string, hash: string) =>
      meFragmentUrl(map, { pathname, hash }, nothing, all);
    expect(at('/es/me', '#app-push')).toBe('/es/me/notifications#app-push');
    expect(at('/es/swipe/me/', '#app-photos')).toBe('/es/swipe/me/photos');
    expect(at('/es/me', '#app-album')).toBe('/es/me?tab=album#app-album');
    expect(at('/es/me', '#none')).toBeNull();
  });
});
