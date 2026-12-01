import type { NextFunction, Request, Response } from 'express';
import { isFlashUrl } from '../../common/flash-paths.js';

/**
 * What every answer of Flash's member routes carries (architecture 6.2.1.14): never stored, never
 * sent on as a referrer, never indexed. A middleware, not a decorator on the handlers, so the
 * answers of the guards (401, 404 of the switch, 429) carry them too.
 */
export function flashPrivateHeaders(req: Request, res: Response, next: NextFunction): void {
  if (isFlashUrl(req.originalUrl)) {
    res.setHeader('Cache-Control', 'no-store, private');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.setHeader('Referrer-Policy', 'no-referrer');
  }
  next();
}
