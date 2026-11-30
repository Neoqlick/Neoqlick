import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  completionApp,
  completionDestination,
  completionTarget,
  redirectToCompletion,
} from './account-complete';

const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`REDIRECT ${url}`);
  }),
);
vi.mock('next/navigation', () => ({ redirect }));

beforeEach(() => {
  redirect.mockClear();
});

describe('the completion page’s way back', () => {
  it('knows only the apps by name', () => {
    expect(completionApp('swipe')).toBe('swipe');
    expect(completionApp('admin')).toBeNull();
    expect(completionApp('https://evil.example')).toBeNull();
    expect(completionApp(undefined)).toBeNull();
  });

  it('goes back to the authorize step it interrupted, else the app, else home', () => {
    const authorize = '/es/authorize?client=swipe&state=abc';
    expect(completionTarget('es', 'swipe', authorize)).toEqual({ kind: 'path', path: authorize });
    expect(completionTarget('es', 'cruising', null)).toEqual({ kind: 'app', app: 'cruising' });
    expect(completionTarget('es', 'nope', undefined)).toEqual({ kind: 'home' });
  });

  it('never follows an address of another origin or locale', () => {
    for (const next of [
      'https://evil.example/es/x',
      '//evil.example',
      '/en/authorize',
      '/es/\\evil',
    ]) {
      expect(completionTarget('es', undefined, next)).toEqual({ kind: 'home' });
    }
    // An app is still honoured when `next` is refused.
    expect(completionTarget('es', 'videochat', '//evil.example')).toEqual({
      kind: 'app',
      app: 'videochat',
    });
  });

  it('leads to the account’s home, the app’s sign-in or a path of this host', () => {
    expect(completionDestination('es', { kind: 'path', path: '/es/authorize?x=1' })).toBe(
      '/es/authorize?x=1',
    );
    expect(completionDestination('es', { kind: 'home' })).toBe('/es');
    expect(completionDestination('fr', { kind: 'app', app: 'swipe' })).toBe(
      'https://swipe.neoqlick.com/en/login',
    );
    expect(completionDestination('fr', { kind: 'app', app: 'cruising' })).toBe(
      'https://cruising.neoqlick.com/fr/login',
    );
  });

  it('sends an app’s incomplete entry to the account host, naming the app', () => {
    expect(() => redirectToCompletion('es', 'videochat')).toThrow(
      'REDIRECT https://account.neoqlick.com/es/complete?app=videochat',
    );
  });
});
