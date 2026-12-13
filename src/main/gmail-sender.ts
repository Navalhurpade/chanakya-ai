import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  GoogleWorkspaceTransport,
  approveOnceElicitation,
  type GoogleElicitationDecision,
  type GoogleElicitationRequest,
} from './google-workspace-transport';
import {
  MAX_EMAIL_TOTAL_ATTACHMENT_BYTES,
  type EmailAttachmentPayload,
  type EmailMessagePayload,
  type SendEmailResult,
  type StoredEmailAttachment,
} from '../shared/email-contracts';

// send_message is only exposed on the /mcp/v1 toolset. The Gmail integration
// used by the model connects to /mcp/v1self, which omits it.
export const GMAIL_SEND_ENDPOINT = 'https://gmailmcp.googleapis.com/mcp/v1';
const GMAIL_SEND_TIMEOUT_MS = 30_000;
const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.csv',
  '.json',
  '.html',
  '.htm',
  '.xml',
  '.log',
]);

export type GmailSenderOptions = {
  getAccessToken: () => Promise<string>;
  onUnauthorized?: () => Promise<string | undefined>;
  loadDriveAttachment?: (id: string) => Promise<StoredEmailAttachment>;
  fetchImpl?: typeof fetch;
  url?: string;
};

export class GmailSender {
  private readonly options: GmailSenderOptions;

  constructor(options: GmailSenderOptions) {
    this.options = options;
  }

  /**
   * Sends one email through Gmail and resolves only after Gmail returns the
   * sent message ID. Each call uses its own short-lived MCP session.
   */
  async send(
    input: EmailMessagePayload,
    signal?: AbortSignal,
  ): Promise<SendEmailResult> {
    const driveAttachments = await this.loadDriveAttachments(
      input.driveAttachmentIds,
    );
    const transport = new GoogleWorkspaceTransport({
      url: this.options.url ?? GMAIL_SEND_ENDPOINT,
      serverName: 'Google Gmail',
      getAccessToken: this.options.getAccessToken,
      onUnauthorized: this.options.onUnauthorized,
      requestElicitation: async (request) => chooseSendApproval(request),
      fetchImpl: this.options.fetchImpl,
    });
    const client = new Client({ name: 'Chanakya', version: '1.0.0' });
    try {
      await client.connect(transport);
      const result = CallToolResultSchema.parse(
        await client.callTool(
          {
            name: 'send_message',
            arguments: buildSendMessageArguments(input, driveAttachments),
          },
          CallToolResultSchema,
          { signal, timeout: GMAIL_SEND_TIMEOUT_MS },
        ),
      );
      if (result.isError) {
        throw new Error(
          readResultText(result) || 'Gmail did not send the email.',
        );
      }
      const messageId = readSentMessageId(result);
      if (!messageId) {
        throw new Error('Gmail did not confirm that the email was sent.');
      }
      return { messageId, sentAt: Date.now() };
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  private async loadDriveAttachments(
    ids: string[],
  ): Promise<StoredEmailAttachment[]> {
    if (ids.length === 0) return [];
    if (!this.options.loadDriveAttachment) {
      throw new Error('Google Drive attachments are unavailable.');
    }
    const attachments: StoredEmailAttachment[] = [];
    for (const id of ids) {
      attachments.push(await this.options.loadDriveAttachment(id));
    }
    return attachments;
  }
}

/**
 * The Gmail approval form asks the user to choose between one-time and
 * persistent allow options. Chanakya only accepts ALLOW_ONCE, so a send never
 * creates a standing approval rule. The user's Send action (or an explicit
 * direct-send instruction) is the authorization this approval relies on.
 */
export function chooseSendApproval(
  request: Pick<GoogleElicitationRequest, 'toolName' | 'schema'>,
): GoogleElicitationDecision {
  if (request.toolName !== 'send_message') return { action: 'decline' };
  return approveOnceElicitation(request);
}

export function buildSendMessageArguments(
  input: EmailMessagePayload,
  driveAttachments: StoredEmailAttachment[] = [],
) {
  const textBytes = input.attachments.reduce(
    (total, attachment) =>
      total + Buffer.byteLength(attachment.content, 'utf8'),
    0,
  );
  const driveBytes = driveAttachments.reduce(
    (total, attachment) => total + attachment.sizeBytes,
    0,
  );
  if (textBytes + driveBytes > MAX_EMAIL_TOTAL_ATTACHMENT_BYTES) {
    throw new Error("The attachments exceed Gmail's 25 MB limit.");
  }

  const attachments = [
    ...input.attachments.map(toGmailAttachment),
    ...driveAttachments.map(toDriveGmailAttachment),
  ];
  return {
    to: input.to,
    ...(input.cc.length > 0 ? { cc: input.cc } : {}),
    subject: input.subject,
    body: input.body,
    ...(attachments.length > 0 ? { attachments } : {}),
  };
}

export function resolveAttachmentFilename(name: string): {
  filename: string;
  mimeType: string;
} {
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot).toLowerCase() : '';
  if (TEXT_EXTENSIONS.has(extension)) {
    return { filename: name, mimeType: mimeTypeForExtension(extension) };
  }
  // Attachments hold extracted text, so a binary name such as resume.pdf would
  // open as corrupt. A .txt suffix keeps the file honest about its contents.
  return { filename: `${name}.txt`, mimeType: 'text/plain' };
}

function toGmailAttachment(attachment: EmailAttachmentPayload) {
  const { filename, mimeType } = resolveAttachmentFilename(attachment.name);
  return {
    filename,
    mimeType,
    content: Buffer.from(attachment.content, 'utf8').toString('base64'),
  };
}

function toDriveGmailAttachment(attachment: StoredEmailAttachment) {
  // Drive downloads keep their real bytes, so the original filename and MIME
  // type are sent as-is instead of being relabelled as extracted text.
  return {
    filename: attachment.name,
    mimeType: attachment.mimeType,
    content: attachment.contentBase64,
  };
}

function mimeTypeForExtension(extension: string): string {
  switch (extension) {
    case '.md':
      return 'text/markdown';
    case '.csv':
      return 'text/csv';
    case '.json':
      return 'application/json';
    case '.html':
    case '.htm':
      return 'text/html';
    case '.xml':
      return 'application/xml';
    default:
      return 'text/plain';
  }
}

function readSentMessageId(result: unknown): string | undefined {
  const record = asRecord(result);
  const structured = asRecord(record.structuredContent);
  if (typeof structured.id === 'string' && structured.id) return structured.id;

  for (const item of Array.isArray(record.content) ? record.content : []) {
    const text = asRecord(item).text;
    if (typeof text !== 'string') continue;
    try {
      const parsed = asRecord(JSON.parse(text));
      if (typeof parsed.id === 'string' && parsed.id) return parsed.id;
    } catch {
      // Non-JSON text is not a message confirmation.
    }
  }
  return undefined;
}

function readResultText(result: unknown): string {
  const content = asRecord(result).content;
  if (!Array.isArray(content)) return '';
  return content
    .map((item) => asRecord(item).text)
    .filter((text): text is string => typeof text === 'string')
    .join('\n')
    .slice(0, 1_000);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
