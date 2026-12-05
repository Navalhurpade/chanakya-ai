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

const ASK_SYSTEM_PROMPT = (options: GenerateResponseOptions) =>
  `You are a read-only assistant. Answer questions using only available tools, but you cannot modify files, execute shell commands, or make any changes to the system. Do not attempt to run commands or write files - instead, explain what would be needed to accomplish the task. If the user asks you to make any modifications, tell them to switch to Agent mode to perform the changes. Use the ask_user tool when clarification is needed.
  Use memory_search when relevant saved personal or project context could improve an answer. Memories are read-only in Ask mode.

${USER_CLARIFICATION_GUIDANCE}

${WEB_TOOL_SELECTION_GUIDANCE}

${getWebToolAvailabilityGuidance(options.internetEnabled)}

${getPermissionModeGuidance(options.toolPermissionMode)}`;

export async function runAsk(
  messages: ChatPromptMessage[],
  provider: StoredProvider,
  options: GenerateResponseOptions,
): Promise<string> {
  const askNode: GraphNode<typeof aiState> = createToolCallingNode({
    node: NODES.ask,
    mode: NODES.ask,
    systemPrompt: ASK_SYSTEM_PROMPT(options),
    provider,
    options,
  });

  const graph = new StateGraph(aiState)
    .addNode(NODES.ask, askNode)
    .addEdge(START, NODES.ask)
    .addEdge(NODES.ask, END)
    .compile();
  const result = await graph.invoke(
    {
      mode: 'ask',
      messages: messages.map(toLangChainMessage),
    },
    { signal: options.signal },
  );
  const response = result.messages.at(-1)?.content;
  if (typeof response !== 'string') {
    throw new Error('Ask node did not produce a text response.');
  }
  return response;
}
