// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionForm, type FormAction } from './ActionForm';
import { ChipGroup } from './ChipGroup';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const options = ['a', 'b', 'c', 'd'].map((value) => ({ value, label: value.toUpperCase() }));

describe('ChipGroup: choices as real checkboxes with one counter', () => {
  let container: HTMLDivElement;
  let root: Root;

  const boxes = () => [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  const counter = () => container.querySelector('p[aria-live]');
  const save = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!;

  async function render(
    action?: FormAction,
    defaults: string[] = [],
    more?: ComponentProps<typeof ChipGroup>['more'],
  ) {
    await act(async () => {
      root.render(
        <ActionForm action={action ?? (async () => ({ status: 'success' }))}>
          <ChipGroup
            name="interests"
            legend="Interests"
            options={options}
            more={more}
            defaultValues={defaults}
            max={2}
            counterText="{count} of {max} chosen"
          />
          <button type="submit">Save</button>
        </ActionForm>,
      );
    });
  }

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('is a fieldset with its legend and one real checkbox per choice, named alike', async () => {
    await render();
    expect(container.querySelector('fieldset > legend')?.textContent).toBe('Interests');
    expect(boxes()).toHaveLength(4);
    expect(new Set(boxes().map((box) => box.name))).toEqual(new Set(['interests']));
    // Each one has its label, and nothing is hidden from a screen reader.
    for (const box of boxes()) expect(box.closest('label')?.textContent).toBeTruthy();
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
  });

  it('has one counter, a polite live region, that follows the choices', async () => {
    await render(undefined, ['a']);
    expect(container.querySelectorAll('p[aria-live]')).toHaveLength(1);
    expect(counter()?.getAttribute('aria-live')).toBe('polite');
    expect(counter()?.textContent).toBe('1 of 2 chosen');
    await act(async () => boxes()[1]!.click());
    expect(counter()?.textContent).toBe('2 of 2 chosen');
    await act(async () => boxes()[0]!.click());
    expect(counter()?.textContent).toBe('1 of 2 chosen');
  });

  it('disables the rest at the limit and lets them go again when one is unchosen', async () => {
    await render(undefined, ['a', 'b']);
    expect(boxes().map((box) => box.disabled)).toEqual([false, false, true, true]);
    await act(async () => boxes()[1]!.click());
    expect(boxes().map((box) => box.disabled)).toEqual([false, false, false, false]);
  });

  it('is described by its counter, so a screen reader reads it with the group', async () => {
    await render();
    const described = container.querySelector('fieldset')?.getAttribute('aria-describedby') ?? '';
    expect(described.split(' ')).toContain(counter()?.id);
  });

  it('keeps what was chosen after the form was refused, and says so on the group', async () => {
    const refuse: FormAction = async () => ({
      status: 'error',
      message: 'No',
      fieldErrors: { interests: 'Too many' },
      values: { interests: 'a\nb' },
    });
    await render(refuse, ['a']);
    await act(async () => boxes()[1]!.click());
    await act(async () => save().click());
    await act(async () => {});
    expect(boxes().map((box) => box.checked)).toEqual([true, true, false, false]);
    expect(counter()?.textContent).toBe('2 of 2 chosen');
    expect(container.querySelector('fieldset [role="alert"]')?.textContent).toBe('Too many');
  });

  it('has a second list under its own title, with the same name, limit and counter', async () => {
    await render(undefined, ['a', 'x'], {
      title: 'More',
      hint: 'Same limit',
      options: [
        { value: 'x', label: 'X' },
        { value: 'y', label: 'Y' },
      ],
    });
    expect(boxes()).toHaveLength(6);
    expect(new Set(boxes().map((box) => box.name))).toEqual(new Set(['interests']));
    const group = container.querySelector('fieldset fieldset')!;
    expect(group.querySelector('legend')?.textContent).toBe('More');
    expect(document.getElementById(group.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Same limit',
    );
    expect(container.querySelectorAll('p[aria-live]')).toHaveLength(1);
    expect(counter()?.textContent).toBe('2 of 2 chosen');
    // One of each list is the limit of both.
    expect(boxes().map((box) => box.disabled)).toEqual([false, true, true, true, false, true]);
    await act(async () => boxes()[4]!.click());
    expect(counter()?.textContent).toBe('1 of 2 chosen');
    expect(boxes().some((box) => box.disabled)).toBe(false);
  });

  it('has no second list unless it is given one', async () => {
    await render();
    expect(container.querySelector('fieldset fieldset')).toBeNull();
  });
});
