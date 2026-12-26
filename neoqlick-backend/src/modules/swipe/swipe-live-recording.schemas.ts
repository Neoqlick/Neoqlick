import { z } from 'zod';

/** `?after=` of the host's archive (the last id of the page before) and `?download=1` of the file. */
export const recordingsQuerySchema = z.object({ after: z.uuid().optional() });
export type RecordingsQuery = z.infer<typeof recordingsQuerySchema>;

export const recordingFileQuerySchema = z.object({ download: z.enum(['1']).optional() });
export type RecordingFileQuery = z.infer<typeof recordingFileQuerySchema>;
