import { randomUUID } from 'node:crypto';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import type { Params } from 'nestjs-pino';
import { isFlashUrl, reduceFlashUrl } from '../common/flash-paths.js';
import type { AppConfigService } from './app-config.service.js';

const REQUEST_ID_HEADER = 'x-request-id';
const MAX_REQUEST_ID_LENGTH = 128;

/** Reuses a sane incoming X-Request-Id (e.g. from Nginx or the BFF) or creates one. */
export function generateRequestId(req: IncomingMessage, res: ServerResponse): string {
  const header = req.headers[REQUEST_ID_HEADER];
  const incoming = Array.isArray(header) ? header[0] : header;
  const id =
    incoming && incoming.length <= MAX_REQUEST_ID_LENGTH && /^[\w.-]+$/.test(incoming)
      ? incoming
      : randomUUID();
  res.setHeader(REQUEST_ID_HEADER, id);
  return id;
}

/** What the request log reads of a request (pino-http hands over the request, or its wrapper). */
interface LoggedRequest {
  id?: unknown;
  method?: string;
  url?: string;
  originalUrl?: string;
  query?: unknown;
  params?: Record<string, unknown>;
  headers?: IncomingHttpHeaders;
  socket?: { remoteAddress?: string; remotePort?: number };
  raw?: LoggedRequest;
}

const TOKEN_PARAM = /([?&](?:token|t)=)[^&#]*/gi;

/**
 * A URL with the value of every `token` and `t` query parameter replaced: link tokens and the
 * map token (bound to the visitor's network) never reach the logs. A key written by hand with
 * percent-encoding (`%74=`) is not caught in the URL; the parsed query is hidden all the same.
 */
export function redactUrlTokens(url: string): string {
  return url.replace(TOKEN_PARAM, '$1[redacted]');
}

/** The parsed query with the value of `token` and `t` hidden, in any case of letters. */
function redactQuery(query: unknown): unknown {
  if (typeof query !== 'object' || query === null || Array.isArray(query)) return query;
  return Object.fromEntries(
    Object.entries(query).map(([key, value]) => [
      key,
      /^(?:token|t)$/i.test(key) ? '[redacted]' : value,
    ]),
  );
}

const PEOPLE_NAME = /(\/swipe\/people\/)(?!block(?:[/?#]|$))[^/?#]*/gi;

/** The name of a person page never reaches the logs (nothing says whom a member looked up). */
export function redactPeopleName(url: string): string {
  return url.replace(PEOPLE_NAME, '$1[redacted]');
}

/**
 * A URL as any log line shows it: the value of `token` and `t` and the name of a person page are
 * hidden. The request line and the 5xx line both use it, so they cannot drift apart.
 */
export function redactLoggedUrl(url: string): string {
  return redactPeopleName(redactUrlTokens(url));
}

/**
 * The request as the log shows it, in pino's standard shape, but the value of every `token` and `t`
 * query parameter and the name of a person page are hidden.
 */
export function serializeRequest(request: LoggedRequest) {
  const raw: LoggedRequest = request.raw ?? request;
  const { username: _username, ...params } = request.params ?? raw.params ?? {};
  const url = raw.originalUrl ?? raw.url ?? '';
  // Flash's member routes: no id, token or query of theirs is ever logged.
  const flash = isFlashUrl(url);
  return {
    id: request.id ?? raw.id,
    method: raw.method,
    url: flash ? reduceFlashUrl(url) : redactLoggedUrl(url),
    query: flash ? {} : redactQuery(raw.query),
    params: flash ? {} : params,
    headers: raw.headers,
    remoteAddress: raw.socket?.remoteAddress,
    remotePort: raw.socket?.remotePort,
  };
}

/** nestjs-pino options: JSON logs in production, pretty logs in development. */
export function buildLoggerParams(config: AppConfigService): Params {
  return {
    pinoHttp: {
      level: config.logLevel,
      genReqId: generateRequestId,
      serializers: { req: serializeRequest },
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'res.headers["set-cookie"]',
          'password',
          '*.password',
          'passwordHash',
          '*.passwordHash',
          'refreshToken',
          '*.refreshToken',
          'req.query.token',
        ],
        censor: '[redacted]',
      },
      autoLogging: {
        // No request line of Flash's member routes or of the "Also on" switches is written at all
        // (the choice leaves no trace), in any case of letters.
        ignore: (req: IncomingMessage) =>
          (req.url ?? '').startsWith('/v1/health') ||
          isFlashUrl(req.url) ||
          (req.url ?? '').toLowerCase().startsWith('/v1/adult/links'),
      },
      transport: config.isDevelopment
        ? { target: 'pino-pretty', options: { singleLine: true, colorize: true } }
        : undefined,
    },
  };
}
