import { describe, expect, it } from 'vitest';
import { pushPath, pushPayload, pushUrl } from './notification-copy.js';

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

describe('the page the start of a Live opens', () => {
  it('is that Live, or the list of Lives with no usable id', () => {
    expect(pushUrl('SWIPE', 'LIVE_STARTED', 'es', { liveId: TIE })).toBe(`/es/live/${TIE}`);
    expect(pushUrl('SWIPE', 'LIVE_STARTED', 'es', { liveId: TIE }, true)).toBe(
      `/es/swipe/live/${TIE}`,
    );
    expect(pushUrl('SWIPE', 'LIVE_STARTED', 'en', null)).toBe('/en/live');
    expect(pushUrl('SWIPE', 'LIVE_STARTED', 'en', { liveId: '../../x' })).toBe('/en/live');
    expect(pushUrl('SWIPE', 'MATCH', 'en', { liveId: TIE })).toBe('/en/matches');
  });

  it('is the same for a reminder', () => {
    expect(pushUrl('SWIPE', 'LIVE_REMINDER', 'es', { liveId: TIE })).toBe(`/es/live/${TIE}`);
    expect(pushUrl('SWIPE', 'LIVE_REMINDER', 'en', null)).toBe('/en/live');
    expect(pushUrl('SWIPE', 'LIVE_REMINDER', 'en', { liveId: '../../x' })).toBe('/en/live');
  });
});

describe('the page a push opens on the app host', () => {
  it("has the app's folder, because the three apps repeat names, and is the same page", () => {
    expect(pushUrl('SWIPE', 'MATCH', 'es', null, true)).toBe('/es/swipe/matches');
    expect(pushUrl('CRUISING', 'WINK', 'pt-br', null, true)).toBe(
      '/pt-br/cruising/notifications?view=winks',
    );
    expect(pushUrl('VIDEOCHAT', 'WAITING', 'de', null, true)).toBe('/de/videochat/room');
    expect(pushUrl('SWIPE', 'INCOMING_CALL', 'en', { tieId: TIE }, true)).toBe(
      `/en/swipe/matches/${TIE}/call`,
    );
    expect(pushPath('CRUISING', 'fr', '/me/safety', true)).toBe('/fr/cruising/me/safety');
    expect(pushPath('CRUISING', 'fr', '/me/safety')).toBe('/fr/me/safety');
  });

  it('changes nothing else of the payload: the words name no app there either', () => {
    const entry = { id: 'n1', app: 'SWIPE' as const, kind: 'MATCH' };
    const { url, ...rest } = pushPayload(entry, 'en', true);
    expect(url).toBe('/en/swipe/matches');
    expect(rest).toEqual({ title: 'Neoqlick', body: 'You have something new.', tag: 'nq-n1' });
  });
});
