import { z } from 'zod';

export const ipcChannels = {
  listProviders: 'providers:list',
  saveProvider: 'providers:save',
  deleteProvider: 'providers:delete',
  setProviderEnabled: 'providers:set-enabled',
  selectProvider: 'providers:select',
  listModels: 'providers:list-models',
  testSpeechCapability: 'providers:test-speech-capability',
} as const;

export const providerKindSchema = z.enum([
  'google',
  'groq',
  'openrouter',
  'openai',
  'anthropic',
  'custom',
]);

export const providerModelSchema = z.object({
  id: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(200).optional(),
  contextWindow: z.number().int().positive().max(100_000_000).optional(),
});

export const providerModelsSchema = z.array(providerModelSchema).max(1_000);

export const speechCapabilityKeySchema = z.enum([
  'speech-to-text',
  'text-to-speech',
]);

export const speechParameterValueSchema = z.union([
  z.string().max(4_000),
  z.number().refine(Number.isFinite, 'Parameter numbers must be finite.'),
  z.boolean(),
]);

export const speechRequestParametersSchema = z
  .record(
    z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/),
    speechParameterValueSchema,
  )
  .refine((parameters) => Object.keys(parameters).length <= 32);

export const audioCapabilitySchema = z
  .object({
    enabled: z.boolean(),
    model: z.string().trim().max(200),
    endpoint: z.string().trim().max(2048).optional(),
    parameters: speechRequestParametersSchema.default({}),
  })
  .superRefine((capability, context) => {
    if (capability.enabled && !capability.model.trim()) {
      context.addIssue({
        code: 'custom',
        message:
          'A model identifier is required for an enabled speech capability.',
        path: ['model'],
      });
    }
  });

export const providerCapabilitiesSchema = z.preprocess(
  (value) => {
    if (value === undefined) return defaultProviderCapabilities();
    if (typeof value !== 'object' || value === null) return value;
    const record = value as Record<string, unknown>;
    return {
      chat: 'chat' in record ? record.chat : true,
      speechToText:
        'speechToText' in record
          ? record.speechToText
          : { enabled: false, model: '', parameters: {} },
      textToSpeech:
        'textToSpeech' in record
          ? record.textToSpeech
          : { enabled: false, model: '', parameters: {} },
    };
  },
  z.object({
    chat: z.boolean(),
    speechToText: audioCapabilitySchema,
    textToSpeech: audioCapabilitySchema,
  }),
);

export function defaultProviderCapabilities() {
  return {
    chat: true,
    speechToText: { enabled: false, model: '', parameters: {} },
    textToSpeech: { enabled: false, model: '', parameters: {} },
  };
}

export const providerSchema = z.object({
  id: z.string().uuid(),
  kind: providerKindSchema,
  name: z.string(),
  model: z.string(),
  baseUrl: z.string().optional(),
  enabled: z.boolean(),
  allowPrivateNetwork: z.boolean(),
  hasApiKey: z.boolean(),
  hasCustomHeaders: z.boolean(),
  models: providerModelsSchema.default([]),
  capabilities: providerCapabilitiesSchema,
});

export const providerSettingsSchema = z.object({
  providers: z.array(providerSchema),
  selectedProviderId: z.string().uuid().nullable(),
});

const customHeadersSchema = z
  .record(z.string().max(128), z.string().max(2048))
  .refine((headers) => Object.keys(headers).length <= 32);

export const saveProviderInputSchema = z.object({
  id: z.string().uuid().optional(),
  kind: providerKindSchema,
  name: z.string().trim().min(1).max(80),
  model: z.string().trim().min(1).max(200),
  baseUrl: z.string().trim().max(2048).optional(),
  apiKey: z.string().max(4096).optional(),
  enabled: z.boolean(),
  allowPrivateNetwork: z.boolean(),
  customHeaders: customHeadersSchema.optional(),
  capabilities: providerCapabilitiesSchema.optional(),
});

export const listProviderModelsInputSchema = z.object({
  providerId: z.string().uuid().optional(),
  kind: providerKindSchema,
  baseUrl: z.string().trim().max(2048).optional(),
  apiKey: z.string().max(4096).optional(),
  allowPrivateNetwork: z.boolean(),
  customHeaders: customHeadersSchema.optional(),
});

export const testSpeechCapabilityInputSchema = z.object({
  providerId: z.string().uuid().optional(),
  capability: speechCapabilityKeySchema,
  kind: providerKindSchema,
  baseUrl: z.string().trim().max(2048).optional(),
  apiKey: z.string().max(4096).optional(),
  allowPrivateNetwork: z.boolean(),
  customHeaders: customHeadersSchema.optional(),
  enabled: z.boolean(),
  model: z.string().trim().max(200),
  endpoint: z.string().trim().max(2048).optional(),
  parameters: speechRequestParametersSchema.default({}),
});

export const speechConnectionTestResultSchema = z.object({
  capability: speechCapabilityKeySchema,
  ok: z.boolean(),
  message: z.string().min(1).max(2_000),
});

export const providerModelsResultSchema = z.object({
  models: providerModelsSchema,
});

export const providerIdInputSchema = z.object({
  providerId: z.string().uuid(),
});

export const setProviderEnabledInputSchema = providerIdInputSchema.extend({
  enabled: z.boolean(),
});

export const selectProviderInputSchema = z.object({
  providerId: z.string().uuid().nullable(),
});

export const storedProviderSchema = z.object({
  id: z.string().uuid(),
  kind: providerKindSchema,
  name: z.string(),
  model: z.string(),
  baseUrl: z.string().optional(),
  apiKey: z.string(),
  enabled: z.boolean(),
  allowPrivateNetwork: z.boolean(),
  customHeaders: customHeadersSchema,
  models: providerModelsSchema.default([]),
  capabilities: providerCapabilitiesSchema,
});

export const storedProviderSettingsSchema = z.object({
  providers: z.array(storedProviderSchema),
  selectedProviderId: z.string().uuid().nullable(),
});

export type ProviderKind = z.infer<typeof providerKindSchema>;
export type ProviderModel = z.infer<typeof providerModelSchema>;
export type SpeechCapabilityKey = z.infer<typeof speechCapabilityKeySchema>;
export type SpeechParameterValue = z.infer<typeof speechParameterValueSchema>;
export type SpeechRequestParameters = z.infer<
  typeof speechRequestParametersSchema
>;
export type AudioCapabilityConfig = z.infer<typeof audioCapabilitySchema>;
export type ProviderCapabilities = z.infer<typeof providerCapabilitiesSchema>;
export type Provider = z.infer<typeof providerSchema>;
export type ProviderSettings = z.infer<typeof providerSettingsSchema>;
export type SaveProviderInput = z.infer<typeof saveProviderInputSchema>;
export type ListProviderModelsInput = z.infer<
  typeof listProviderModelsInputSchema
>;
export type TestSpeechCapabilityInput = z.infer<
  typeof testSpeechCapabilityInputSchema
>;
export type SpeechConnectionTestResult = z.infer<
  typeof speechConnectionTestResultSchema
>;
export type ProviderModelsResult = z.infer<typeof providerModelsResultSchema>;
export type StoredProvider = z.infer<typeof storedProviderSchema>;
