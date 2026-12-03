import { z } from 'zod';

export const searchProviderChannels = {
  get: 'search-provider:get',
  save: 'search-provider:save',
} as const;

const customHeadersSchema = z
  .record(z.string().max(128), z.string().max(2048))
  .refine((headers) => Object.keys(headers).length <= 32);

export const searchProviderSettingsSchema = z.object({
  url: z.string().nullable(),
  enabled: z.boolean(),
  allowPrivateNetwork: z.boolean(),
  hasCustomHeaders: z.boolean(),
});

export const saveSearchProviderInputSchema = z.object({
  url: z.string().trim().min(1).max(2048),
  enabled: z.boolean(),
  allowPrivateNetwork: z.boolean(),
  customHeaders: customHeadersSchema.optional(),
});

export const storedSearchProviderSchema = z.object({
  url: z.string().min(1).max(2048),
  enabled: z.boolean(),
  allowPrivateNetwork: z.boolean(),
  customHeaders: customHeadersSchema,
});

export type SearchProviderSettings = z.infer<
  typeof searchProviderSettingsSchema
>;
export type SaveSearchProviderInput = z.infer<
  typeof saveSearchProviderInputSchema
>;
export type StoredSearchProvider = z.infer<typeof storedSearchProviderSchema>;
