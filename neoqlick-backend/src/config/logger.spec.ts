import { Writable } from 'node:stream';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import type { AppConfigService } from './app-config.service.js';
import {
  buildLoggerParams,
  redactPeopleName,
  redactUrlTokens,
  serializeRequest,
} from './logger.js';

function request(url: string, params: Record<string, string> = {}) {
  return {
    id: 'req-1',
    method: 'POST',
    url,
    originalUrl: url,
    query: { page: '2' },
    params,
    headers: { host: 'api.neoqlick.com' },
    socket: { remoteAddress: '203.0.113.9', remotePort: 5555 },
  };
}

describe('serializeRequest', () => {
  it('logs a request in pino standard shape', () => {
    expect(serializeRequest(request('/v1/cruising/spots?page=2', { slug: 'hello' }))).toEqual({
      id: 'req-1',
      method: 'POST',
      url: '/v1/cruising/spots?page=2',
      query: { page: '2' },
      params: { slug: 'hello' },
      headers: { host: 'api.neoqlick.com' },
      remoteAddress: '203.0.113.9',
      remotePort: 5555,
    });
  });

  it('hides token query parameters and reads the wrapped request pino-http hands over', () => {
    const logged = serializeRequest({ raw: request('/v1/auth/email/confirm?token=abc.def') });
    expect(logged.url).toBe('/v1/auth/email/confirm?token=[redacted]');
    expect(logged.id).toBe('req-1');
  });
});

describe('redactUrlTokens', () => {
  it('hides the value of every token query parameter', () => {
    expect(redactUrlTokens('/v1/x?a=1&token=abc.def&b=2')).toBe('/v1/x?a=1&token=[redacted]&b=2');
    expect(redactUrlTokens('/v1/x?TOKEN=abc#top')).toBe('/v1/x?TOKEN=[redacted]#top');
  });

  it('leaves other URLs and parameters alone', () => {
    expect(redactUrlTokens('/v1/posts?page=2')).toBe('/v1/posts?page=2');
    expect(redactUrlTokens('/v1/x?challengeToken=abc')).toBe('/v1/x?challengeToken=abc');
    expect(redactUrlTokens('/v1/token=abc')).toBe('/v1/token=abc');
  });
});

describe('log redaction', () => {
  it('never writes the authorization header, cookies or passwords', () => {
    const config = { logLevel: 'info', isDevelopment: false } as AppConfigService;
    const { pinoHttp } = buildLoggerParams(config) as {
      pinoHttp: { redact: { paths: string[]; censor: string } };
    };
    let output = '';
    const stream = new Writable({
      write(chunk, _encoding, done) {
        output += String(chunk);
        done();
      },
    });
    const logger = pino({ redact: pinoHttp.redact }, stream);
    logger.info({
      req: serializeRequest({
        ...request('/v1/auth/login'),
        headers: {
          host: 'api.neoqlick.com',
          authorization: 'Bearer secret-token',
          cookie: 'cq_at=secret-cookie',
        } as never,
      }),
      password: 'secret-password',
    });
    for (const secret of ['secret-token', 'secret-cookie', 'secret-password']) {
      expect(output).not.toContain(secret);
    }
    expect(output).toContain('[redacted]');
    expect(output).toContain('api.neoqlick.com');
  });
});

describe('the name of a person page', () => {
  it('never reaches the log: not in the url, not in the params', () => {
    const logged = serializeRequest(request('/v1/swipe/people/ana_88?x=1', { username: 'ana_88' }));
    expect(logged.url).toBe('/v1/swipe/people/[redacted]?x=1');
    expect(logged.params).toEqual({});
    expect(JSON.stringify(logged)).not.toContain('ana_88');
  });

  it('keeps the other addresses, the block included', () => {
    expect(redactPeopleName('/v1/swipe/people/block')).toBe('/v1/swipe/people/block');
    expect(redactPeopleName('/v1/swipe/deck')).toBe('/v1/swipe/deck');
    expect(redactPeopleName('/v1/swipe/people/%00')).toBe('/v1/swipe/people/[redacted]');
  });
});
