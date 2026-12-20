import { describe, expect, it } from 'vitest';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import it_ from './it.json';
import pt from './pt.json';

const languages = { en, es, fr, de, it: it_, pt };

describe('validation copy in the six languages', () => {
  it.each(Object.entries(languages))(
    '%s: a short password’s message does not repeat the rule the hint states',
    (_name, messages) => {
      expect(messages.Validation.password).not.toMatch(/12/);
      expect(messages.Register.passwordHint).toMatch(/12/);
    },
  );

  it.each(Object.entries(languages))(
    '%s: the specific messages exist and differ from the generic one',
    (_n, m) => {
      for (const key of [
        'emailRequired',
        'passwordRequired',
        'birthDateRequired',
        'usernameRequired',
      ] as const) {
        expect(m.Validation[key]).toBeTruthy();
        expect(m.Validation[key]).not.toBe(m.Validation.required);
      }
    },
  );

  it.each(Object.entries(languages))(
    '%s: the file input and the error count have words',
    (_n, m) => {
      expect(m.Common.chooseFile).toBeTruthy();
      expect(m.Common.noFileChosen).toBeTruthy();
      expect(m.Common.moreInfo).toBeTruthy();
      expect(m.Common.formErrors).toContain('plural');
    },
  );
});
