import { describe, expect, it } from 'vitest';
import { liveWsClientMessageSchema } from './swipe-live.schemas.js';
import { reportSchema } from './swipe.schemas.js';

const ID = '11111111-1111-4111-8111-111111111111';
const parse = (message: unknown) => liveWsClientMessageSchema.safeParse(message).success;

describe('the messages of protocol 4 and their sizes', () => {
  it('a kick takes exactly one of viewerId and commentId, and the block flag stays optional', () => {
    expect(parse({ type: 'kick', viewerId: ID })).toBe(true);
    expect(parse({ type: 'kick', commentId: ID })).toBe(true);
    expect(parse({ type: 'kick', commentId: ID, block: true })).toBe(true);
    expect(parse({ type: 'kick' })).toBe(false);
    expect(parse({ type: 'kick', viewerId: ID, commentId: ID })).toBe(false);
    expect(parse({ type: 'kick', viewerId: 'not-an-id' })).toBe(false);
  });

  it('a question is 1 to 200 characters, trimmed', () => {
    expect(parse({ type: 'question', text: 'a' })).toBe(true);
    expect(parse({ type: 'question', text: 'a'.repeat(200) })).toBe(true);
    expect(parse({ type: 'question', text: 'a'.repeat(201) })).toBe(false);
    expect(parse({ type: 'question', text: '   ' })).toBe(false);
    expect(parse({ type: 'question' })).toBe(false);
  });

  it('question-show, question-done and moderator carry ids and a flag', () => {
    expect(parse({ type: 'question-show', id: ID })).toBe(true);
    expect(parse({ type: 'question-done', id: ID })).toBe(true);
    expect(parse({ type: 'question-show', id: 'x' })).toBe(false);
    expect(parse({ type: 'moderator', viewerId: ID, on: true })).toBe(true);
    expect(parse({ type: 'moderator', viewerId: ID })).toBe(false);
    expect(parse({ type: 'moderator', viewerId: 'x', on: false })).toBe(false);
  });

  it('a report names a comment only with its Live', () => {
    expect(reportSchema.safeParse({ liveId: ID, commentId: ID, reason: 'OTHER' }).success).toBe(
      true,
    );
    expect(reportSchema.safeParse({ liveId: ID, reason: 'OTHER' }).success).toBe(true);
    expect(reportSchema.safeParse({ matchId: ID, commentId: ID, reason: 'OTHER' }).success).toBe(
      false,
    );
    expect(reportSchema.safeParse({ liveId: ID, commentId: 'x', reason: 'OTHER' }).success).toBe(
      false,
    );
  });
});
