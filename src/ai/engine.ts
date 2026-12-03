import { registerTelemetry, stepCountIs, streamText, type ModelMessage } from 'ai';
import {
  NODES,
  type AgentStage,
  type ChatMode,
  type ChatPromptMessage,
  type ModelInfo,
  type ReasoningSegment,
  type ToolPermissionMode,
  type ToolActivity,
} from '../shared/chat-contracts';
import type { StoredProvider } from '../shared/provider-contracts';
import { getLanguageModel } from '../model-manager';
import type {
  ToolApprovalDecision,
  ToolApprovalRequest,
  ToolExecutionContext,
  ToolRuntime,
  UserQuestionRequester,
} from '../shared/tools-contracts';
import { runAgent } from './modes/agent/agent.node';
import { runQuickAssist } from './modes/quick-asist/react.node';
import { getToolsForNode, type ToolNode } from './tools';
import { LangSmithTelemetry } from 'langsmith/experimental/vercel';

registerTelemetry(
  LangSmithTelemetry({
    name: 'Chanakya AI',
    runType: 'chain',
  }),
);

export type GenerateResponseOptions = {
  mode: ChatMode;
  internetEnabled: boolean;
  toolPermissionMode: ToolPermissionMode;
  signal: AbortSignal;
  runId: string;
  conversationId: string;
  onTextDelta: (delta: string) => void;
  onAgentStage: (stage: AgentStage) => void;
  onAgentPlan: (plan: string) => void;
  onModelInfo: (modelInfo: ModelInfo) => void;
  onToolActivity: (activity: ToolActivity) => void;
  onReasoningActivity: (activity: ReasoningSegment) => void;
  onAgentStepCompleted: () => void;
  toolRuntime: ToolRuntime;
  requestToolApproval: (request: ToolApprovalRequest, context: ToolExecutionContext) => Promise<ToolApprovalDecision>;
  requestUserQuestions: UserQuestionRequester;
};

function ensureGooglePromptEndsWithUser(messages: ModelMessage[], node: ToolNode): ModelMessage[] {
  if (messages.at(-1)?.role !== 'assistant') return messages;

  const continuation =
    node === NODES.summarizer
      ? 'Provide the final answer based on the completed work.'
      : 'Continue with the requested task using the plan above.';

  return [...messages, { role: 'user', content: continuation }];
}

export async function generateModelResponse(
  messages: ModelMessage[],
  provider: StoredProvider,
  options: GenerateResponseOptions,
  node: ToolNode,
  systemPrompt: string,
) {
  const tools = getToolsForNode('chat', node, {
    runtime: options.toolRuntime,
    runId: options.runId,
    conversationId: options.conversationId,
    signal: options.signal,
    requestApproval: options.requestToolApproval,
    requestUserQuestions: options.requestUserQuestions,
    internetEnabled: options.internetEnabled,
    toolPermissionMode: options.toolPermissionMode,
  });
  const promptMessages = provider.kind === 'google' ? ensureGooglePromptEndsWithUser(messages, node) : messages;
  const forceInitialUserQuestion =
    (node === NODES.quickAssist || node === NODES.planner) && explicitlyRequestsUserQuestions(messages);

  const result = streamText({
    model: getLanguageModel(provider),
    system: systemPrompt,
    messages: promptMessages,
    abortSignal: options.signal,
    tools,
    stopWhen: stepCountIs(5),
    ...(forceInitialUserQuestion
      ? {
          prepareStep: ({ stepNumber }: { stepNumber: number }) =>
            stepNumber === 0
              ? {
                  activeTools: ['ask_user'],
                  toolChoice: { type: 'tool' as const, toolName: 'ask_user' },
                }
              : { toolChoice: 'auto' },
        }
      : {}),
  });

  let response = '';
  let activeReasoning:
    | { id: string; providerId: string; startedAt: number; text: string; truncated: boolean }
    | undefined;
  let reasoningSegmentNumber = 0;
  const reasoningTextLimit = 50_000;
  const finishReasoning = () => {
    if (!activeReasoning) return;
    options.onReasoningActivity({
      id: activeReasoning.id,
      status: 'complete',
      startedAt: activeReasoning.startedAt,
      completedAt: Date.now(),
      ...(activeReasoning.text ? { text: activeReasoning.text } : {}),
    });
    activeReasoning = undefined;
  };
  const startReasoning = (providerId: string) => {
    if (activeReasoning?.providerId === providerId) return;
    finishReasoning();
    const activity = {
      id: `${node}:${++reasoningSegmentNumber}`,
      status: 'thinking',
      startedAt: Date.now(),
      text: '',
      truncated: false,
    } as const;
    activeReasoning = { ...activity, providerId };
    options.onReasoningActivity({
      id: activity.id,
      status: activity.status,
      startedAt: activity.startedAt,
    });
  };
  const appendReasoning = (providerId: string, text: string) => {
    if (!activeReasoning || activeReasoning.providerId !== providerId || activeReasoning.truncated) return;

    const truncationNotice = '\n[Reasoning text truncated.]';
    const updatedText = activeReasoning.text + text;
    if (updatedText.length <= reasoningTextLimit) {
      activeReasoning.text = updatedText;
      return;
    }

    activeReasoning.text = updatedText.slice(0, reasoningTextLimit - truncationNotice.length) + truncationNotice;
    activeReasoning.truncated = true;
  };

  try {
    for await (const part of result.fullStream) {
      if (part.type !== 'reasoning-start' && part.type !== 'reasoning-delta' && part.type !== 'reasoning-end') {
        console.log('finishReasoning type-> ', part.type);

        finishReasoning();
      }

      switch (part.type) {
        case 'text-delta':
          console.log('text-delta-> ', part.text);

          response += part.text;
          options.onTextDelta(part.text);
          break;
        case 'reasoning-start':
          console.log('reasoning-start-> ', part.id);
          startReasoning(part.id);
          break;
        case 'reasoning-delta':
          console.log('reasoning-delta-> ', part.text);
          startReasoning(part.id);
          appendReasoning(part.id, part.text);
          break;
        case 'reasoning-end':
          console.log('reasoning-end-> ', part.id);
          if (activeReasoning?.providerId === part.id) finishReasoning();
          break;
        case 'finish-step':
          if (options.mode === 'agent') options.onAgentStepCompleted();
          break;
        case 'tool-call':
          options.onToolActivity({
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            status: 'running',
            input: formatToolValue(part.input),
          });
          break;
        case 'tool-result':
          options.onToolActivity({
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            status: 'complete',
            input: formatToolValue(part.input),
            output: formatToolValue(part.output),
          });
          break;
        case 'tool-error':
          options.onToolActivity({
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            status: 'error',
            input: formatToolValue(part.input),
            error: formatToolError(part.error),
          });
          break;
        case 'error':
          throw part.error;
      }
    }
  } finally {
    finishReasoning();
  }
  const responseMetadata = await result.response;
  const bodyModel =
    responseMetadata.body &&
    typeof responseMetadata.body === 'object' &&
    'model' in responseMetadata.body &&
    typeof responseMetadata.body.model === 'string'
      ? responseMetadata.body.model
      : undefined;
  const routedVia = Object.entries(responseMetadata.headers ?? {}).find(
    ([name]) => name.toLowerCase() === 'x-routed-via',
  )?.[1];
  options.onModelInfo({
    model: (bodyModel || responseMetadata.modelId || provider.model).slice(0, 160),
    ...(routedVia ? { routedVia: routedVia.slice(0, 256) } : {}),
  });
  return response;
}

function explicitlyRequestsUserQuestions(messages: ModelMessage[]): boolean {
  const lastUserMessage = [...messages].reverse().find((message) => message.role === 'user');
  if (!lastUserMessage || typeof lastUserMessage.content !== 'string') return false;

  const prompt = lastUserMessage.content.toLowerCase();
  if (/\b(?:don't|do not|never)\s+ask\s+(?:me|us|the user)\b/.test(prompt)) {
    return false;
  }
  return (
    /\bask\s+(?:me|us|the user)\b/.test(prompt) &&
    /\b(?:first|before|everything|anything|need|preferences|clarification|questions?)\b/.test(prompt)
  );
}

const TOOL_ACTIVITY_TEXT_LIMIT = 48_000;

function formatToolValue(value: unknown): string {
  const formatted = JSON.stringify(value, null, 2) ?? String(value);
  if (formatted.length <= TOOL_ACTIVITY_TEXT_LIMIT) return formatted;
  return `${formatted.slice(0, TOOL_ACTIVITY_TEXT_LIMIT)}\n... output truncated ...`;
}

function formatToolError(error: unknown): string {
  const message = error instanceof Error ? error.message : formatToolValue(error);
  return message.slice(0, 2_000);
}

export async function generateResponse(
  messages: ChatPromptMessage[],
  provider: StoredProvider,
  options: GenerateResponseOptions,
) {
  switch (options.mode) {
    case NODES.quickAssist:
      return runQuickAssist(messages, provider, options);
    case 'agent':
      return runAgent(messages, provider, options);
  }
}
