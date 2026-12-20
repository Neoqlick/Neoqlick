// Moves the verification photos between the Swipe volume and the safety volume.
//
//   node dist/scripts/move-verification-files.js                 swipe-uploads/verification -> safety-uploads/verification
//   node dist/scripts/move-verification-files.js --reverse       the way back, ONLY the photos of PAPER rows
//
// Run by `deploy/deploy.sh` before the API containers are recreated and again after the new ones
// are up. It is idempotent (a file already moved is skipped), never overwrites, copies with mode
// 0600 and fsync to a temporary name, checks size and SHA-256, links it into place and only then
// deletes the source. Exit code 1 when a
// file could not be moved (the names are printed), so the deploy fails loudly.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chown, link, mkdir, open, readdir, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isPrivateKey } from '../common/storage/private-storage.js';

export interface MoveResult {
  moved: string[];
  alreadyThere: string[];
  skipped: string[];
  failed: Array<{ key: string; reason: string }>;
}

const SAFETY_UID = 1000;
const TEMPORARY_PREFIX = '.moving-';

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

async function listKeys(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((name) => isPrivateKey(name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** True when the destination already holds the same bytes (an earlier run); throws when it differs. */
async function sameAlready(to: string, size: number, digest: string): Promise<true> {
  if ((await stat(to)).size === size && (await sha256(to)) === digest) return true;
  throw new Error('a different file with that name is already in the destination');
}

/**
 * Moves one file: copy to a temporary name in the destination folder (never a photo key, so
 * nothing lists or serves it), flush, verify size and SHA-256, then `link` it into place (which
 * fails instead of replacing an existing file), drop the temporary name and delete the source. A
 * partly written file is never visible under the real key.
 */
async function moveOne(from: string, to: string): Promise<'moved' | 'there'> {
  const size = (await stat(from)).size;
  const digest = await sha256(from);
  if (
    await stat(to).then(
      () => true,
      () => false,
    )
  ) {
    // Already there (an earlier run, or an upload that took the same key): same bytes or stop.
    await sameAlready(to, size, digest);
    await rm(from);
    return 'there';
  }
  const temporary = join(dirname(to), `${TEMPORARY_PREFIX}${basename(to)}`);
  await rm(temporary, { force: true });
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      for await (const chunk of createReadStream(from)) await handle.write(chunk as Buffer);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if ((await stat(temporary)).size !== size || (await sha256(temporary)) !== digest) {
      throw new Error('the copy does not match the original');
    }
    if (process.getuid?.() === 0) await chown(temporary, SAFETY_UID, SAFETY_UID);
    try {
      await link(temporary, to);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      // Something took the key since the check: same bytes or stop, never replace it.
      await sameAlready(to, size, digest);
      await rm(from);
      return 'there';
    }
  } finally {
    await rm(temporary, { force: true });
  }
  await rm(from);
  return 'moved';
}

/**
 * Moves every photo key of `fromDir` to `toDir`. With `only`, files whose key is not in the set
 * stay where they are (the way back moves only the photos of PAPER rows).
 */
export async function moveFiles(
  fromDir: string,
  toDir: string,
  only?: ReadonlySet<string>,
): Promise<MoveResult> {
  const result: MoveResult = { moved: [], alreadyThere: [], skipped: [], failed: [] };
  await mkdir(toDir, { recursive: true, mode: 0o700 });
  if (process.getuid?.() === 0) await chown(toDir, SAFETY_UID, SAFETY_UID);
  // Only this script writes `.moving-*` names (and `deploy.sh` runs it alone): any left in the
  // destination is a crash's leftover, and one that shares an inode with a real key would keep a
  // photo alive under a name nothing sweeps.
  for (const name of await readdir(toDir)) {
    if (name.startsWith(TEMPORARY_PREFIX)) await rm(join(toDir, name), { force: true });
  }
  for (const key of await listKeys(fromDir)) {
    if (only && !only.has(key)) {
      result.skipped.push(key);
      continue;
    }
    try {
      const outcome = await moveOne(join(fromDir, key), join(toDir, key));
      (outcome === 'moved' ? result.moved : result.alreadyThere).push(key);
    } catch (error) {
      result.failed.push({ key, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
}

async function paperKeys(): Promise<Set<string>> {
  const { PrismaPg } = await import('@prisma/adapter-pg');
  const { PrismaClient } = await import('../generated/prisma/client.js');
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    const rows = await prisma.adultVerification.findMany({
      where: { method: 'PAPER', photoKey: { not: null } },
      select: { photoKey: true },
    });
    return new Set(rows.map((row) => row.photoKey as string));
  } finally {
    await prisma.$disconnect();
  }
}

async function main(): Promise<number> {
  const reverse = process.argv.includes('--reverse');
  const swipe = join(process.env.SWIPE_UPLOADS_DIR ?? './swipe-uploads', 'verification');
  const safety = join(process.env.SAFETY_UPLOADS_DIR ?? './safety-uploads', 'verification');
  const result = reverse
    ? await moveFiles(safety, swipe, await paperKeys())
    : await moveFiles(swipe, safety);
  process.stdout.write(
    `verification files: moved ${result.moved.length}, already there ${result.alreadyThere.length}, ` +
      `left alone ${result.skipped.length}, failed ${result.failed.length}\n`,
  );
  for (const failure of result.failed) {
    process.stderr.write(`FAILED ${failure.key}: ${failure.reason}\n`);
  }
  return result.failed.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
