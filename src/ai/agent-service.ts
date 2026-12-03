import type { StoredProvider } from '../shared/provider-contracts';
import type { AgentEvent, SendMessageInput, ToolApprovalRequest } from '../shared/chat-contracts';
import { generateResponse } from './engine';
import type { ToolApprovalDecision, ToolRuntime } from '../shared/tools-contracts';

export type AgentService = {
  sendMessage(input: SendMessageInput): Promise<void>;
  cancelRun(runId: string): boolean;
  decideToolApproval(runId: string, approvalId: string, decision: ToolApprovalDecision): boolean;
  subscribe(listener: (event: AgentEvent) => void): () => void;
};

type ActiveRun = {
  controller: AbortController;
  input: SendMessageInput;
};

type ProviderLoader = (providerId: string) => Promise<StoredProvider>;
type ResponseGenerator = typeof generateResponse;
type PendingApproval = {
  runId: string;
  resolve: (decision: ToolApprovalDecision) => void;
  cancel: () => void;
};

const isTerminalEvent = (event: AgentEvent) =>
  event.type === 'message-completed' || event.type === 'generation-cancelled' || event.type === 'error';

export function createAgentService(
  loadProvider: ProviderLoader,
  toolRuntime: ToolRuntime,
  generate: ResponseGenerator = generateResponse,
): AgentService {
  const activeRuns = new Map<string, ActiveRun>();
  const pendingApprovals = new Map<string, PendingApproval>();
  const listeners = new Set<(event: AgentEvent) => void>();

  function publish(event: AgentEvent) {
    for (const listener of listeners) listener(event);
  }

  function requestToolApproval(
    request: Omit<ToolApprovalRequest, 'type' | 'assistantMessageId'>,
    signal: AbortSignal,
    input: SendMessageInput,
  ): Promise<ToolApprovalDecision> {
    if (signal.aborted) return Promise.resolve('denied');

    return new Promise((resolve) => {
      let settled = false;
      const finish = (decision: ToolApprovalDecision) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        pendingApprovals.delete(request.approvalId);
        resolve(decision);
      };
      const onAbort = () => finish('denied');

      pendingApprovals.set(request.approvalId, {
        runId: input.runId,
        resolve: finish,
        cancel: onAbort,
      });
      signal.addEventListener('abort', onAbort, { once: true });

      if (signal.aborted) {
        finish('denied');
        return;
      }

      publish({
        type: 'tool-approval-requested',
        ...request,
        assistantMessageId: input.assistantMessageId,
      });
      publish({
        type: 'tool-activity',
        runId: input.runId,
        conversationId: input.conversationId,
        assistantMessageId: input.assistantMessageId,
        activity: {
          toolCallId: request.approvalId,
          toolName: request.toolName,
          status: 'awaiting-approval',
          input: formatApprovalInput(request.command, request.workingDirectory),
        },
      });
    });
  }

  function denyRunApprovals(runId: string) {
    for (const approval of pendingApprovals.values()) {
      if (approval.runId === runId) approval.cancel();
    }
  }

  async function executeRun(run: ActiveRun) {
    const { input, controller } = run;
    const eventBase = {
      runId: input.runId,
      conversationId: input.conversationId,
      assistantMessageId: input.assistantMessageId,
    };

    try {
      publish({ type: 'message-started', ...eventBase });
      const provider = await loadProvider(input.providerId);
      await generate(input.messages, provider, {
        mode: input.mode,
        internetEnabled: input.internetEnabled,
        signal: controller.signal,
        runId: input.runId,
        conversationId: input.conversationId,
        toolRuntime,
        requestToolApproval: (request, context) => requestToolApproval(request, context.signal, input),
        onTextDelta: (delta) => publish({ type: 'text-delta', ...eventBase, delta }),
        onAgentStage: (stage) => publish({ type: 'agent-stage', ...eventBase, stage }),
        onAgentPlan: (plan) => publish({ type: 'agent-plan', ...eventBase, plan }),
        onModelInfo: (modelInfo) => publish({ type: 'model-info', ...eventBase, modelInfo }),
        onToolActivity: (activity) => publish({ type: 'tool-activity', ...eventBase, activity }),
      });

      publish({
        type: controller.signal.aborted ? 'generation-cancelled' : 'message-completed',
        ...eventBase,
      });
    } catch {
      publish(
        controller.signal.aborted
          ? { type: 'generation-cancelled', ...eventBase }
          : {
              type: 'error',
              ...eventBase,
              message: 'The provider request failed. Check the API key, model ID, and endpoint settings.',
            },
      );
    } finally {
      denyRunApprovals(input.runId);
      activeRuns.delete(input.runId);
    }
  }

  return {
    async sendMessage(input) {
      if (activeRuns.has(input.runId) || activeRuns.size >= 1) {
        throw new Error('A generation is already running.');
      }

      const run = { controller: new AbortController(), input };
      activeRuns.set(input.runId, run);
      void executeRun(run);
    },

    cancelRun(runId) {
      const run = activeRuns.get(runId);
      if (!run) return false;
      run.controller.abort();
      return true;
    },

    decideToolApproval(runId, approvalId, decision) {
      const approval = pendingApprovals.get(approvalId);
      if (!approval || approval.runId !== runId) return false;
      approval.resolve(decision);
      return true;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export { isTerminalEvent };

function formatApprovalInput(command: string, workingDirectory: string): string {
  const input = JSON.stringify({ command, workingDirectory }, null, 2);
  if (input.length <= 48_000) return input;
  return `${input.slice(0, 48_000)}\n... output truncated ...`;
}
