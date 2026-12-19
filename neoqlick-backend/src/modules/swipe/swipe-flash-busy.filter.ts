import { Catch, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { ProblemDetailsFilter } from '../../common/filters/problem-details.filter.js';
import { FlashBusyException } from './swipe-flash-queue.js';

/** A full queue asks to try again in a few seconds; the body is the usual problem document. */
@Catch(FlashBusyException)
export class FlashBusyFilter implements ExceptionFilter {
  private readonly problems = new ProblemDetailsFilter();

  catch(exception: unknown, host: ArgumentsHost): void {
    host.switchToHttp().getResponse<Response>().setHeader('Retry-After', '5');
    this.problems.catch(exception, host);
  }
}
