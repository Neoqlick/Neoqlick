import { beforeEach, describe, expect, it, vi } from 'vitest';

const jar = vi.hoisted(() => ({ set: vi.fn(), delete: vi.fn() }));
const revalidatePath = vi.hoisted(() => vi.fn());

vi.mock('next/headers', () => ({ cookies: async () => jar }));
vi.mock('next/cache', () => ({ revalidatePath }));

import { setThemeAction } from './theme-actions';

function form(theme?: string) {
  const data = new FormData();
  if (theme !== undefined) data.set('theme', theme);
  return data;
}

describe('setThemeAction', () => {
  beforeEach(() => {
    jar.set.mockClear();
    jar.delete.mockClear();
    revalidatePath.mockClear();
  });

  it.each(['light', 'dark'])('keeps the %s choice in the cookie', async (theme) => {
    await setThemeAction(form(theme));
    expect(jar.set).toHaveBeenCalledWith(
      'neoqlick_theme',
      theme,
      expect.objectContaining({ sameSite: 'lax', maxAge: 31_536_000, path: '/' }),
    );
    // Setting the cookie re-renders the page; nothing shared is purged.
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('removes the cookie for the system', async () => {
    await setThemeAction(form('system'));
    expect(jar.delete).toHaveBeenCalledWith('neoqlick_theme');
    expect(jar.set).not.toHaveBeenCalled();
  });

  it('never stores what is not a theme', async () => {
    await setThemeAction(form('<script>'));
    await setThemeAction(form());
    expect(jar.set).not.toHaveBeenCalled();
    expect(jar.delete).toHaveBeenCalledTimes(2);
  });
});
