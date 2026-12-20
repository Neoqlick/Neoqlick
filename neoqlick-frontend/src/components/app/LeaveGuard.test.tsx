// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionForm, FormInput, type FormAction } from './ActionForm';
import { LeaveGuard } from './LeaveGuard';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('LeaveGuard: ask only when there are changes nobody saved', () => {
  let container: HTMLDivElement;
  let root: Root;
  const confirm = vi.fn();

  const input = () => container.querySelector<HTMLInputElement>('input[name="bio"]')!;
  const link = () => container.querySelector<HTMLAnchorElement>('a')!;

  async function render(action: FormAction = async () => ({ status: 'success' })) {
    await act(async () => {
      root.render(
        <>
          <ActionForm action={action}>
            <LeaveGuard message="Unsaved changes. Leave?" />
            <FormInput name="bio" label="Bio" defaultValue="hello" />
            <button type="submit">Save</button>
          </ActionForm>
          <a href="http://localhost:3000/elsewhere">Elsewhere</a>
        </>,
      );
    });
  }

  /** A click on the link; true when the page would have gone on (nobody stopped it). */
  function clickLink(): boolean {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    link().dispatchEvent(event);
    return !event.defaultPrevented;
  }

  function unload(): boolean {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }

  async function type(value: string) {
    await act(async () => {
      input().value = value;
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    confirm.mockReset();
    // A click on a link makes happy-dom navigate: every test starts on the form's page.
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
      'http://localhost:3000/es/me/profile',
    );
    Object.defineProperty(window, 'confirm', {
      value: confirm,
      configurable: true,
      writable: true,
    });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    // `window.confirm` is replaced on every test.
  });

  it('does not ask, nor stop the tab from closing, when nothing changed', async () => {
    await render();
    expect(clickLink()).toBe(true);
    expect(unload()).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('asks with the page’s words when a link is followed with changes, and stays if refused', async () => {
    await render();
    await type('changed');
    confirm.mockReturnValue(false);
    expect(clickLink()).toBe(false);
    expect(confirm).toHaveBeenCalledWith('Unsaved changes. Leave?');
  });

  it('goes on when the person says to leave', async () => {
    await render();
    await type('changed');
    confirm.mockReturnValue(true);
    expect(clickLink()).toBe(true);
  });

  it('does not ask again, on the tab or on a second link, once the person agreed to leave', async () => {
    await render();
    await type('changed');
    confirm.mockReturnValue(true);
    expect(clickLink()).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(unload()).toBe(false);
    expect(clickLink()).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('stops closing or reloading the tab only with changes', async () => {
    await render();
    expect(unload()).toBe(false);
    await type('changed');
    expect(unload()).toBe(true);
  });

  it('is clean again when the changes are undone by hand', async () => {
    await render();
    await type('changed');
    await type('hello');
    expect(unload()).toBe(false);
    expect(clickLink()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('does not ask for a click that opens a new tab, uses a modifier key or is not the main button', async () => {
    await render();
    await type('changed');
    link().setAttribute('target', '_blank');
    expect(clickLink()).toBe(true);
    link().removeAttribute('target');
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
      const event = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        button: 0,
        ...init,
      });
      link().dispatchEvent(event);
      expect(event.defaultPrevented, JSON.stringify(init)).toBe(false);
    }
    expect(confirm).not.toHaveBeenCalled();
  });

  it('takes a saved form as the new clean one, and keeps asking after a refusal', async () => {
    let answer: 'success' | 'error' = 'success';
    await render(async (_previous, data) => ({
      status: answer,
      values: { bio: String(data.get('bio')) },
    }));
    const save = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await type('saved text');
    await act(async () => save().click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(unload()).toBe(false);

    answer = 'error';
    await type('typed again');
    await act(async () => save().click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(input().value).toBe('typed again');
    expect(unload()).toBe(true);
  });
  describe('a page with two forms (Cruising’s sections), each with a guard', () => {
    async function renderTwo() {
      await act(async () => {
        root.render(
          <>
            <ActionForm action={async () => ({ status: 'success' })}>
              <LeaveGuard message="Unsaved changes. Leave?" />
              <FormInput name="bio" label="Bio" defaultValue="hello" />
            </ActionForm>
            <ActionForm action={async () => ({ status: 'success' })}>
              <LeaveGuard message="Unsaved changes. Leave?" />
              <FormInput name="language" label="Language" defaultValue="es" />
            </ActionForm>
            <a href="http://localhost:3000/elsewhere">Elsewhere</a>
          </>,
        );
      });
    }
    const second = () => container.querySelector<HTMLInputElement>('input[name="language"]')!;
    async function typeBoth() {
      await act(async () => {
        input().value = 'changed';
        second().value = 'fr';
      });
    }

    it('asks once for one click, though both forms have changes', async () => {
      await renderTwo();
      await typeBoth();
      confirm.mockReturnValue(true);
      expect(clickLink()).toBe(true);
      expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('does not ask again, on the tab or on the next link, once the person agreed to leave', async () => {
      await renderTwo();
      await typeBoth();
      confirm.mockReturnValue(true);
      clickLink();
      expect(unload()).toBe(false);
      expect(clickLink()).toBe(true);
      expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('stays, asking once, when the person refuses', async () => {
      await renderTwo();
      await typeBoth();
      confirm.mockReturnValue(false);
      expect(clickLink()).toBe(false);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(unload()).toBe(true);
    });

    it('asks when only the second form changed', async () => {
      await renderTwo();
      await act(async () => {
        second().value = 'fr';
      });
      confirm.mockReturnValue(false);
      expect(clickLink()).toBe(false);
      expect(confirm).toHaveBeenCalledTimes(1);
    });
  });

  describe('a form that takes the person to another page (the tour’s "show it again")', () => {
    async function renderLeaving(leavesPage = true) {
      await act(async () => {
        root.render(
          <>
            <ActionForm action={async () => ({ status: 'success' })}>
              <LeaveGuard message="Unsaved changes. Leave?" />
              <FormInput name="bio" label="Bio" defaultValue="hello" />
            </ActionForm>
            <ActionForm action={async () => ({ status: 'success' })} leavesPage={leavesPage}>
              <button type="submit">Again</button>
            </ActionForm>
          </>,
        );
      });
    }
    const again = () =>
      [...container.querySelectorAll('button')].find((button) => button.textContent === 'Again')!;
    /** A click on its button; true when the form would have been sent. */
    function clickAgain(): boolean {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
      again().dispatchEvent(event);
      return !event.defaultPrevented;
    }

    it('does not ask when nothing changed', async () => {
      await renderLeaving();
      expect(clickAgain()).toBe(true);
      expect(confirm).not.toHaveBeenCalled();
    });

    it('asks with changes, stops the form if refused and sends it if the person agrees', async () => {
      await renderLeaving();
      await type('changed');
      confirm.mockReturnValue(false);
      expect(clickAgain()).toBe(false);
      expect(confirm).toHaveBeenCalledWith('Unsaved changes. Leave?');
      confirm.mockReturnValue(true);
      expect(clickAgain()).toBe(true);
      expect(confirm).toHaveBeenCalledTimes(2);
      // After a yes the page is as good as left: no second question, not even on the tab.
      expect(clickAgain()).toBe(true);
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(unload()).toBe(false);
    });

    it('does not ask for a form that stays on the page', async () => {
      await renderLeaving(false);
      await type('changed');
      expect(clickAgain()).toBe(true);
      expect(confirm).not.toHaveBeenCalled();
    });
  });
});
