import { describe, expect, it } from 'vitest';
import en from './en.json';
import es from './es.json';

const LANGUAGES = { en: en.Swipe, es: es.Swipe } as const;
const NEW_DECK_KEYS = ['photoCounter', 'photoPrev', 'photoNext', 'photoKeysHint'] as const;

describe('Swipe texts: people are liked, not photos', () => {
  it.each(Object.entries(LANGUAGES))('%s has the texts of the photo buttons', (_, swipe) => {
    for (const key of NEW_DECK_KEYS) expect(swipe.deck[key], key).toBeTruthy();
    // The counter and the alt text take the position of the photo.
    expect(swipe.deck.photoCounter).toContain('{number}');
    expect(swipe.deck.photoCounter).toContain('{count}');
    expect(swipe.deck.photoAlt).toContain('{number}');
  });

  it.each(Object.entries(LANGUAGES))('%s shows no likes per photo to its owner', (_, swipe) => {
    expect(swipe.photos).not.toHaveProperty('likes');
  });

  it.each(Object.entries(LANGUAGES))('%s speaks of people where liking is meant', (lang, swipe) => {
    const word = lang === 'en' ? /photo/i : /foto/i;
    expect(swipe.deck.emptyTitle).not.toMatch(word);
    expect(swipe.deck.loading).not.toMatch(word);
    expect(swipe.deck.matchBody).not.toMatch(word);
    expect(swipe.matches.lead).not.toMatch(word);
    expect(swipe.stats.lead).not.toMatch(word);
    expect(swipe.landing.features[3]!.body).not.toMatch(word);
    expect(swipe.landing.features[4]!.body).not.toMatch(word);
  });
});
