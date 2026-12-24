import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { viewport } from './layout';

describe('the viewer segment', () => {
  it('asks for viewport-fit=cover in its own viewport export', () => {
    expect(viewport.viewportFit).toBe('cover');
  });

  it('never sets it in the shared layouts, which would change every page of every host', () => {
    // The root layout sets it for the app host only, which its own test checks.
    const source = readFileSync(new URL('../layout.tsx', import.meta.url), 'utf8');
    expect(source).not.toMatch(/viewportFit/);
  });
});
