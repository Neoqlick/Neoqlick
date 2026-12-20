import { describe, expect, it } from 'vitest';
import { startingOffset } from './AppNav';

/** A row of tabs on a phone: `clientWidth` wide, tabs as wide as `widths`, a 16 px padding. */
function row(widths: number[], current: number, scrollLeft = 0, clientWidth = 390) {
  const rect = (left: number, right: number) => ({ left, right, width: right - left });
  let at = 16;
  const items = widths.map((width) => {
    const left = at;
    at += width + 4;
    return { left, right: left + width };
  });
  const scrollWidth = at - 4 + 16;
  const tabs = items.map((item, index) => ({
    getBoundingClientRect: () => rect(item.left - scrollLeft, item.right - scrollLeft),
    contains: (other: unknown) => other === currentTab && index === current,
  }));
  const currentTab = {
    getBoundingClientRect: () =>
      rect(items[current]!.left - scrollLeft, items[current]!.right - scrollLeft),
  };
  const bar = {
    scrollLeft,
    scrollWidth,
    clientWidth,
    getBoundingClientRect: () => rect(0, clientWidth),
    querySelectorAll: () => tabs,
  };
  return { bar: bar as unknown as HTMLElement, current: currentTab as unknown as HTMLElement };
}

// Eight tabs as wide as the account's in Spanish: 804 px of them in a 390 px row.
const WIDTHS = [94, 79, 74, 154, 104, 104, 134, 64];

describe('where the tab row starts', () => {
  it('stays at the start when the current tab is already in view', () => {
    const { bar, current } = row(WIDTHS, 1);
    expect(startingOffset(bar, current)).toBe(0);
  });

  it('puts a tab at the gutter, never a cut through the middle of one', () => {
    const { bar, current } = row(WIDTHS, 5); // Privacy: ends at 604, past the 350 px that are clear
    const offset = startingOffset(bar, current);
    const starts = WIDTHS.map(
      (_, index) => 16 + WIDTHS.slice(0, index).reduce((a, w) => a + w + 4, 0),
    );
    expect(starts.map((start) => start - 16)).toContain(offset);
    // The current tab is whole and clear of the fade at the end.
    const end = 16 + WIDTHS.slice(0, 6).reduce((a, w) => a + w + 4, 0) - 4;
    expect(end - offset).toBeLessThanOrEqual(390 - 40);
  });

  it('does the same wherever the row is scrolled when asked', () => {
    const still = row(WIDTHS, 5);
    const moved = row(WIDTHS, 5, 120);
    expect(startingOffset(moved.bar, moved.current)).toBe(startingOffset(still.bar, still.current));
  });

  it('ends the row for a last tab that no tab start can bring in', () => {
    const { bar, current } = row(WIDTHS, 7);
    expect(startingOffset(bar, current)).toBeLessThanOrEqual(bar.scrollWidth - bar.clientWidth);
    const offset = startingOffset(bar, current);
    // Fully in view at the end of the row.
    expect(bar.scrollWidth - offset).toBeLessThanOrEqual(390 + 0.5);
  });

  it('ends the row for a last tab when a tab start falls a pixel or two short of its end', () => {
    // 360 px row: the tabs from the third on are 330 px, so that start is 2 px before the end.
    const { bar, current } = row([120, 120, 100, 100, 122], 4, 0, 360);
    const max = bar.scrollWidth - bar.clientWidth;
    expect(startingOffset(bar, current)).toBe(max);
  });
});
