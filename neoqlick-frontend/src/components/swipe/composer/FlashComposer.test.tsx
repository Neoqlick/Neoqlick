// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UploadResult } from '@/lib/flash-composer/upload';

const spy = vi.hoisted(() => ({
  sends: [] as { path: string; form: FormData; resolve: (result: UploadResult) => void }[],
  cancelled: 0,
  released: 0,
  unwound: [] as number[],
  replaced: [] as string[],
}));

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
      { rich: (key: string) => `${namespace}.${key}` },
    ),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('./CameraStep', () => ({
  CameraStep: ({ onPicked }: { onPicked: (file: File) => void }) => (
    <button
      type="button"
      onClick={() => onPicked(new File(['x'], 'a.jpg', { type: 'image/jpeg' }))}
    >
      pick
    </button>
  ),
}));
vi.mock('./EditorStep', () => ({
  EditorStep: ({ onNext }: { onNext: () => void }) => (
    <button type="button" onClick={onNext}>
      next
    </button>
  ),
}));
vi.mock('@/lib/flash-composer/photo-io', () => ({
  PhotoError: class extends Error {},
  readbackWorks: () => true,
  adoptPhoto: async () => ({}),
  preparePhoto: async () => ({
    blob: new Blob(['x']),
    url: 'blob:p',
    image: {},
    size: { width: 1080, height: 1920 },
  }),
  releasePhoto: () => {
    spy.released += 1;
  },
}));
vi.mock('@/lib/flash-composer/upload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/flash-composer/upload')>()),
  sendFlash: (path: string, form: FormData) => {
    let resolve!: (result: UploadResult) => void;
    const done = new Promise<UploadResult>((r) => (resolve = r));
    spy.sends.push({ path, form, resolve });
    return {
      done,
      cancel: () => {
        spy.cancelled += 1;
        resolve({ kind: 'aborted' });
      },
    };
  },
}));
vi.mock('@/lib/flash-composer/history', () => ({
  unwind: (depth: number, _env: unknown, then: () => void) => {
    spy.unwound.push(depth);
    then();
  },
}));

import { FlashComposer } from './FlashComposer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const listMine = vi.fn();
const location = { replace: vi.fn(), assign: vi.fn() };

async function toShare() {
  await act(async () =>
    root.render(
      <FlashComposer
        uploadPath="/es/swipe/api/flash"
        liveCount={0}
        deckHref="/es/swipe/deck"
        viewerBase="/es/swipe/flash"
        completeHref="/es/swipe/deck"
        listMine={listMine}
      />,
    ),
  );
  await act(async () => container.querySelector<HTMLButtonElement>('button')!.click());
  await act(async () => {});
  await act(async () => container.querySelector<HTMLButtonElement>('button')!.click());
}
const submit = () =>
  [...container.querySelectorAll('button')].find(
    (b) => b.textContent === 'FlashComposer.share.submit',
  )!;
const text = () => container.textContent!;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.assign(spy, { sends: [], cancelled: 0, released: 0, unwound: [], replaced: [] });
  listMine.mockReset();
  location.replace.mockReset();
  location.assign.mockReset();
  Object.defineProperty(window, 'location', {
    value: {
      ...window.location,
      replace: location.replace,
      assign: location.assign,
      href: 'http://x/es/swipe/create',
    },
    configurable: true,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('sharing from the composer', () => {
  it('sends the plain shape to the route and goes to the Flash when it is published', async () => {
    await toShare();
    await act(async () => submit().click());
    expect(spy.sends).toHaveLength(1);
    expect(spy.sends[0]!.path).toBe('/es/swipe/api/flash');
    expect([...spy.sends[0]!.form.keys()].sort()).toEqual(['audience', 'crop', 'file', 'viewMode']);
    await act(async () => spy.sends[0]!.resolve({ kind: 'ok', id: 'f1' }));
    // The composer's entries are undone first (two: the editor and the share sheet), then a full load.
    expect(spy.unwound).toEqual([2]);
    expect(location.replace).toHaveBeenCalledWith('/es/swipe/flash/f1');
  });

  it('is one POST per press: a second tap in the same instant, before the screen catches up, sends nothing', async () => {
    await toShare();
    await act(async () => {
      submit().click();
      submit().click();
    });
    expect(spy.sends).toHaveLength(1);
  });

  it('lets the person press again after a refusal that can be tried again', async () => {
    await toShare();
    await act(async () => submit().click());
    await act(async () =>
      spy.sends[0]!.resolve({
        kind: 'refused',
        status: 500,
        code: undefined,
        retryAfter: undefined,
      }),
    );
    await act(async () => {
      [...container.querySelectorAll('button')]
        .find((b) => b.textContent?.includes('share.retry'))!
        .click();
    });
    expect(spy.sends).toHaveLength(2);
  });

  it('cancels before the body is out and goes back to the idle sheet, nothing published', async () => {
    await toShare();
    await act(async () => submit().click());
    await act(async () =>
      [...container.querySelectorAll('button')]
        .find((b) => b.textContent === 'FlashComposer.share.cancel')!
        .click(),
    );
    expect(spy.cancelled).toBe(1);
    expect(location.replace).not.toHaveBeenCalled();
    expect(submit().disabled).toBe(false);
  });

  it('after a lost answer looks in My Flashes, and finds the Flash that was published', async () => {
    const now = Date.now();
    listMine.mockResolvedValue([
      { id: 'late', expiresAt: new Date(now + 24 * 3600_000).toISOString() },
    ]);
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.resolve({ kind: 'lost' }));
    await act(async () => {});
    expect(listMine).toHaveBeenCalledTimes(1);
    expect(location.replace).toHaveBeenCalledWith('/es/swipe/flash/late');
  });

  it('after a lost answer with nothing found, looks again about 20 s later, then offers to try again', async () => {
    listMine.mockResolvedValue([]);
    await toShare();
    await act(async () => submit().click());
    await act(async () => spy.sends[0]!.resolve({ kind: 'lost' }));
    await act(async () => {});
    expect(listMine).toHaveBeenCalledTimes(1);
    expect(text()).toContain('FlashComposer.share.checking');
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(listMine).toHaveBeenCalledTimes(2);
    expect(text()).toContain('FlashComposer.share.notPublished');
    expect(location.replace).not.toHaveBeenCalled();
    expect(spy.sends).toHaveLength(1);
  });

  it('a 401 refreshes the session once through the page and sends once more', async () => {
    listMine.mockResolvedValue([]);
    await toShare();
    await act(async () => submit().click());
    await act(async () =>
      spy.sends[0]!.resolve({
        kind: 'refused',
        status: 401,
        code: undefined,
        retryAfter: undefined,
      }),
    );
    await act(async () => {});
    expect(listMine).toHaveBeenCalledTimes(1);
    expect(spy.sends).toHaveLength(2);
    await act(async () =>
      spy.sends[1]!.resolve({
        kind: 'refused',
        status: 401,
        code: undefined,
        retryAfter: undefined,
      }),
    );
    expect(spy.sends).toHaveLength(2);
    expect(text()).toContain('Swipe.flash.errors.sessionEnded');
  });

  it('tells a refusal by its code and sends nothing else', async () => {
    await toShare();
    await act(async () => submit().click());
    await act(async () =>
      spy.sends[0]!.resolve({ kind: 'refused', status: 503, code: 'FLASH_BUSY', retryAfter: 5 }),
    );
    expect(text()).toContain('Swipe.flash.errors.flashBusy');
    expect(text()).toContain('"seconds":5');
    expect(spy.sends).toHaveLength(1);
  });

  it('frees the photo when the composer is closed', async () => {
    await toShare();
    const before = spy.released;
    await act(async () => root.unmount());
    expect(spy.released).toBeGreaterThan(before);
    root = createRoot(container);
  });
});
