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
import type { AttachedFile } from '../shared/attachment-contracts';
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
  getMcpToolGroupId,
  getNativeToolGroupId,
  getNativeToolGroupMetadata,
  getToolsForNode,
  redactToolInputForDisplay,
  type ToolNode,
} from './tools';
import { getActiveToolNames } from './tools/tool-activation';
import {
  buildToolGroupCatalogue,
  createToolGroupSelector,
  PRELOADED_TOOL_GROUP_IDS,
  type SelectedGroup,
} from './tools/tool-group-selector';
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
  getToolPermissionMode: () => ToolPermissionMode;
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
  requestToolApproval: (request: ToolApprovalRequest, context: ToolExecutionContext) => Promise<ToolApprovalDecision>;
  requestUserQuestions: UserQuestionRequester;
  conversationAttachments?: AttachedFile[];
};

function ensureGooglePromptEndsWithUser(messages: ModelMessage[], _node: ToolNode): ModelMessage[] {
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
  const toolGroupSelector = createToolGroupSelector();
  const latestUserMessage = [...messages].reverse().find((message) => message.role === 'user')?.content ?? '';

  const recentUserContext = messages
    .filter((message) => message.role === 'user')
    .slice(-3)
    .map((message) => (typeof message.content === 'string' ? message.content : ''))
    .join('\n');
  const dynamicToolActivation = node === NODES.executor && options.mode === 'agent';
  let loadedGroupIds: Set<string> | undefined;
  if (dynamicToolActivation) {
    const availableGroupIds = new Set(options.toolRuntime.getAvailableToolGroups().map((group) => group.id));

    // Group activation is scoped to this agent run. The keyword selector is
    // only a first-pass optimization; the agent can activate any other
    // available group with load_tool_groups.
    options.toolRuntime.beginToolGroupRun(options.conversationId, PRELOADED_TOOL_GROUP_IDS);
    const currentState = options.toolRuntime.getToolGroupState(options.conversationId);
    const selectionResult = toolGroupSelector.selectGroupsForRequest(
      recentUserContext,
      options.conversationId,
      currentState.loadedGroups,
      availableGroupIds,
    );

    // Log pre-activated tool groups, the message keywords that triggered them,
    // and the model/provider that is about to run.
    logToolGroupActivation({
      conversationId: options.conversationId,
      runId: options.runId,
      mode: 'pre-activation',
      model: provider.model,
      provider: provider.kind,
      triggeredGroups: selectionResult.details,
      selectedGroupIds: selectionResult.groups,
      userMessagePreview: recentUserContext.slice(0, 200),
      previouslyLoaded: Array.from(currentState.loadedGroups),
    });

    if (selectionResult.groups.length > 0) {
      await options.toolRuntime.loadToolGroups(selectionResult.groups, options.conversationId);
    }

    loadedGroupIds = currentState.loadedGroups;
  }

  // Attribute MCP tool executions to the tool group that owns them. This is
  // presentation metadata only; execution permissions are still enforced by
  // the existing approval checks in the tool registry.
  const resolveToolIntegration = (
    toolName: string,
  ): Pick<ToolActivity, 'groupId' | 'pluginName' | 'displayName' | 'iconUrl'> => {
    const groupFor = (groupId: string | undefined) => {
      if (!groupId) return undefined;
      return toolGroupSelector.getGroupById(groupId);
    };

    const nativeGroupId = getNativeToolGroupMetadata(toolName)?.groupId;
    if (nativeGroupId) {
      const nativeGroup = groupFor(nativeGroupId);
      return {
        groupId: nativeGroupId,
        ...(nativeGroup
          ? {
              pluginName: nativeGroup.pluginName,
              displayName: nativeGroup.displayName,
            }
          : {}),
        ...(nativeGroup?.iconUrl ? { iconUrl: nativeGroup.iconUrl } : {}),
      };
    }

    const record = options.toolRuntime.getAvailableMcpTools?.().find((mcpTool) => mcpTool.id === toolName);
    if (!record) return {};
    const mcpGroupId = getMcpToolGroupId(record);
    const mcpGroup = groupFor(mcpGroupId);
    if (!mcpGroupId) return {};
    return {
      groupId: mcpGroupId,
      ...(mcpGroup ? { pluginName: mcpGroup.pluginName, displayName: mcpGroup.displayName } : {}),
      ...(mcpGroup?.iconUrl ? { iconUrl: mcpGroup.iconUrl } : {}),
    };
  };

  const tools = getToolsForNode(
    'chat',
    node,
    {
      runtime: options.toolRuntime,
      runId: options.runId,
      conversationId: options.conversationId,
      signal: options.signal,
      requestApproval: options.requestToolApproval,
      requestUserQuestions: options.requestUserQuestions,
      internetEnabled: options.internetEnabled,
      getToolPermissionMode: options.getToolPermissionMode,
      conversationAttachments: options.conversationAttachments,
      latestUserMessage:
        typeof latestUserMessage === 'string' ? latestUserMessage : '',
    },
    loadedGroupIds,
    dynamicToolActivation,
  );

  const toolNames = Object.keys(tools);
  const mcpTools =
    node === NODES.executor && options.getToolPermissionMode() !== 'read-only'
      ? (options.toolRuntime.getAvailableMcpTools?.() ?? [])
      : [];
  const getActiveTools = (loadedGroups: ReadonlySet<string>) => getActiveToolNames(toolNames, mcpTools, loadedGroups);

  const availableToolGroups = dynamicToolActivation
    ? options.toolRuntime
        .getAvailableToolGroups()
        .filter(
          (group) =>
            toolNames.some((toolName) => getNativeToolGroupId(toolName) === group.id) ||
            mcpTools.some((mcpTool) => getMcpToolGroupId(mcpTool) === group.id),
        )
    : [];
  const toolGroupCatalogue =
    dynamicToolActivation && availableToolGroups.length > 0 ? buildToolGroupCatalogue(availableToolGroups) : '';

  const promptMessages = provider.kind === 'google' ? ensureGooglePromptEndsWithUser(messages, node) : messages;
  const conversationContext = options.toolRuntime.getConversationContext?.(
    options.conversationId,
    typeof latestUserMessage === 'string' ? latestUserMessage : '',
  );

  const result = streamText({
    model: getLanguageModel(provider),
    system: [systemPrompt, toolGroupCatalogue, conversationContext].filter(Boolean).join('\n\n'),
    messages: promptMessages,
    ...(provider.kind !== 'google' && provider.kind !== 'anthropic'
      ? {
          headers: {
            'x-opencode-session': options.conversationId,
          },
        }
      : {}),
    abortSignal: options.signal,
    tools,
    stopWhen: stepCountIs(25),
    ...(dynamicToolActivation && loadedGroupIds
      ? {
          activeTools: getActiveTools(loadedGroupIds),
          // All supported provider adapters run through the AI SDK's
          // streamText, so prepareStep/activeTools apply uniformly. Only
          // translate the current loaded-group state into the active tool list;
          // group selection happens before the run or through load_tool_groups.
          prepareStep: () => ({
            activeTools: getActiveTools(options.toolRuntime.getToolGroupState(options.conversationId).loadedGroups),
          }),
        }
      : {}),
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
            input: formatToolValue(redactToolInputForDisplay(part.toolName, part.input)),
            ...resolveToolIntegration(part.toolName),
          });
          break;
        case 'tool-result':
          options.onToolActivity({
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            status: 'complete',
            input: formatToolValue(redactToolInputForDisplay(part.toolName, part.input)),
            output: formatToolValue(part.output),
            ...resolveToolIntegration(part.toolName),
          });
          break;
        case 'tool-error':
          options.onToolActivity({
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            status: 'error',
            input: formatToolValue(redactToolInputForDisplay(part.toolName, part.input)),
            error: formatToolError(part.error),
            ...resolveToolIntegration(part.toolName),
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

interface LogToolGroupActivationParams {
  conversationId: string;
  runId: string;
  mode: string;
  model: string;
  provider: string;
  triggeredGroups: SelectedGroup[];
  selectedGroupIds: string[];
  userMessagePreview: string;
  previouslyLoaded: string[];
}

function logToolGroupActivation(params: LogToolGroupActivationParams): void {
  const {
    conversationId,
    runId,
    mode,
    model,
    provider,
    triggeredGroups,
    selectedGroupIds,
    userMessagePreview,
    previouslyLoaded,
  } = params;

  const logEntry = {
    timestamp: new Date().toISOString(),
    conversationId,
    runId,
    mode,
    model,
    provider,
    triggeredGroups: triggeredGroups.map((group) => ({
      groupId: group.groupId,
      displayName: group.displayName,
      pluginName: group.pluginName,
      matchedKeywords: group.keywords,
    })),
    preActivatedGroups: selectedGroupIds,
    alreadyLoadedGroups: previouslyLoaded,
    userMessagePreview,
  };

  // Log to console for debugging/troubleshooting.
  console.log('[Tool Group Pre-Activation]', JSON.stringify(logEntry, null, 2));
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
