// Hands a quarantined verification file to an authority, on the server, by the operator.
//
//   node dist/scripts/hand-over-quarantine.js --id <quarantine id> --actor <admin email> --out <file>
//
// Refuses unless the case is QUARANTINED, was reported (`reportedAt` and `authorityRef` set) and
// `--actor` is an existing ADMIN account. The log entry (actor, operator, case) is
// written FIRST and must succeed. The file is written only encrypted with `age`, under a passphrase
// printed once to this terminal and handed to the authority separately; the photo is never
// printed and nothing but `--out` is written. `--out` must be a new regular file, never a terminal
// or `/dev/*`. Nobody views the photo.
import { randomBytes } from 'node:crypto';
import { open, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Encrypter } from 'age-encryption';

export interface HandOverCase {
  id: string;
  state: string;
  fileKey: string;
  userId: string;
  reportedAt: Date | null;
  authorityRef: string | null;
}

/** What the script needs from the database and the disk: faked in the tests. */
export interface HandOverPorts {
  findCase(id: string): Promise<HandOverCase | null>;
  findAdmin(email: string): Promise<{ id: string; name: string } | null>;
  /** Writes the activity entry; throws when it cannot (nothing is read before it succeeds). */
  log(admin: { id: string; name: string }, entry: Record<string, unknown>): Promise<void>;
  readFile(key: string): Promise<Buffer>;
}

export class HandOverRefused extends Error {}

const FORBIDDEN_OUT = /^(-|\/dev\/|\/proc\/)/;

function newPassphrase(): string {
  // 25 characters of base32: 125 bits.
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  return Array.from(randomBytes(25), (byte) => alphabet[byte % 32]).join('');
}

export async function handOver(
  ports: HandOverPorts,
  input: { id: string; actor: string; out: string; operator: string },
): Promise<{ passphrase: string; bytes: number }> {
  if (!input.operator.trim()) {
    throw new HandOverRefused('HANDOVER_OPERATOR must name the person at the keyboard');
  }
  if (!input.out || FORBIDDEN_OUT.test(input.out)) {
    throw new HandOverRefused('--out must be a new file, not a terminal or a device');
  }
  const row = await ports.findCase(input.id);
  if (row?.state !== 'QUARANTINED') throw new HandOverRefused('Not a quarantined case');
  if (!row.reportedAt || !row.authorityRef) {
    throw new HandOverRefused('The case was not reported to an authority yet');
  }
  const admin = await ports.findAdmin(input.actor);
  if (!admin) throw new HandOverRefused('--actor must be an existing admin account');
  // The target first: it must not exist, and it is created before anything is read.
  let target;
  try {
    target = await open(input.out, 'wx', 0o600);
  } catch (error) {
    throw new HandOverRefused(`Cannot create ${input.out}: ${(error as Error).message}`, {
      cause: error,
    });
  }
  try {
    const stat = await target.stat();
    if (!stat.isFile()) throw new HandOverRefused('--out must be a regular file');
    await ports.log(admin, {
      action: 'adult.quarantine_handed_over',
      targetId: row.userId,
      targetLabel: row.id,
      details: {
        operator: input.operator,
        authorityRef: row.authorityRef,
        out: resolve(input.out),
      },
    });
    const passphrase = newPassphrase();
    const encrypter = new Encrypter();
    encrypter.setPassphrase(passphrase);
    const encrypted = await encrypter.encrypt(await ports.readFile(row.fileKey));
    await target.writeFile(encrypted);
    await target.sync();
    return { passphrase, bytes: encrypted.length };
  } catch (error) {
    // Nothing is left behind after a failure: no empty or half-written file.
    await target.close();
    await rm(input.out, { force: true });
    throw error;
  } finally {
    await target.close().catch(() => undefined);
  }
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index > 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<number> {
  const id = argument('--id');
  const actor = argument('--actor');
  const out = argument('--out');
  const operator = (process.env.HANDOVER_OPERATOR ?? '').trim();
  if (!id || !actor || !out) {
    process.stderr.write(
      'Usage: hand-over-quarantine --id <id> --actor <admin email> --out <new file>\n',
    );
    return 2;
  }
  const { PrismaPg } = await import('@prisma/adapter-pg');
  const { PrismaClient } = await import('../generated/prisma/client.js');
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  const dir = join(process.env.SAFETY_UPLOADS_DIR ?? './safety-uploads', 'quarantine');
  try {
    const result = await handOver(
      {
        findCase: (caseId) => prisma.adultQuarantine.findUnique({ where: { id: caseId } }),
        findAdmin: async (email) =>
          prisma.user.findFirst({
            where: { email: email.trim().toLowerCase(), role: 'ADMIN' },
            select: { id: true, name: true },
          }),
        log: async (admin, entry) => {
          await prisma.activityLog.create({
            data: {
              actorId: admin.id,
              actorName: admin.name,
              action: String(entry.action),
              targetType: 'adult',
              targetId: String(entry.targetId),
              targetLabel: String(entry.targetLabel),
              details: entry.details as object,
            },
          });
        },
        readFile: (key) => readFile(join(dir, key)),
      },
      { id, actor, out, operator },
    );
    process.stdout.write(`Wrote ${result.bytes} encrypted bytes to ${out}.\n`);
    process.stdout.write(
      `Passphrase (hand it over separately, it is not shown again): ${result.passphrase}\n`,
    );
    return 0;
  } catch (error) {
    if (error instanceof HandOverRefused) {
      process.stderr.write(`Refused: ${error.message}\n`);
      return 1;
    }
    throw error;
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
