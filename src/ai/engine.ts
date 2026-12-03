import { registerTelemetry, stepCountIs, streamText, type ModelMessage } from 'ai';
import {
  NODES,
  type AgentStage,
  type ChatMode,
  type ChatPromptMessage,
  type ModelInfo,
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
  toolRuntime: ToolRuntime;
  requestToolApproval: (
    request: ToolApprovalRequest,
    context: ToolExecutionContext,
  ) => Promise<ToolApprovalDecision>;
};

function ensureGooglePromptEndsWithUser(
  messages: ModelMessage[],
  node: ToolNode,
): ModelMessage[] {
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
    internetEnabled: options.internetEnabled,
    toolPermissionMode: options.toolPermissionMode,
  });
  const promptMessages =
    provider.kind === 'google'
      ? ensureGooglePromptEndsWithUser(messages, node)
      : messages;
  const result = streamText({
    model: getLanguageModel(provider),
    system: systemPrompt,
    messages: promptMessages,
    abortSignal: options.signal,
    tools,
    stopWhen: stepCountIs(5),
  });

  let response = '';
  for await (const part of result.fullStream) {
    switch (part.type) {
      case 'text-delta':
        response += part.text;
        options.onTextDelta(part.text);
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
