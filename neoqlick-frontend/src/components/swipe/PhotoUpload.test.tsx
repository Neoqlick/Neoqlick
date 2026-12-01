// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UploadResult } from '@/app/[locale]/swipe/actions';
import { PhotoUpload } from './PhotoUpload';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('./compress', () => ({ compressPhoto: async (file: File) => file }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('PhotoUpload', () => {
  let container: HTMLDivElement;
  let root: Root;
  const action = vi.fn<(form: FormData) => Promise<UploadResult>>();

  beforeEach(async () => {
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} });
    refresh.mockReset();
    action.mockReset();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <PhotoUpload
          action={action}
          label="Photo"
          consentLabel="I agree"
          submitLabel="Upload"
          sentLabel="It is live"
        />,
      );
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  async function upload() {
    const [picker, consent] = [...container.querySelectorAll('input')];
    Object.defineProperty(picker, 'files', {
      configurable: true,
      value: [new File(['x'], 'x.webp', { type: 'image/webp' })],
    });
    await act(async () => {
      picker!.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => consent!.click());
    await act(async () => container.querySelector('button')!.click());
  }

  it('says that the photo is live once it is uploaded, and empties the form', async () => {
    action.mockResolvedValue({ ok: true });
    await upload();
    expect(action).toHaveBeenCalledTimes(1);
    expect(container.querySelector('output')?.textContent).toBe('It is live');
    expect(container.querySelector('img')).toBeNull();
    expect((container.querySelector('button') as HTMLButtonElement).disabled).toBe(true);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('says why when it is refused, and keeps the photo picked', async () => {
    action.mockResolvedValue({ ok: false, message: 'No' });
    await upload();
    expect(container.querySelector('output')?.textContent).toBe('No');
    expect(container.querySelector('img')).not.toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });
});
