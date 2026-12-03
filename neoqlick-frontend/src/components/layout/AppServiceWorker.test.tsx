// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppServiceWorker } from './AppServiceWorker';

let container: HTMLDivElement;
let root: Root;
let register: ReturnType<typeof vi.fn>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  register = vi.fn().mockResolvedValue({});
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register },
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllEnvs();
});

describe('AppServiceWorker', () => {
  it.each(['/swipe-sw.js', '/videochat-sw.js'] as const)(
    'registers %s as soon as the app opens, with no push involved',
    async (script) => {
      vi.stubEnv('NODE_ENV', 'production');
      await act(async () => {
        root.render(<AppServiceWorker script={script} />);
      });
      expect(register).toHaveBeenCalledWith(script, { scope: '/' });
      expect(container.innerHTML).toBe('');
    },
  );

  it('does not register in development, where cached files would hide hot reloads', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    await act(async () => {
      root.render(<AppServiceWorker script="/swipe-sw.js" />);
    });
    expect(register).not.toHaveBeenCalled();
  });

  it('a browser that refuses the worker leaves the app working', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    register.mockRejectedValue(new Error('private window'));
    await act(async () => {
      root.render(<AppServiceWorker script="/videochat-sw.js" />);
    });
    expect(register).toHaveBeenCalledTimes(1);
  });
});
