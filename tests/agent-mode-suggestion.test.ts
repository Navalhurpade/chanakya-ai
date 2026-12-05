import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AGENT_MODE_SUGGESTION_QUESTION_ID,
  sendMessageInputSchema,
  type AgentEvent,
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

for (const decision of ['continue-in-agent', 'stay-in-ask'] as const) {
  test(
    `waits for the user to choose ${decision}`,
    { timeout: 5_000 },
    async () => {
      let completed = false;
      let receivedDecision: unknown;
      let resolveQuestion!: (
        event: Extract<AgentEvent, { type: 'user-question-requested' }>,
      ) => void;
      let resolveCompletion!: () => void;
      const questionRequested = new Promise<
        Extract<AgentEvent, { type: 'user-question-requested' }>
      >((resolve) => {
        resolveQuestion = resolve;
      });
      const runCompleted = new Promise<void>((resolve) => {
        resolveCompletion = resolve;
      });
      const runtime = {
        execute: async () => ({ output: {} }),
      };
      const agent = createAgentService(
        async () => provider,
        runtime,
        async (_messages, _provider, options) => {
          const answers = await options.requestUserQuestions(
            {
              requestId: 'suggestion-tool-call',
              questions: [
                {
                  id: AGENT_MODE_SUGGESTION_QUESTION_ID,
                  type: 'single-choice',
                  prompt: 'Continue this task with Agent mode?',
                  required: true,
                  options: [
                    {
                      value: 'continue-in-agent',
                      label: 'Continue in Agent mode',
                    },
                    { value: 'stay-in-ask', label: 'Stay in Ask mode' },
                  ],
                },
              ],
            },
            {
              signal: options.signal,
              runId: options.runId,
              conversationId: options.conversationId,
            },
          );
          receivedDecision = answers[0]?.value;
          return 'Finished';
        },
      );
      const input = sendMessageInputSchema.parse({
        mode: 'ask',
        runId: crypto.randomUUID(),
        conversationId: 'suggestion-test',
        assistantMessageId: crypto.randomUUID(),
        providerId: provider.id,
        internetEnabled: false,
        messages: [{ role: 'user', content: 'Please update this project.' }],
      });
      const unsubscribe = agent.subscribe((event) => {
        if (event.type === 'user-question-requested') resolveQuestion(event);
        if (event.type === 'message-completed') {
          completed = true;
          resolveCompletion();
        }
      });

      try {
        await agent.sendMessage(input);
        const request = await questionRequested;
        assert.equal(request.requestId, 'suggestion-tool-call');
        assert.equal(completed, false);

        assert.equal(
          agent.answerUserQuestions(input.runId, request.requestId, [
            {
              questionId: AGENT_MODE_SUGGESTION_QUESTION_ID,
              value: decision,
            },
          ]),
          true,
        );
        await runCompleted;
        assert.equal(receivedDecision, decision);
      } finally {
        unsubscribe();
        agent.cancelRun(input.runId);
      }
    },
  );
}
