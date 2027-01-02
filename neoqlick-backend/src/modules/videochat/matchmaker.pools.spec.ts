import { describe, expect, it } from 'vitest';
import { Matchmaker, type Participant } from './matchmaker.js';

const person = (id: string, media?: 'sfu'): Participant => ({
  id,
  userId: `user-${id}`,
  blocked: new Set(),
  ...(media ? { media } : {}),
});

describe('the two pools', () => {
  it('never pairs a page on the SFU with an older page, whoever came first', () => {
    const m = new Matchmaker();
    expect(m.join(person('old')).status).toBe('waiting');
    expect(m.join(person('new', 'sfu')).status).toBe('waiting');
    expect(m.waitingCount).toBe(2);
    expect(m.waitingIn('sfu')).toBe(1);
    expect(m.waitingIn(undefined)).toBe(1);
  });

  it('pairs each pool with itself as before', () => {
    const m = new Matchmaker();
    m.join(person('a', 'sfu'));
    m.join(person('old'));
    const sfu = m.join(person('b', 'sfu'));
    const relay = m.join(person('older'));
    expect(sfu.status === 'matched' && sfu.partner.id).toBe('a');
    expect(relay.status === 'matched' && relay.partner.id).toBe('old');
  });

  it('does not pair two waiting people across pools when a cooldown ends', () => {
    const m = new Matchmaker();
    m.join(person('old'));
    m.join(person('new', 'sfu'));
    expect(m.pairWaiting()).toEqual([]);
  });
});

describe('undoing an SFU pairing', () => {
  it('puts both back at the front of the queue, older first, and holds the pool', () => {
    const m = new Matchmaker();
    const later = person('later', 'sfu');
    m.join(person('first', 'sfu'));
    m.join(later); // pairs with first
    m.join(person('third', 'sfu')); // waits
    const older = person('first', 'sfu');
    m.requeue(older, later);
    expect(m.waiting.map((p) => p.id)).toEqual(['first', 'later', 'third']);
    expect(m.partnerOf('first')).toBeUndefined();
    expect(m.callCount).toBe(0);

    m.holdSfu(1_000);
    // Held: a newcomer waits, and waiting people are not paired, until the hold ends.
    expect(m.join(person('held', 'sfu'), Math.random, 500).status).toBe('waiting');
    expect(m.pairWaiting(500)).toEqual([]);
    expect(m.pairWaiting(1_000).length).toBeGreaterThan(0);
  });

  it('does not hold the older pool', () => {
    const m = new Matchmaker();
    m.holdSfu(1_000);
    m.join(person('a'), Math.random, 10);
    expect(m.join(person('b'), Math.random, 10).status).toBe('matched');
  });
});
