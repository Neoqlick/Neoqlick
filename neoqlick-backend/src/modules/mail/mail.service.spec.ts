import { mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import { MailService, mailAddress, mailDomain } from './mail.service.js';

// The real file system, with `rename` recorded: the outbox test checks the write-then-rename.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn(async (_options: unknown) => ({})) }));

vi.mock('nodemailer', () => ({ createTransport: vi.fn(() => ({ sendMail })) }));

const config = {
  mailFrom: 'Neoqlick <hello@neoqlick.com>',
  mailOutboxDir: undefined,
  isTest: true,
  smtp: { host: 'localhost', port: 1025, secure: false },
} as unknown as AppConfigService;

describe('MailService', () => {
  beforeEach(() => sendMail.mockClear());

  it('sends from the configured sender and replies to its address', async () => {
    await new MailService(config).send({ to: 'ada@example.com', subject: 'Reset', text: 'Hi' });
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'Neoqlick <hello@neoqlick.com>',
        replyTo: 'hello@neoqlick.com',
        headers: undefined,
      }),
    );
  });

  it('adds the RFC 8058 one-click unsubscribe headers to an optional email', async () => {
    const url = 'https://api.neoqlick.com/v1/email/unsubscribe?token=abc.def';
    await new MailService(config).send({
      to: 'ada@example.com',
      subject: 'Your alerts',
      text: 'Hi',
      listUnsubscribe: url,
    });
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: {
          'List-Unsubscribe': `<${url}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
      }),
    );
  });

  it('greets the SMTP server with the sending domain', () => {
    expect(mailDomain('Neoqlick <hello@neoqlick.com>')).toBe('neoqlick.com');
    expect(mailDomain('hello@Neoqlick.com')).toBe('neoqlick.com');
    expect(mailDomain('no address')).toBeUndefined();
    expect(mailAddress('Neoqlick <hello@neoqlick.com>')).toBe('hello@neoqlick.com');
  });

  it('writes the outbox file whole: a temporary name first, then a rename', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'nq-outbox-'));
    try {
      const outbox = { ...config, mailOutboxDir: folder } as unknown as AppConfigService;
      const renamed = vi.mocked(rename);
      renamed.mockClear();
      await new MailService(outbox).send({ to: 'ada@example.com', subject: 'Hi', text: 'Body' });
      // Written under another name first, then renamed into its final `.json` name.
      expect(renamed).toHaveBeenCalledTimes(1);
      const [from, to] = renamed.mock.calls[0]!.map(String);
      expect(from).not.toBe(to);
      expect(to.endsWith('.json')).toBe(true);
      const names = await readdir(folder);
      expect(names).toHaveLength(1);
      expect(names[0]).toMatch(/^\d+-[0-9a-f]{8}\.json$/);
      expect(JSON.parse(await readFile(join(folder, names[0]!), 'utf8'))).toEqual({
        to: 'ada@example.com',
        subject: 'Hi',
        text: 'Body',
      });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
