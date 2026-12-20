import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMPETITORS } from '@/lib/competitor-names';

/*
 * Ad networks reject a site that names other chat or dating services (ExoClick turned down the video
 * chat for an FAQ that compared it to one). The messages never name another platform.
 */
describe('messages', () => {
  const dir = join(process.cwd(), 'src', 'messages');
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.json'))) {
    it(`${file} names no other platform`, () => {
      expect(readFileSync(join(dir, file), 'utf8').match(COMPETITORS)?.[0] ?? null).toBeNull();
    });
  }
});
