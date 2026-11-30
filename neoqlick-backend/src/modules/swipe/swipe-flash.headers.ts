import { applyDecorators, Header } from '@nestjs/common';

/**
 * What the handlers of Flash answer with (architecture 6.2.1.14). B3a replaces it with a
 * middleware that also covers the guards' answers (401, 404, 429).
 */
export const FlashPrivateHeaders = () =>
  applyDecorators(
    Header('Cache-Control', 'no-store, private'),
    Header('X-Robots-Tag', 'noindex'),
    Header('Referrer-Policy', 'no-referrer'),
  );
