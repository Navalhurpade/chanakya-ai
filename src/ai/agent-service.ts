import type { StoredProvider } from '../shared/provider-contracts';
import {
  areUserQuestionAnswersValid,
  type AgentEvent,
  type SendMessageInput,
  type ToolPermissionMode,
  type UserQuestion,
  type UserQuestionAnswer,
} from '../shared/chat-contracts';
import { generateResponse } from './engine';
import type {
  ToolApprovalDecision,
  ToolApprovalRequest,
  ToolRuntime,
} from '../shared/tools-contracts';

export type AgentService = {
  sendMessage(input: SendMessageInput): Promise<void>;
  cancelRun(runId: string): boolean;
  decideToolApproval(
    runId: string,
    approvalId: string,
    decision: ToolApprovalDecision,
  ): boolean;
  answerUserQuestions(
    runId: string,
    requestId: string,
    answers: UserQuestionAnswer[],
  ): boolean;
  setToolPermissionMode(
    conversationId: string,
    mode: ToolPermissionMode,
  ): boolean;
  subscribe(listener: (event: AgentEvent) => void): () => void;
  publishToolGroupActivity(activity: {
    groupId: string;
    pluginName: string;
    displayName: string;
    status: 'loading' | 'loaded' | 'active' | 'error' | 'unavailable';
    iconUrl?: string;
  }): void;
};

type ActiveRun = {
  controller: AbortController;
  input: SendMessageInput;
  permissionMode: ToolPermissionMode;
};

type ProviderLoader = (providerId: string) => Promise<StoredProvider>;
type ResponseGenerator = typeof generateResponse;
type PendingApproval = {
  runId: string;
  resolve: (decision: ToolApprovalDecision) => void;
  cancel: () => void;
};
type PendingUserQuestion = {
  runId: string;
  questions: UserQuestion[];
  resolve: (answers: UserQuestionAnswer[]) => void;
  cancel: () => void;
};

const isTerminalEvent = (event: AgentEvent) =>
  event.type === 'message-completed' ||
  event.type === 'generation-cancelled' ||
  event.type === 'error';

export function createAgentService(
  loadProvider: ProviderLoader,
  toolRuntime: ToolRuntime,
  generate: ResponseGenerator = generateResponse,
): AgentService {
  const activeRuns = new Map<string, ActiveRun>();
  const pendingApprovals = new Map<string, PendingApproval>();
  const pendingUserQuestions = new Map<string, PendingUserQuestion>();
  const listeners = new Set<(event: AgentEvent) => void>();

  function publish(event: AgentEvent) {
    for (const listener of listeners) listener(event);
  }

  function requestToolApproval(
    request: ToolApprovalRequest,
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
          input: request.details,
        },
      });
    });
  }

  function requestUserQuestions(
    request: { requestId: string; questions: UserQuestion[] },
    signal: AbortSignal,
    input: SendMessageInput,
  ): Promise<UserQuestionAnswer[]> {
    if (signal.aborted)
      return Promise.reject(new Error('The user question was cancelled.'));
    if (pendingUserQuestions.has(request.requestId)) {
      return Promise.reject(
        new Error('This user question request is already active.'),
      );
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        signal.removeEventListener('abort', onAbort);
        pendingUserQuestions.delete(request.requestId);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('The user question was cancelled.'));
      };
      const resolveAnswers = (answers: UserQuestionAnswer[]) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(answers);
      };

      pendingUserQuestions.set(request.requestId, {
        runId: input.runId,
        questions: request.questions,
        resolve: resolveAnswers,
        cancel: onAbort,
      });
      signal.addEventListener('abort', onAbort, { once: true });

      if (signal.aborted) {
        onAbort();
        return;
      }

      publish({
        type: 'user-question-requested',
        runId: input.runId,
        conversationId: input.conversationId,
        assistantMessageId: input.assistantMessageId,
        requestId: request.requestId,
        questions: request.questions,
      });
    });
  }

  function cancelRunInteractions(runId: string) {
    for (const approval of pendingApprovals.values()) {
      if (approval.runId === runId) approval.cancel();
    }
    for (const question of pendingUserQuestions.values()) {
      if (question.runId === runId) question.cancel();
    }
  }

  async function executeRun(run: ActiveRun) {
    const { input, controller } = run;
    let completedStepCount = 0;
    const eventBase = {
      runId: input.runId,
      conversationId: input.conversationId,
      assistantMessageId: input.assistantMessageId,
    };

    try {
      publish({ type: 'message-started', ...eventBase });
      const provider = await loadProvider(input.providerId);
      const activeProvider: StoredProvider = input.model
        ? { ...provider, model: input.model }
        : provider;
      const availableSkills =
        input.mode === 'agent'
          ? ((await toolRuntime.getAvailableSkills?.()) ?? [])
          : [];
      await generate(input.messages, activeProvider, {
        mode: input.mode,
        internetEnabled: input.internetEnabled,
        getToolPermissionMode: () => run.permissionMode,
        conversationAttachments: input.messages.flatMap(
          (message) => message.attachments ?? [],
        ),
        signal: controller.signal,
        runId: input.runId,
        conversationId: input.conversationId,
        toolRuntime,
        requestToolApproval: (request, context) =>
          requestToolApproval(request, context.signal, input),
        requestUserQuestions: (request, context) =>
          requestUserQuestions(request, context.signal, input),
        onTextDelta: (delta) =>
          publish({ type: 'text-delta', ...eventBase, delta }),
        onAgentStage: (stage) =>
          publish({ type: 'agent-stage', ...eventBase, stage }),
        onModelInfo: (modelInfo) =>
          publish({ type: 'model-info', ...eventBase, modelInfo }),
        onToolActivity: (activity) =>
          publish({ type: 'tool-activity', ...eventBase, activity }),
        onReasoningActivity: (activity) =>
          publish({ type: 'reasoning-activity', ...eventBase, activity }),
        onAgentStepCompleted: () =>
          publish({
            type: 'agent-step-count',
            ...eventBase,
            stepCount: ++completedStepCount,
          }),
        availableSkills,
      });

      publish({
        type: controller.signal.aborted
          ? 'generation-cancelled'
          : 'message-completed',
        ...eventBase,
      });
    } catch {
      publish(
        controller.signal.aborted
          ? { type: 'generation-cancelled', ...eventBase }
          : {
              type: 'error',
              ...eventBase,
              message:
                'The provider request failed. Check the API key, model ID, and endpoint settings.',
            },
      );
    } finally {
      cancelRunInteractions(input.runId);
      activeRuns.delete(input.runId);
    }
  }

  return {
    async sendMessage(input) {
      if (activeRuns.has(input.runId) || activeRuns.size >= 1) {
        throw new Error('A generation is already running.');
      }

      const run = {
        controller: new AbortController(),
        input,
        permissionMode: input.toolPermissionMode,
      };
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

    answerUserQuestions(runId, requestId, answers) {
      const question = pendingUserQuestions.get(requestId);
      if (!question || question.runId !== runId) return false;
      if (!areUserQuestionAnswersValid(question.questions, answers))
        return false;
      question.resolve(answers);
      return true;
    },

    setToolPermissionMode(conversationId, mode) {
      const run = Array.from(activeRuns.values()).find(
        (candidate) => candidate.input.conversationId === conversationId,
      );
      if (!run) return false;

      // The running graph reads this getter for every tool execution, so the
      // change applies to the current run instead of the next message.
      run.permissionMode = mode;

      if (mode === 'allow-conversation' || mode === 'read-only') {
        const decision = mode === 'read-only' ? 'denied' : 'approved';
        for (const approval of pendingApprovals.values()) {
          if (approval.runId !== run.input.runId) continue;
          approval.resolve(decision);
        }
      }
      return true;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    publishToolGroupActivity(activity) {
      const latestRun = Array.from(activeRuns.values()).at(-1);
      if (!latestRun) return;
      publish({
        type: 'tool-group-activity',
        runId: latestRun.input.runId,
        conversationId: latestRun.input.conversationId,
        assistantMessageId: latestRun.input.assistantMessageId,
        activity,
      });
    },
  };
}

export { isTerminalEvent };
