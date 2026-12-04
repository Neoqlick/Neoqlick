import type { NextFunction, Request, Response } from 'express';

/** The unparsed body of a request that `rawBody` read. */
export type RawBodyRequest = Request & { rawBody?: Buffer };

function clientError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status, statusCode: status, expose: true });
}

/**
 * Keeps the exact bytes of the body of the POSTs matching `path`, whatever their content type
 * (LiveKit's webhooks are `application/webhook+json`, which the JSON parser would skip) and
 * whatever the JSON parser would make of them: a signature covers the bytes, not the parsed
 * value. It runs before the global parsers, which then find the request already read and leave it
 * alone. Other requests pass through untouched.
 */
export function rawBody(path: RegExp, limit: number) {
  return (req: RawBodyRequest, _res: Response, next: NextFunction): void => {
    const url = (req.originalUrl ?? req.url).split('?')[0] ?? '';
    if (req.method !== 'POST' || !path.test(url)) {
      next();
      return;
    }
    if (Number(req.headers['content-length'] ?? 0) > limit) {
      next(clientError(413, 'request entity too large'));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (error?: Error) => {
      if (done) return;
      done = true;
      next(error);
    };
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) finish(clientError(413, 'request entity too large'));
      else chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      req.rawBody = Buffer.concat(chunks);
      req.body = {};
      finish();
    });
    req.on('error', (error) => finish(error));
  };
}
