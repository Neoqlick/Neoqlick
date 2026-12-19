import { describe, expect, it } from 'vitest';
import { snapFlashCrop } from './crop';
import { planShrink } from './photo';

describe('the shrink of a photo before it is sent', () => {
  it('leaves a small photo as it is', () => {
    expect(planShrink({ width: 1080, height: 1920 })).toEqual({
      size: { width: 1080, height: 1920 },
      tooSmall: false,
    });
  });

  it('shrinks a big one to 2560 on the long side', () => {
    const { size } = planShrink({ width: 6000, height: 4000 });
    expect(Math.max(size.width, size.height)).toBe(2560);
    expect(size).toEqual({ width: 2560, height: 1707 });
  });

  it('keeps a panorama croppable: 12000x2000 does not become 2560x427', () => {
    const { size, tooSmall } = planShrink({ width: 12000, height: 2000 });
    expect(tooSmall).toBe(false);
    expect(size.height).toBeGreaterThanOrEqual(544);
    expect(size.width).toBeLessThanOrEqual(4096);
    // The result still has the server's minimum crop.
    expect(snapFlashCrop(size.width, size.height)).toBeDefined();
  });

  it('says too small when the source never had a crop', () => {
    expect(planShrink({ width: 300, height: 500 }).tooSmall).toBe(true);
    expect(planShrink({ width: 12000, height: 300 }).tooSmall).toBe(true);
  });
});
