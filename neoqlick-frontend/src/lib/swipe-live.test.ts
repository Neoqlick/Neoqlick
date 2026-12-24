import { describe, expect, it } from 'vitest';
import { isDeviceBusyError, switchTrack } from './media-switch';

describe('switchTrack', () => {
  const track = (name: string) => ({ name }) as unknown as MediaStreamTrack;
  const busy = Object.assign(new Error('busy'), { name: 'NotReadableError' });

  it('recognises the errors of a device that cannot start', () => {
    for (const name of ['NotReadableError', 'OverconstrainedError', 'AbortError']) {
      expect(isDeviceBusyError({ name })).toBe(true);
    }
    expect(isDeviceBusyError({ name: 'NotAllowedError' })).toBe(false);
    expect(isDeviceBusyError(null)).toBe(false);
  });

  it('returns the new track without touching the old one when it opens', async () => {
    const calls: string[] = [];
    const result = await switchTrack({
      open: async () => track('new'),
      release: () => calls.push('release'),
      restore: async () => track('old'),
    });
    expect(result).toMatchObject({ restored: false, released: false });
    expect(calls).toEqual([]);
  });

  it('frees the old track on a busy error and retries once', async () => {
    const calls: string[] = [];
    let attempt = 0;
    const result = await switchTrack({
      open: async () => {
        calls.push('open');
        if (attempt++ === 0) throw busy;
        return track('new');
      },
      release: () => calls.push('release'),
      restore: async () => track('old'),
    });
    expect(calls).toEqual(['open', 'release', 'open']);
    expect(result).toMatchObject({ restored: false, released: true });
  });

  it('restores the previous device when the retry fails too', async () => {
    const result = await switchTrack({
      open: async () => {
        throw busy;
      },
      release: () => undefined,
      restore: async () => track('old'),
    });
    expect(result).toMatchObject({ restored: true, released: true });
  });

  it('gives the error back when nothing can be opened, saying the old track is gone', async () => {
    const result = await switchTrack({
      open: async () => {
        throw busy;
      },
      release: () => undefined,
      restore: async () => {
        throw busy;
      },
    });
    expect(result).toMatchObject({ track: null, released: true, error: busy });
  });

  it('a refusal that is not busy leaves the old track alone and does not retry', async () => {
    const calls: string[] = [];
    const denied = Object.assign(new Error('no'), { name: 'NotAllowedError' });
    const result = await switchTrack({
      open: async () => {
        calls.push('open');
        throw denied;
      },
      release: () => calls.push('release'),
      restore: async () => track('old'),
    });
    expect(calls).toEqual(['open']);
    expect(result).toMatchObject({ track: null, released: false, error: denied });
  });
});
