import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  MAX_EMAIL_ATTACHMENT_BYTES,
  type EmailDriveAttachment,
  type StoredEmailAttachment,
} from '../shared/email-contracts';

const SIDECAR_VERSION = 1;
const MAX_ATTACHMENT_AGE_MS = 24 * 60 * 60 * 1_000;
const ATTACHMENT_ID_PATTERN = /^[a-f0-9-]{36}$/;

const MIME_EXTENSIONS: Record<string, string> = {
  'application/pdf': '.pdf',
  'application/json': '.json',
  'application/msword': '.doc',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation':
    '.pptx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    '.docx',
  'application/zip': '.zip',
  'image/gif': '.gif',
  'image/heic': '.heic',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/svg+xml': '.svg',
  'image/webp': '.webp',
  'text/csv': '.csv',
  'text/html': '.html',
  'text/markdown': '.md',
  'text/plain': '.txt',
};

type DriveAttachmentSidecar = {
  version: number;
  fileId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: number;
};

/**
 * Keeps downloaded Drive files in the OS temporary directory so the renderer
 * and the model only ever handle attachment metadata and IDs, never the bytes.
 * The bytes are resolved again when the email is actually sent.
 */
export class DriveAttachmentStore {
  constructor(private readonly directory: string) {}

  async save(input: {
    fileId: string;
    name: string;
    mimeType: string;
    contentBase64: string;
  }): Promise<EmailDriveAttachment> {
    const bytes = Buffer.from(input.contentBase64, 'base64');
    if (bytes.length === 0) {
      throw new Error('Google Drive returned an empty file.');
    }
    if (bytes.length > MAX_EMAIL_ATTACHMENT_BYTES) {
      throw new Error(
        `"${input.name}" is larger than the ${formatMegabytes(MAX_EMAIL_ATTACHMENT_BYTES)} MB attachment limit.`,
      );
    }

    const { name, mimeType } = normalizeDriveAttachment(
      input.name,
      input.mimeType,
    );
    const id = randomUUID();
    const sidecar: DriveAttachmentSidecar = {
      version: SIDECAR_VERSION,
      fileId: input.fileId,
      name,
      mimeType,
      sizeBytes: bytes.length,
      createdAt: Date.now(),
    };

    await fs.mkdir(this.directory, { recursive: true });
    await Promise.all([
      fs.writeFile(this.binaryPath(id), bytes),
      fs.writeFile(this.sidecarPath(id), JSON.stringify(sidecar), 'utf8'),
    ]);
    void this.pruneExpired().catch(() => undefined);

    return {
      id,
      fileId: input.fileId,
      name,
      mimeType,
      sizeBytes: bytes.length,
    };
  }

  async load(id: string): Promise<StoredEmailAttachment> {
    if (!ATTACHMENT_ID_PATTERN.test(id)) {
      throw new Error('The Google Drive attachment ID is invalid.');
    }
    try {
      const [sidecarJson, bytes] = await Promise.all([
        fs.readFile(this.sidecarPath(id), 'utf8'),
        fs.readFile(this.binaryPath(id)),
      ]);
      const sidecar = JSON.parse(sidecarJson) as DriveAttachmentSidecar;
      if (
        sidecar.version !== SIDECAR_VERSION ||
        !sidecar.name ||
        !sidecar.mimeType ||
        sidecar.sizeBytes !== bytes.length
      ) {
        throw new Error('The stored attachment is incomplete.');
      }
      return {
        id,
        fileId: sidecar.fileId,
        name: sidecar.name,
        mimeType: sidecar.mimeType,
        sizeBytes: sidecar.sizeBytes,
        contentBase64: bytes.toString('base64'),
      };
    } catch {
      throw new Error(
        'This Google Drive attachment is no longer available. Ask for the email again so the file can be downloaded.',
      );
    }
  }

  private async pruneExpired(): Promise<void> {
    const entries = await fs.readdir(this.directory);
    const cutoff = Date.now() - MAX_ATTACHMENT_AGE_MS;
    await Promise.all(
      entries.map(async (entry) => {
        const filePath = path.join(this.directory, entry);
        const stats = await fs.stat(filePath).catch(() => undefined);
        if (!stats || stats.mtimeMs >= cutoff) return;
        await fs.unlink(filePath).catch(() => undefined);
      }),
    );
  }

  private binaryPath(id: string): string {
    return path.join(this.directory, `${id}.bin`);
  }

  private sidecarPath(id: string): string {
    return path.join(this.directory, `${id}.json`);
  }
}

export function normalizeDriveAttachment(
  title: string,
  mimeType: string,
): { name: string; mimeType: string } {
  const resolvedMimeType = mimeType.startsWith('application/vnd.google-apps')
    ? 'application/pdf'
    : mimeType || 'application/octet-stream';
  let name = title.trim() || 'drive-file';
  if (!path.extname(name)) {
    const extension = MIME_EXTENSIONS[resolvedMimeType.toLowerCase()];
    if (extension) name += extension;
  }
  return { name: name.slice(0, 255), mimeType: resolvedMimeType };
}

function formatMegabytes(bytes: number): string {
  return String(Math.round(bytes / (1024 * 1024)));
}
