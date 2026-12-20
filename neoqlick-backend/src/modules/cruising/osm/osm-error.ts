/** Why a run failed: a short code that is stored in the run (no stack, no path). */
export const OSM_RUN_ERRORS = [
  'DOWNLOAD',
  'TIMEOUT',
  'BAD_FILE',
  'OSMIUM',
  'DISK',
  'SHRUNK',
  'RESTART',
  'INTERNAL',
] as const;
export type OsmRunErrorCode = (typeof OSM_RUN_ERRORS)[number];

export class OsmRunError extends Error {
  constructor(
    readonly code: OsmRunErrorCode,
    detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'OsmRunError';
  }
}
