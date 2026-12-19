import { describe, expect, it } from 'vitest';
import { pushPayload, pushUrl } from './notification-copy.js';

const TIE = '3f2b8c1e-9d4a-4b7e-8a61-5c0d2e9f7a10';

describe('the page an incoming call opens', () => {
  it("is the match's call page in Swipe and the conversation's call page in Cruising", () => {
    expect(pushUrl('SWIPE', 'INCOMING_CALL', 'es', { callId: 'x', tieId: TIE })).toBe(
      `/es/matches/${TIE}/call`,
    );
    expect(pushUrl('CRUISING', 'INCOMING_CALL', 'fr', { callId: 'x', tieId: TIE })).toBe(
      `/fr/messages/${TIE}/call`,
    );
  });

  it('falls back to the list page for a call with no usable tie, and for every other kind', () => {
    expect(pushUrl('SWIPE', 'INCOMING_CALL', 'en', null)).toBe('/en/matches');
    expect(pushUrl('SWIPE', 'INCOMING_CALL', 'en', { tieId: '../../x' })).toBe('/en/matches');
    expect(pushUrl('CRUISING', 'INCOMING_CALL', 'en', { tieId: 5 })).toBe('/en/messages');
    expect(pushUrl('SWIPE', 'MISSED_CALL', 'en', { callId: 'x', tieId: TIE })).toBe('/en/matches');
  });

  it('keeps the payload at four fields and carries the page, never an id in the words', () => {
    const payload = pushPayload(
      { id: 'n1', app: 'SWIPE', kind: 'INCOMING_CALL', data: { callId: 'c', tieId: TIE } },
      'en',
    );
    expect(Object.keys(payload).toSorted()).toEqual(['body', 'tag', 'title', 'url']);
    expect(payload.url).toBe(`/en/matches/${TIE}/call`);
    expect(`${payload.title} ${payload.body}`).not.toContain(TIE);
  });
});
