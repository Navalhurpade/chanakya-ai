import { z } from 'zod';
import { MAX_ATTACHMENT_TEXT_CHARACTERS, MAX_ATTACHMENTS_PER_MESSAGE, type AttachedFile } from './attachment-contracts';
import { toolPermissionModeSchema } from './chat-contracts';

export const emailChannels = {
  sendDraft: 'email:send-draft',
} as const;

export const EMAIL_AUTO_COLLAPSE_MS = 10_000;
export const MAX_EMAIL_RECIPIENTS = 50;
export const MAX_EMAIL_BODY_CHARACTERS = 50_000;
// One file and the total of all files stay within Gmail's 25 MB message limit.
export const MAX_EMAIL_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const MAX_EMAIL_TOTAL_ATTACHMENT_BYTES = 25 * 1024 * 1024;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmailAddress(value: string): boolean {
  return value.length <= 254 && EMAIL_PATTERN.test(value);
}

const emailAddressSchema = z.string().trim().min(3).max(254).refine(isValidEmailAddress, 'Use a valid email address.');

const recipientListSchema = z
  .array(emailAddressSchema)
  .max(MAX_EMAIL_RECIPIENTS)
  .refine(
    (addresses) => new Set(addresses.map((address) => address.toLowerCase())).size === addresses.length,
    'Remove duplicate recipients.',
  );

const attachmentNameSchema = z.string().trim().min(1).max(255);

// The canonical shape is { file_id: "<Drive file ID>" }. A bare ID string is
// also accepted because weaker models sometimes pass IDs directly; it is
// normalised before the rest of the contract runs.
const driveAttachmentInputSchema = z
  .union([
    z.object({
      file_id: z.string().trim().min(1).max(256),
    }),
    z.string().trim().min(1).max(256),
  ])
  .overwrite((value) =>
    typeof value === 'string' ? { file_id: value } : value,
  )
  .describe('Drive file reference: {"file_id": "<Drive file ID>"}.');

function driveAttachmentFileId(value: string | { file_id: string }): string {
  return typeof value === 'string' ? value : value.file_id;
}

export const prepareEmailInputSchema = z
  .object({
    to: recipientListSchema.default([]).describe('Primary recipients. Each value must be a plain email address.'),
    cc: recipientListSchema.default([]).describe('Carbon-copy recipients. Each value must be a plain email address.'),
    subject: z.string().trim().max(255).default('').describe('Subject line.'),
    body: z
      .string()
      .max(MAX_EMAIL_BODY_CHARACTERS)
      .default('')
      .describe(
        'Plain-text message body. Do not use Markdown formatting such as headings, bold text, bullets, or tables.',
      ),
    attachment_names: z
      .array(attachmentNameSchema)
      .max(MAX_ATTACHMENTS_PER_MESSAGE)
      .default([])
      .describe(
        'Names of files uploaded in this chat only. Never put Google Drive files here.',
      ),
    drive_attachments: z
      .array(driveAttachmentInputSchema)
      .max(MAX_ATTACHMENTS_PER_MESSAGE)
      .default([])
      .describe(
        'Google Drive files to attach, for example [{"file_id": "<ID from Drive search>"}]. Chanakya downloads the file; do not fetch or send its bytes.',
      ),
    send_now: z
      .boolean()
      .default(false)
      .describe(
        'Set to true only when the user explicitly asked to send this specific email now without further confirmation. Otherwise false, which creates an editable draft card.',
      ),
  })
  .superRefine((value, context) => {
    if (value.attachment_names.length + value.drive_attachments.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      context.addIssue({
        code: 'custom',
        path: ['drive_attachments'],
        message: `An email can have at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments.`,
      });
    }
    if (
      new Set(value.drive_attachments.map(driveAttachmentFileId)).size !==
      value.drive_attachments.length
    ) {
      context.addIssue({
        code: 'custom',
        path: ['drive_attachments'],
        message: 'Remove duplicate Drive attachments.',
      });
    }
    if (!value.send_now) return;
    if (value.to.length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['to'],
        message: 'Direct sending needs at least one recipient.',
      });
    }
    if (!value.subject) {
      context.addIssue({
        code: 'custom',
        path: ['subject'],
        message: 'Direct sending needs a subject. Ask the user for one first.',
      });
    }
    if (!value.body.trim()) {
      context.addIssue({
        code: 'custom',
        path: ['body'],
        message: 'Direct sending needs a message body. Ask the user for one first.',
      });
    }
  });

export const emailDriveAttachmentSchema = z.object({
  id: z.string().min(1).max(128),
  fileId: z.string().min(1).max(256),
  name: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(255),
  sizeBytes: z.number().int().nonnegative(),
});

// Every entry here has actually been resolved and attached. A draft result
// with an empty list means no attachment was added.
export const emailProcessedAttachmentSchema = z.object({
  name: z.string().min(1).max(255),
  source: z.enum(['chat', 'drive']),
  status: z.literal('added'),
  file_id: z.string().min(1).max(256).optional(),
  size_bytes: z.number().int().nonnegative().optional(),
});

const processedAttachmentsOutput = {
  attachments: z.array(emailProcessedAttachmentSchema).default([]),
  attachment_count: z.number().int().nonnegative().default(0),
  message: z.string().max(2_000).optional(),
};

export const prepareEmailOutputSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('draft'),
    drive_attachments: z.array(emailDriveAttachmentSchema).default([]),
    ...processedAttachmentsOutput,
  }),
  z.object({
    status: z.literal('sent'),
    message_id: z.string().min(1).max(256),
    sent_at: z.number().int().nonnegative(),
    drive_attachments: z.array(emailDriveAttachmentSchema).default([]),
    ...processedAttachmentsOutput,
  }),
]);

export const emailAttachmentPayloadSchema = z.object({
  name: z.string().min(1).max(255),
  content: z.string().max(MAX_ATTACHMENT_TEXT_CHARACTERS),
});

export const storedEmailAttachmentSchema = emailDriveAttachmentSchema.extend({
  contentBase64: z.string().min(1),
});

export const sendEmailInputSchema = z.object({
  conversationId: z.string().min(1).max(128),
  toolCallId: z.string().min(1).max(256),
  to: recipientListSchema.min(1),
  cc: recipientListSchema,
  subject: z.string().trim().min(1).max(255),
  body: z
    .string()
    .max(MAX_EMAIL_BODY_CHARACTERS)
    .refine((value) => value.trim().length > 0, 'Add a message body before sending.'),
  attachments: z.array(emailAttachmentPayloadSchema).max(MAX_ATTACHMENTS_PER_MESSAGE),
  driveAttachmentIds: z.array(z.string().min(1).max(128)).max(MAX_ATTACHMENTS_PER_MESSAGE).default([]),
  toolPermissionMode: toolPermissionModeSchema,
});

export const sendEmailResultSchema = z.object({
  messageId: z.string().min(1).max(256),
  sentAt: z.number().int().nonnegative(),
});

export type PrepareEmailInput = z.infer<typeof prepareEmailInputSchema>;
export type PrepareEmailOutput = z.infer<typeof prepareEmailOutputSchema>;
export type SendEmailInput = z.infer<typeof sendEmailInputSchema>;
export type SendEmailResult = z.infer<typeof sendEmailResultSchema>;
export type EmailAttachmentPayload = z.infer<typeof emailAttachmentPayloadSchema>;
export type EmailDriveAttachment = z.infer<typeof emailDriveAttachmentSchema>;
export type EmailProcessedAttachment = z.infer<
  typeof emailProcessedAttachmentSchema
>;
export type StoredEmailAttachment = z.infer<typeof storedEmailAttachmentSchema>;
export type EmailMessagePayload = Pick<
  SendEmailInput,
  'to' | 'cc' | 'subject' | 'body' | 'attachments' | 'driveAttachmentIds'
>;

export type EmailCardStatus = 'draft' | 'sending' | 'sent' | 'failed';

export type EmailCardState = {
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  attachmentNames: string[];
  driveAttachments: EmailDriveAttachment[];
  status: EmailCardStatus;
  error?: string;
  messageId?: string;
  sentAt?: number;
};

/**
 * Resolves attachment names against files attached in the conversation. Email
 * attachments carry the extracted text that Chanakya already holds for each
 * file, not the original binary contents.
 */
export function resolveEmailAttachments(
  names: string[],
  attachments: AttachedFile[],
): EmailAttachmentPayload[] {
  return names.map((name) => {
    const match = attachments.find((attachment) => attachment.name === name);
    if (!match) {
      const looksLikeDriveId = /^[A-Za-z0-9_-]{20,}$/.test(name);
      const hint = looksLikeDriveId
        ? `That looks like a Google Drive file ID. Call prepare_email again with drive_attachments: ${JSON.stringify([{ file_id: name }])}, not attachment_names.`
        : 'If this is a Google Drive file, call prepare_email again with its Drive file ID in drive_attachments, not attachment_names.';
      throw new Error(
        `Attachment "${name}" is not attached to this conversation. ${hint}`,
      );
    }
    return { name: match.name, content: match.content };
  });
}

/**
 * Detects an explicit attachment request in the latest user message. Used only
 * to stop a draft from being created silently when the model omitted the
 * attachment it was asked to include.
 */
export function messageRequestsAttachment(
  message: string | undefined,
): boolean {
  if (!message) return false;
  if (
    /\b(?:no|without|not|don't|do not|won't|will not)\b[^.!?\n]{0,40}\b(?:attach|attached|attachment|enclose)\b/i.test(
      message,
    )
  ) {
    return false;
  }
  const asksToAttach = /\b(?:attach|attached|attachment|attachments|enclose|enclosed|enclosure)\b/i.test(
    message,
  );
  const namesTarget = /\b(?:resume|cv|file|files|document|documents|pdf|docx|spreadsheet|report|drive)\b/i.test(
    message,
  );
  const pronounTarget = /\b(?:attach(?:ed)?\s+(?:it|this|that)|(?:it|this|that)\s+attached)\b/i.test(
    message,
  );
  return asksToAttach && (namesTarget || pronounTarget);
}
