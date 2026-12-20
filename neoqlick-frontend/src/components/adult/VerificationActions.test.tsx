// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VERIFICATION_CONSENT_VERSION } from '@/lib/verification';
import { VerificationActions, type VerificationLabels } from './VerificationActions';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', async (original) => ({
  ...(await original<object>()),
  useRouter: () => ({ refresh }),
}));
vi.mock('@/components/swipe/compress', () => ({
  compressPhoto: async (file: File) => new File(['s'], `small-${file.name}`, { type: file.type }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const labels: VerificationLabels = {
  pick: 'Choose',
  consent: 'I consent',
  preview: 'Preview',
  send: 'Send',
  sending: 'Sending',
  sent: 'Sent',
  withdraw: 'Withdraw',
  withdrawConfirm: 'Sure?',
  withdrawn: 'Withdrawn',
  notImage: 'Not an image',
  error: 'Error',
};

describe('VerificationActions on the server (before the page hydrates)', () => {
  it('renders the picker disabled, so a file chosen too early is never lost', () => {
    const html = renderToStaticMarkup(
      <VerificationActions
        canSend
        canWithdraw={false}
        send={async () => ({ ok: true })}
        withdraw={async () => ({ ok: true })}
        labels={labels}
      />,
    );
    expect(html).toMatch(/<input[^>]*type="file"[^>]*disabled/);
  });
});

describe('VerificationActions', () => {
  let container: HTMLDivElement;
  let root: Root;
  const send = vi.fn<(form: FormData) => Promise<{ ok: true } | { ok: false; message: string }>>();
  const withdraw = vi.fn<() => Promise<{ ok: true } | { ok: false; message: string }>>();

  async function mount(canSend: boolean, canWithdraw: boolean) {
    await act(async () => {
      root.render(
        <VerificationActions
          canSend={canSend}
          canWithdraw={canWithdraw}
          send={send}
          withdraw={withdraw}
          labels={labels}
        />,
      );
    });
  }
  const picker = () => container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const tick = () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  const button = (text: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent === text)!;

  async function choose() {
    Object.defineProperty(picker(), 'files', {
      configurable: true,
      value: [new File(['x'], 'me.webp', { type: 'image/webp' })],
    });
    await act(async () => {
      picker().dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  async function agree() {
    await act(async () => tick().click());
  }

  beforeEach(() => {
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} });
    refresh.mockReset();
    send.mockReset();
    withdraw.mockReset();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('enables the picker once the page runs', async () => {
    await mount(true, false);
    expect(picker().disabled).toBe(false);
  });

  it('carries the version of the consent text on the tick', async () => {
    await mount(true, false);
    expect(tick().dataset.consentVersion).toBe(VERIFICATION_CONSENT_VERSION);
  });

  it('sends only with a photo and the tick, and sends the tick', async () => {
    send.mockResolvedValue({ ok: true });
    await mount(true, false);
    expect(button('Send').disabled).toBe(true);
    await choose();
    expect(button('Send').disabled).toBe(true);
    await agree();
    expect(button('Send').disabled).toBe(false);
    await act(async () => button('Send').click());
    expect(send).toHaveBeenCalledTimes(1);
    const form = send.mock.calls[0]![0];
    expect(form.get('consent')).toBe('on');
    expect((form.get('file') as File).name).toBe('small-me.webp');
    expect(container.querySelector('output')?.textContent).toBe('Sent');
    expect(refresh).toHaveBeenCalledTimes(1);
    // The form is empty again: a second photo needs a new choice and a new tick.
    expect(tick().checked).toBe(false);
    expect(button('Send').disabled).toBe(true);
  });

  it('says why a photo was refused and keeps what was chosen', async () => {
    send.mockResolvedValue({ ok: false, message: 'Refused' });
    await mount(true, false);
    await choose();
    await agree();
    await act(async () => button('Send').click());
    expect(container.querySelector('output')?.textContent).toBe('Refused');
    expect(tick().checked).toBe(true);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('shows no form while the photo waits or the badge is on, only the withdraw button', async () => {
    await mount(false, true);
    expect(container.querySelector('input')).toBeNull();
    expect(button('Withdraw')).toBeDefined();
  });

  it('shows no withdraw button when there is nothing to withdraw', async () => {
    await mount(true, false);
    expect(container.textContent).not.toContain('Withdraw');
  });

  it('withdraws only after the member confirms', async () => {
    withdraw.mockResolvedValue({ ok: true });
    await mount(false, true);
    const confirm = vi.fn<() => boolean>(() => false);
    vi.stubGlobal('confirm', confirm);
    window.confirm = confirm;
    await act(async () => button('Withdraw').click());
    expect(confirm).toHaveBeenCalledWith('Sure?');
    expect(withdraw).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await act(async () => button('Withdraw').click());
    expect(withdraw).toHaveBeenCalledTimes(1);
    expect(container.querySelector('output')?.textContent).toBe('Withdrawn');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('says why a withdrawal failed and does not refresh', async () => {
    withdraw.mockResolvedValue({ ok: false, message: 'Down' });
    await mount(false, true);
    window.confirm = vi.fn(() => true);
    await act(async () => button('Withdraw').click());
    expect(container.querySelector('output')?.textContent).toBe('Down');
    expect(refresh).not.toHaveBeenCalled();
  });
});
