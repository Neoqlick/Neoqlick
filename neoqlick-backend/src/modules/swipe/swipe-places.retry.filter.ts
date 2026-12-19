import { Catch, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { ProblemDetailsFilter } from '../../common/filters/problem-details.filter.js';
import { PlacesBusyException } from './swipe-places.upstream.js';
import { TileBusyException } from './swipe-tiles.service.js';

/** A "busy" of the place routes asks to try again in a second; the body is the usual problem document. */
@Catch(PlacesBusyException, TileBusyException)
export class PlacesBusyFilter implements ExceptionFilter {
  private readonly problems = new ProblemDetailsFilter();

  catch(exception: unknown, host: ArgumentsHost): void {
    host.switchToHttp().getResponse<Response>().setHeader('Retry-After', '1');
    this.problems.catch(exception, host);
  }
}
