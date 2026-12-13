import {
  EMAIL_AUTO_COLLAPSE_MS,
  isValidEmailAddress,
  prepareEmailInputSchema,
  prepareEmailOutputSchema,
  type EmailCardState,
  type PrepareEmailInput,
  type SendEmailResult,
} from '../shared/email-contracts';
import type {
  ToolActivity,
  ToolPermissionMode,
} from '../shared/chat-contracts';

export function createEmailDraftState(
  input: PrepareEmailInput,
): EmailCardState {
  return {
    to: input.to,
    cc: input.cc,
    subject: input.subject,
    body: input.body,
    attachmentNames: input.attachment_names,
    driveAttachments: [],
    status: 'draft',
  };
}

export function getEmailValidationError(state: EmailCardState): string | null {
  if (state.to.length === 0) return 'Add at least one recipient.';
  if (!state.subject.trim()) return 'Add a subject.';
  if (!state.body.trim()) return 'Add a message body.';
  return null;
}

export function isEmailAddressInputValid(value: string): boolean {
  return isValidEmailAddress(value.trim());
}

export function updateEmailDraft(
  current: EmailCardState,
  patch: Partial<
    Pick<
      EmailCardState,
      'to' | 'cc' | 'subject' | 'body' | 'attachmentNames' | 'driveAttachments'
    >
  >,
): EmailCardState | null {
  if (current.status !== 'draft' && current.status !== 'failed') return null;
  return { ...current, ...patch, status: 'draft', error: undefined };
}

export function startEmailSend(
  current: EmailCardState,
  permissionMode: ToolPermissionMode,
): EmailCardState | null {
  if (current.status !== 'draft' && current.status !== 'failed') return null;
  if (permissionMode === 'read-only') return null;
  if (getEmailValidationError(current)) return null;
  return { ...current, status: 'sending', error: undefined };
}

export function completeEmailSend(
  current: EmailCardState,
  result: SendEmailResult,
): EmailCardState | null {
  if (current.status !== 'sending') return null;
  return {
    ...current,
    status: 'sent',
    error: undefined,
    messageId: result.messageId,
    sentAt: result.sentAt,
  };
}

export function failEmailSend(
  current: EmailCardState,
  error: string,
): EmailCardState | null {
  if (current.status !== 'sending') return null;
  return { ...current, status: 'failed', error };
}

/**
 * Derives the card for a prepare_email activity. Stored state wins once the
 * user has edited or sent the card. Otherwise the activity seeds the card:
 * drafts from their input, and direct sends from their run status and output.
 */
export function deriveEmailCardState(
  activity: Pick<
    ToolActivity,
    'toolName' | 'status' | 'input' | 'output' | 'error'
  >,
  stored?: EmailCardState,
): EmailCardState | null {
  if (activity.toolName !== 'prepare_email') return null;
  if (stored) {
    // Cards persisted before Drive attachments existed have no such field.
    return {
      ...stored,
      attachmentNames: stored.attachmentNames ?? [],
      driveAttachments: stored.driveAttachments ?? [],
    };
  }

  const parsedInput = parseJson(activity.input);
  const input = prepareEmailInputSchema.safeParse(parsedInput);
  if (!input.success) return null;
  const draft = createEmailDraftState(input.data);
  if (!input.data.send_now) {
    // Wait for the call to finish: downloads and attachment validation happen
    // there, and a failed call must not render a card that looks ready to send.
    if (activity.status !== 'complete') return null;
    const output = prepareEmailOutputSchema.safeParse(
      parseJson(activity.output),
    );
    if (!output.success || output.data.status !== 'draft') return null;
    return {
      ...draft,
      driveAttachments: output.data.drive_attachments,
    };
  }

  if (
    activity.status === 'running' ||
    activity.status === 'awaiting-approval'
  ) {
    return { ...draft, status: 'sending' };
  }
  if (activity.status === 'error') {
    return {
      ...draft,
      status: 'failed',
      error: activity.error ?? 'The email could not be sent.',
    };
  }
  const output = prepareEmailOutputSchema.safeParse(parseJson(activity.output));
  if (
    activity.status === 'complete' &&
    output.success &&
    output.data.status === 'sent'
  ) {
    return {
      ...draft,
      status: 'sent',
      messageId: output.data.message_id,
      sentAt: output.data.sent_at,
      driveAttachments: output.data.drive_attachments,
    };
  }
  return null;
}

export function getEmailAutoCollapseDelay(
  sentAt: number | undefined,
  now: number,
): number {
  if (sentAt === undefined) return 0;
  return Math.max(0, sentAt + EMAIL_AUTO_COLLAPSE_MS - now);
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}
