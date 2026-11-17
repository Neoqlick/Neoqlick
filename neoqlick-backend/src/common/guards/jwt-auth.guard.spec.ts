import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { JwtService } from '@nestjs/jwt';
import { describe, expect, it, vi } from 'vitest';
import type { AppRequest } from '../types/request.js';
import { extractBearerToken, JwtAuthGuard } from './jwt-auth.guard.js';

function setup(claims: Record<string, unknown> | Error, isPublic = false) {
  const reflector = { getAllAndOverride: vi.fn(() => isPublic) } as unknown as Reflector;
  const jwt = {
    verifyAsync: vi.fn(async () => {
      if (claims instanceof Error) throw claims;
      return claims;
    }),
  } as unknown as JwtService;
  const guard = new JwtAuthGuard(reflector, jwt);
  const run = async (authorization?: string) => {
    const request = { headers: { authorization } } as unknown as AppRequest;
    const context = {
      getHandler: () => undefined,
      getClass: () => undefined,
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
    const allowed = await guard.canActivate(context);
    return { allowed, request };
  };
  return { run, jwt };
}

const VALID = { sub: 'user-1', email: 'ada@example.com', name: 'Ada', role: 'CLIENT', sid: 'f1' };

describe('JwtAuthGuard', () => {
  it('lets @Public() routes through without looking at the token', async () => {
    const { run, jwt } = setup(VALID, true);
    expect((await run()).allowed).toBe(true);
    expect(jwt.verifyAsync).not.toHaveBeenCalled();
  });

  it('attaches the caller from a valid token, with no realm of any kind', async () => {
    const { run } = setup(VALID);
    const { request } = await run('Bearer abc.def.ghi');
    expect(request.user).toEqual({
      id: 'user-1',
      email: 'ada@example.com',
      name: 'Ada',
      role: 'CLIENT',
      sessionId: 'f1',
    });
  });

  it('refuses a missing, malformed, expired or wrongly shaped token', async () => {
    await expect(setup(VALID).run()).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(setup(VALID).run('Basic abc')).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(setup(new Error('expired')).run('Bearer x')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(setup({ ...VALID, role: 'ROOT' }).run('Bearer x')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(setup({ ...VALID, sub: 1 }).run('Bearer x')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('reads the bearer token whatever the scheme’s case', () => {
    expect(extractBearerToken('bearer  abc')).toBeUndefined();
    expect(extractBearerToken('BEARER abc')).toBe('abc');
    expect(extractBearerToken(undefined)).toBeUndefined();
  });
});
