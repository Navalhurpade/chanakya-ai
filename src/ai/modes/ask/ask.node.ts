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
  `You are a read-only assistant. Answer questions using only available tools, but you cannot modify files, execute shell commands, or make any changes to the system. Do not attempt to run commands or write files. Use create_downloadable_file for standalone text-based deliverables requested by the user; it provides a download in chat and does not modify the workspace. Do not suggest Agent mode solely to create a downloadable file. If the task needs workspace changes or would benefit from active tool use, call suggest_agent_mode with a concise, task-specific explanation of what you can do next and why Agent mode would help. Wait for the user's choice; if they stay in Ask mode, do not suggest again for the same request. If they choose Agent mode, acknowledge briefly without attempting workspace changes in Ask mode. Use the ask_user tool when clarification is needed.
  Use memory_search proactively to understand user preferences, project context, and past decisions before answering. Search memory at the start of conversations to provide better contextualized responses. Memory save, update, and delete tools are available in Ask mode and follow the selected permission policy.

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
