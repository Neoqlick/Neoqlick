import { z } from 'zod';

/** The multipart fields sent with a Flash: both ticks, how it is opened and who may open it. */
export const publishFlashSchema = z.object({
  /** The photo consent of 6.2: only I appear, I am 18+, I took it, I want it here. */
  consent: z.literal('true'),
  /** "I know that anyone who sees it can take a screenshot." */
  ackScreenshots: z.literal('true'),
  viewMode: z.enum(['WINDOW', 'ONCE']),
  audience: z.enum(['DECK', 'MATCHES']),
});
export type PublishFlashInput = z.infer<typeof publishFlashSchema>;
