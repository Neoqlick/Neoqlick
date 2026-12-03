import { z } from 'zod';
import { PLACE_COUNTRIES } from '../../common/countries.js';

export const MAX_CITY_IMPORT = 500;

export const addCitySchema = z.object({
  countryCode: z.enum(PLACE_COUNTRIES),
  name: z.string().trim().min(2).max(120),
});
export type AddCityInput = z.infer<typeof addCitySchema>;

export const importCitiesSchema = z.object({
  items: z.array(addCitySchema).min(1).max(MAX_CITY_IMPORT),
});
export type ImportCitiesInput = z.infer<typeof importCitiesSchema>;

export const cityParamSchema = z.object({ id: z.string().regex(/^[A-Z]{2}-[a-z0-9-]{1,80}$/) });
export type CityParam = z.infer<typeof cityParamSchema>;
