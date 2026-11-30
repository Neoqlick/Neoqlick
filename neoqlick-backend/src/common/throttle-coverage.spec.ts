import 'reflect-metadata';
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { describe, expect, it } from 'vitest';
import { IS_PUBLIC_KEY } from './decorators/public.decorator.js';

/**
 * Every public route that changes something (POST, PUT, PATCH, DELETE without a session) carries
 * its own `@Throttle` (decision 109): the global 100 a minute per IP is a ceiling for reads, not a
 * limit for sign-ups and reports. Routes that must not be limited by IP are listed here with the
 * reason and their own protection (none today).
 */
const EXEMPT: Record<string, string> = {};

const SRC = join(import.meta.dirname, '..');
const MUTATIONS = new Set<number>([
  RequestMethod.POST,
  RequestMethod.PUT,
  RequestMethod.PATCH,
  RequestMethod.DELETE,
]);

function controllerFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' ? [] : controllerFiles(path);
    return entry.name.endsWith('.controller.ts') ? [path] : [];
  });
}

function joinPath(base: unknown, path: unknown): string {
  const parts = [base, path]
    .flatMap((part) => (Array.isArray(part) ? [part[0]] : [part]))
    .filter((part): part is string => typeof part === 'string' && part !== '' && part !== '/');
  return `/${parts.map((part) => part.replace(/^\/+|\/+$/g, '')).join('/')}`;
}

function throttled(target: object): boolean {
  return Reflect.getMetadataKeys(target).some(
    (key) => typeof key === 'string' && key.startsWith('THROTTLER:LIMIT'),
  );
}

function skipped(target: object): boolean {
  return Reflect.getMetadata('THROTTLER:SKIPdefault', target) === true;
}

interface Route {
  route: string;
  file: string;
  limited: boolean;
}

async function publicMutations(): Promise<Route[]> {
  const routes: Route[] = [];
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
        if (typeof method !== 'number' || !MUTATIONS.has(method)) continue;
        const isPublic =
          Reflect.getMetadata(IS_PUBLIC_KEY, handler) === true ||
          Reflect.getMetadata(IS_PUBLIC_KEY, controller) === true;
        if (!isPublic) continue;
        const path: unknown = Reflect.getMetadata(PATH_METADATA, handler);
        routes.push({
          route: `${RequestMethod[method]} ${joinPath(base, path)}`,
          file: relative(SRC, file),
          limited:
            (throttled(handler) || throttled(controller)) &&
            !skipped(handler) &&
            !skipped(controller),
        });
      }
    }
  }
  return routes;
}

/** Every controller route, to check what it sets on the throttler (not only public mutations). */
async function allHandlers(): Promise<{ route: string; handler: object; controller: object }[]> {
  const found: { route: string; handler: object; controller: object }[] = [];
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
        const path: unknown = Reflect.getMetadata(PATH_METADATA, handler);
        found.push({
          route: `${RequestMethod[method]} ${joinPath(base, path)}`,
          handler,
          controller,
        });
      }
    }
  }
  return found;
}

describe('who a rate limit counts (architecture 11.1)', () => {
  it('lets no route choose its own tracker or key: MemberThrottlerGuard decides', async () => {
    const handlers = await allHandlers();
    expect(handlers.length).toBeGreaterThan(100);
    const custom = handlers
      .filter(({ handler, controller }) =>
        [handler, controller].some((target) =>
          Reflect.getMetadataKeys(target).some(
            (key) =>
              typeof key === 'string' &&
              (key.startsWith('THROTTLER:TRACKER') || key.startsWith('THROTTLER:KEY_GENERATOR')) &&
              Reflect.getMetadata(key, target) !== undefined,
          ),
        ),
      )
      .map(({ route }) => route);
    expect(custom).toEqual([]);
  }, 120_000);

  it('registers the member-aware limiter first, before authentication', async () => {
    const { AppModule } = await import('../app.module.js');
    const providers = (Reflect.getMetadata('providers', AppModule) ?? []) as {
      useClass: { name: string };
    }[];
    expect(providers.map((provider) => provider.useClass.name)).toEqual([
      'MemberThrottlerGuard',
      'JwtAuthGuard',
      'RolesGuard',
    ]);
  }, 120_000);
});

describe('rate limits of public mutations', () => {
  it('gives every public POST, PUT, PATCH and DELETE its own @Throttle', async () => {
    const routes = await publicMutations();
    expect(routes.length).toBeGreaterThan(10);
    const missing = routes
      .filter((route) => !route.limited && !(route.route in EXEMPT))
      .map((route) => `${route.route} (${route.file})`);
    expect(missing).toEqual([]);
  }, 120_000);

  it('lists only exemptions that still exist', async () => {
    const routes = new Set((await publicMutations()).map((route) => route.route));
    expect(Object.keys(EXEMPT).filter((route) => !routes.has(route))).toEqual([]);
  }, 120_000);
});
