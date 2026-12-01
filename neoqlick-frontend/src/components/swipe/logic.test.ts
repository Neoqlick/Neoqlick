import { describe, expect, it } from 'vitest';
import type { SwipeCard, SwipeMessage } from '@/lib/api/swipe';
import { fitWithin } from './compress';
import type { VoteResult } from '@/app/[locale]/swipe/actions';
import {
  cardPhotoIds,
  cardPhotos,
  dragVote,
  mergeCards,
  mergeMessages,
  photoKeyStep,
  restoreCard,
  sameCard,
  stepPhoto,
  SWIPE_THRESHOLD,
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

describe('photo compression', () => {
  it('shrinks the longest side and keeps the shape', () => {
    expect(fitWithin(4000, 3000, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(1080, 1920, 1600)).toEqual({ width: 900, height: 1600 });
    expect(fitWithin(800, 600, 1600)).toEqual({ width: 800, height: 600 });
  });
});
