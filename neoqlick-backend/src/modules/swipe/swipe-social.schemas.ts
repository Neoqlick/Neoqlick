import { z } from 'zod';
import { PLACE_COUNTRIES } from '../../common/countries.js';
import { SOCIAL_FEATURES, SOCIAL_STAGES } from './swipe-social.rules.js';

export const MAX_CITY_IMPORT = 500;

export const socialFeatureSchema = z.enum(SOCIAL_FEATURES);
export const socialStageSchema = z.enum(SOCIAL_STAGES);

export const setSwitchSchema = z.object({
  feature: socialFeatureSchema,
  stage: socialStageSchema,
});
export type SetSwitchInput = z.infer<typeof setSwitchSchema>;

export const invitesQuerySchema = z.object({ feature: socialFeatureSchema.optional() });
export type InvitesQuery = z.infer<typeof invitesQuerySchema>;

/** The person is named by account id or by email, one of them. */
export const addInviteSchema = z
  .object({
    feature: socialFeatureSchema,
    userId: z.uuid().optional(),
    email: z.email().trim().toLowerCase().max(254).optional(),
  })
  .refine((value) => (value.userId === undefined) !== (value.email === undefined), {
    message: 'Send userId or email, not both',
  });
export type AddInviteInput = z.infer<typeof addInviteSchema>;

export const inviteParamSchema = z.object({ feature: socialFeatureSchema, userId: z.uuid() });
export type InviteParam = z.infer<typeof inviteParamSchema>;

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

export const setCityStageSchema = z.object({ stage: socialStageSchema });
export type SetCityStageInput = z.infer<typeof setCityStageSchema>;
