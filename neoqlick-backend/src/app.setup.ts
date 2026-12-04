import { StandardSchemaValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet, { type HelmetOptions } from 'helmet';
import { Logger } from 'nestjs-pino';
import { ProblemDetailsFilter } from './common/filters/problem-details.filter.js';
import { largeJsonBody } from './common/large-json-body.js';
import { rawBody } from './common/raw-body.js';
import { AppConfigService } from './config/app-config.service.js';
import { IMPORT_BODY_LIMIT } from './modules/cruising/cruising.schemas.js';
import { ErrorsService } from './modules/errors/errors.service.js';
import { flashPrivateHeaders } from './modules/swipe/swipe-flash.headers.js';
import {
  LIVEKIT_WEBHOOK_LIMIT,
  LIVEKIT_WEBHOOK_PATH,
} from './modules/swipe/swipe-live-sfu.controller.js';

/**
 * The API's protective headers. It answers JSON, so its policy
 * allows nothing; the few routes that serve a page or a file other sites load set their own
 * (none today). Outside production no CSP, for Swagger UI.
 */
export function securityHeaders(production: boolean): HelmetOptions {
  return {
    contentSecurityPolicy: production
      ? {
          useDefaults: false,
          directives: {
            defaultSrc: ["'none'"],
            baseUri: ["'none'"],
            formAction: ["'none'"],
            frameAncestors: ["'none'"],
          },
        }
      : false,
    strictTransportSecurity: { maxAge: 31_536_000, includeSubDomains: true, preload: false },
    xFrameOptions: { action: 'deny' },
    referrerPolicy: { policy: 'no-referrer' },
    crossOriginOpenerPolicy: { policy: 'same-origin' },
    crossOriginResourcePolicy: { policy: 'same-origin' },
  };
}

/**
 * Cross-cutting HTTP setup shared by main.ts and the e2e tests, so tests exercise exactly
 * the same pipeline as production.
 */
export function configureApp(app: NestExpressApplication): void {
  const config = app.get(AppConfigService);

  app.useLogger(app.get(Logger));
  // Behind Nginx: trust the first proxy hop so req.ip (rate limiting, sessions) is the client's.
  app.set('trust proxy', 1);
  app.use(helmet(securityHeaders(config.isProduction)));
  app.enableCors({ origin: config.corsOrigins, credentials: false });
  // Every answer of Flash's member routes, the guards' too, is private.
  app.use(flashPrivateHeaders);
  // Cruising's spot and testing-centre imports carry a file of up to 2 MB, in JSON.
  app.use(
    largeJsonBody(/^\/v1\/admin\/cruising\/(spots|health-centers)\/import$/, IMPORT_BODY_LIMIT),
  );
  // LiveKit's webhooks are signed over their exact bytes and come as `application/webhook+json`.
  app.use(rawBody(LIVEKIT_WEBHOOK_PATH, LIVEKIT_WEBHOOK_LIMIT));
  app.setGlobalPrefix('v1');
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.useGlobalFilters(new ProblemDetailsFilter(app.get(ErrorsService, { strict: false })));
  app.enableShutdownHooks();
}
