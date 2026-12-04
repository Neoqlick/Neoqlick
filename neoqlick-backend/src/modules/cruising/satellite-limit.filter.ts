import { Catch, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import type { Response } from 'express';
import { ProblemDetailsFilter } from '../../common/filters/problem-details.filter.js';
import { SatelliteBusyException, SatellitePausedException } from './esri-tile.service.js';

/**
 * On the satellite tile route, every 429 that means "no more satellite for you now" (the per-IP
 * minute and day quotas, the daily and monthly caps) carries `X-Satellite: paused`, which makes the
 * open map fall back to the Map layer by itself. A momentary "busy" (Esri's 20 a second) says
 * `Retry-After` instead. The body is the API's usual problem document.
 */
@Catch(ThrottlerException, SatellitePausedException, SatelliteBusyException)
export class SatelliteLimitFilter implements ExceptionFilter {
  private readonly problems = new ProblemDetailsFilter();

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (exception instanceof SatelliteBusyException) {
      response.setHeader('Retry-After', '1');
    } else {
      response.setHeader('X-Satellite', 'paused');
    }
    response.setHeader('Cache-Control', 'no-store');
    this.problems.catch(exception, host);
  }
}
