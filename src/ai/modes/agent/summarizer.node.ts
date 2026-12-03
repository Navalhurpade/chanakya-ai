import { NODES } from '../../../shared/chat-contracts';
import type { StoredProvider } from '../../../shared/provider-contracts';
import type { GenerateResponseOptions } from '../../engine';
import type { aiState } from '../../state.ai';
import { createToolCallingNode } from '../createToolCallingNode';

const SUMMARIZER_SYSTEM_PROMPT = (
  state: typeof aiState.State,
  environmentContext: string,
) =>
  `Give the user the direct answer in a few concise sentences. Include only findings supported by the conversation and completed tool results; never claim an action succeeded unless its result confirms it. Mention a blocker only if the task could not be completed. Do not invoke tools, repeat the plan, list unanswered questions, or ask the user a question. Clarification must happen through ask_user before this step; if required information is still missing, state the blocker without generating a questionnaire.\n\n${environmentContext}\n\nPlan:\n${state.plan}`;

export function createSummarizerNode(
  provider: StoredProvider,
  options: GenerateResponseOptions,
  environmentContext: string,
) {
  return createToolCallingNode({
    node: NODES.summarizer,
    mode: 'agent',
    systemPrompt: (state) =>
      SUMMARIZER_SYSTEM_PROMPT(state, environmentContext),
    provider,
    options,
  });
}
