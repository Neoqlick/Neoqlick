import { describe, expect, it } from 'vitest';
import { mayShare, shareCardState, SHARE_TEXT, type ShareFacts } from './swipe-live-share.rules.js';

const HOST = 'host';
const READER = 'reader';

const facts = (over: Partial<ShareFacts> = {}): ShareFacts => ({
  stream: { hostId: HOST, audience: 'DECK', status: 'LIVE' },
  hostAllowed: true,
  blocked: false,
  matched: false,
  removed: false,
  ...over,
});
const ended = (over: Partial<ShareFacts> = {}) =>
  facts({ stream: { hostId: HOST, audience: 'DECK', status: 'ENDED' }, ...over });
const matchesOnly = { hostId: HOST, audience: 'MATCHES' as const };

describe('shareCardState: the card for the reader (C1 to C9)', () => {
  it('C1 on air, may see it, not removed: live', () => {
    expect(shareCardState(READER, facts())).toBe('live');
    expect(shareCardState(READER, facts({ matched: true }))).toBe('live');
  });

  it('C1 a Live for matches only is live for a match', () => {
    const live = facts({ stream: { ...matchesOnly, status: 'LIVE' }, matched: true });
    expect(shareCardState(READER, live)).toBe('live');
  });

  it.each(['ENDED', 'ENDED_BY_TEAM'] as const)(
    'C2 ended (%s), row kept, still visible: ended',
    (status) => {
      expect(
        shareCardState(READER, facts({ stream: { hostId: HOST, audience: 'DECK', status } })),
      ).toBe('ended');
    },
  );

  it('C3 a block with the host, on air or ended: unavailable', () => {
    expect(shareCardState(READER, facts({ blocked: true }))).toBe('unavailable');
    expect(shareCardState(READER, ended({ blocked: true }))).toBe('unavailable');
  });

  it('C4 an audience of matches the reader is not in, on air or ended: unavailable', () => {
    const live = facts({ stream: { ...matchesOnly, status: 'LIVE' } });
    const over = facts({ stream: { ...matchesOnly, status: 'ENDED' } });
    expect(shareCardState(READER, live)).toBe('unavailable');
    expect(shareCardState(READER, over)).toBe('unavailable');
  });

  it('C5 removed from that Live: unavailable while it is on air, ended like for anybody after', () => {
    expect(shareCardState(READER, facts({ removed: true }))).toBe('unavailable');
    expect(shareCardState(READER, ended({ removed: true }))).toBe('ended');
  });

  it('C6 the host is not in good standing, on air or ended: unavailable', () => {
    expect(shareCardState(READER, facts({ hostAllowed: false }))).toBe('unavailable');
    expect(shareCardState(READER, ended({ hostAllowed: false }))).toBe('unavailable');
  });

  it('C7 the row is gone: unavailable', () => {
    expect(shareCardState(READER, facts({ stream: null }))).toBe('unavailable');
  });

  it('C8 the host reads their own card: live or ended, whatever else', () => {
    const own = { hostAllowed: false, blocked: true, matched: false };
    expect(shareCardState(HOST, facts(own))).toBe('live');
    expect(shareCardState(HOST, ended(own))).toBe('ended');
  });

  it('C9 a message that names no Live is unavailable with nothing to read', () => {
    // The caller makes no read for a null id: the facts of a Live that is not there say the same.
    expect(shareCardState(READER, facts({ stream: null, matched: true }))).toBe('unavailable');
  });

  it('a block with a guest on camera is not a fact of the card: it stays live', () => {
    expect(Object.keys(facts())).toEqual([
      'stream',
      'hostAllowed',
      'blocked',
      'matched',
      'removed',
    ]);
    expect(shareCardState(READER, facts())).toBe('live');
  });
});

describe('mayShare (S1 to S6)', () => {
  it('S1 on air, visible, not removed', () => {
    expect(mayShare(READER, facts())).toBe(true);
  });
  it('S2 an ended Live', () => {
    expect(mayShare(READER, ended())).toBe(false);
    expect(
      mayShare(
        READER,
        facts({ stream: { hostId: HOST, audience: 'DECK', status: 'ENDED_BY_TEAM' } }),
      ),
    ).toBe(false);
  });
  it('S3 not visible: a block, an audience, the host out of standing', () => {
    expect(mayShare(READER, facts({ blocked: true }))).toBe(false);
    expect(mayShare(READER, facts({ stream: { ...matchesOnly, status: 'LIVE' } }))).toBe(false);
    expect(mayShare(READER, facts({ hostAllowed: false }))).toBe(false);
  });
  it('S4 removed from it', () => {
    expect(mayShare(READER, facts({ removed: true }))).toBe(false);
  });
  it('S5 the host shares their own Live', () => {
    expect(mayShare(HOST, facts({ hostAllowed: false }))).toBe(true);
  });
  it('S6 there is no such Live', () => {
    expect(mayShare(READER, facts({ stream: null }))).toBe(false);
  });
});

describe('the text of a share', () => {
  it('is empty: the card is the content', () => {
    expect(SHARE_TEXT).toBe('');
  });
});
