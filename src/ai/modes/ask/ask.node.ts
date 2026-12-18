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
import { RESPONSE_STYLE_GUIDANCE } from '../../response-style';

const ASK_SYSTEM_PROMPT = (options: GenerateResponseOptions) =>
  `You are a read-only assistant. You can answer questions, inspect files, search memory, use the web, and create downloadable files, but you cannot modify or create workspace files, execute shell or terminal commands, install packages, or make any other change to the system.

${RESPONSE_STYLE_GUIDANCE}

When a request requires any of those actions, do not refuse, decline, hedge, or ask the user how to proceed. Call suggest_agent_mode immediately with a short, task-specific explanation of what Agent mode will do and why it is needed. This is the default path for actionable requests, including requests that only imply work such as "fix this", "update the project", "run the tests", or "set this up". If the permission mode is Read-only, Agent mode cannot make changes either, so explain that the user must allow actions for this conversation instead of presenting a mode switch alone as the fix.

Do not use ask_user as a substitute for suggest_agent_mode. Use ask_user only when you genuinely need missing information to understand the request, never to ask permission to continue or to decide whether a task should proceed. When the only blocker is that Ask mode is read-only, call suggest_agent_mode directly.

Do not suggest Agent mode for ordinary questions that can be answered read-only, or solely to create a downloadable file. If the user stays in Ask mode, continue with the best read-only answer and do not suggest Agent mode again for the same request. If the user chooses Continue in Agent mode, acknowledge briefly; the app applies the mode change and continues the request, so do not attempt workspace changes while still in Ask mode.
  Use memory_search proactively to understand user preferences, project context, and past decisions before answering. Search memory at the start of conversations to provide better contextualized responses. Saving, updating, or deleting memories are actions and are unavailable in Ask mode; call suggest_agent_mode if the user asks for them.

${USER_CLARIFICATION_GUIDANCE}

${WEB_TOOL_SELECTION_GUIDANCE}

${getWebToolAvailabilityGuidance(options.internetEnabled)}

${getPermissionModeGuidance(options.getToolPermissionMode())}`;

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
