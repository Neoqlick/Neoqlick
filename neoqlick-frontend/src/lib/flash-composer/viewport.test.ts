import { describe, expect, it } from 'vitest';
import { keyboardInset, visibleBox } from './viewport';

describe('visibleBox', () => {
  it('is the visual viewport’s top and height, so the layer sits above the keyboard', () => {
    expect(visibleBox({ height: 420, offsetTop: 0 })).toEqual({ top: 0, height: 420 });
    // Safari on iOS scrolls the visual viewport: the layer follows it.
    expect(visibleBox({ height: 400, offsetTop: 38 })).toEqual({ top: 38, height: 400 });
  });

  it('is unknown without a viewport or with a height of nothing', () => {
    expect(visibleBox(null)).toBeNull();
    expect(visibleBox(undefined)).toBeNull();
    expect(visibleBox({ height: 0, offsetTop: 0 })).toBeNull();
  });

  it('never goes above the screen', () => {
    expect(visibleBox({ height: 300, offsetTop: -12 })?.top).toBe(0);
  });
});

describe('keyboardInset', () => {
  it('is how much of the layout viewport the keyboard covers', () => {
    expect(keyboardInset(800, { height: 500, offsetTop: 0 })).toBe(300);
    expect(keyboardInset(800, { height: 460, offsetTop: 40 })).toBe(300);
  });

  it('is nothing when the viewport is whole or unknown', () => {
    expect(keyboardInset(800, { height: 800, offsetTop: 0 })).toBe(0);
    expect(keyboardInset(800, null)).toBe(0);
    expect(keyboardInset(700, { height: 800, offsetTop: 0 })).toBe(0);
  });
});
