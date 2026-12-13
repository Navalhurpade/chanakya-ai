import assert from 'node:assert/strict';
import test from 'node:test';
import { getToolsForNode } from '../src/ai/tools';
import { NODES, type ToolPermissionMode } from '../src/shared/chat-contracts';
import type { EmailMessagePayload } from '../src/shared/email-contracts';
import type { ToolRuntime } from '../src/shared/tools-contracts';

type Context = Parameters<typeof getToolsForNode>[2];

function createTools(
  permission: ToolPermissionMode,
  options: { sendError?: Error; downloadError?: Error } = {},
) {
  const sent: EmailMessagePayload[] = [];
  const approvals: string[] = [];
  const downloads: string[] = [];
  const runtime = {
    getAvailableToolGroups: () => [],
    getToolGroupState: () => ({
      loadedGroups: new Set<string>(),
      activeGroups: new Set<string>(),
      groupLoadCount: new Map<string, number>(),
    }),
    beginToolGroupRun() {},
    async loadToolGroups() {
      return { loaded: [], alreadyLoaded: [], unavailable: [] };
    },
    async sendEmail(input: EmailMessagePayload) {
      if (options.sendError) throw options.sendError;
      sent.push(input);
      return { messageId: 'msg-1', sentAt: 42 };
    },
    async downloadDriveAttachment(fileId: string) {
      if (options.downloadError) throw options.downloadError;
      downloads.push(fileId);
      return {
        id: `attach-${fileId}`,
        fileId,
        name: 'resume.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 9,
      };
    },
  } as unknown as ToolRuntime;

  const context = {
    runtime,
    runId: 'run-1',
    conversationId: 'conv-1',
    signal: new AbortController().signal,
    requestApproval: async (request: { approvalId: string }) => {
      approvals.push(request.approvalId);
      return 'approved' as const;
    },
    requestUserQuestions: async () => [],
    internetEnabled: false,
    getToolPermissionMode: () => permission,
    conversationAttachments: [
      { name: 'resume.txt', content: 'Engineer', truncated: false },
    ],
  } as unknown as Context;

  return {
    tools: getToolsForNode('chat', NODES.executor, context),
    sent,
    approvals,
    downloads,
  };
}

function execute(
  tools: ReturnType<typeof createTools>['tools'],
  input: Record<string, unknown>,
) {
  const prepare = tools.prepare_email as unknown as {
    execute: (input: unknown, options: unknown) => Promise<unknown>;
  };
  return prepare.execute(input, {
    toolCallId: 'call-1',
    messages: [],
    abortSignal: new AbortController().signal,
  });
}

const recipientInput = {
  to: ['thorisdestroyer@gmail.com'],
  subject: 'Resume',
  body: 'Attached is my resume.',
  attachment_names: ['resume.txt'],
};

test('prepare_email is offered only to the executor node', () => {
  const { tools } = createTools('ask');
  assert.ok('prepare_email' in tools);
  const askTools = getToolsForNode('chat', NODES.ask, {
    runtime: {} as ToolRuntime,
    runId: 'run-1',
    conversationId: 'conv-1',
    signal: new AbortController().signal,
    requestApproval: async () => 'approved',
    requestUserQuestions: async () => [],
    internetEnabled: false,
    getToolPermissionMode: () => 'ask',
  } as unknown as Context);
  assert.equal('prepare_email' in askTools, false);
});

test('draft mode creates no send and needs no approval, even in read-only mode', async () => {
  for (const mode of ['ask', 'allow-conversation', 'read-only'] as const) {
    const { tools, sent, approvals } = createTools(mode);
    const output = await execute(tools, recipientInput);
    assert.deepEqual(output, {
      status: 'draft',
      drive_attachments: [],
      attachments: [{ name: 'resume.txt', source: 'chat', status: 'added' }],
      attachment_count: 1,
      message: 'Draft created (not sent) with 1 attachment added: resume.txt.',
    });
    assert.equal(sent.length, 0);
    assert.equal(approvals.length, 0);
  }
});

test('direct send sends once without a per-call approval card', async () => {
  const { tools, sent, approvals } = createTools('ask');
  const output = await execute(tools, { ...recipientInput, send_now: true });

  assert.deepEqual(output, {
    status: 'sent',
    message_id: 'msg-1',
    sent_at: 42,
    drive_attachments: [],
    attachments: [{ name: 'resume.txt', source: 'chat', status: 'added' }],
    attachment_count: 1,
    message: 'Email sent with 1 attachment added: resume.txt.',
  });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].attachments, [
    { name: 'resume.txt', content: 'Engineer' },
  ]);
  assert.deepEqual(sent[0].driveAttachmentIds, []);
  assert.equal(
    approvals.length,
    0,
    'direct send must not request a pre-send approval',
  );
});

test('direct send is blocked in read-only mode and never reaches Gmail', async () => {
  const { tools, sent } = createTools('read-only');
  await assert.rejects(
    execute(tools, { ...recipientInput, send_now: true }),
    /read-only mode/,
  );
  assert.equal(sent.length, 0);
});

test('direct send rejects attachments that are not in the conversation', async () => {
  const { tools, sent } = createTools('ask');
  await assert.rejects(
    execute(tools, {
      ...recipientInput,
      attachment_names: ['missing.pdf'],
      send_now: true,
    }),
    /not attached to this conversation/,
  );
  assert.equal(sent.length, 0);
});

test('a Gmail failure surfaces as a tool error instead of a sent result', async () => {
  const { tools } = createTools('ask', {
    sendError: new Error('Gmail is not authorized.'),
  });
  await assert.rejects(
    execute(tools, { ...recipientInput, send_now: true }),
    /not authorized/,
  );
});

test('Drive attachments are downloaded and passed by ID, never by model-supplied bytes', async () => {
  const { tools, sent, downloads } = createTools('ask');
  const output = await execute(tools, {
    ...recipientInput,
    attachment_names: [],
    drive_attachments: [{ file_id: 'drive-file-1' }],
    send_now: true,
  });

  assert.deepEqual(downloads, ['drive-file-1']);
  assert.deepEqual(output, {
    status: 'sent',
    message_id: 'msg-1',
    sent_at: 42,
    drive_attachments: [
      {
        id: 'attach-drive-file-1',
        fileId: 'drive-file-1',
        name: 'resume.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 9,
      },
    ],
    attachments: [
      {
        name: 'resume.pdf',
        source: 'drive',
        status: 'added',
        file_id: 'drive-file-1',
        size_bytes: 9,
      },
    ],
    attachment_count: 1,
    message: 'Email sent with 1 attachment added: resume.pdf.',
  });
  assert.deepEqual(sent[0].driveAttachmentIds, ['attach-drive-file-1']);
  assert.deepEqual(sent[0].attachments, []);
});

test('a draft with a Drive attachment reports the resolved file metadata', async () => {
  const { tools, sent } = createTools('ask');
  const output = await execute(tools, {
    ...recipientInput,
    attachment_names: [],
    drive_attachments: [{ file_id: 'drive-file-1' }],
  });
  assert.deepEqual(output, {
    status: 'draft',
    drive_attachments: [
      {
        id: 'attach-drive-file-1',
        fileId: 'drive-file-1',
        name: 'resume.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 9,
      },
    ],
    attachments: [
      {
        name: 'resume.pdf',
        source: 'drive',
        status: 'added',
        file_id: 'drive-file-1',
        size_bytes: 9,
      },
    ],
    attachment_count: 1,
    message: 'Draft created (not sent) with 1 attachment added: resume.pdf.',
  });
  assert.equal(sent.length, 0);
});

test('a Drive download failure prevents the draft card and never sends', async () => {
  const { tools, sent } = createTools('ask', {
    downloadError: new Error('Google Drive is not connected.'),
  });
  await assert.rejects(
    execute(tools, {
      ...recipientInput,
      attachment_names: [],
      drive_attachments: [{ file_id: 'drive-file-1' }],
    }),
    /not connected/,
  );
  assert.equal(sent.length, 0);
});
