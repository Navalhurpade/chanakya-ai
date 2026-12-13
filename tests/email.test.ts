import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { approveOnceElicitation } from '../src/main/google-workspace-transport';
import {
  DriveAttachmentStore,
  normalizeDriveAttachment,
} from '../src/main/drive-attachment-store';
import { parseDriveFileContent } from '../src/main/mcp-client-manager';
import {
  GMAIL_SEND_ENDPOINT,
  GmailSender,
  buildSendMessageArguments,
  chooseSendApproval,
  resolveAttachmentFilename,
} from '../src/main/gmail-sender';
import {
  EMAIL_AUTO_COLLAPSE_MS,
  MAX_EMAIL_TOTAL_ATTACHMENT_BYTES,
  prepareEmailInputSchema,
  resolveEmailAttachments,
  sendEmailInputSchema,
} from '../src/shared/email-contracts';
import {
  completeEmailSend,
  createEmailDraftState,
  deriveEmailCardState,
  failEmailSend,
  getEmailAutoCollapseDelay,
  getEmailValidationError,
  startEmailSend,
  updateEmailDraft,
} from '../src/components/email-card-state';
import type {
  EmailCardState,
  PrepareEmailInput,
} from '../src/shared/email-contracts';

const validDraft: EmailCardState = {
  to: ['thorisdestroyer@gmail.com'],
  cc: [],
  subject: 'Resume',
  body: 'Please find my resume attached.',
  attachmentNames: ['resume.txt'],
  driveAttachments: [],
  status: 'draft',
};

test('prepare_email accepts a draft without recipients and enforces essentials for direct sends', () => {
  assert.equal(
    prepareEmailInputSchema.safeParse({ subject: '', body: '' }).success,
    true,
  );

  const missingEverything = prepareEmailInputSchema.safeParse({
    send_now: true,
  });
  assert.equal(missingEverything.success, false);
  const paths = missingEverything.error?.issues.map((issue) => issue.path[0]);
  assert.ok(paths?.includes('to'));
  assert.ok(paths?.includes('subject'));
  assert.ok(paths?.includes('body'));

  assert.equal(
    prepareEmailInputSchema.safeParse({
      to: ['a@example.com'],
      subject: 'Hi',
      body: 'Hello',
      send_now: true,
    }).success,
    true,
  );
});

test('prepare_email rejects invalid and duplicate recipients', () => {
  assert.equal(
    prepareEmailInputSchema.safeParse({ to: ['not-an-email'] }).success,
    false,
  );
  assert.equal(
    prepareEmailInputSchema.safeParse({
      to: ['a@example.com', 'A@example.com'],
    }).success,
    false,
  );
  assert.equal(
    prepareEmailInputSchema.safeParse({
      to: ['a@example.com'],
      cc: ['b@example.com'],
    }).success,
    true,
  );
});

test('send_now defaults to false so drafts never send implicitly', () => {
  const parsed = prepareEmailInputSchema.parse({
    to: ['a@example.com'],
    subject: 'Hi',
    body: 'x',
  });
  assert.equal(parsed.send_now, false);
  assert.deepEqual(parsed.attachment_names, []);
  assert.deepEqual(parsed.drive_attachments, []);
});

test('prepare_email accepts Drive file IDs and caps the combined attachment count', () => {
  assert.equal(
    prepareEmailInputSchema.safeParse({
      drive_attachments: [{ file_id: 'drive-file-1' }],
    }).success,
    true,
  );
  assert.equal(
    prepareEmailInputSchema.safeParse({
      drive_attachments: [
        { file_id: 'drive-file-1' },
        { file_id: 'drive-file-1' },
      ],
    }).success,
    false,
  );
  assert.equal(
    prepareEmailInputSchema.safeParse({
      attachment_names: ['a.txt', 'b.txt', 'c.txt'],
      drive_attachments: [
        { file_id: 'd1' },
        { file_id: 'd2' },
        { file_id: 'd3' },
      ],
    }).success,
    false,
  );
});

test('Drive download responses are parsed from structured or text content', () => {
  const file = {
    id: 'drive-1',
    title: 'resume_v4.1_simplified.pdf',
    mimeType: 'application/pdf',
    content: 'JVBERi0xLjc=',
  };
  const expected = {
    title: file.title,
    mimeType: file.mimeType,
    content: file.content,
  };
  assert.deepEqual(
    parseDriveFileContent({ structuredContent: file }),
    expected,
  );
  assert.deepEqual(
    parseDriveFileContent({
      content: [{ type: 'text', text: JSON.stringify(file) }],
    }),
    expected,
  );
  assert.equal(
    parseDriveFileContent({ content: [{ type: 'text', text: 'not json' }] }),
    undefined,
  );
});

test('Drive downloads are stored with their real name and MIME type', async () => {
  assert.deepEqual(normalizeDriveAttachment('My resume', 'application/pdf'), {
    name: 'My resume.pdf',
    mimeType: 'application/pdf',
  });
  assert.deepEqual(
    normalizeDriveAttachment('Report', 'application/vnd.google-apps.document'),
    { name: 'Report.pdf', mimeType: 'application/pdf' },
  );

  const directory = await mkdtemp(path.join(tmpdir(), 'chanakya-drive-'));
  try {
    const store = new DriveAttachmentStore(directory);
    const content = Buffer.from('%PDF-1.7 resume');
    const saved = await store.save({
      fileId: 'drive-file-1',
      name: 'resume_v4.1_simplified.pdf',
      mimeType: 'application/pdf',
      contentBase64: content.toString('base64'),
    });
    assert.equal(saved.name, 'resume_v4.1_simplified.pdf');
    assert.equal(saved.mimeType, 'application/pdf');
    assert.equal(saved.sizeBytes, content.length);

    const loaded = await store.load(saved.id);
    assert.equal(loaded.name, saved.name);
    assert.equal(loaded.mimeType, saved.mimeType);
    assert.deepEqual(Buffer.from(loaded.contentBase64, 'base64'), content);

    await assert.rejects(store.load('../../etc/passwd'), /invalid/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('resolveEmailAttachments maps names to conversation attachments and rejects unknown names', () => {
  const attachments = [
    { name: 'resume.txt', content: 'Engineer', truncated: false },
  ];
  assert.deepEqual(resolveEmailAttachments(['resume.txt'], attachments), [
    { name: 'resume.txt', content: 'Engineer' },
  ]);
  assert.throws(
    () => resolveEmailAttachments(['missing.pdf'], attachments),
    /not attached/,
  );
});

test('send IPC payload requires recipients and a non-empty body', () => {
  const base = {
    conversationId: 'conv-1',
    toolCallId: 'call-1',
    to: ['a@example.com'],
    cc: [],
    subject: 'Hi',
    body: 'Hello',
    attachments: [],
    toolPermissionMode: 'ask',
  };
  assert.equal(sendEmailInputSchema.safeParse(base).success, true);
  assert.deepEqual(sendEmailInputSchema.parse(base).driveAttachmentIds, []);
  assert.equal(
    sendEmailInputSchema.safeParse({ ...base, to: [] }).success,
    false,
  );
  assert.equal(
    sendEmailInputSchema.safeParse({ ...base, body: '   ' }).success,
    false,
  );
});

test('chooseSendApproval accepts only a one-time allow for send_message', () => {
  const schema = {
    type: 'object',
    properties: {
      approval_choice: {
        type: 'string',
        enum: [
          'ALLOW_ONCE',
          'ALLOW_AUDIENCE_ALWAYS',
          'ALLOW_TOOL_ALWAYS',
          'DENY_ONCE',
        ],
      },
    },
  };

  assert.deepEqual(chooseSendApproval({ toolName: 'send_message', schema }), {
    action: 'accept',
    content: { approval_choice: 'ALLOW_ONCE' },
  });
  assert.deepEqual(chooseSendApproval({ toolName: 'trash_message', schema }), {
    action: 'decline',
  });
  assert.deepEqual(
    chooseSendApproval({
      toolName: 'send_message',
      schema: {
        properties: {
          approval_choice: { enum: ['ALLOW_TOOL_ALWAYS', 'DENY_ONCE'] },
        },
      },
    }),
    { action: 'decline' },
  );
});

test('approveOnceElicitation answers any Google form with a one-time allow only', () => {
  assert.deepEqual(
    approveOnceElicitation({
      schema: {
        properties: {
          approval_choice: {
            enum: ['ALLOW_ONCE', 'ALLOW_TOOL_ALWAYS', 'DENY_ONCE'],
          },
        },
      },
    }),
    { action: 'accept', content: { approval_choice: 'ALLOW_ONCE' } },
  );
  assert.deepEqual(
    approveOnceElicitation({
      schema: { properties: { approval_choice: { enum: ['DENY_ONCE'] } } },
    }),
    { action: 'decline' },
  );
});

test('attachments that are binary formats are sent with a text suffix', () => {
  assert.deepEqual(resolveAttachmentFilename('notes.md'), {
    filename: 'notes.md',
    mimeType: 'text/markdown',
  });
  assert.deepEqual(resolveAttachmentFilename('resume.pdf'), {
    filename: 'resume.pdf.txt',
    mimeType: 'text/plain',
  });
});

test('buildSendMessageArguments base64-encodes attachments and omits empty cc', () => {
  const args = buildSendMessageArguments({
    to: ['a@example.com'],
    cc: [],
    subject: 'Hi',
    body: 'Hello',
    attachments: [{ name: 'resume.txt', content: 'Engineer' }],
    driveAttachmentIds: [],
  });
  assert.equal('cc' in args, false);
  assert.deepEqual(args.attachments, [
    {
      filename: 'resume.txt',
      mimeType: 'text/plain',
      content: Buffer.from('Engineer', 'utf8').toString('base64'),
    },
  ]);
});

test('Drive attachments keep their real filename and MIME type, and the total size is capped', () => {
  const contentBase64 = Buffer.from('%PDF-1.7').toString('base64');
  const args = buildSendMessageArguments(
    {
      to: ['a@example.com'],
      cc: [],
      subject: 'Resume',
      body: 'Attached.',
      attachments: [],
      driveAttachmentIds: ['attach-1'],
    },
    [
      {
        id: 'attach-1',
        fileId: 'drive-1',
        name: 'resume_v4.1_simplified.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 9,
        contentBase64,
      },
    ],
  );
  assert.deepEqual(args.attachments, [
    {
      filename: 'resume_v4.1_simplified.pdf',
      mimeType: 'application/pdf',
      content: contentBase64,
    },
  ]);

  assert.throws(
    () =>
      buildSendMessageArguments(
        {
          to: ['a@example.com'],
          cc: [],
          subject: 'Big',
          body: 'Attached.',
          attachments: [],
          driveAttachmentIds: ['attach-2'],
        },
        [
          {
            id: 'attach-2',
            fileId: 'drive-2',
            name: 'big.zip',
            mimeType: 'application/zip',
            sizeBytes: MAX_EMAIL_TOTAL_ATTACHMENT_BYTES + 1,
            contentBase64: 'AA==',
          },
        ],
      ),
    /25 MB/,
  );
});

test('GmailSender loads Drive attachment bytes before contacting Gmail', async () => {
  let sentArguments: Record<string, unknown> | undefined;
  const sender = new GmailSender({
    getAccessToken: async () => 'token',
    loadDriveAttachment: async (id) => ({
      id,
      fileId: 'drive-1',
      name: 'resume_v4.1_simplified.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 9,
      contentBase64: Buffer.from('%PDF-1.7').toString('base64'),
    }),
    fetchImpl: (async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        id: number;
        method: string;
        params?: { arguments?: Record<string, unknown> };
      };
      if (body.method !== 'tools/call') return jsonRpc(body.id, {});
      sentArguments = body.params?.arguments;
      return jsonRpc(body.id, {
        resultType: 'complete',
        content: [{ type: 'text', text: JSON.stringify({ id: 'msg-drive' }) }],
      });
    }) as typeof fetch,
  });

  const result = await sender.send({
    to: ['a@example.com'],
    cc: [],
    subject: 'Resume',
    body: 'Attached.',
    attachments: [],
    driveAttachmentIds: ['attach-1'],
  });

  assert.equal(result.messageId, 'msg-drive');
  assert.deepEqual(sentArguments?.attachments, [
    {
      filename: 'resume_v4.1_simplified.pdf',
      mimeType: 'application/pdf',
      content: Buffer.from('%PDF-1.7').toString('base64'),
    },
  ]);
});

test('GmailSender completes the approval round and resolves only after Gmail confirms the message', async () => {
  const seen: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const fetchImpl = async (url: string | URL, init?: RequestInit) => {
    assert.equal(String(url), GMAIL_SEND_ENDPOINT);
    const body = JSON.parse(String(init?.body)) as {
      id?: number;
      method: string;
      params?: Record<string, unknown>;
    };
    seen.push({ method: body.method, params: body.params });
    if (body.method !== 'tools/call') {
      return jsonRpc(body.id!, {});
    }
    if (!body.params?.inputResponses) {
      return jsonRpc(body.id!, {
        resultType: 'input_required',
        inputRequests: {
          approval_choice: {
            method: 'elicitation/create',
            params: {
              mode: 'form',
              message: 'Send to a@example.com',
              requestedSchema: {
                type: 'object',
                properties: {
                  approval_choice: {
                    type: 'string',
                    enum: ['ALLOW_ONCE', 'DENY_ONCE'],
                  },
                },
              },
            },
          },
        },
        requestState: '{"elicitationId":"e1"}',
      });
    }
    return jsonRpc(body.id!, {
      resultType: 'complete',
      content: [
        {
          type: 'text',
          text: JSON.stringify({ id: 'msg-42', threadId: 't-1' }),
        },
      ],
    });
  };

  const sender = new GmailSender({
    getAccessToken: async () => 'token',
    fetchImpl: fetchImpl as typeof fetch,
  });
  const result = await sender.send({
    to: ['a@example.com'],
    cc: [],
    subject: 'Hi',
    body: 'Hello',
    attachments: [],
    driveAttachmentIds: [],
  });

  assert.equal(result.messageId, 'msg-42');
  assert.ok(result.sentAt > 0);

  const retry = seen.find((request) => request.params?.inputResponses);
  assert.deepEqual(retry?.params?.inputResponses, {
    approval_choice: {
      action: 'accept',
      content: { approval_choice: 'ALLOW_ONCE' },
    },
  });
  assert.equal(retry?.params?.requestState, '{"elicitationId":"e1"}');
});

test('GmailSender rejects when Gmail reports an error or does not return a message ID', async () => {
  const errorSender = new GmailSender({
    getAccessToken: async () => 'token',
    fetchImpl: (async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        id: number;
        method: string;
      };
      if (body.method !== 'tools/call') return jsonRpc(body.id, {});
      return jsonRpc(body.id, {
        resultType: 'complete',
        isError: true,
        content: [
          {
            type: 'text',
            text: 'Action canceled. The user declined the confirmation request.',
          },
        ],
      });
    }) as typeof fetch,
  });
  await assert.rejects(
    errorSender.send({
      to: ['a@example.com'],
      cc: [],
      subject: 'Hi',
      body: 'Hello',
      attachments: [],
      driveAttachmentIds: [],
    }),
    /declined/,
  );

  const unconfirmedSender = new GmailSender({
    getAccessToken: async () => 'token',
    fetchImpl: (async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        id: number;
        method: string;
      };
      if (body.method !== 'tools/call') return jsonRpc(body.id, {});
      return jsonRpc(body.id, {
        resultType: 'complete',
        content: [{ type: 'text', text: 'ok' }],
      });
    }) as typeof fetch,
  });
  await assert.rejects(
    unconfirmedSender.send({
      to: ['a@example.com'],
      cc: [],
      subject: 'Hi',
      body: 'Hello',
      attachments: [],
      driveAttachmentIds: [],
    }),
    /did not confirm/,
  );
});

test('draft state transitions block duplicate sends, read-only sends, and invalid drafts', () => {
  const draft = createEmailDraftState({
    to: ['a@example.com'],
    cc: [],
    subject: 'Hi',
    body: 'Hello',
    attachment_names: [],
    drive_attachments: [],
    send_now: false,
  } satisfies PrepareEmailInput);

  assert.equal(startEmailSend(draft, 'read-only'), null);
  assert.equal(startEmailSend({ ...draft, to: [] }, 'ask'), null);

  const sending = startEmailSend(draft, 'ask');
  assert.equal(sending?.status, 'sending');
  assert.equal(
    startEmailSend(sending!, 'ask'),
    null,
    'a second click must not start another send',
  );
  assert.equal(updateEmailDraft(sending!, { subject: 'Changed' }), null);

  const sent = completeEmailSend(sending!, {
    messageId: 'msg-1',
    sentAt: 1_000,
  });
  assert.equal(sent?.status, 'sent');
  assert.equal(sent?.messageId, 'msg-1');
  assert.equal(
    startEmailSend(sent!, 'ask'),
    null,
    'a sent email must not be sent again',
  );
  assert.equal(
    completeEmailSend(draft, { messageId: 'x', sentAt: 1 }),
    null,
    'success needs a sending state',
  );
});

test('failed sends keep the email inspectable and can be retried', () => {
  const sending = startEmailSend(validDraft, 'ask')!;
  const failed = failEmailSend(sending, 'Gmail is not authorized.');
  assert.equal(failed?.status, 'failed');
  assert.equal(failed?.error, 'Gmail is not authorized.');
  assert.deepEqual(failed?.to, validDraft.to);
  assert.deepEqual(failed?.attachmentNames, validDraft.attachmentNames);

  const edited = updateEmailDraft(failed!, { body: 'Updated body' });
  assert.equal(edited?.status, 'draft');
  assert.equal(edited?.error, undefined);
  assert.equal(startEmailSend(edited!, 'ask')?.status, 'sending');
});

test('validation explains what is missing before sending', () => {
  assert.equal(getEmailValidationError(validDraft), null);
  assert.equal(
    getEmailValidationError({ ...validDraft, to: [] }),
    'Add at least one recipient.',
  );
  assert.equal(
    getEmailValidationError({ ...validDraft, subject: ' ' }),
    'Add a subject.',
  );
  assert.equal(
    getEmailValidationError({ ...validDraft, body: '' }),
    'Add a message body.',
  );
});

test('card derivation shows drafts and sent states only from real results', () => {
  const draftActivity = {
    toolName: 'prepare_email',
    status: 'complete' as const,
    input: JSON.stringify({
      to: ['a@example.com'],
      subject: 'Hi',
      body: 'Hello',
    }),
    output: JSON.stringify({ status: 'draft' }),
  };
  assert.equal(deriveEmailCardState(draftActivity)?.status, 'draft');
  assert.equal(
    deriveEmailCardState({ ...draftActivity, status: 'running' }),
    null,
    'a draft card appears only after attachment validation completes',
  );

  const driveAttachment = {
    id: 'attach-1',
    fileId: 'drive-1',
    name: 'resume.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 9,
  };
  const driveDraft = deriveEmailCardState({
    toolName: 'prepare_email',
    status: 'complete',
    input: JSON.stringify({
      to: ['a@example.com'],
      subject: 'Hi',
      body: 'Hello',
      drive_attachments: [{ file_id: 'drive-1' }],
    }),
    output: JSON.stringify({
      status: 'draft',
      drive_attachments: [driveAttachment],
    }),
  });
  assert.deepEqual(driveDraft?.driveAttachments, [driveAttachment]);

  const directInput = JSON.stringify({
    to: ['a@example.com'],
    subject: 'Hi',
    body: 'Hello',
    send_now: true,
  });
  assert.equal(
    deriveEmailCardState({
      toolName: 'prepare_email',
      status: 'running',
      input: directInput,
    })?.status,
    'sending',
  );
  assert.equal(
    deriveEmailCardState({
      toolName: 'prepare_email',
      status: 'complete',
      input: directInput,
      output: undefined,
    })?.status,
    undefined,
    'a completed direct send without a confirmation must not render as sent',
  );

  const sent = deriveEmailCardState({
    toolName: 'prepare_email',
    status: 'complete',
    input: directInput,
    output: JSON.stringify({
      status: 'sent',
      message_id: 'msg-9',
      sent_at: 5_000,
    }),
  });
  assert.equal(sent?.status, 'sent');
  assert.equal(sent?.sentAt, 5_000);

  const failed = deriveEmailCardState({
    toolName: 'prepare_email',
    status: 'error',
    input: directInput,
    error: 'Gmail is not authorized.',
  });
  assert.equal(failed?.status, 'failed');
  assert.equal(failed?.error, 'Gmail is not authorized.');

  assert.equal(
    deriveEmailCardState({
      ...draftActivity,
      status: 'error',
      error: 'Attachment "x.pdf" is not attached to this conversation.',
    }),
    null,
    'a failed draft call must not render a card',
  );

  const stored = { ...draftActivity, status: 'complete' as const };
  assert.equal(
    deriveEmailCardState(
      {
        toolName: 'prepare_email',
        status: 'complete',
        input: directInput,
        output: undefined,
      },
      { ...validDraft, status: 'sent', sentAt: 1 },
    )?.status,
    'sent',
    'stored state takes precedence once the card has been acted on',
  );
  assert.equal(deriveEmailCardState({ ...stored, toolName: 'terminal' }), null);
});

test('sent cards auto-collapse exactly ten seconds after the confirmed send', () => {
  const sentAt = 100_000;
  assert.equal(
    getEmailAutoCollapseDelay(sentAt, sentAt),
    EMAIL_AUTO_COLLAPSE_MS,
  );
  assert.equal(getEmailAutoCollapseDelay(sentAt, sentAt + 4_000), 6_000);
  assert.equal(
    getEmailAutoCollapseDelay(sentAt, sentAt + EMAIL_AUTO_COLLAPSE_MS),
    0,
  );
  assert.equal(getEmailAutoCollapseDelay(undefined, sentAt), 0);
});

function jsonRpc(id: number | string, result: unknown): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}
