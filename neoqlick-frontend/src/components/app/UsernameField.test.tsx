// @vitest-environment happy-dom
import { NextIntlClientProvider } from 'next-intl';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionForm, type FormAction } from './ActionForm';
import { UsernameField } from './UsernameField';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const messages = {
  Account: {
    username: {
      label: 'Username',
      hint: 'Pick 3 to 20 characters.',
      yours: 'It is yours.',
      checking: 'Checking…',
      available: '@{username} is free.',
      taken: 'That username is taken.',
      reserved: 'That username is not available.',
      invalid: 'Not valid.',
    },
  },
};

describe('the username field when the name is taken', () => {
  let container: HTMLDivElement;
  let root: Root;
  const checkAction = vi.fn();

  const input = () => container.querySelector<HTMLInputElement>('input[name="username"]')!;
  const taken = () => container.textContent!.split('That username is taken.').length - 1;

  async function render(action: FormAction) {
    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <ActionForm action={action}>
            <UsernameField current="ana" checkAction={checkAction} />
            <button type="submit">Save</button>
          </ActionForm>
        </NextIntlClientProvider>,
      );
    });
  }

  async function type(value: string) {
    await act(async () => {
      // React tracks the value property: set it the way the browser does, so onChange sees it.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input(),
        value,
      );
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
    // The field answers as you type, after a short pause.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
  }

  async function submit() {
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    checkAction.mockReset();
    checkAction.mockResolvedValue({ username: 'bob', available: false, reason: 'taken' });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  const refuse: FormAction = async (_previous, data) => ({
    status: 'error',
    fieldErrors: { username: 'That username is taken.' },
    values: { username: String(data.get('username')) },
  });

  it('says it while typing, in the hint', async () => {
    await render(refuse);
    await type('bob');
    expect(taken()).toBe(1);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('says it once, as an alert, after the save refuses it (not again in the hint)', async () => {
    await render(refuse);
    await type('bob');
    await submit();
    expect(taken()).toBe(1);
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe('That username is taken.');
    expect(input().getAttribute('aria-invalid')).toBe('true');
    // The hint is back to its general words.
    expect(container.textContent).toContain('Pick 3 to 20 characters.');
  });

  it('says it once too when the live check had not answered yet', async () => {
    checkAction.mockReturnValue(new Promise(() => {}));
    await render(refuse);
    await type('bob');
    await submit();
    expect(taken()).toBe(1);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('That username is taken.');
  });

  it('goes back to the live answers for a new name', async () => {
    await render(refuse);
    await type('bob');
    await submit();
    checkAction.mockResolvedValue({ username: 'bobby', available: true });
    await type('bobby');
    expect(container.textContent).toContain('@bobby is free.');
  });
});
