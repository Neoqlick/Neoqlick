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

describe('the map token (t)', () => {
  it('is hidden after ? and after &, in any case of letters', () => {
    expect(redactUrlTokens('/v1/cruising/map/satellite/5/7/9?t=abc')).toBe(
      '/v1/cruising/map/satellite/5/7/9?t=[redacted]',
    );
    expect(redactUrlTokens('/v1/x?a=1&t=abc.def&b=2')).toBe('/v1/x?a=1&t=[redacted]&b=2');
    expect(redactUrlTokens('/v1/x?T=abc#top')).toBe('/v1/x?T=[redacted]#top');
  });

  it('leaves a parameter that only ends in t alone, and token= still works', () => {
    expect(redactUrlTokens('/v1/x?limit=5&at=1&sort=x')).toBe('/v1/x?limit=5&at=1&sort=x');
    expect(redactUrlTokens('/v1/x?a=1&limit=5')).toBe('/v1/x?a=1&limit=5');
    expect(redactUrlTokens('/v1/x?t=abc&token=def&at=1')).toBe(
      '/v1/x?t=[redacted]&token=[redacted]&at=1',
    );
  });

  it('is hidden in the url and in the parsed query of the request line', () => {
    const logged = serializeRequest({
      ...request('/v1/cruising/map/satellite/5/7/9?t=secret.value&limit=5'),
      query: { t: 'secret.value', limit: '5' },
    });
    expect(logged.url).toBe('/v1/cruising/map/satellite/5/7/9?t=[redacted]&limit=5');
    expect(logged.query).toEqual({ t: '[redacted]', limit: '5' });
    expect(JSON.stringify(logged)).not.toContain('secret.value');
  });
});

describe('the parsed query', () => {
  it('hides t and token even when the parser makes an array of them', () => {
    const logged = serializeRequest({
      ...request('/v1/x?t=a&t=b'),
      query: { t: ['a', 'b'], Token: 'c', limit: '5' },
    });
    expect(logged.query).toEqual({ t: '[redacted]', Token: '[redacted]', limit: '5' });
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

describe('the member routes of Flash', () => {
  const id = '3f8a2b1c-0d4e-4f5a-8b6c-7d8e9f0a1b2c';

  it('never reach the log with an id, a token, a param or a query', () => {
    const view = serializeRequest(request(`/v1/swipe/flashes/${id}/view?x=${id}`, { id }));
    expect(view.url).toBe('/v1/swipe/flashes/[redacted]/view');
    expect(view.params).toEqual({});
    expect(view.query).toEqual({});
    const file = serializeRequest(
      request('/V1/Swipe/Flash-Files/Zk3Q9xAbCd', { token: 'Zk3Q9xAbCd' }),
    );
    expect(file.url).toBe('/v1/swipe/flash-files/[redacted]');
    expect(file.params).toEqual({});
    expect(JSON.stringify([view, file])).not.toMatch(/3f8a2b1c|Zk3Q9x/);
  });

  it('never reach the log for the places and tiles either, with their key, Flash and token', () => {
    const page = serializeRequest(
      request(`/v1/swipe/places/N4532022?flash=${id}&t=secrettoken`, { key: 'N4532022' }),
    );
    expect(page.url).toBe('/v1/swipe/places/[redacted]');
    expect(page.params).toEqual({});
    expect(page.query).toEqual({});
    const tile = serializeRequest(request('/v1/swipe/tiles/osm/15/17001/11002.png?t=secrettoken'));
    expect(tile.url).toBe('/v1/swipe/tiles/[redacted]');
    const config = { logLevel: 'info', isDevelopment: false } as AppConfigService;
    const { pinoHttp } = buildLoggerParams(config) as {
      pinoHttp: { autoLogging: { ignore: (req: { url?: string }) => boolean } };
    };
    for (const url of [
      '/v1/swipe/places/nearby',
      '/v1/swipe/places/search',
      `/v1/swipe/places/N4532022?flash=${id}`,
      '/v1/swipe/tiles/sat/15/17001/11002.png?t=x',
    ]) {
      expect(pinoHttp.autoLogging.ignore({ url })).toBe(true);
    }
    expect(JSON.stringify([page, tile])).not.toMatch(/N4532022|3f8a2b1c|secrettoken|17001|11002/);
  });

  it('keep the query and params of every other route', () => {
    expect(serializeRequest(request('/v1/swipe/photos/abc/file?x=1', { id: 'abc' }))).toMatchObject(
      {
        url: '/v1/swipe/photos/abc/file?x=1',
        query: { page: '2' },
        params: { id: 'abc' },
      },
    );
  });

  it('are not logged as requests at all, in any case, and the others are', () => {
    const config = { logLevel: 'info', isDevelopment: false } as AppConfigService;
    const { pinoHttp } = buildLoggerParams(config) as {
      pinoHttp: { autoLogging: { ignore: (req: { url?: string }) => boolean } };
    };
    const ignore = pinoHttp.autoLogging.ignore;
    for (const url of [
      '/v1/swipe/flashes',
      `/v1/swipe/flashes/${id}`,
      `/v1/swipe/flashes/${id}/view`,
      '/v1/swipe/flash-files/token',
      '/V1/SWIPE/FLASHES/mine',
      '/v1/swipe/Flash-Files/t?x=1',
      '/v1/adult/links',
      '/V1/ADULT/LINKS/SWIPE',
      '/v1/health',
    ]) {
      expect(ignore({ url })).toBe(true);
    }
    for (const url of [
      '/v1/swipe/photos/abc/file',
      '/v1/swipe/deck',
      '/v1/auth/login',
      undefined,
    ]) {
      expect(ignore({ url })).toBe(false);
    }
  });
});

describe('the device check', () => {
  it('never writes the endpoint: it travels in the body, which the request log does not carry', () => {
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
        ...request('/v1/notifications/push/SWIPE/check'),
        body: { endpoint: 'https://push.example.test/secret' },
      } as never),
    });
    expect(output).toContain('/v1/notifications/push/SWIPE/check');
    expect(output).not.toContain('push.example.test');
  });
});
