import { describe, expect, it } from 'vitest';
import { INDEXNOW_FILE_SOURCE, INDEXNOW_KEY_PATTERN } from '@/lib/indexnow-source';
import { indexNowKey, indexNowKeyFile } from '@/lib/indexnow-key';

const KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

describe('indexNowKey', () => {
  it('is the variable when it is a key, and nothing when unset, empty or not a key', () => {
    expect(indexNowKey(KEY)).toBe(KEY);
    expect(indexNowKey(` ${KEY}\n`)).toBe(KEY);
    for (const bad of [
      undefined,
      '',
      '   ',
      'abc',
      'g'.repeat(32),
      'a'.repeat(129),
      `${KEY}.txt`,
    ]) {
      expect(indexNowKey(bad), String(bad)).toBeUndefined();
    }
  });
});

describe('indexNowKeyFile', () => {
  it("serves the key, and only the key, on Cruising's host", () => {
    expect(indexNowKeyFile(`${KEY}.txt`, 'cruising.neoqlick.com', KEY)).toBe(KEY);
    expect(indexNowKeyFile(`${KEY}.txt`, 'cruising.neoqlick.localhost:3000', KEY)).toBe(KEY);
  });

  it('is a 404 (null) when no key is set', () => {
    expect(indexNowKeyFile(`${KEY}.txt`, 'cruising.neoqlick.com', undefined)).toBeNull();
    expect(indexNowKeyFile('abcdef12.txt', 'cruising.neoqlick.com', undefined)).toBeNull();
  });

  it('is a 404 for any other name, case or extension', () => {
    for (const file of [
      'abcdef12.txt',
      `${KEY}`,
      `${KEY}.xml`,
      `${KEY.toUpperCase()}.txt`,
      '.txt',
    ]) {
      expect(indexNowKeyFile(file, 'cruising.neoqlick.com', KEY), file).toBeNull();
    }
  });

  it('is a 404 on a host that has no addresses to send', () => {
    for (const host of ['neoqlick.com', 'swipe.neoqlick.com', 'videochat.neoqlick.com', null]) {
      expect(indexNowKeyFile(`${KEY}.txt`, host, KEY), String(host)).toBeNull();
    }
  });
});

describe('the rewrite', () => {
  const pattern = /^\/:file\((.+)\)$/.exec(INDEXNOW_FILE_SOURCE)![1]!;
  const matches = (name: string) => new RegExp(`^${pattern}$`).test(name);

  it('matches key-shaped text files and no page, language, file of the site or username', () => {
    expect(matches(`${KEY}.txt`)).toBe(true);
    expect(matches('abcdef12.txt')).toBe(true);
    for (const name of ['robots.txt', 'sitemap.xml', 'en', 'abc.txt', 'favicon.ico', `${KEY}`]) {
      expect(matches(name), name).toBe(false);
    }
  });

  it('agrees with the key rule on what a key is', () => {
    for (const key of [KEY, 'abcdef12', 'F'.repeat(128), 'a'.repeat(7), 'a'.repeat(129)]) {
      expect(matches(`${key}.txt`), key).toBe(INDEXNOW_KEY_PATTERN.test(key));
    }
  });
});
