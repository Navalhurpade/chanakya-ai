import { app, ipcMain, safeStorage } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  saveSearchProviderInputSchema,
  searchProviderChannels,
  searchProviderSettingsSchema,
  storedSearchProviderSchema,
  type StoredSearchProvider,
} from '../shared/search-provider-contracts';
import { assertTrustedSender } from './provider-ipc';
import { validateHttpEndpoint } from './url-validation';

const storageFile = () =>
  path.join(app.getPath('userData'), 'search-provider.dat');
const emptySettings = {
  url: null,
  enabled: false,
  allowPrivateNetwork: false,
  hasCustomHeaders: false,
};

let writeQueue: Promise<void> = Promise.resolve();

async function assertEncryptionAvailable() {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error(
      'Secure credential storage is unavailable on this device. Search settings were not saved.',
    );
  }
}

async function loadStoredSearchProvider() {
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
      return null;
    }
    throw error;
  }

  const file = z
    .object({ encrypted: z.string() })
    .parse(JSON.parse(serialized));
  const plaintext = (
    await safeStorage.decryptStringAsync(Buffer.from(file.encrypted, 'base64'))
  ).result;
  return storedSearchProviderSchema.parse(JSON.parse(plaintext));
}

function toPublicSettings(settings: StoredSearchProvider | null) {
  return searchProviderSettingsSchema.parse(
    settings
      ? {
          url: settings.url,
          enabled: settings.enabled,
          allowPrivateNetwork: settings.allowPrivateNetwork,
          hasCustomHeaders: Object.keys(settings.customHeaders).length > 0,
        }
      : emptySettings,
  );
}

function validateCustomHeaders(headers: Record<string, string> | undefined) {
  const result: Record<string, string> = {};
  const forbidden = new Set([
    'connection',
    'content-length',
    'content-type',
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

async function writeStoredSearchProvider(settings: StoredSearchProvider) {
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

export async function loadSearchProviderForTool() {
  const settings = await loadStoredSearchProvider();
  if (!settings?.enabled) {
    throw new Error(
      'Search is not configured or enabled. Configure a search endpoint in Settings.',
    );
  }
  return settings;
}

export function registerSearchProviderIpc(
  isTrustedSender: (senderId: number) => boolean,
) {
  ipcMain.handle(searchProviderChannels.get, async (event) => {
    assertTrustedSender(event, isTrustedSender);
    return toPublicSettings(await loadStoredSearchProvider());
  });

  ipcMain.handle(
    searchProviderChannels.save,
    async (event, rawInput: unknown) => {
      assertTrustedSender(event, isTrustedSender);
      const input = saveSearchProviderInputSchema.parse(rawInput);
      const operation = writeQueue.then(async () => {
        const existing = await loadStoredSearchProvider();
        const settings = storedSearchProviderSchema.parse({
          url: validateHttpEndpoint(
            input.url,
            input.allowPrivateNetwork,
            'search provider',
            false,
          ),
          enabled: input.enabled,
          allowPrivateNetwork: input.allowPrivateNetwork,
          customHeaders: input.customHeaders
            ? validateCustomHeaders(input.customHeaders)
            : (existing?.customHeaders ?? {}),
        });
        await writeStoredSearchProvider(settings);
        return toPublicSettings(settings);
      });
      writeQueue = operation.then(
        () => undefined,
        () => undefined,
      );
      return operation;
    },
  );
}
