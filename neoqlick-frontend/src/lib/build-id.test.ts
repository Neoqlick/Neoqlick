import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

async function withBuildFile(contents: string | null) {
  const dir = mkdtempSync(join(tmpdir(), 'nq-build-'));
  if (contents !== null) {
    mkdirSync(join(dir, '.next'));
    writeFileSync(join(dir, '.next', 'BUILD_ID'), contents);
  }
  vi.spyOn(process, 'cwd').mockReturnValue(dir);
  try {
    const { buildId } = await import('./build-id');
    return buildId();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('buildId', () => {
  it('is what next build wrote', async () => {
    expect(await withBuildFile('Qk3x_9-ab\n')).toBe('Qk3x_9-ab');
  });

  it('is "dev" without a build (next dev)', async () => {
    expect(await withBuildFile(null)).toBe('dev');
  });

  it('is "dev" for anything that is not safe in a cache name', async () => {
    expect(await withBuildFile("x'; evil()")).toBe('dev');
    expect(await withBuildFile('')).toBe('dev');
  });
});

describe('stampBuildId', () => {
  it('replaces every placeholder', async () => {
    const { stampBuildId } = await import('./build-id');
    expect(stampBuildId('a-__BUILD_ID__ b-__BUILD_ID__', 'z9')).toBe('a-z9 b-z9');
  });
});
