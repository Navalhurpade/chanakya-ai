import { z } from 'zod';

export const attachmentChannels = {
  pickFiles: 'attachments:pick-files',
} as const;

export const MAX_ATTACHMENTS_PER_MESSAGE = 5;
export const MAX_ATTACHMENT_TEXT_CHARACTERS = 40_000;

export const attachedFileSchema = z.object({
  name: z.string().min(1).max(255),
  content: z.string().min(1).max(MAX_ATTACHMENT_TEXT_CHARACTERS),
  truncated: z.boolean(),
});

export const pickAttachmentsResultSchema = z
  .array(attachedFileSchema)
  .max(MAX_ATTACHMENTS_PER_MESSAGE);

export type AttachedFile = z.infer<typeof attachedFileSchema>;
