import { ipcMain } from 'electron';
import {
  emailChannels,
  sendEmailInputSchema,
  sendEmailResultSchema,
} from '../shared/email-contracts';
import { assertTrustedSender } from './provider-ipc';
import type { GmailSender } from './gmail-sender';

export function registerEmailIpc(
  sender: GmailSender,
  isTrustedSender: (senderId: number) => boolean,
) {
  const inFlight = new Set<string>();
  const sent = new Set<string>();

  ipcMain.handle(emailChannels.sendDraft, async (event, rawInput: unknown) => {
    assertTrustedSender(event, isTrustedSender);
    const input = sendEmailInputSchema.parse(rawInput);
    if (input.toolPermissionMode === 'read-only') {
      throw new Error('Sending email is unavailable in read-only mode.');
    }

    const key = `${input.conversationId}:${input.toolCallId}`;
    if (inFlight.has(key) || sent.has(key)) {
      throw new Error('This email has already been sent or is being sent.');
    }

    inFlight.add(key);
    try {
      const result = await sender.send(input);
      sent.add(key);
      return sendEmailResultSchema.parse(result);
    } finally {
      inFlight.delete(key);
    }
  });
}
