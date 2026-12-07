import {
  registerTelemetry,
  stepCountIs,
  streamText,
  type ModelMessage,
} from 'ai';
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
  AvailableSkill,
  ToolApprovalDecision,
  ToolApprovalRequest,
  ToolExecutionContext,
  ToolRuntime,
  UserQuestionRequester,
} from '../shared/tools-contracts';
import { runAgentUnified } from './modes/agent/graph.node';
import { runAsk } from './modes/ask/ask.node';
import {
  getToolsForNode,
  redactToolInputForDisplay,
  type ToolNode,
} from './tools';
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
  onModelInfo: (modelInfo: ModelInfo) => void;
  onToolActivity: (activity: ToolActivity) => void;
  onReasoningActivity: (activity: ReasoningSegment) => void;
  onAgentStepCompleted: () => void;
  availableSkills: AvailableSkill[];
  toolRuntime: ToolRuntime;
  requestToolApproval: (
    request: ToolApprovalRequest,
    context: ToolExecutionContext,
  ) => Promise<ToolApprovalDecision>;
  requestUserQuestions: UserQuestionRequester;
};

function ensureGooglePromptEndsWithUser(
  messages: ModelMessage[],
  _node: ToolNode,
): ModelMessage[] {
  if (messages.at(-1)?.role !== 'assistant') return messages;

  const continuation = 'Continue with the requested task.';

  return [...messages, { role: 'user', content: continuation }];
}

export async function runAgentUnifiedInternal(
  messages: ChatPromptMessage[],
  provider: StoredProvider,
  options: GenerateResponseOptions,
): Promise<string> {
  // This function is used for the unified agent loop
  return runAgentUnified(messages, provider, options);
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
  const promptMessages =
    provider.kind === 'google'
      ? ensureGooglePromptEndsWithUser(messages, node)
      : messages;
  const latestUserMessage =
    [...messages].reverse().find((message) => message.role === 'user')
      ?.content ?? '';
  const conversationContext = options.toolRuntime.getConversationContext?.(
    options.conversationId,
    typeof latestUserMessage === 'string' ? latestUserMessage : '',
  );

  const result = streamText({
    model: getLanguageModel(provider),
    system: conversationContext
      ? `${systemPrompt}\n\n${conversationContext}`
      : systemPrompt,
    messages: promptMessages,
    abortSignal: options.signal,
    tools,
    stopWhen: stepCountIs(25),
  });

  let response = '';
  let activeReasoning:
    | {
        id: string;
        providerId: string;
        startedAt: number;
        text: string;
        truncated: boolean;
      }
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
    if (
      !activeReasoning ||
      activeReasoning.providerId !== providerId ||
      activeReasoning.truncated
    )
      return;

    const truncationNotice = '\n[Reasoning text truncated.]';
    const updatedText = activeReasoning.text + text;
    if (updatedText.length <= reasoningTextLimit) {
      activeReasoning.text = updatedText;
      return;
    }

    activeReasoning.text =
      updatedText.slice(0, reasoningTextLimit - truncationNotice.length) +
      truncationNotice;
    activeReasoning.truncated = true;
  };

  try {
    for await (const part of result.fullStream) {
      if (
        part.type !== 'reasoning-start' &&
        part.type !== 'reasoning-delta' &&
        part.type !== 'reasoning-end'
      ) {
        finishReasoning();
      }

      switch (part.type) {
        case 'text-delta':
          response += part.text;
          options.onTextDelta(part.text);
          break;
        case 'reasoning-start':
          startReasoning(part.id);
          break;
        case 'reasoning-delta':
          startReasoning(part.id);
          appendReasoning(part.id, part.text);
          break;
        case 'reasoning-end':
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
            input: formatToolValue(
              redactToolInputForDisplay(part.toolName, part.input),
            ),
          });
          break;
        case 'tool-result':
          options.onToolActivity({
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            status: 'complete',
            input: formatToolValue(
              redactToolInputForDisplay(part.toolName, part.input),
            ),
            output: formatToolValue(part.output),
          });
          break;
        case 'tool-error':
          options.onToolActivity({
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            status: 'error',
            input: formatToolValue(
              redactToolInputForDisplay(part.toolName, part.input),
            ),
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
    model: (bodyModel || responseMetadata.modelId || provider.model).slice(
      0,
      160,
    ),
    ...(routedVia ? { routedVia: routedVia.slice(0, 256) } : {}),
  });
  return response;
}

const TOOL_ACTIVITY_TEXT_LIMIT = 48_000;

function formatToolValue(value: unknown): string {
  const formatted = JSON.stringify(value, null, 2) ?? String(value);
  if (formatted.length <= TOOL_ACTIVITY_TEXT_LIMIT) return formatted;
  return `${formatted.slice(0, TOOL_ACTIVITY_TEXT_LIMIT)}\n... output truncated ...`;
}

function formatToolError(error: unknown): string {
  const message =
    error instanceof Error ? error.message : formatToolValue(error);
  return message.slice(0, 2_000);
}

export async function generateResponse(
  messages: ChatPromptMessage[],
  provider: StoredProvider,
  options: GenerateResponseOptions,
) {
  switch (options.mode) {
    case NODES.ask:
      return runAsk(messages, provider, options);
    case 'agent':
      return runAgentUnifiedInternal(messages, provider, options);
  }
}
