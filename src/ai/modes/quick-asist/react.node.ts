import { END, START, StateGraph, type GraphNode } from '@langchain/langgraph';
import { NODES, type ChatPromptMessage } from '../../../shared/chat-contracts';
import { aiState } from '../../state.ai';
import type { StoredProvider } from '../../../shared/provider-contracts';
import type { GenerateResponseOptions } from '../../engine';
import {
  createToolCallingNode,
  toLangChainMessage,
} from '../createToolCallingNode';
import {
  getPermissionModeGuidance,
  getWebToolAvailabilityGuidance,
  USER_CLARIFICATION_GUIDANCE,
  WEB_TOOL_SELECTION_GUIDANCE,
} from '../../tool-guidance';

const QUICK_ASSIST_SYSTEM_PROMPT = (options: GenerateResponseOptions) =>
  `You are a helpful assistant. Answer clearly and concisely. Use available tools when they are the best way to satisfy the request; do not claim to have used tools unless they were actually called. If important information is missing and affects the answer, use ask_user to collect structured clarification before proceeding.\n\n${USER_CLARIFICATION_GUIDANCE}\n\n${WEB_TOOL_SELECTION_GUIDANCE}\n\n${getWebToolAvailabilityGuidance(options.internetEnabled)}\n\n${getPermissionModeGuidance(options.toolPermissionMode)}`;

export async function runQuickAssist(
  messages: ChatPromptMessage[],
  provider: StoredProvider,
  options: GenerateResponseOptions,
): Promise<string> {
  const quickAssistNode: GraphNode<typeof aiState> = createToolCallingNode({
    node: NODES.quickAssist,
    mode: NODES.quickAssist,
    systemPrompt: QUICK_ASSIST_SYSTEM_PROMPT(options),
    provider,
    options,
  });

  const graph = new StateGraph(aiState)
    .addNode(NODES.quickAssist, quickAssistNode)
    .addEdge(START, NODES.quickAssist)
    .addEdge(NODES.quickAssist, END)
    .compile();
  const result = await graph.invoke(
    {
      mode: 'quick-assist',
      messages: messages.map(toLangChainMessage),
      plan: '',
    },
    { signal: options.signal },
  );
  const response = result.messages.at(-1)?.content;
  if (typeof response !== 'string') {
    throw new Error('Quick-assist graph did not produce a text response.');
  }
  return response;
}
