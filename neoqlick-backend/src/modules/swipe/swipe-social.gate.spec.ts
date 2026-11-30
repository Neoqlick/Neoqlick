import 'reflect-metadata';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { NotFoundException, RequestMethod, type ExecutionContext } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../common/types/auth-user.js';
import {
  SOCIAL_FEATURE_KEY,
  SOCIAL_NEVER_OFF_KEY,
  SocialFeatureGate,
  SocialGateGuard,
  SocialNeverOff,
} from './swipe-social.gate.js';
import { NEVER_OFF } from './swipe-social.rules.js';
import type { SwipeSocialService } from './swipe-social.service.js';

const MEMBER: AuthUser = { id: 'm', email: 'm@neoqlick.test', name: 'm', role: 'CLIENT' };

@SocialFeatureGate('FLASH')
class GatedController {
  list() {}

  @SocialNeverOff()
  remove() {}
}

class OpenController {
  list() {}
}

@SocialFeatureGate('FLASH')
@(SocialNeverOff() as ClassDecorator)
class MarkedController {
  list() {}
}

function context(
  controller: new () => object,
  handler: string,
  user: AuthUser | undefined,
): ExecutionContext {
  const proto = controller.prototype as Record<string, () => void>;
  return {
    getHandler: () => proto[handler],
    getClass: () => controller,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

function guard(on: boolean) {
  const isOn = vi.fn(async () => on);
  return {
    guard: new SocialGateGuard(new Reflector(), { isOn } as unknown as SwipeSocialService),
    isOn,
  };
}

describe('the social gate', () => {
  it('answers 404 when the feature is off for the caller', async () => {
    const { guard: g, isOn } = guard(false);
    await expect(g.canActivate(context(GatedController, 'list', MEMBER))).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(isOn).toHaveBeenCalledWith('FLASH', MEMBER);
  });

  it('answers 404 with no caller at all', async () => {
    const { guard: g } = guard(true);
    await expect(g.canActivate(context(GatedController, 'list', undefined))).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('lets the caller in when the feature is on for them', async () => {
    const { guard: g } = guard(true);
    await expect(g.canActivate(context(GatedController, 'list', MEMBER))).resolves.toBe(true);
  });

  it('lets a never-off route answer in any stage, without asking the switch', async () => {
    const { guard: g, isOn } = guard(false);
    await expect(g.canActivate(context(GatedController, 'remove', MEMBER))).resolves.toBe(true);
    expect(isOn).not.toHaveBeenCalled();
  });

  it('ignores a never-off mark on a class', async () => {
    const { guard: g } = guard(false);
    await expect(g.canActivate(context(MarkedController, 'list', MEMBER))).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('leaves a route with no feature alone', async () => {
    const { guard: g, isOn } = guard(false);
    await expect(g.canActivate(context(OpenController, 'list', MEMBER))).resolves.toBe(true);
    expect(isOn).not.toHaveBeenCalled();
  });
});

/**
 * The routes of 6.2.1.9 that are never off must never carry the gate. Today only the ones that
 * exist are found; the others are checked as their pull requests add them.
 */
const SRC = join(import.meta.dirname, '..', '..');

function controllerFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' ? [] : controllerFiles(path);
    return entry.name.endsWith('.controller.ts') ? [path] : [];
  });
}

const joinPath = (base: unknown, path: unknown): string =>
  `/${[base, path]
    .flatMap((part) => (Array.isArray(part) ? [part[0]] : [part]))
    .filter((part): part is string => typeof part === 'string' && part !== '' && part !== '/')
    .map((part) => part.replace(/^\/+|\/+$/g, ''))
    .join('/')}`;

interface Found {
  route: string;
  gated: boolean;
  marked: boolean;
}

async function routes(): Promise<Found[]> {
  const found: Found[] = [];
  for (const file of controllerFiles(SRC)) {
    const module = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
    for (const controller of Object.values(module)) {
      if (typeof controller !== 'function') continue;
      const base: unknown = Reflect.getMetadata(PATH_METADATA, controller);
      if (base === undefined) continue;
      const proto = (controller as { prototype: Record<string, unknown> }).prototype;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const handler = proto[name];
        if (name === 'constructor' || typeof handler !== 'function') continue;
        const method: unknown = Reflect.getMetadata(METHOD_METADATA, handler);
        if (typeof method !== 'number') continue;
        found.push({
          route: `${RequestMethod[method]} ${joinPath(base, Reflect.getMetadata(PATH_METADATA, handler))}`,
          gated:
            Reflect.getMetadata(SOCIAL_FEATURE_KEY, handler) !== undefined ||
            Reflect.getMetadata(SOCIAL_FEATURE_KEY, controller) !== undefined,
          marked: Reflect.getMetadata(SOCIAL_NEVER_OFF_KEY, handler) === true,
        });
      }
    }
  }
  return found;
}

describe('the routes that are never off', () => {
  it('lists each route once, as METHOD /path', () => {
    expect(new Set(NEVER_OFF).size).toBe(NEVER_OFF.length);
    for (const route of NEVER_OFF) expect(route).toMatch(/^(GET|POST|PUT|PATCH|DELETE) \/\S+$/);
  });

  it('that exist carry no gate unless they are marked, and the export and deletion do exist', async () => {
    const never = new Set<string>(NEVER_OFF);
    const found = await routes();
    const mine = found.filter((item) => never.has(item.route));
    for (const route of [
      'POST /swipe/takedown',
      'GET /swipe/flashes/mine',
      'DELETE /swipe/flashes/:id',
      'PUT /swipe/profile',
      'GET /auth/me/export',
      'DELETE /auth/me',
    ]) {
      expect(mine.map((item) => item.route)).toContain(route);
    }
    expect(mine.filter((item) => item.gated && !item.marked).map((item) => item.route)).toEqual([]);
  }, 120_000);

  it('are the only routes marked with @SocialNeverOff', async () => {
    const never = new Set<string>(NEVER_OFF);
    const strays = (await routes()).filter((item) => item.marked && !never.has(item.route));
    expect(strays.map((item) => item.route)).toEqual([]);
  }, 120_000);

  it('leave every admin route without a gate', async () => {
    const admin = (await routes()).filter((item) =>
      item.route.split(' ')[1]?.startsWith('/admin/'),
    );
    expect(admin.length).toBeGreaterThan(50);
    expect(admin.filter((item) => item.gated).map((item) => item.route)).toEqual([]);
  }, 120_000);
});
