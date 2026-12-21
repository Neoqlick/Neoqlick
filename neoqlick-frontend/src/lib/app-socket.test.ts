import { describe, expect, it } from 'vitest';
import { appSocketPath } from './app-socket';
import { isShellHost } from './hosts';

describe('where an app’s page opens its WebSocket', () => {
  it.each([
    ['videochat', 'videochat.neoqlick.com', '/ws'],
    ['swipe', 'swipe.neoqlick.com', '/ws'],
    ['videochat', 'app.neoqlick.com', '/videochat/ws'],
    ['swipe', 'app.neoqlick.com', '/swipe/ws'],
    // No page of an app is served there; the path is the one it always was.
    ['videochat', 'neoqlick.com', '/ws'],
    ['videochat', 'account.neoqlick.com', '/ws'],
    ['videochat', 'admin.neoqlick.com', '/ws'],
    ['videochat', '127.0.0.1:3000', '/ws'],
  ] as const)('%s on %s: %s', (app, host, path) => {
    expect(appSocketPath(app, !isShellHost(host))).toBe(path);
  });
});
