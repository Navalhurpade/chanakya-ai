import { END, START, StateGraph, type GraphNode } from '@langchain/langgraph';
import { NODES, type ChatPromptMessage } from '../../../shared/chat-contracts';
import { aiState } from '../../state.ai';
import type { StoredProvider } from '../../../shared/provider-contracts';
import {
  environmentToolInputSchema,
  environmentToolOutputSchema,
} from '../../tools/environment.tool';
import type { GenerateResponseOptions } from '../../engine';
import { createExecutorNode } from './executor.node';
import { createPlannerNode } from './planner.node';
import { createSummarizerNode } from './summarizer.node';
import { toLangChainMessage } from '../createToolCallingNode';

export async function runAgent(
  messages: ChatPromptMessage[],
  provider: StoredProvider,
  options: GenerateResponseOptions,
): Promise<string> {
  const environmentResult = await options.toolRuntime.execute(
    {
      id: `agent-environment-${options.runId}`,
      name: 'get_environment',
      input: environmentToolInputSchema.parse({}),
    },
    {
      signal: options.signal,
      runId: options.runId,
      conversationId: options.conversationId,
    },
  );
  const environment = environmentToolOutputSchema.parse(
    environmentResult.output,
  );
  const environmentContext = `Environment (get_environment output):\n${JSON.stringify(environment, null, 2)}`;

  const plannerNode: GraphNode<typeof aiState> = createPlannerNode(
    provider,
    options,
    environmentContext,
  );
  const executorNode: GraphNode<typeof aiState> = createExecutorNode(
    provider,
    options,
    environmentContext,
  );
  const summarizerNode: GraphNode<typeof aiState> = createSummarizerNode(
    provider,
    options,
    environmentContext,
  );

  const graph = new StateGraph(aiState)
    .addNode(NODES.planner, plannerNode)
    .addNode(NODES.executor, executorNode)
    .addNode(NODES.summarizer, summarizerNode)
    .addEdge(START, NODES.planner)
    .addEdge(NODES.planner, NODES.executor)
    .addEdge(NODES.executor, NODES.summarizer)
    .addEdge(NODES.summarizer, END)
    .compile();
  const result = await graph.invoke(
    {
      mode: 'agent',
      messages: messages.map(toLangChainMessage),
      plan: '',
    },
    { signal: options.signal },
  );
  const response = result.messages.at(-1)?.content;
  if (typeof response !== 'string') {
    throw new Error('Agent graph did not produce a text response.');
  }
  return response;
}
