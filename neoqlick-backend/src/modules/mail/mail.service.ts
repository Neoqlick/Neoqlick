import { randomBytes } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { createTransport } from 'nodemailer';
import { AppConfigService } from '../../config/app-config.service.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  /** Branded alternative to `text` (see email-layout.ts). */
  html?: string;
  replyTo?: string;
  /** Extra headers, e.g. `List-Unsubscribe`. */
  headers?: Record<string, string>;
  /**
   * One-click unsubscribe URL of an optional email: sent as the RFC 8058 `List-Unsubscribe` and
   * `List-Unsubscribe-Post` headers. Transactional emails have none.
   */
  listUnsubscribe?: string;
}

/** The subset of a Nodemailer transporter we rely on (avoids its generic types). */
interface MailTransport {
  sendMail(options: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html?: string;
    replyTo?: string;
    headers?: Record<string, string>;
  }): Promise<unknown>;
}

/** The domain of a From address (`Neoqlick <hello@neoqlick.com>` → neoqlick.com). */
export function mailDomain(from: string): string | undefined {
  const domain = /@([a-z0-9.-]+\.[a-z]{2,})>?\s*$/i.exec(from)?.[1];
  return domain?.toLowerCase();
}

/** The address of a From (`Neoqlick <hello@neoqlick.com>` → hello@neoqlick.com). */
export function mailAddress(from: string): string {
  return /<([^>]+)>/.exec(from)?.[1]?.trim() ?? from.trim();
}

/** Thin abstraction over Nodemailer. In NODE_ENV=test nothing leaves the process. */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly from: string;
  private readonly replyTo: string;
  private readonly transporter: MailTransport;
  private readonly outbox: string | undefined;

  constructor(config: AppConfigService) {
    this.outbox = config.mailOutboxDir;
    this.from = config.mailFrom;
    // Replies go to the sender's own address.
    this.replyTo = mailAddress(config.mailFrom);
    const smtp = config.smtp;
    this.transporter = config.isTest
      ? createTransport({ jsonTransport: true })
      : createTransport({
          // EHLO with the sending domain, not the container's random hostname (spam filters
          // score a name that isn't a domain); Message-IDs already end in the From's domain.
          name: mailDomain(config.mailFrom),
          host: smtp.host,
          port: smtp.port,
          secure: smtp.secure,
          auth: smtp.user ? { user: smtp.user, pass: smtp.password ?? '' } : undefined,
        });
  }

  async send(message: MailMessage): Promise<void> {
    await this.transporter.sendMail({
      from: this.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      replyTo: message.replyTo ?? this.replyTo,
      headers: this.headers(message),
    });
    if (this.outbox) await this.keep(message);
    this.logger.debug(`Mail sent to ${message.to}: ${message.subject}`);
  }

  /** The message's own headers, plus one-click unsubscribe (RFC 8058) when it has a link. */
  private headers(message: MailMessage): Record<string, string> | undefined {
    if (!message.listUnsubscribe) return message.headers;
    return {
      ...message.headers,
      'List-Unsubscribe': `<${message.listUnsubscribe}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    };
  }

  /** Tests: the email as `<time>-<random>.json` in the outbox folder, for browser tests. */
  private async keep(message: MailMessage): Promise<void> {
    const folder = this.outbox!;
    await mkdir(folder, { recursive: true });
    const name = `${Date.now()}-${randomBytes(4).toString('hex')}.json`;
    // Written under a temporary name, then renamed: a reader never sees a half-written file.
    const file = join(folder, name);
    const temporary = join(folder, `.${name}.tmp`);
    await writeFile(
      temporary,
      JSON.stringify({
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.listUnsubscribe ? { listUnsubscribe: message.listUnsubscribe } : {}),
      }),
    );
    await rename(temporary, file);
  }
}
