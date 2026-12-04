import { z } from 'zod';
import { parseBbox } from './cruising.rules.js';

/**
 * What the website says about the map it is drawing: a city's box (`minLng,minLat,maxLng,maxLat`)
 * for `CityMap` and `HealthCentersMap`; none for the main map, which pans freely.
 */
export const mapTokenSchema = z.object({
  bbox: z
    .string()
    .max(100)
    .transform((value, ctx) => {
      const box = parseBbox(value);
      if (!box) {
        ctx.addIssue({
          code: 'custom',
          message:
            'bbox is minLng,minLat,maxLng,maxLat with minLng < maxLng, minLat < maxLat, longitudes -180..180 and latitudes -90..90',
        });
        return z.NEVER;
      }
      return box;
    })
    .optional(),
});
export type MapTokenInput = z.infer<typeof mapTokenSchema>;
