import { safeStorage } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { mcpServerConfigSchema } from '../shared/mcp-contracts';

const persistedServerSchema = z.object({
  config: mcpServerConfigSchema,
  toolEnabled: z.record(z.string(), z.boolean()).default({}),
});

export type PersistedMcpServer = z.infer<typeof persistedServerSchema>;

function storageFile(userDataDir: string): string {
  return path.join(userDataDir, 'mcp-servers.dat');
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'ENOENT'
  );
}

/**
 * Persists global MCP server configuration in the application user-data
 * directory. Configuration is encrypted with Electron's secure credential
 * storage so secrets (such as server environment variables) are never written
 * in plaintext. No separate database is introduced.
 *
 * The `safeStorage` implementation is injectable so the store can be tested
 * without an Electron main-process context; in production it defaults to
 * Electron's `safeStorage`.
 */
export class McpStore {
  private readonly file: string;
  private readonly storage: typeof safeStorage;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly userDataDir: string,
    storage: typeof safeStorage = safeStorage,
  ) {
    this.file = storageFile(userDataDir);
    this.storage = storage;
  }

  async load(): Promise<PersistedMcpServer[]> {
    await this.assertEncryptionAvailable();
    let serialized: string;
    try {
      serialized = await fs.readFile(this.file, 'utf8');
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }
    const file = z
      .object({ encrypted: z.string() })
      .parse(JSON.parse(serialized));
    const plaintext = (
      await this.storage.decryptStringAsync(
        Buffer.from(file.encrypted, 'base64'),
      )
    ).result;
    return z.array(persistedServerSchema).parse(JSON.parse(plaintext));
  }

  async save(servers: PersistedMcpServer[]): Promise<void> {
    await this.assertEncryptionAvailable();
    const operation = this.writeQueue.then(async () => {
      const encrypted = this.storage
        .encryptString(JSON.stringify(servers))
        .toString('base64');
      const file = this.file;
      const temporary = `${file}.tmp`;
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(temporary, JSON.stringify({ encrypted }), {
        encoding: 'utf8',
        mode: 0o600,
      });
      await fs.rename(temporary, file);
    });
    this.writeQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async assertEncryptionAvailable(): Promise<void> {
    if (!(await this.storage.isAsyncEncryptionAvailable())) {
      throw new Error(
        'Secure credential storage is unavailable on this device. MCP server settings were not saved.',
      );
    }
  }
}
