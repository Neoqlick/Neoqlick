import { describe, expect, it } from 'vitest';
import type { SwipeCard, SwipeMessage } from '@/lib/api/swipe';
import { fitWithin } from './compress';
import type { VoteResult } from '@/app/[locale]/swipe/actions';
import {
  cardPhotoIds,
  cardPhotos,
  cardProfile,
  dragVote,
  isProfileTap,
  mergeCards,
  mergeMessages,
  shareCardsOf,
  photoKeyStep,
  restoreCard,
  sameCard,
  stepPhoto,
  SWIPE_THRESHOLD,
  TAP_SLOP,
  voteOutcome,
} from './logic';

function card(id: string): SwipeCard {
  return {
    id,
    ref: id.toUpperCase(),
    width: 600,
    height: 800,
    nickname: 'Ana',
    gender: null,
    interests: [],
    bio: null,
    verified: true,
    lovesYou: false,
  };
}

function message(id: string, createdAt: string): SwipeMessage {
  return { id, mine: false, text: id, createdAt };
}

describe('swipe deck', () => {
  it('votes only once the card is dragged far enough', () => {
    expect(dragVote(SWIPE_THRESHOLD)).toBe('like');
    expect(dragVote(-SWIPE_THRESHOLD - 20)).toBe('skip');
    expect(dragVote(SWIPE_THRESHOLD - 1)).toBeNull();
    expect(dragVote(0)).toBeNull();
  });

  it('adds new cards without repeating shown or voted ones', () => {
    const merged = mergeCards(
      [card('a'), card('b')],
      [card('b'), card('c'), card('d')],
      new Set(['d']),
    );
    expect(merged.map((item) => item.id)).toEqual(['a', 'b', 'c']);
  });
});

/** A person with these photos (the first is the card's own). */
function person(...ids: string[]): SwipeCard {
  return {
    ...card(ids[0]!),
    photos: ids.map((id) => ({ id, ref: id, width: 600, height: 800 })),
  };
}

describe('swipe cards are people', () => {
  it('uses `photos`, or the card itself when an old API sends none', () => {
    expect(cardPhotos(person('a', 'b')).map((photo) => photo.id)).toEqual(['a', 'b']);
    expect(cardPhotos(card('a')).map((photo) => photo.id)).toEqual(['a']);
    expect(cardPhotos({ ...card('a'), photos: [] }).map((photo) => photo.id)).toEqual(['a']);
    expect(cardPhotoIds(card('a'))).toContain('a');
  });

  it('tells people apart by any photo in common', () => {
    expect(sameCard(person('a', 'b'), person('c', 'b'))).toBe(true);
    expect(sameCard(person('a', 'b'), person('c', 'd'))).toBe(false);
    expect(sameCard(card('a'), person('c', 'a'))).toBe(true);
  });

  it('merges without repeating a person seen, shown or in the same batch, by any photo', () => {
    const merged = mergeCards(
      [person('a', 'b')],
      [person('c', 'b'), person('d', 'e'), person('f', 'e'), person('g', 'z'), person('h', 'y')],
      new Set(['z']),
    );
    expect(merged.map((item) => item.id)).toEqual(['a', 'd', 'h']);
  });

  it('puts an undone person first, once', () => {
    const restored = restoreCard([person('x', 'q'), person('b', 'z')], person('a', 'b'));
    expect(restored.map((item) => item.id)).toEqual(['a', 'x']);
  });

  it('steps through the photos going round', () => {
    expect(stepPhoto(0, 1, 3)).toBe(1);
    expect(stepPhoto(2, 1, 3)).toBe(0);
    expect(stepPhoto(0, -1, 3)).toBe(2);
    expect(stepPhoto(0, 1, 1)).toBe(0);
  });

  it('has its own keys for the photos, not the arrows that vote', () => {
    expect(photoKeyStep('PageDown')).toBe(1);
    expect(photoKeyStep('PageUp')).toBe(-1);
    expect(photoKeyStep('ArrowRight')).toBe(0);
    expect(photoKeyStep('ArrowLeft')).toBe(0);
    expect(photoKeyStep('ArrowUp')).toBe(0);
  });

  it('reads what a vote answers', () => {
    const ok = (extra: Partial<Extract<VoteResult, { ok: true }>>): VoteResult => ({
      ok: true,
      match: null,
      ...extra,
    });
    expect(voteOutcome(ok({ recorded: true }))).toBe('recorded');
    expect(voteOutcome(ok({}))).toBe('recorded');
    expect(voteOutcome(ok({ recorded: false }))).toBe('ignored');
    expect(voteOutcome({ ok: false, gone: true })).toBe('gone');
    expect(voteOutcome({ ok: false })).toBe('failed');
    expect(voteOutcome({ ok: false, noLovesLeft: true })).toBe('failed');
  });
});

describe('swipe chat', () => {
  it('adds new messages once, in time order', () => {
    const current = [
      message('1', '2026-11-08T10:00:00.000Z'),
      message('3', '2026-11-08T10:02:00.000Z'),
    ];
    const merged = mergeMessages(current, [
      message('3', '2026-11-08T10:02:00.000Z'),
      message('2', '2026-11-08T10:01:00.000Z'),
    ]);
    expect(merged.map((item) => item.id)).toEqual(['1', '2', '3']);
  });
});

describe('the cards of the Lives shared in a chat', () => {
  const live = {
    messageId: 's1',
    state: 'live',
    live: { id: 'L', host: { nickname: 'a' } },
  } as const;
  const ended = { messageId: 's1', state: 'ended', live: { host: { nickname: 'a' } } } as const;
  const other = { messageId: 's2', state: 'unavailable' } as const;

  it('are those of the last read: a share it leaves out is too old to have one', () => {
    const known = shareCardsOf({}, [live as never, other]);
    expect(known).toEqual({ s1: live, s2: other });
    expect(shareCardsOf(known, [ended])).toEqual({ s1: ended });
    expect(shareCardsOf(known, [])).toEqual({});
    expect(known.s1).toBe(live);
  });

  it('stay as they were, the same object, for a read with nothing to say of them', () => {
    const none = {};
    expect(shareCardsOf(none, [])).toBe(none);
    const known = { s1: live as never };
    expect(shareCardsOf(known, undefined)).toBe(known);
  });
});

describe('photo compression', () => {
  it('shrinks the longest side and keeps the shape', () => {
    expect(fitWithin(4000, 3000, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(1080, 1920, 1600)).toEqual({ width: 900, height: 1600 });
    expect(fitWithin(800, 600, 1600)).toEqual({ width: 800, height: 600 });
  });
});

describe('a tap on the photo', () => {
  const press = { button: 0, primary: true, onPhoto: true, moved: false, dx: 0, dy: 0 };

  it('is a primary press on the photo that moved under ten pixels, either way', () => {
    expect(TAP_SLOP).toBe(10);
    expect(isProfileTap(press)).toBe(true);
    expect(isProfileTap({ ...press, dx: 9, dy: -9 })).toBe(true);
    expect(isProfileTap({ ...press, dx: -9.9 })).toBe(true);
  });

  it.each([
    ['ten pixels across', { dx: 10 }],
    ['ten pixels back', { dx: -10 }],
    ['ten pixels down', { dy: 10 }],
    ['ten pixels up', { dy: -10 }],
    ['the middle button', { button: 1 }],
    ['the right button', { button: 2 }],
    ['a second pointer', { primary: false }],
    ['a press off the photo', { onPhoto: false }],
    ['a drag that came back', { moved: true }],
  ])('is not one for %s', (_, change) => {
    expect(isProfileTap({ ...press, ...change })).toBe(false);
  });
});

describe('the card as a profile', () => {
  it('is the card’s own data, the photos included', () => {
    const own = { ...card('a1'), age: 34, country: 'ES', bio: 'Hola' };
    expect(cardProfile(own)).toEqual({
      nickname: 'Ana',
      verified: true,
      age: 34,
      gender: null,
      country: 'ES',
      interests: [],
      bio: 'Hola',
      lovesYou: false,
      liveId: null,
      photos: [{ id: 'a1', ref: 'A1', width: 600, height: 800 }],
    });
  });

  it('has no age and no country for a card from an API from before the change', () => {
    const profile = cardProfile(card('a1'));
    expect(profile.age).toBeNull();
    expect(profile.country).toBeNull();
  });
});
