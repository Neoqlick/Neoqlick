import { describe, expect, it } from 'vitest';
import { goLiveSchema, startLiveSchema } from './swipe-live.schemas.js';

describe('the body of a start, a practice and `go`', () => {
  const declared = { consent: true, ackScreenshots: true };

  it('the body of an old page is valid as it was, and is no practice', () => {
    const parsed = startLiveSchema.parse({ ...declared, sfu: true, title: ' hi ' });
    expect(parsed).toMatchObject({ practice: false, sfu: true, title: 'hi' });
    expect(startLiveSchema.safeParse({ ...declared }).success).toBe(true);
  });

  it('a Live that is not a practice still needs both declarations, each named when it is missing', () => {
    for (const body of [
      { sfu: true },
      { sfu: true, consent: true },
      { sfu: true, ackScreenshots: true },
      { sfu: true, consent: false, ackScreenshots: true },
      { sfu: true, practice: false },
    ]) {
      expect(startLiveSchema.safeParse(body).success).toBe(false);
    }
    const missing = startLiveSchema.safeParse({ sfu: true, consent: true });
    expect(missing.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['ackScreenshots']);
  });

  it('a practice asks for neither declaration (nobody sees it) and takes a title', () => {
    expect(startLiveSchema.parse({ practice: true, sfu: true })).toMatchObject({
      practice: true,
      title: '',
    });
    expect(startLiveSchema.safeParse({ practice: true, sfu: true, title: 'x' }).success).toBe(true);
  });

  it('`sfu` changes nothing: a start and a practice are valid with it, without it and with `false`', () => {
    for (const sfu of [{}, { sfu: true }, { sfu: false }]) {
      expect(startLiveSchema.safeParse({ ...declared, ...sfu }).success).toBe(true);
      expect(startLiveSchema.safeParse({ practice: true, ...sfu }).success).toBe(true);
    }
  });

  it('nothing else is accepted in the body of a start or of `go`', () => {
    expect(
      startLiveSchema.safeParse({ ...declared, practice: true, sfu: true, extra: 1 }).success,
    ).toBe(false);
    expect(goLiveSchema.safeParse({ ...declared, extra: 1 }).success).toBe(false);
  });

  it('`go` needs both declarations: pressing "Go live" is the consent', () => {
    expect(goLiveSchema.safeParse(declared).success).toBe(true);
    for (const body of [
      {},
      { consent: true },
      { ackScreenshots: true },
      { consent: false, ackScreenshots: true },
    ]) {
      expect(goLiveSchema.safeParse(body).success).toBe(false);
    }
  });
});
