import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const schema = readFileSync(
  join(import.meta.dirname, '..', '..', '..', 'prisma', 'schema.prisma'),
  'utf8',
);

/** The `{ ... }` body of a model or enum. */
function body(kind: 'model' | 'enum', name: string): string {
  const start = schema.indexOf(`${kind} ${name} {`);
  expect(start).toBeGreaterThan(-1);
  return schema.slice(start, schema.indexOf('\n}', start));
}

/** Field name and type of each line of a model, without comments, attributes and blank lines. */
function fields(name: string): Array<[string, string]> {
  return body('model', name)
    .split('\n')
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('//') && !line.startsWith('@@'))
    .map((line) => {
      const [field, type] = line.split(/\s+/);
      return [field!, type!];
    });
}

describe('the call log holds who, when and how long, and nothing else', () => {
  it('has exactly the columns of the spec: no name, text, media, address, device or quality figure', () => {
    expect(fields('AdultCall').map(([name]) => name)).toEqual([
      'id',
      'app',
      'callerId',
      'calleeId',
      'tieId',
      'state',
      'endReason',
      'endedBy',
      'createdAt',
      'ringExpiresAt',
      'answeredAt',
      'endedAt',
      'callerClosedAt',
      'expiresAt',
      'caller',
      'callee',
    ]);
  });

  it('has no column that could hold media or free content, and a retention date', () => {
    const types = fields('AdultCall').map(([, type]) => type.replace('?', ''));
    expect(types).not.toContain('Json');
    expect(types).not.toContain('Bytes');
    expect(types).not.toContain('Int');
    expect(types).not.toContain('Float');
    // The only strings are ids (uuid columns), never text.
    const strings = fields('AdultCall')
      .filter(([, type]) => type === 'String')
      .map(([name]) => name);
    expect(strings).toEqual(['id', 'callerId', 'calleeId', 'tieId']);
    expect(body('model', 'AdultCall').match(/@db\.Uuid/g)).toHaveLength(4);
    expect(fields('AdultCall').map(([name]) => name)).toContain('expiresAt');
  });

  it('keeps the tie as a plain id (no relation), so the log outlives a deleted match or conversation', () => {
    expect(body('model', 'AdultCall')).not.toMatch(/@relation\([^)]*tieId/);
  });

  it('deletes the rows of an account with the account, as either party', () => {
    const text = body('model', 'AdultCall');
    expect(text).toMatch(/@relation\("AdultCallCaller"[^\n]*onDelete: Cascade/);
    expect(text).toMatch(/@relation\("AdultCallCallee"[^\n]*onDelete: Cascade/);
  });

  it('has the end reasons of the spec', () => {
    const values = body('enum', 'AdultCallEnd')
      .split('\n')
      .slice(1)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('//'));
    expect(values).toEqual([
      'DECLINED',
      'CANCELLED',
      'MISSED',
      'NOT_RUNG',
      'BLOCKED',
      'SUSPENDED',
      'TIE_ENDED',
      'HANGUP',
      'DROPPED',
      'LIMIT',
      'FAILED',
    ]);
  });

  it('gives the two report tables a call id (no foreign key) and a copy of the facts', () => {
    for (const model of ['SwipeReport', 'CruisingReport']) {
      const names = fields(model);
      expect(names).toContainEqual(['callId', 'String?']);
      expect(names).toContainEqual(['callInfo', 'Json?']);
      expect(body('model', model)).not.toMatch(/@relation\([^)]*callId/);
    }
  });

  it('gives each profile the callee switch, on by default', () => {
    for (const model of ['SwipeProfile', 'CruisingProfile']) {
      expect(body('model', model)).toMatch(/callsOn\s+Boolean\s+@default\(true\)/);
    }
  });
});
