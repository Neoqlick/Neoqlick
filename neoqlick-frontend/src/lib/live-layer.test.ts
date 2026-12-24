import { describe, expect, it } from 'vitest';
import { liveFit, needsSwap, visibleArea } from './live-layer';

describe('needsSwap', () => {
  it.each([
    ['a phone upright with a horizontal picture', 640, 360, 393, 852, true],
    ['a phone upright with a vertical picture', 360, 640, 393, 852, false],
    ['a phone on its side', 640, 360, 852, 393, false],
    ['a computer', 1280, 720, 1280, 800, false],
    ['a tall window on a computer', 1280, 720, 800, 1000, false],
    ['a phone upright with a square picture', 640, 640, 393, 852, true],
    ['a size not known yet', 0, 0, 393, 852, false],
  ])('%s', (_name, width, height, screenWidth, screenHeight, swap) => {
    expect(needsSwap(width, height, screenWidth, screenHeight)).toBe(swap);
  });
});

describe('liveFit', () => {
  it.each([
    [360, 640, 'cover', 'a phone held upright'],
    [480, 640, 'cover', 'an upright 3:4 camera'],
    [639, 640, 'cover', 'one pixel taller than wide'],
    [640, 640, 'cover', 'a square'],
    [640, 480, 'contain', 'a horizontal 4:3 camera'],
    [640, 360, 'contain', 'a phone on its side'],
    [1280, 720, 'contain', 'a webcam'],
    [0, 0, 'cover', 'no size yet'],
    [640, 0, 'cover', 'half a size'],
  ] as const)('%i by %i is %s (%s)', (width, height, fit, _what) => {
    expect(liveFit(width, height)).toBe(fit);
  });
});

describe('visibleArea', () => {
  it('is the whole layer with no keyboard', () => {
    expect(visibleArea(640, { offsetTop: 0, height: 640, scale: 1 })).toEqual({
      top: 0,
      bottom: 0,
      keyboard: false,
    });
  });

  it('leaves out what the keyboard covers', () => {
    expect(visibleArea(640, { offsetTop: 0, height: 380, scale: 1 })).toEqual({
      top: 0,
      bottom: 260,
      keyboard: true,
    });
  });

  it('follows a viewport the browser moved to show the field', () => {
    expect(visibleArea(844, { offsetTop: 120, height: 500, scale: 1 })).toEqual({
      top: 120,
      bottom: 224,
      keyboard: true,
    });
  });

  it('does not take a browser bar for a keyboard, nor go negative', () => {
    expect(visibleArea(844, { offsetTop: 0, height: 780, scale: 1 }).keyboard).toBe(false);
    expect(visibleArea(844, { offsetTop: 0, height: 900, scale: 1 }).bottom).toBe(0);
  });

  it('ignores a pinch zoom: it would squeeze the controls into what was zoomed', () => {
    expect(visibleArea(844, { offsetTop: 200, height: 422, scale: 2 })).toEqual({
      top: 0,
      bottom: 0,
      keyboard: false,
    });
  });
});
