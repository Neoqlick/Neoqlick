import { z } from 'zod';

export const requiredString = (max = 200) =>
  z.string().trim().min(1, 'required').max(max, 'tooLong');
