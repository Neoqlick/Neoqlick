// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => 'en',
}));

import { GroupCall, type GroupEvent } from './GroupCall';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let handler: ((event: GroupEvent) => void) | null;
const send = vi.fn<(message: object) => boolean>();

const noTranslation = {
  supported: false,
  on: false,
  setOn: () => undefined,
  translate: async () => null,
};

async function open() {
  await act(async () => {
    root.render(
      <GroupCall
        group={{ groupId: 'g', self: 's', members: [] }}
        send={send}
        subscribe={(next) => {
          handler = next;
          return () => {
            handler = null;
          };
        }}
        stream={null}
        iceServers={[]}
        translation={noTranslation}
        micOn
        camOn
        onToggleMic={() => undefined}
        onToggleCam={() => undefined}
        onLeave={() => undefined}
        mirror={false}
      />,
    );
  });
  await act(async () =>
    handler?.({
      type: 'group-joined',
      member: {
        memberId: 'm1',
        profile: { nickname: 'Ana', gender: null, country: null, language: null },
      },
    }),
  );
  await act(async () => {
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'report')?.click();
  });
}

const submit = () =>
  act(async () => {
    host
      .querySelector('dialog form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });

const text = () => host.querySelector('dialog')?.textContent ?? '';
const submitButton = () =>
  [...host.querySelectorAll('dialog button')].find((b) => b.textContent === 'reportSend') as
    HTMLButtonElement | undefined;

beforeEach(() => {
  send.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('the group report dialog', () => {
  it('stays with a message when the socket is closed, and sends nothing', async () => {
    send.mockReturnValue(false);
    await open();
    await submit();
    expect(text()).toContain('reportNotSent');
    expect(submitButton()?.disabled).toBe(false);
  });

  it('waits for the answer once sent, and shows why when it is refused', async () => {
    send.mockReturnValue(true);
    await open();
    await submit();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'group-report', memberId: 'm1' }),
    );
    expect(submitButton()?.disabled).toBe(true);
    await act(async () => handler?.({ type: 'error', code: 'rate-limited' }));
    expect(text()).toContain('reportNotSent');
    expect(text()).toContain('rateLimited');
    expect(submitButton()?.disabled).toBe(false);
  });
});
