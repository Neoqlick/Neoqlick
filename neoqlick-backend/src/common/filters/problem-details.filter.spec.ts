import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  type ArgumentsHost,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ProblemDetailsFilter, type ErrorRecorder } from './problem-details.filter.js';

function hostFor(): {
  host: ArgumentsHost;
  status: ReturnType<typeof vi.fn>;
  json: ReturnType<typeof vi.fn>;
} {
  const response = {
    headersSent: false,
    status: vi.fn(),
    type: vi.fn(),
    json: vi.fn(),
  };
  response.status.mockReturnValue(response);
  response.type.mockReturnValue(response);
  const request = {
    id: 'req-7',
    method: 'POST',
    originalUrl: '/v1/leads?x=1',
    headers: { 'user-agent': 'test-agent' },
  };
  const host = {
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
  } as unknown as ArgumentsHost;
  return { host, status: response.status, json: response.json };
}

describe('ProblemDetailsFilter', () => {
  it('records the unexpected errors for Admin → Errors', () => {
    const record = vi.fn<ErrorRecorder['record']>().mockResolvedValue();
    const filter = new ProblemDetailsFilter({ record });
    const { host, status } = hostFor();

    filter.catch(new TypeError('x is undefined'), host);

    expect(status).toHaveBeenCalledWith(500);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'API',
        message: 'TypeError: x is undefined',
        method: 'POST',
        path: '/v1/leads',
        reference: 'req-7',
        userAgent: 'test-agent',
      }),
    );
  });

  it('leaves out the errors the API means to send, 5xx included', () => {
    const record = vi.fn<ErrorRecorder['record']>().mockResolvedValue();
    const filter = new ProblemDetailsFilter({ record });

    filter.catch(new NotFoundException(), hostFor().host);
    filter.catch(new ServiceUnavailableException('OVH is not set up'), hostFor().host);

    expect(record).not.toHaveBeenCalled();
  });

  it("keeps a file error's line and name", () => {
    const filter = new ProblemDetailsFilter();
    const { host, json } = hostFor();

    filter.catch(
      new BadRequestException({
        message: 'Validation failed',
        errors: [
          { path: 'content', line: 3, key: 'API_KEY', message: 'Already on line 1' },
          { path: 'content', line: 7, message: 'Expected KEY=value' },
        ],
      }),
      host,
    );

    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 400,
        detail: 'Validation failed',
        errors: [
          { path: 'content', line: 3, key: 'API_KEY', message: 'Already on line 1' },
          { path: 'content', line: 7, message: 'Expected KEY=value' },
        ],
      }),
    );
  });

  it('passes a stable code through for the website to act on', () => {
    const filter = new ProblemDetailsFilter();
    const { host, json } = hostFor();

    filter.catch(
      new ConflictException({ message: 'Complete your account', code: 'ACCOUNT_INCOMPLETE' }),
      host,
    );

    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 409,
        detail: 'Complete your account',
        code: 'ACCOUNT_INCOMPLETE',
      }),
    );
  });
});

function flashHost(url: string) {
  const response = { headersSent: false, status: vi.fn(), type: vi.fn(), json: vi.fn() };
  response.status.mockReturnValue(response);
  response.type.mockReturnValue(response);
  const request = { id: 'req-9', method: 'GET', originalUrl: url, headers: {} };
  return {
    host: {
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
    } as unknown as ArgumentsHost,
    json: response.json,
  };
}

describe('ProblemDetailsFilter on the member routes of Flash', () => {
  const id = '3f8a2b1c-0d4e-4f5a-8b6c-7d8e9f0a1b2c';

  class PrismaClientKnownRequestError extends Error {
    readonly code = 'P2010';
    constructor() {
      super(`Unique constraint failed on tokenHash = "abcdefghijklmnopqrstuvwxyz" for ${id}`);
      this.name = 'PrismaClientKnownRequestError';
    }
  }

  it('records the reduced path and a database error by its name and code, with no value or message line', () => {
    const record = vi.fn<ErrorRecorder['record']>().mockResolvedValue();
    const filter = new ProblemDetailsFilter({ record });
    const { host } = flashHost(`/v1/swipe/flashes/${id}/view?z=1`);
    filter.catch(new PrismaClientKnownRequestError(), host);
    const input = record.mock.calls[0]![0];
    expect(input.path).toBe('/v1/swipe/flashes/[redacted]/view');
    expect(input.message).toBe('PrismaClientKnownRequestError: database error P2010');
    expect(JSON.stringify(input)).not.toMatch(/abcdefghij|3f8a2b1c/);
    expect(input.stack ?? '').not.toContain('Unique constraint');
  });

  it('scrubs an id, a token and a reference out of any other message', () => {
    const record = vi.fn<ErrorRecorder['record']>().mockResolvedValue();
    const filter = new ProblemDetailsFilter({ record });
    const { host } = flashHost('/v1/swipe/flash-files/Zk3Q9x_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789');
    filter.catch(new Error(`failed ${id} for FQ7ZK3M9XA`), host);
    expect(record.mock.calls[0]![0]).toMatchObject({
      message: 'Error: failed [redacted] for [redacted]',
      path: '/v1/swipe/flash-files/[redacted]',
    });
  });

  it('keeps the path, the message and the stack anywhere else, and the answer to the caller whole', () => {
    const record = vi.fn<ErrorRecorder['record']>().mockResolvedValue();
    const filter = new ProblemDetailsFilter({ record });
    const { host } = flashHost(`/v1/swipe/photos/${id}/file?z=1`);
    const error = new PrismaClientKnownRequestError();
    filter.catch(error, host);
    const input = record.mock.calls[0]![0];
    expect(input.path).toBe(`/v1/swipe/photos/${id}/file`);
    expect(input.message).toContain('Unique constraint failed');
    expect(input.stack).toBe(error.stack);
    const { host: flash, json } = flashHost(`/v1/swipe/flashes/${id}`);
    filter.catch(new Error('x'), flash);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({ status: 500, instance: `/v1/swipe/flashes/${id}` }),
    );
  });
});

describe('ProblemDetailsFilter and the map token', () => {
  it('writes the 5xx line without the value of t or token, with the path', () => {
    const lines: string[] = [];
    const spy = vi.spyOn(Logger.prototype, 'error').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
    try {
      const filter = new ProblemDetailsFilter();
      const { host } = flashHost(
        '/v1/cruising/map/satellite/5/7/9?t=secret.value&token=other&at=1',
      );
      filter.catch(new Error('boom'), host);
      expect(lines.join('\n')).toContain(
        'GET /v1/cruising/map/satellite/5/7/9?t=[redacted]&token=[redacted]&at=1',
      );
      expect(lines.join('\n')).not.toMatch(/secret\.value|other/);
    } finally {
      spy.mockRestore();
    }
  });

  it('writes the 5xx line of a person page without the name', () => {
    const lines: string[] = [];
    const spy = vi.spyOn(Logger.prototype, 'error').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
    try {
      const record = vi.fn<ErrorRecorder['record']>().mockResolvedValue();
      const filter = new ProblemDetailsFilter({ record });
      const { host } = flashHost('/v1/swipe/people/ana_88?x=1');
      filter.catch(new Error('boom'), host);
      expect(lines.join('\n')).toContain('GET /v1/swipe/people/[redacted]?x=1');
      expect(lines.join('\n')).not.toContain('ana_88');
      // Admin > Errors and the error mail get the same path.
      expect(record.mock.calls[0]![0].path).toBe('/v1/swipe/people/[redacted]');
    } finally {
      spy.mockRestore();
    }
  });
});
