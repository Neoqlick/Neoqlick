/** Why the overlay could not be sent when Share drew it: the editor says so until something changes. */
export type OverlayNote = { kind: 'over' | 'tooBig' | 'failed'; elements: readonly unknown[] };
