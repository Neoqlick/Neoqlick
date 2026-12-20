import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Decrypter } from 'age-encryption';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  handOver,
  HandOverRefused,
  type HandOverCase,
  type HandOverPorts,
} from './hand-over-quarantine.js';

const REPORTED: HandOverCase = {
  id: 'case-1',
  state: 'QUARANTINED',
  fileKey: 'k.webp',
  userId: 'u1',
  reportedAt: new Date('2026-12-19T10:00:00Z'),
  authorityRef: 'ref-1',
};
const ADMIN = { id: 'a1', name: 'Admin' };

describe('handing a quarantined file to an authority', () => {
  let dir: string;
  let out: string;
  let calls: string[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'nq-handover-'));
    out = join(dir, 'case.age');
    calls = [];
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const ports = (over: Partial<HandOverPorts> = {}): HandOverPorts => ({
    findCase: async () => REPORTED,
    findAdmin: async () => ADMIN,
    log: vi.fn(async () => void calls.push('log')),
    readFile: vi.fn(async () => {
      calls.push('read');
      return Buffer.from('the photo bytes');
    }),
    ...over,
  });
  const input = () => ({ id: 'case-1', actor: 'admin@neoqlick.test', out, operator: 'nqadmin' });

  it('writes only an age-encrypted file that the passphrase opens, and logs the operator first', async () => {
    const p = ports();
    const result = await handOver(p, input());
    expect(calls).toEqual(['log', 'read']);
    expect(p.log).toHaveBeenCalledWith(
      ADMIN,
      expect.objectContaining({
        action: 'adult.quarantine_handed_over',
        details: expect.objectContaining({ operator: 'nqadmin', authorityRef: 'ref-1' }),
      }),
    );
    const written = await readFile(out);
    expect(written.includes(Buffer.from('the photo bytes'))).toBe(false);
    const decrypter = new Decrypter();
    decrypter.addPassphrase(result.passphrase);
    expect(Buffer.from(await decrypter.decrypt(written)).toString()).toBe('the photo bytes');
    expect(result.passphrase.length).toBeGreaterThanOrEqual(24);
    // Windows has no file modes; CI checks it on Linux.
    expect(process.platform === 'win32' ? 0o600 : (await stat(out)).mode & 0o777).toBe(0o600);
  });

  it.each([
    [
      'a case that is not quarantined',
      { findCase: async () => ({ ...REPORTED, state: 'MOVING' }) },
    ],
    ['a case that does not exist', { findCase: async () => null }],
    ['a case not reported yet', { findCase: async () => ({ ...REPORTED, reportedAt: null }) }],
    [
      'a case with no authority reference',
      { findCase: async () => ({ ...REPORTED, authorityRef: null }) },
    ],
    ['an actor who is not an admin', { findAdmin: async () => null }],
  ])('refuses %s, reading nothing and writing nothing', async (_name, over) => {
    const p = ports(over);
    await expect(handOver(p, input())).rejects.toBeInstanceOf(HandOverRefused);
    expect(p.readFile).not.toHaveBeenCalled();
    expect(p.log).not.toHaveBeenCalled();
    await expect(stat(out)).rejects.toThrow(/ENOENT/);
  });

  it.each(['/dev/stdout', '/dev/tty', '-', '', '/proc/self/fd/1'])(
    'refuses %j as the output',
    async (target) => {
      const p = ports();
      await expect(handOver(p, { ...input(), out: target })).rejects.toBeInstanceOf(
        HandOverRefused,
      );
      expect(p.readFile).not.toHaveBeenCalled();
    },
  );

  it('refuses an empty operator, reading and logging nothing', async () => {
    const p = ports();
    await expect(handOver(p, { ...input(), operator: '  ' })).rejects.toBeInstanceOf(
      HandOverRefused,
    );
    expect(p.log).not.toHaveBeenCalled();
    expect(p.readFile).not.toHaveBeenCalled();
  });

  it('refuses an existing output file and leaves it as it was', async () => {
    await writeFile(out, 'mine');
    const p = ports();
    await expect(handOver(p, input())).rejects.toBeInstanceOf(HandOverRefused);
    expect(await readFile(out, 'utf8')).toBe('mine');
    expect(p.log).not.toHaveBeenCalled();
  });

  it('reads nothing and leaves no file when the log entry cannot be written', async () => {
    const p = ports({ log: vi.fn().mockRejectedValue(new Error('log is down')) });
    await expect(handOver(p, input())).rejects.toThrow('log is down');
    expect(p.readFile).not.toHaveBeenCalled();
    await expect(stat(out)).rejects.toThrow(/ENOENT/);
  });

  it('leaves no file when the quarantined file cannot be read', async () => {
    const p = ports({ readFile: vi.fn().mockRejectedValue(new Error('ENOENT')) });
    await expect(handOver(p, input())).rejects.toThrow('ENOENT');
    await expect(stat(out)).rejects.toThrow(/ENOENT/);
  });
});
