import { describe, expect, it } from 'vitest';
import { writtenByBoth } from './written-by-both.js';

describe('writtenByBoth', () => {
  it('keeps only the ties where two different people wrote', () => {
    const pairs = [
      { tie: 'a', sender: '1' },
      { tie: 'a', sender: '2' },
      { tie: 'b', sender: '1' },
      { tie: 'b', sender: '1' },
      { tie: 'c', sender: '2' },
    ];
    expect([...writtenByBoth(pairs)]).toEqual(['a']);
  });

  it('is empty for no messages', () => {
    expect(writtenByBoth([]).size).toBe(0);
  });
});
