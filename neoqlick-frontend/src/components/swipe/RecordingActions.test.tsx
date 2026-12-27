// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const remove = vi.hoisted(() => vi.fn());
const replace = vi.hoisted(() => vi.fn());
vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
vi.mock('@/app/[locale]/swipe/recordings/actions', () => ({ deleteRecordingAction: remove }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ replace }),
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import { RecordingActions } from './RecordingActions';

const ID = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
let host: HTMLElement;
let root: Root;

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  remove.mockReset().mockResolvedValue({ ok: true });
  replace.mockReset();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(<RecordingActions locale="es" id={ID} />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const named = (name: string, within: ParentNode = host) =>
  [...within.querySelectorAll<HTMLElement>('button, a')].find(
    (item) => item.textContent === `Swipe.recordings.${name}`,
  );
const press = (element: HTMLElement | undefined) => act(async () => element!.click());
const dialog = () => host.querySelector('dialog');

describe('"Download" and "Delete"', () => {
  it('has exactly the two buttons, and Download is the file through the website with ?download=1', () => {
    expect([...host.querySelectorAll('button, a')].map((item) => item.textContent)).toEqual([
      'Swipe.recordings.download',
      'Swipe.recordings.delete',
    ]);
    const download = named('download') as HTMLAnchorElement;
    expect(download.getAttribute('href')).toBe(`/es/swipe/recording/${ID}?download=1`);
    expect(download.hasAttribute('download')).toBe(true);
  });

  it('asks first, in the sheet, and deletes nothing until it is told to', async () => {
    await press(named('delete'));
    expect(dialog()).not.toBeNull();
    expect(dialog()!.textContent).toContain('Swipe.recordings.deleteQuestion');
    expect(remove).not.toHaveBeenCalled();
    // The safe answer has the focus.
    expect(document.activeElement).toBe(named('deleteCancel', dialog()!));
    await press(named('deleteCancel', dialog()!));
    expect(dialog()).toBeNull();
    expect(remove).not.toHaveBeenCalled();
  });

  it('deletes after the answer, and goes back to the list', async () => {
    await press(named('delete'));
    await press(named('deleteConfirm', dialog()!));
    expect(remove).toHaveBeenCalledExactlyOnceWith('es', ID);
    expect(replace).toHaveBeenCalledExactlyOnceWith('/swipe/recordings');
  });

  it('says it could not, keeps the sheet and stays, when the API refuses', async () => {
    remove.mockResolvedValue({ ok: false, message: 'no' });
    await press(named('delete'));
    await press(named('deleteConfirm', dialog()!));
    expect(dialog()!.textContent).toContain('no');
    expect(replace).not.toHaveBeenCalled();
  });

  it('says it could not when the network is gone, instead of throwing', async () => {
    remove.mockRejectedValue(new TypeError('Failed to fetch'));
    await press(named('delete'));
    await press(named('deleteConfirm', dialog()!));
    expect(dialog()!.textContent).toContain('Swipe.recordings.deleteError');
    expect(replace).not.toHaveBeenCalled();
  });
});
