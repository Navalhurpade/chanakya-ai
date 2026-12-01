import { END, START, StateGraph, type GraphNode } from '@langchain/langgraph';
import { NODES, type ChatPromptMessage } from '../../../shared/chat-contracts';
import { aiState } from '../../state.ai';
import type { StoredProvider } from '../../../shared/provider-contracts';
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
  const plannerNode: GraphNode<typeof aiState> = createPlannerNode(provider, options);
  const executorNode: GraphNode<typeof aiState> = createExecutorNode(provider, options);
  const summarizerNode: GraphNode<typeof aiState> = createSummarizerNode(provider, options);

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
