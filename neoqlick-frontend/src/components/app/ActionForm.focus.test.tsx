// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionForm, FormCheckbox, FormInput, type FormAction } from './ActionForm';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: { count: number }) =>
    values ? `${key}:${values.count}` : key,
}));

describe('ActionForm: where the focus goes after a refused submit', () => {
  let container: HTMLDivElement;
  let root: Root;
  const submit = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const status = () => container.querySelector('div[aria-live]')!.textContent;

  async function render(action: FormAction) {
    await act(async () => {
      root.render(
        <ActionForm action={action}>
          <FormInput name="name" label="Name" />
          <FormInput name="email" label="Email" />
          <FormCheckbox name="terms" label="Terms" />
          <button type="submit">Send</button>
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

  it('moves it to the first wrong control, not the first control, and counts the errors', async () => {
    await render(async () => ({
      status: 'error',
      fieldErrors: { email: 'Bad email', terms: 'Accept' },
      values: {},
    }));
    expect(document.activeElement).not.toBe(container.querySelector('input[name="email"]'));
    await act(async () => submit().click());
    const email = container.querySelector<HTMLInputElement>('input[name="email"]')!;
    expect(email.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(email);
    expect(status()).toBe('formErrors:2');
  });

  it('moves it to a checkbox that was refused', async () => {
    await render(async () => ({ status: 'error', fieldErrors: { terms: 'Accept' }, values: {} }));
    await act(async () => submit().click());
    expect(document.activeElement).toBe(container.querySelector('input[name="terms"]'));
  });

  it('moves it to the message when the whole form was refused', async () => {
    await render(async () => ({ status: 'error', message: 'Try again later' }));
    await act(async () => submit().click());
    const alert = container.querySelector<HTMLElement>('[role="alert"]')!;
    expect(alert.textContent).toBe('Try again later');
    expect(document.activeElement).toBe(alert);
  });

  it('leaves the focus on the button after a success', async () => {
    await render(async () => ({ status: 'success', message: 'Saved' }));
    submit().focus();
    await act(async () => submit().click());
    expect(document.activeElement).toBe(submit());
    expect(status()).toBe('');
  });

  it('moves it again on the next refused submit', async () => {
    await render(async () => ({ status: 'error', fieldErrors: { name: 'Name?' }, values: {} }));
    await act(async () => submit().click());
    const name = container.querySelector<HTMLInputElement>('input[name="name"]')!;
    expect(document.activeElement).toBe(name);
    submit().focus();
    await act(async () => submit().click());
    expect(document.activeElement).toBe(name);
  });
});
