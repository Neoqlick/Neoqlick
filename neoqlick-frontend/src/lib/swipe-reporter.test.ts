import { describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { reporterLine } from './swipe-reporter';

const person = { id: 'u1', name: 'Real Name', email: 'a@example.com', nickname: null };

describe('reporterLine', () => {
  it('is null when the reporter account is deleted', () => {
    expect(reporterLine(null)).toBeNull();
  });
  it('shows the nickname and email, falling back to the name', () => {
    expect(reporterLine({ ...person, nickname: 'nick' })).toBe('nick · a@example.com');
    expect(reporterLine(person)).toBe('Real Name · a@example.com');
  });
  it('has the deleted-account text in English and Spanish', () => {
    expect(en.AdminSwipe.reporterDeleted).toBeTruthy();
    expect(es.AdminSwipe.reporterDeleted).toBeTruthy();
  });
});
