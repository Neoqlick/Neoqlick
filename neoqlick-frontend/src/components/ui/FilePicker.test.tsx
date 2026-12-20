// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilePicker } from './FilePicker';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => `T.${key}` }));

function Harness({ error, onFile }: { error?: string; onFile?: (file?: File) => void }) {
  const [name, setName] = useState<string | undefined>();
  return (
    <FilePicker
      id="doc"
      label="Photo"
      hint="JPEG or PNG"
      error={error}
      fileName={name}
      onChange={(file) => {
        setName(file?.name);
        onFile?.(file);
      }}
    />
  );
}

describe('FilePicker', () => {
  let container: HTMLDivElement;
  let root: Root;
  const input = () => container.querySelector<HTMLInputElement>('input[type="file"]')!;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('shows a button and a no-file text in the page’s words, over one labelled real input', async () => {
    await act(async () => root.render(<Harness />));
    const labels = [...container.querySelectorAll('label')];
    // One label, so the input's name is the field's ("Photo"), not "Photo Choose a file".
    expect(labels.map((label) => label.textContent)).toEqual(['Photo']);
    expect(labels[0]!.htmlFor).toBe('doc');
    const button = container.querySelector('button')!;
    expect(button.textContent).toBe('T.chooseFile');
    expect(button.getAttribute('aria-hidden')).toBe('true');
    expect(button.tabIndex).toBe(-1);
    expect(container.textContent).toContain('T.noFileChosen');
    expect(input().getAttribute('aria-describedby')).toBe('doc-name doc-hint');
  });

  it('opens the picker from the button', async () => {
    await act(async () => root.render(<Harness />));
    const click = vi.spyOn(input(), 'click');
    await act(async () => container.querySelector('button')!.click());
    expect(click).toHaveBeenCalledOnce();
  });

  it('shows the chosen file’s name and offers to change it', async () => {
    const seen = vi.fn();
    await act(async () => root.render(<Harness onFile={seen} />));
    const file = new File(['x'], 'holiday.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input(), 'files', { value: [file], configurable: true });
    await act(async () => input().dispatchEvent(new Event('change', { bubbles: true })));
    expect(seen).toHaveBeenCalledWith(file);
    expect(container.querySelector('#doc-name')!.textContent).toBe('holiday.jpg');
    expect(container.querySelector('button')!.textContent).toBe('T.changeFile');
    expect(container.textContent).not.toContain('T.noFileChosen');
    expect(container.querySelector('#doc-name')!.getAttribute('aria-live')).toBe('polite');
  });

  it('links its error and marks the input invalid', async () => {
    await act(async () => root.render(<Harness error="Too big." />));
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(input().getAttribute('aria-describedby')).toContain('doc-error');
    expect(container.querySelector('#doc-error')!.textContent).toBe('Too big.');
  });
});
