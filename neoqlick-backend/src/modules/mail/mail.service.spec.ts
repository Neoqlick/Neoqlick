import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import { MailService, mailAddress, mailDomain } from './mail.service.js';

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
});
