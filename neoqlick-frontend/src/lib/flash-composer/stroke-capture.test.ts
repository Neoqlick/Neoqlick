import { describe, expect, it } from 'vitest';
import { pressOutcome } from './stroke-capture';

describe('pressOutcome', () => {
  it('begins a stroke when none is open', () => {
    for (const pointerType of ['mouse', 'touch', 'pen']) {
      expect(pressOutcome(null, { pointerType })).toBe('start');
    }
  });

  it('ignores a second pointer: a palm or another finger never draws and never ends the stroke', () => {
    expect(pressOutcome({ pointerType: 'touch' }, { pointerType: 'touch' })).toBe('ignore');
    expect(pressOutcome({ pointerType: 'pen' }, { pointerType: 'touch' })).toBe('ignore');
    expect(pressOutcome({ pointerType: 'pen' }, { pointerType: 'pen' })).toBe('ignore');
    expect(pressOutcome({ pointerType: 'mouse' }, { pointerType: 'touch' })).toBe('ignore');
  });

  it('lets a pen take over from a finger (palm rejection) and from nothing else', () => {
    expect(pressOutcome({ pointerType: 'touch' }, { pointerType: 'pen' })).toBe('takeover');
    expect(pressOutcome({ pointerType: 'mouse' }, { pointerType: 'pen' })).toBe('ignore');
  });
});
