// Moves the verification photos between the Swipe volume and the safety volume.
//
//   node dist/scripts/move-verification-files.js                 swipe-uploads/verification -> safety-uploads/verification
//   node dist/scripts/move-verification-files.js --reverse       the way back, ONLY the photos of PAPER rows
//
// Run by `deploy/deploy.sh` before the API containers are recreated and again after the new ones
// are up. It is idempotent (a file already moved is skipped), never overwrites, copies with mode
// 0600 and fsync, checks size and SHA-256, and only then deletes the source. Exit code 1 when a
// file could not be moved (the names are printed), so the deploy fails loudly.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chown, mkdir, open, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isPrivateKey } from '../common/storage/private-storage.js';

export interface MoveResult {
  moved: string[];
  alreadyThere: string[];
  skipped: string[];
  failed: Array<{ key: string; reason: string }>;
}

const SAFETY_UID = 1000;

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

/** Moves one file: copy (never overwriting), flush, verify, delete the source. */
async function moveOne(from: string, to: string): Promise<'moved' | 'there'> {
  const size = (await stat(from)).size;
  const digest = await sha256(from);
  let handle;
  try {
    handle = await open(to, 'wx', 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    // Already there (an earlier run, or an upload that took the same key): same bytes or stop.
    if ((await stat(to)).size === size && (await sha256(to)) === digest) {
      await rm(from);
      return 'there';
    }
    throw new Error('a different file with that name is already in the destination', {
      cause: error,
    });
  }
  try {
    for await (const chunk of createReadStream(from)) await handle.write(chunk as Buffer);
    await handle.sync();
  } catch (error) {
    await handle.close();
    await rm(to, { force: true });
    throw error;
  }
  await handle.close();
  if ((await stat(to)).size !== size || (await sha256(to)) !== digest) {
    await rm(to, { force: true });
    throw new Error('the copy does not match the original');
  }
  if (process.getuid?.() === 0) await chown(to, SAFETY_UID, SAFETY_UID);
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
