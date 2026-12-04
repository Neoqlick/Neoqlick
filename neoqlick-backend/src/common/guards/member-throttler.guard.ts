import { Inject, Injectable, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  ThrottlerGuard,
  type ThrottlerModuleOptions,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import { COUNT_BY_SUBSCRIBER_KEY } from '../decorators/count-by-subscriber.decorator.js';
import { quotaKey } from '../network.js';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';
import type { AccessTokenPayload } from '../types/auth-user.js';
import { extractBearerToken } from './jwt-auth.guard.js';

/**
 * The global rate limiter. It runs before authentication, so it works out
 * who is calling by itself: a request to a route that needs a session, carrying an access token
 * that verifies (signature and expiry, no database), counts against the account (`user:<id>`);
 * the website is a BFF and most signed-in calls reach the API from the web container's address,
 * so counting them per IP would make every member share one allowance. Everything else counts
 * against the client IP: anonymous calls, a missing, malformed, forged or expired token (an
 * invented token never buys a fresh allowance) and every `@Public()` route whatever the headers
 * (sign-in, sign-up, password reset, refresh, public forms, error reports).
 */
@Injectable()
export class MemberThrottlerGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storageService: ThrottlerStorage,
    reflector: Reflector,
    @Inject(JwtService) private readonly jwt: JwtService,
  ) {
    super(options, storageService, reflector);
  }

  // The base class passes the execution context as a second argument.
  protected override async getTracker(
    req: Record<string, unknown>,
    context?: ExecutionContext,
  ): Promise<string> {
    const memberId = context && !this.isPublic(context) ? this.verifiedMemberId(req) : undefined;
    if (memberId) return `user:${memberId}`;
    if (context && this.countsBySubscriber(context)) {
      const ip = typeof req.ip === 'string' ? req.ip : undefined;
      return `sub:${quotaKey(ip) ?? ip ?? 'unknown'}`;
    }
    return super.getTracker(req);
  }

  private countsBySubscriber(context: ExecutionContext): boolean {
    return (
      this.reflector.getAllAndOverride<boolean | undefined>(COUNT_BY_SUBSCRIBER_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) === true
    );
  }

  private isPublic(context: ExecutionContext): boolean {
    return (
      this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) === true
    );
  }

  /** The account id of a valid access token, or undefined (any failure falls back to the IP). */
  private verifiedMemberId(req: Record<string, unknown>): string | undefined {
    const headers = req.headers as Record<string, string | string[] | undefined> | undefined;
    const header = headers?.authorization;
    const token = extractBearerToken(typeof header === 'string' ? header : undefined);
    if (!token) return undefined;
    try {
      const payload = this.jwt.verify<Partial<AccessTokenPayload>>(token);
      const validRole = payload.role === 'ADMIN' || payload.role === 'CLIENT';
      return typeof payload.sub === 'string' && payload.sub !== '' && validRole
        ? payload.sub
        : undefined;
    } catch {
      return undefined;
    }
  }
}
