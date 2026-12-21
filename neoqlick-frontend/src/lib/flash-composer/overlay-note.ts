/**
 * Why the overlay could not be sent when Share drew it: the editor says so until something changes.
 * `edit` is the picture as it was (the object the editor holds), so a new edit makes the note stale.
 */
export type OverlayNote = { kind: 'over' | 'tooBig' | 'failed'; edit: unknown };
