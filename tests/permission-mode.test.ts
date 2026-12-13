import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  sendMessageInputSchema,
  type ToolPermissionMode,
} from '../src/shared/chat-contracts';
import { storedProviderSchema } from '../src/shared/provider-contracts';
import { createAgentService } from '../src/ai/agent-service';

const provider = storedProviderSchema.parse({
  id: crypto.randomUUID(),
  kind: 'openai',
  name: 'Test provider',
  model: 'test-model',
  apiKey: 'test-key',
  enabled: true,
  allowPrivateNetwork: false,
  customHeaders: {},
});

const buildInput = (toolPermissionMode: ToolPermissionMode) =>
  sendMessageInputSchema.parse({
    mode: 'agent',
    runId: crypto.randomUUID(),
    conversationId: 'permission-test',
    assistantMessageId: crypto.randomUUID(),
    providerId: provider.id,
    internetEnabled: false,
    toolPermissionMode,
    messages: [{ role: 'user', content: 'Run the tests.' }],
  });

test(
  'permission changes apply to the run that is already in progress',
  { timeout: 5_000 },
  async () => {
    const observed: ToolPermissionMode[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const startedRun = new Promise<void>((resolve) => {
      started = resolve;
    });

    const agent = createAgentService(
      async () => provider,
      { execute: async () => ({ output: {} }) } as never,
      async (_messages, _provider, options) => {
        observed.push(options.getToolPermissionMode());
        started();
        await gate;
        observed.push(options.getToolPermissionMode());
        return 'Finished';
      },
    );

    const input = buildInput('ask');
    const completed = new Promise<void>((resolve) => {
      agent.subscribe((event) => {
        if (event.type === 'message-completed') resolve();
      });
    });

    try {
      await agent.sendMessage(input);
      await startedRun;
      assert.deepEqual(observed, ['ask']);

      assert.equal(
        agent.setToolPermissionMode(input.conversationId, 'allow-conversation'),
        true,
      );
      release();
      await completed;

      assert.deepEqual(observed, ['ask', 'allow-conversation']);
      assert.equal(
        agent.setToolPermissionMode('other-conversation', 'ask'),
        false,
      );
    } finally {
      agent.cancelRun(input.runId);
    }
  },
);

for (const [mode, expected] of [
  ['allow-conversation', 'approved'],
  ['read-only', 'denied'],
] as const) {
  test(
    `switching to ${mode} resolves a pending approval with "${expected}"`,
    { timeout: 5_000 },
    async () => {
      let decision: string | undefined;
      let resolveApproval!: () => void;
      const approvalRequested = new Promise<void>((resolve) => {
        resolveApproval = resolve;
      });

      const agent = createAgentService(
        async () => provider,
        { execute: async () => ({ output: {} }) } as never,
        async (_messages, _provider, options) => {
          decision = await options.requestToolApproval(
            {
              approvalId: `approval-${mode}`,
              runId: options.runId,
              conversationId: options.conversationId,
              toolName: 'terminal',
              details: 'echo hello',
            },
            {
              signal: options.signal,
              runId: options.runId,
              conversationId: options.conversationId,
            },
          );
          return 'Finished';
        },
      );

      const input = buildInput('ask');
      const completed = new Promise<void>((resolve) => {
        agent.subscribe((event) => {
          if (event.type === 'tool-approval-requested') resolveApproval();
          if (event.type === 'message-completed') resolve();
        });
      });

      try {
        await agent.sendMessage(input);
        await approvalRequested;
        assert.equal(decision, undefined);

        assert.equal(
          agent.setToolPermissionMode(input.conversationId, mode),
          true,
        );
        await completed;
        assert.equal(decision, expected);
      } finally {
        agent.cancelRun(input.runId);
      }
    },
  );
}
