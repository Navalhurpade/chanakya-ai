import { app, ipcMain, safeStorage, type IpcMainInvokeEvent } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  ipcChannels,
  defaultProviderCapabilities,
  listProviderModelsInputSchema,
  providerIdInputSchema,
  providerModelsResultSchema,
  providerSettingsSchema,
  saveProviderInputSchema,
  selectProviderInputSchema,
  setProviderEnabledInputSchema,
  speechConnectionTestResultSchema,
  storedProviderSettingsSchema,
  testSpeechCapabilityInputSchema,
  type AudioCapabilityConfig,
  type ProviderCapabilities,
  type ProviderSettings,
  type SpeechCapabilityKey,
} from '../shared/provider-contracts';
import { fetchProviderModels } from './provider-models';
import {
  createProviderSpeechAdapter,
  getProviderAudioCapability,
  testSpeechConnection,
  type SpeechToTextAdapter,
  type TextToSpeechAdapter,
} from './speech';
import { validateHttpEndpoint } from './url-validation';

const storageFile = () => path.join(app.getPath('userData'), 'providers.dat');
const emptySettings = {
  providers: [],
  selectedProviderId: null,
};

let writeQueue: Promise<void> = Promise.resolve();

export function assertTrustedSender(
  event: IpcMainInvokeEvent,
  isTrustedSender: (senderId: number) => boolean,
) {
  if (
    event.senderFrame !== event.sender.mainFrame ||
    !isTrustedSender(event.sender.id)
  ) {
    throw new Error('This window is not allowed to change provider settings.');
  }
}

export async function loadProviderForChat(providerId: string) {
  const settings = await loadStoredSettings();
  const provider = settings.providers.find((item) => item.id === providerId);
  if (!provider || !provider.enabled) {
    throw new Error('The selected provider is unavailable or disabled.');
  }
  if (provider.kind !== 'custom' && !provider.apiKey) {
    throw new Error('The selected provider does not have an API key.');
  }
  return provider;
}

export async function loadSpeechAdapterForProvider(
  providerId: string,
  capability: 'speech-to-text',
): Promise<SpeechToTextAdapter>;
export async function loadSpeechAdapterForProvider(
  providerId: string,
  capability: 'text-to-speech',
): Promise<TextToSpeechAdapter>;
export async function loadSpeechAdapterForProvider(
  providerId: string,
  capability: SpeechCapabilityKey,
): Promise<SpeechToTextAdapter | TextToSpeechAdapter>;
export async function loadSpeechAdapterForProvider(
  providerId: string,
  capability: SpeechCapabilityKey,
): Promise<SpeechToTextAdapter | TextToSpeechAdapter> {
  const settings = await loadStoredSettings();
  const provider = settings.providers.find((item) => item.id === providerId);
  if (!provider || !provider.enabled) {
    throw new Error('The selected provider is unavailable or disabled.');
  }
  if (provider.kind !== 'custom' && !provider.apiKey) {
    throw new Error('The selected provider does not have an API key.');
  }
  const audioCapability = getProviderAudioCapability(provider, capability);
  if (!audioCapability.enabled) {
    throw new Error(
      `${capability === 'speech-to-text' ? 'Speech-to-text' : 'Text-to-speech'} is not enabled for ${provider.name}. Configure it in the provider settings; chat completions will not be used for speech.`,
    );
  }
  return createProviderSpeechAdapter(provider, capability);
}

async function assertEncryptionAvailable() {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error(
      'Secure credential storage is unavailable on this device. Provider settings were not saved.',
    );
  }
}

async function loadStoredSettings() {
  await assertEncryptionAvailable();
  let serialized: string;
  try {
    serialized = await fs.readFile(storageFile(), 'utf8');
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return storedProviderSettingsSchema.parse(emptySettings);
    }
    throw error;
  }

  const file = z
    .object({ encrypted: z.string() })
    .parse(JSON.parse(serialized));
  const plaintext = (
    await safeStorage.decryptStringAsync(Buffer.from(file.encrypted, 'base64'))
  ).result;
  return storedProviderSettingsSchema.parse(JSON.parse(plaintext));
}

async function writeStoredSettings(
  settings: z.infer<typeof storedProviderSettingsSchema>,
) {
  await assertEncryptionAvailable();
  const encrypted = safeStorage
    .encryptString(JSON.stringify(settings))
    .toString('base64');
  const file = storageFile();
  const temporary = `${file}.tmp`;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(temporary, JSON.stringify({ encrypted }), {
    encoding: 'utf8',
    mode: 0o600,
  });
  await fs.rename(temporary, file);
}

function toPublicSettings(
  settings: z.infer<typeof storedProviderSettingsSchema>,
): ProviderSettings {
  const result = {
    providers: settings.providers.map(
      ({ apiKey, customHeaders, ...provider }) => ({
        ...provider,
        hasApiKey: apiKey.length > 0,
        hasCustomHeaders: Object.keys(customHeaders).length > 0,
      }),
    ),
    selectedProviderId: settings.selectedProviderId,
  };
  return providerSettingsSchema.parse(result);
}

function normalizeAudioCapability(
  capability: AudioCapabilityConfig,
  allowPrivateNetwork: boolean,
  endpointName: string,
): AudioCapabilityConfig {
  const endpoint = capability.endpoint?.trim();
  return {
    enabled: capability.enabled,
    model: capability.model.trim(),
    ...(endpoint
      ? {
          endpoint: validateHttpEndpoint(
            endpoint,
            allowPrivateNetwork,
            endpointName,
            false,
          ),
        }
      : {}),
    parameters: capability.parameters,
  };
}

function normalizeProviderCapabilities(
  capabilities: ProviderCapabilities,
  allowPrivateNetwork: boolean,
): ProviderCapabilities {
  return {
    chat: capabilities.chat,
    speechToText: normalizeAudioCapability(
      capabilities.speechToText,
      allowPrivateNetwork,
      'speech-to-text endpoint',
    ),
    textToSpeech: normalizeAudioCapability(
      capabilities.textToSpeech,
      allowPrivateNetwork,
      'text-to-speech endpoint',
    ),
  };
}

function validateCustomHeaders(headers: Record<string, string> | undefined) {
  const result: Record<string, string> = {};
  const forbidden = new Set([
    'authorization',
    'connection',
    'content-length',
    'cookie',
    'host',
    'origin',
    'proxy-authorization',
    'referer',
    'set-cookie',
    'transfer-encoding',
  ]);
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (
      !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) ||
      forbidden.has(name.toLowerCase())
    ) {
      throw new Error(`The custom header name "${name}" is not allowed.`);
    }
    if (value.length > 2048 || /[\r\n]/.test(value)) {
      throw new Error(`The value for "${name}" is invalid.`);
    }
    result[name] = value;
  }
  return result;
}

function queueSettingsUpdate(
  update: (
    current: z.infer<typeof storedProviderSettingsSchema>,
  ) => z.infer<typeof storedProviderSettingsSchema>,
) {
  const operation = writeQueue.then(async () => {
    const current = await loadStoredSettings();
    const next = storedProviderSettingsSchema.parse(update(current));
    await writeStoredSettings(next);
    return toPublicSettings(next);
  });
  writeQueue = operation.then(
    () => undefined,
    () => undefined,
  );
  return operation;
}

async function refreshStoredProviderModels(providerId: string) {
  const current = await loadStoredSettings();
  const provider = current.providers.find((item) => item.id === providerId);
  if (!provider) return;
  try {
    const models = await fetchProviderModels(provider);
    await queueSettingsUpdate((settings) => ({
      ...settings,
      providers: settings.providers.map((item) =>
        item.id === providerId ? { ...item, models } : item,
      ),
    }));
  } catch {
    // Model discovery is best effort while saving: a provider that cannot list
    // models should still save and remain usable with its configured model.
  }
}

export function registerProviderIpc(
  isTrustedSender: (senderId: number) => boolean,
) {
  ipcMain.handle(ipcChannels.listProviders, async (event) => {
    assertTrustedSender(event, isTrustedSender);
    return toPublicSettings(await loadStoredSettings());
  });

  ipcMain.handle(ipcChannels.saveProvider, async (event, rawInput: unknown) => {
    assertTrustedSender(event, isTrustedSender);
    const input = saveProviderInputSchema.parse(rawInput);
    let savedProviderId: string | undefined;
    let shouldRefreshModels = false;
    const settings = await queueSettingsUpdate((current) => {
      const existing = input.id
        ? current.providers.find((provider) => provider.id === input.id)
        : undefined;
      if (input.id && !existing) {
        throw new Error('That provider configuration no longer exists.');
      }

      const name = input.name.trim();
      const model = input.model.trim();
      const apiKey = input.apiKey?.trim() || existing?.apiKey || '';
      if (input.kind !== 'custom' && !apiKey) {
        throw new Error('An API key is required for this provider.');
      }

      const baseUrl =
        input.kind === 'custom'
          ? validateHttpEndpoint(
              input.baseUrl,
              input.allowPrivateNetwork,
              'custom provider',
            )
          : undefined;
      const customHeaders = input.customHeaders
        ? validateCustomHeaders(input.customHeaders)
        : (existing?.customHeaders ?? {});
      const capabilities = input.capabilities
        ? normalizeProviderCapabilities(
            input.capabilities,
            input.allowPrivateNetwork,
          )
        : (existing?.capabilities ??
          normalizeProviderCapabilities(
            defaultProviderCapabilities(),
            input.allowPrivateNetwork,
          ));

      const provider = {
        id: existing?.id ?? crypto.randomUUID(),
        kind: input.kind,
        name,
        model,
        ...(baseUrl ? { baseUrl } : {}),
        apiKey,
        enabled: input.enabled,
        allowPrivateNetwork: input.allowPrivateNetwork,
        customHeaders,
        models: existing?.models ?? [],
        capabilities,
      };
      savedProviderId = provider.id;
      shouldRefreshModels =
        !existing ||
        Boolean(input.apiKey?.trim()) ||
        existing.kind !== input.kind ||
        existing.baseUrl !== baseUrl ||
        existing.models.length === 0;
      const providers = existing
        ? current.providers.map((item) =>
            item.id === existing.id ? provider : item,
          )
        : [...current.providers, provider];
      const selectedProviderId = providers.some(
        (item) => item.id === current.selectedProviderId && item.enabled,
      )
        ? current.selectedProviderId
        : provider.enabled
          ? provider.id
          : (providers.find((item) => item.enabled)?.id ?? null);
      return { providers, selectedProviderId };
    });

    if (!savedProviderId) return settings;
    if (shouldRefreshModels) {
      await refreshStoredProviderModels(savedProviderId);
    }
    return shouldRefreshModels
      ? toPublicSettings(await loadStoredSettings())
      : settings;
  });

  ipcMain.handle(
    ipcChannels.deleteProvider,
    async (event, rawInput: unknown) => {
      assertTrustedSender(event, isTrustedSender);
      const { providerId } = providerIdInputSchema.parse(rawInput);
      return queueSettingsUpdate((current) => {
        const providers = current.providers.filter(
          (provider) => provider.id !== providerId,
        );
        if (providers.length === current.providers.length) {
          throw new Error('That provider configuration no longer exists.');
        }
        const selectedProviderId =
          current.selectedProviderId === providerId
            ? (providers.find((provider) => provider.enabled)?.id ?? null)
            : current.selectedProviderId;
        return { providers, selectedProviderId };
      });
    },
  );

  ipcMain.handle(
    ipcChannels.setProviderEnabled,
    async (event, rawInput: unknown) => {
      assertTrustedSender(event, isTrustedSender);
      const { providerId, enabled } =
        setProviderEnabledInputSchema.parse(rawInput);
      return queueSettingsUpdate((current) => {
        const provider = current.providers.find(
          (item) => item.id === providerId,
        );
        if (!provider) {
          throw new Error('That provider configuration no longer exists.');
        }
        const providers = current.providers.map((item) =>
          item.id === providerId ? { ...item, enabled } : item,
        );
        const selectedProviderId = providers.some(
          (item) => item.id === current.selectedProviderId && item.enabled,
        )
          ? current.selectedProviderId
          : (providers.find((item) => item.enabled)?.id ?? null);
        return { providers, selectedProviderId };
      });
    },
  );

  ipcMain.handle(
    ipcChannels.selectProvider,
    async (event, rawInput: unknown) => {
      assertTrustedSender(event, isTrustedSender);
      const { providerId } = selectProviderInputSchema.parse(rawInput);
      return queueSettingsUpdate((current) => {
        if (
          providerId &&
          !current.providers.some(
            (provider) => provider.id === providerId && provider.enabled,
          )
        ) {
          throw new Error('Select an enabled provider.');
        }
        return { ...current, selectedProviderId: providerId };
      });
    },
  );

  ipcMain.handle(ipcChannels.listModels, async (event, rawInput: unknown) => {
    assertTrustedSender(event, isTrustedSender);
    const input = listProviderModelsInputSchema.parse(rawInput);
    const current = input.providerId ? await loadStoredSettings() : undefined;
    const existing = input.providerId
      ? current?.providers.find((provider) => provider.id === input.providerId)
      : undefined;
    if (input.providerId && !existing) {
      throw new Error('That provider configuration no longer exists.');
    }

    const sameKind = existing?.kind === input.kind;
    const apiKey =
      input.apiKey?.trim() || (sameKind ? existing?.apiKey : '') || '';
    if (input.kind !== 'custom' && !apiKey) {
      throw new Error('An API key is required to load models.');
    }
    const baseUrl =
      input.kind === 'custom'
        ? validateHttpEndpoint(
            input.baseUrl ?? (sameKind ? existing?.baseUrl : undefined),
            input.allowPrivateNetwork,
            'custom provider',
          )
        : undefined;
    const customHeaders = input.customHeaders
      ? validateCustomHeaders(input.customHeaders)
      : ((sameKind ? existing?.customHeaders : undefined) ?? {});

    const models = await fetchProviderModels({
      kind: input.kind,
      name: existing?.name ?? input.kind,
      ...(baseUrl ? { baseUrl } : {}),
      apiKey,
      customHeaders,
    });

    if (existing) {
      await queueSettingsUpdate((settings) => ({
        ...settings,
        providers: settings.providers.map((provider) =>
          provider.id === existing.id ? { ...provider, models } : provider,
        ),
      }));
    }

    return providerModelsResultSchema.parse({ models });
  });

  ipcMain.handle(
    ipcChannels.testSpeechCapability,
    async (event, rawInput: unknown) => {
      assertTrustedSender(event, isTrustedSender);
      const input = testSpeechCapabilityInputSchema.parse(rawInput);
      const label =
        input.capability === 'speech-to-text'
          ? 'Speech-to-text'
          : 'Text-to-speech';
      if (!input.enabled) {
        return speechConnectionTestResultSchema.parse({
          capability: input.capability,
          ok: false,
          message: `${label} is not enabled for this provider. Enable it in the provider settings; chat completions will not be used for speech.`,
        });
      }
      if (!input.model.trim()) {
        return speechConnectionTestResultSchema.parse({
          capability: input.capability,
          ok: false,
          message: `${label} is enabled, but no model identifier is configured.`,
        });
      }

      const current = input.providerId ? await loadStoredSettings() : undefined;
      const existing = input.providerId
        ? current?.providers.find(
            (provider) => provider.id === input.providerId,
          )
        : undefined;
      if (input.providerId && !existing) {
        throw new Error('That provider configuration no longer exists.');
      }

      const sameKind = existing?.kind === input.kind;
      const apiKey =
        input.apiKey?.trim() || (sameKind ? existing?.apiKey : '') || '';
      if (input.kind !== 'custom' && !apiKey) {
        throw new Error(
          'An API key is required to test this speech capability.',
        );
      }
      const baseUrl =
        input.kind === 'custom'
          ? validateHttpEndpoint(
              input.baseUrl ?? (sameKind ? existing?.baseUrl : undefined),
              input.allowPrivateNetwork,
              'custom provider',
            )
          : undefined;
      const customHeaders = input.customHeaders
        ? validateCustomHeaders(input.customHeaders)
        : ((sameKind ? existing?.customHeaders : undefined) ?? {});
      const endpoint = input.endpoint?.trim()
        ? validateHttpEndpoint(
            input.endpoint.trim(),
            input.allowPrivateNetwork,
            `${label.toLowerCase()} endpoint`,
            false,
          )
        : undefined;

      const result = await testSpeechConnection({
        capability: input.capability,
        providerName: existing?.name ?? input.kind,
        kind: input.kind,
        baseUrl,
        apiKey,
        customHeaders,
        enabled: input.enabled,
        model: input.model.trim(),
        endpoint,
        parameters: input.parameters,
      });
      return speechConnectionTestResultSchema.parse(result);
    },
  );
}
