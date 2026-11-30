import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { ThrottlerModuleOptions, ThrottlerStorage } from '@nestjs/throttler';
import { describe, expect, it } from 'vitest';
import { Public } from '../decorators/public.decorator.js';
import { MemberThrottlerGuard } from './member-throttler.guard.js';

const SECRET = 'unit-secret-unit-secret-unit-secret-unit-secret';
const IP = '203.0.113.9';
const jwt = new JwtService({
  secret: SECRET,
  signOptions: { algorithm: 'HS256', expiresIn: 900 },
  verifyOptions: { algorithms: ['HS256'] },
});
const claims = { email: 'ada@neoqlick.test', name: 'Ada', role: 'CLIENT' };

class Controller {
  member(): void {}
  @Public()
  open(): void {}
}

@Public()
class OpenController {
  anything(): void {}
}

const guard = new MemberThrottlerGuard(
  [{ name: 'default', ttl: 60_000, limit: 100 }] as ThrottlerModuleOptions,
  {} as ThrottlerStorage,
  new Reflector(),
  jwt,
);

function context(handler: () => void, klass: new () => unknown = Controller): ExecutionContext {
  return { getHandler: () => handler, getClass: () => klass } as unknown as ExecutionContext;
}

function tracker(authorization?: string, ctx = context(Controller.prototype.member)) {
  const req = { ip: IP, headers: { authorization } };
  return (
    guard as unknown as { getTracker(r: unknown, c: ExecutionContext): Promise<string> }
  ).getTracker(req, ctx);
}

describe('MemberThrottlerGuard tracker', () => {
  it('counts a valid access token under the account, whatever the session', async () => {
    const phone = jwt.sign({ sub: 'u1', sid: 'a', ...claims });
    const laptop = jwt.sign({ sub: 'u1', sid: 'b', ...claims });
    expect(await tracker(`Bearer ${phone}`)).toBe('user:u1');
    expect(await tracker(`Bearer ${laptop}`)).toBe('user:u1');
    expect(await tracker(`Bearer ${jwt.sign({ sub: 'u2', ...claims })}`)).toBe('user:u2');
    expect(await tracker(`bearer ${jwt.sign({ sub: 'u3', role: 'ADMIN' })}`)).toBe('user:u3');
  });

  it('falls back to the IP without a token', async () => {
    expect(await tracker()).toBe(IP);
    expect(await tracker('')).toBe(IP);
    expect(await tracker('Bearer')).toBe(IP);
    expect(await tracker('Basic abc')).toBe(IP);
  });

  it('falls back to the IP for malformed, forged, expired and unsigned tokens', async () => {
    const other = new JwtService({ secret: 'another-secret-another-secret-another-secret' });
    const forged = other.sign({ sub: 'u1', ...claims }, { expiresIn: 900 });
    const expired = jwt.sign({ sub: 'u1', ...claims }, { expiresIn: -10 });
    const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(
      JSON.stringify({ sub: 'u1', ...claims }),
    ).toString('base64url')}.`;
    const wrongAlg = new JwtService({ secret: SECRET }).sign(
      { sub: 'u1', ...claims },
      { algorithm: 'HS512', expiresIn: 900 },
    );
    for (const token of ['garbage', forged, expired, unsigned, wrongAlg]) {
      expect(await tracker(`Bearer ${token}`)).toBe(IP);
    }
  });

  it('falls back to the IP for other signed tokens (no sub or no valid role)', async () => {
    expect(await tracker(`Bearer ${jwt.sign({ purpose: 'x' })}`)).toBe(IP);
    expect(await tracker(`Bearer ${jwt.sign({ sub: 'u1', role: 'ROOT' })}`)).toBe(IP);
    expect(await tracker(`Bearer ${jwt.sign({ sub: 7, role: 'CLIENT' })}`)).toBe(IP);
    expect(await tracker(`Bearer ${jwt.sign({ sub: '', role: 'CLIENT' })}`)).toBe(IP);
  });

  it('keeps public routes on the IP even with a valid token', async () => {
    const valid = `Bearer ${jwt.sign({ sub: 'u1', ...claims })}`;
    expect(await tracker(valid, context(Controller.prototype.open))).toBe(IP);
    expect(await tracker(valid, context(OpenController.prototype.anything, OpenController))).toBe(
      IP,
    );
  });
});
