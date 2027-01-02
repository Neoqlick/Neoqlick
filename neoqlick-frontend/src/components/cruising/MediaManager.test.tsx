// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MyMedia } from '@/lib/cruising-media';
import { MediaManager } from './MediaManager';

const upload = vi.hoisted(() => ({
  forms: [] as FormData[],
  status: 201,
  refresh: vi.fn(),
}));

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: upload.refresh }) }));
vi.mock('@/app/[locale]/cruising/actions', () => ({
  deleteMediaAction: async () => ({ ok: true }),
  updateMediaAction: async () => ({ ok: true }),
}));
vi.mock('@/components/swipe/compress', () => ({ compressPhoto: async (file: File) => file }));
vi.mock('./upload', () => ({
  uploadWithProgress: async (_url: string, form: FormData) => {
    upload.forms.push(form);
    return { status: upload.status };
  },
  readVideoDuration: async () => 10,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const item = (id: string, extra: Partial<MyMedia> = {}): MyMedia => ({
  id,
  ref: `REF-${id}`,
  kind: 'PHOTO',
  status: 'LIVE',
  album: 'PUBLIC',
  cover: false,
  position: 0,
  width: 600,
  height: 800,
  durationSeconds: null,
  failure: null,
  watermarked: false,
  createdAt: '2026-11-30T10:00:00.000Z',
  ...extra,
});
const marked = (id: string, extra: Partial<MyMedia> = {}) =>
  item(id, { watermarked: true, ...extra });

describe('MediaManager and the old mark', () => {
  let container: HTMLDivElement;
  let root: Root;

  const text = (el: Element | null) => el?.textContent ?? '';
  const notice = () => container.querySelector('output[class*="oldMarkNotice"]');
  const button = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      text(b).includes(label),
    );
  const buttons = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].filter((b) =>
      text(b).includes(label),
    );
  const fileInput = () => container.querySelector<HTMLInputElement>('input[type="file"]')!;

  async function render(items: MyMedia[]) {
    await act(async () => root.render(<MediaManager locale="en" onHost={false} items={items} />));
  }

  async function choose(file: File) {
    Object.defineProperty(fileInput(), 'files', { value: [file], configurable: true });
    await act(async () => fileInput().dispatchEvent(new Event('change', { bubbles: true })));
    const consent = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => consent.click());
  }

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    upload.forms.length = 0;
    upload.status = 201;
    upload.refresh.mockClear();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('shows one notice while a live photo or video has the mark, above the lists', async () => {
    await render([marked('a'), marked('v', { kind: 'VIDEO', durationSeconds: 5 }), item('c')]);
    expect(text(notice())).toBe('Cruising.media.oldMarkNotice');
    expect(container.querySelectorAll('output[class*="oldMarkNotice"]')).toHaveLength(1);
    expect(notice()?.compareDocumentPosition(container.querySelector('ul')!)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it('is quiet when no item is both live and marked (hidden, failed, processing, unmarked)', async () => {
    await render([
      item('a'),
      marked('b', { status: 'HIDDEN' }),
      marked('c', { status: 'FAILED', failure: 'unreadable' }),
      marked('d', { status: 'PROCESSING', kind: 'VIDEO' }),
    ]);
    expect(notice()).toBeNull();
    expect(container.textContent).not.toContain('oldMark');
    expect(buttons('Cruising.media.replace')).toHaveLength(0);
  });

  it('puts a badge with words on each marked item, and Replace on the photos only', async () => {
    await render([marked('a'), marked('v', { kind: 'VIDEO', durationSeconds: 5 }), item('c')]);
    const rows = [...container.querySelectorAll('li[class*="item"]')];
    expect(rows).toHaveLength(3);
    expect(text(rows[0]!)).toContain('Cruising.media.oldMark');
    expect(text(rows[1]!)).toContain('Cruising.media.oldMark');
    expect(text(rows[2]!)).not.toContain('Cruising.media.oldMark');
    expect(text(rows[0]!)).toContain('Cruising.media.replace');
    expect(text(rows[1]!)).not.toContain('Cruising.media.replace');
    expect(text(rows[2]!)).not.toContain('Cruising.media.replace');
  });

  it('goes by itself once the last marked item is gone', async () => {
    await render([marked('a')]);
    expect(notice()).not.toBeNull();
    await render([item('b')]);
    expect(notice()).toBeNull();
  });

  it('uploads a replacement with the id of the photo, in its album, photos only', async () => {
    await render([marked('a', { album: 'PRIVATE' })]);
    await act(async () => buttons('Cruising.media.replace')[0]!.click());
    expect(text(container)).toContain('Cruising.media.replacing {"ref":"REF-a"}');
    expect(fileInput().getAttribute('accept')).not.toContain('video');
    await choose(new File(['x'], 'new.jpg', { type: 'image/jpeg' }));
    await act(async () => button('Cruising.media.sendReplace')!.click());
    expect(upload.forms).toHaveLength(1);
    expect(upload.forms[0]!.get('replaces')).toBe('a');
    expect(upload.forms[0]!.get('album')).toBe('PRIVATE');
    expect(upload.refresh).toHaveBeenCalled();
    expect(text(container)).toContain('Cruising.media.replaced');
  });

  it('a plain upload sends no replaces, and a video is refused in a replacement', async () => {
    await render([marked('a')]);
    await choose(new File(['x'], 'new.jpg', { type: 'image/jpeg' }));
    await act(async () => button('Cruising.media.send')!.click());
    expect(upload.forms[0]!.get('replaces')).toBeNull();

    upload.forms.length = 0;
    await act(async () => buttons('Cruising.media.replace')[0]!.click());
    await choose(new File(['x'], 'clip.mp4', { type: 'video/mp4' }));
    await act(async () => button('Cruising.media.sendReplace')!.click());
    expect(upload.forms).toHaveLength(0);
    expect(text(container)).toContain('Cruising.media.errors.invalid');
  });

  it.each([
    [404, 'replaceGone'],
    [409, 'replaceChanged'],
  ])(
    'answers a %i of a replacement in its own words, leaves replace mode and drops the tick',
    async (status, key) => {
      await render([marked('a')]);
      await act(async () => buttons('Cruising.media.replace')[0]!.click());
      await choose(new File(['x'], 'new.jpg', { type: 'image/jpeg' }));
      upload.status = status;
      await act(async () => button('Cruising.media.sendReplace')!.click());
      expect(text(container)).toContain(`Cruising.media.errors.${key}`);
      expect(upload.refresh).toHaveBeenCalledTimes(1);
      // Back to a plain upload form with nothing ticked or chosen: it cannot be sent by accident.
      expect(container.querySelector('[class*="replaceBar"]')).toBeNull();
      expect(container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(
        false,
      );
      expect(button('Cruising.media.send')!.disabled).toBe(true);
      expect(document.activeElement).toBe(buttons('Cruising.media.replace')[0]);
    },
  );

  it('describes the file input by the replace bar while replacing, and gives the focus back on Cancel', async () => {
    await render([marked('a'), marked('b')]);
    const hint = fileInput().getAttribute('aria-describedby')!;
    expect(hint.split(' ')).toHaveLength(2);
    await act(async () => buttons('Cruising.media.replace')[1]!.click());
    const ids = fileInput().getAttribute('aria-describedby')!.split(' ');
    expect(ids).toHaveLength(3);
    const replacingId = ids.find((id) => id.endsWith('-replacing'))!;
    expect(text(document.getElementById(replacingId))).toContain('Cruising.media.replacing');
    await act(async () => button('Cruising.media.cancel')!.click());
    expect(fileInput().getAttribute('aria-describedby')).toBe(hint);
    // The Replace button of the photo that was being replaced, not the first one.
    expect(document.activeElement).toBe(buttons('Cruising.media.replace')[1]);
  });

  it.each([
    ['a photo', new File(['x'], 'new.jpg', { type: 'image/jpeg' })],
    ['a video', new File(['x'], 'new.mp4', { type: 'video/mp4' })],
  ])(
    'uploads %s into an album that already holds many, with no count of a cap',
    async (_name, file) => {
      const many = [
        ...Array.from({ length: 40 }, (_, index) => item(`p${index}`)),
        ...Array.from({ length: 12 }, (_, index) =>
          item(`v${index}`, { kind: 'VIDEO', durationSeconds: 5 }),
        ),
      ];
      await render(many);
      await choose(file);
      expect(button('Cruising.media.send')!.disabled).toBe(false);
      expect(text(container)).not.toContain('"max"');
      expect(text(container)).not.toContain('Cruising.media.perDay');
      expect(text(container)).not.toContain('Cruising.media.perAlbum');
      expect(text(container)).toContain('Cruising.media.photosCount {"count":40}');
      expect(text(container)).toContain('Cruising.media.videosCount {"count":12}');
      expect(container.querySelectorAll('li[class*="item"] img[loading="lazy"]')).toHaveLength(52);
    },
  );

  it.each([
    [429, 'waitAMinute'],
    [409, 'error'],
    [503, 'videoQueueBusy'],
  ])('reads a %i of an upload as %s, never as a full album or a day', async (status, key) => {
    await render([item('a')]);
    await choose(new File(['x'], 'new.jpg', { type: 'image/jpeg' }));
    upload.status = status;
    await act(async () => button('Cruising.media.send')!.click());
    expect(text(container)).toContain(`Cruising.media.errors.${key}`);
  });
});
