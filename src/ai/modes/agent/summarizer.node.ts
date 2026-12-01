import { NODES } from '../../../shared/chat-contracts';
import type { StoredProvider } from '../../../shared/provider-contracts';
import type { GenerateResponseOptions } from '../../engine';
import type { aiState } from '../../state.ai';
import { createToolCallingNode } from '../createToolCallingNode';

const SUMMARIZER_SYSTEM_PROMPT = (state: typeof aiState.State) =>
  `Give the user the direct answer in a few concise sentences. Include only verified findings, and mention a blocker only if the task could not be completed. Do not repeat the plan or ask the user a question.\n\nPlan:\n${state.plan}`;

export function createSummarizerNode(
  provider: StoredProvider,
  options: GenerateResponseOptions,
) {
  return createToolCallingNode({
    node: NODES.summarizer,
    mode: 'agent',
    systemPrompt: SUMMARIZER_SYSTEM_PROMPT,
    provider,
    options,
  });
}
