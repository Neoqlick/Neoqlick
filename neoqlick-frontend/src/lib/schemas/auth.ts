import { z } from 'zod';
import { birthDateProblem, normalizeUsername, USERNAME } from '../account-profile';

export const loginSchema = z.object({
  email: z.string().trim().min(1, 'required').pipe(z.email('email')),
  password: z.string().min(1, 'required').max(256, 'tooLong'),
});

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'required').max(256, 'tooLong'),
    newPassword: z.string().min(12, 'password').max(256, 'tooLong'),
    confirmPassword: z.string(),
  })
  .refine((value) => value.newPassword === value.confirmPassword, {
    path: ['confirmPassword'],
    message: 'passwordMismatch',
  });

export const forgotPasswordSchema = z.object({
  email: z.string().trim().min(1, 'required').pipe(z.email('email')),
});

export const resetPasswordSchema = z
  .object({
    newPassword: z.string().min(12, 'password').max(256, 'tooLong'),
    confirmPassword: z.string(),
  })
  .refine((value) => value.newPassword === value.confirmPassword, {
    path: ['confirmPassword'],
    message: 'passwordMismatch',
  });

/** The username field: normalised, then Cruising's pattern (one name for the three apps). */
export const usernameSchema = z
  .string()
  .transform(normalizeUsername)
  .pipe(z.string().min(1, 'required').regex(USERNAME, 'username'));

/** A date of birth field (YYYY-MM-DD): required, a real date, 18 or older. */
export const birthDateSchema = z.string().superRefine((value, context) => {
  const problem = birthDateProblem(value);
  if (!problem) return;
  context.addIssue({
    code: 'custom',
    message: problem === 'underage' ? 'adult' : problem === 'required' ? 'required' : 'birthDate',
  });
});

/** The sign-up form (architecture 5.5): username, date of birth, email and password. */
export const registerSchema = z
  .object({
    username: usernameSchema,
    birthDate: birthDateSchema,
    email: z.string().trim().min(1, 'required').pipe(z.email('email')),
    password: z.string().min(12, 'password').max(256, 'tooLong'),
    confirmPassword: z.string(),
    acceptPrivacy: z.literal(true, 'privacy'),
    acceptTerms: z.literal(true, 'terms'),
  })
  .refine((value) => value.password === value.confirmPassword, {
    path: ['confirmPassword'],
    message: 'passwordMismatch',
  });
