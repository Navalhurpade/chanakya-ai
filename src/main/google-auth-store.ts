import { safeStorage } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { googleProfileSchema } from '../shared/google-auth-contracts';

const tokenSetSchema = z.object({
  accessToken: z.string().min(1).max(20_000),
  refreshToken: z.string().min(1).max(20_000).optional(),
  expiryDate: z.number().finite(),
  scopes: z.array(z.string().max(512)).max(64).default([]),
});

export type GoogleTokenSet = z.infer<typeof tokenSetSchema>;

const workspaceTokenSetSchema = z
  .object({
    gmail: tokenSetSchema.optional(),
    drive: tokenSetSchema.optional(),
    calendar: tokenSetSchema.optional(),
  })
  .default({});

export const googleAuthSessionSchema = z.object({
  profile: googleProfileSchema,
  basic: tokenSetSchema,
  workspace: workspaceTokenSetSchema,
});

export type GoogleAuthSession = z.infer<typeof googleAuthSessionSchema>;

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'ENOENT'
  );
}

/**
 * Encrypted, atomic storage for Google account and Workspace credentials.
 * Credentials never leave the Electron main process.
 */
export class GoogleAuthStore {
  private readonly file: string;
  private readonly storage: typeof safeStorage;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(userDataDir: string, storage: typeof safeStorage = safeStorage) {
    this.file = path.join(userDataDir, 'google-auth.dat');
    this.storage = storage;
  }

  async load(): Promise<GoogleAuthSession | null> {
    await this.assertEncryptionAvailable();
    let serialized: string;
    try {
      serialized = await fs.readFile(this.file, 'utf8');
    } catch (error) {
      if (isNotFound(error)) return null;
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
    return googleAuthSessionSchema.parse(JSON.parse(plaintext));
  }

  async save(session: GoogleAuthSession): Promise<void> {
    await this.assertEncryptionAvailable();
    const operation = this.writeQueue.then(async () => {
      const encrypted = this.storage
        .encryptString(JSON.stringify(googleAuthSessionSchema.parse(session)))
        .toString('base64');
      const temporary = `${this.file}.tmp`;
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.writeFile(temporary, JSON.stringify({ encrypted }), {
        encoding: 'utf8',
        mode: 0o600,
      });
      await fs.rename(temporary, this.file);
    });
    this.writeQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  async clear(): Promise<void> {
    try {
      await fs.unlink(this.file);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }

  private async assertEncryptionAvailable(): Promise<void> {
    if (!(await this.storage.isAsyncEncryptionAvailable())) {
      throw new Error(
        'Secure credential storage is unavailable on this device. Google Sign-In was not saved.',
      );
    }
  }
}
