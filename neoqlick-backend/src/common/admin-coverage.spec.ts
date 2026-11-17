import 'reflect-metadata';
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PATH_METADATA } from '@nestjs/common/constants.js';
import { describe, expect, it } from 'vitest';
import { ROLES_KEY } from './decorators/roles.decorator.js';

/**
 * Every controller under `admin/` (moderation, users, activity) requires the ADMIN role: the
 * global guards let any signed-in person through otherwise, so a new admin controller without
 * `@Roles('ADMIN')` would be open to every member.
 */
const SRC = join(import.meta.dirname, '..');

function controllerFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' ? [] : controllerFiles(path);
    return entry.name.endsWith('.controller.ts') ? [path] : [];
  });
}

describe('admin controllers', () => {
  it("require the ADMIN role on every controller whose path starts with 'admin'", async () => {
    const open: string[] = [];
    let checked = 0;
    for (const file of controllerFiles(SRC)) {
      const module = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
      for (const [name, controller] of Object.entries(module)) {
        if (typeof controller !== 'function') continue;
        const base: unknown = Reflect.getMetadata(PATH_METADATA, controller);
        const path = Array.isArray(base) ? base[0] : base;
        if (typeof path !== 'string' || !/^\/?admin(\/|$)/.test(path)) continue;
        checked += 1;
        const roles: unknown = Reflect.getMetadata(ROLES_KEY, controller);
        if (!Array.isArray(roles) || !roles.includes('ADMIN')) {
          open.push(`${name} (${relative(SRC, file)})`);
        }
      }
    }
    expect(checked).toBeGreaterThan(5);
    expect(open).toEqual([]);
  }, 120_000);
});
