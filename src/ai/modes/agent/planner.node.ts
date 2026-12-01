import { NODES } from '../../../shared/chat-contracts';
import type { StoredProvider } from '../../../shared/provider-contracts';
import type { GenerateResponseOptions } from '../../engine';
import { createToolCallingNode } from '../createToolCallingNode';

const PLANNER_SYSTEM_PROMPT =
  "You are the planning step of a local desktop agent. Return a short plan of at most three numbered steps. Keep it simple and specific. Do not include commands, ask questions, request approval, or answer the user's request. Do not assume an operating system. Return only the plan.";

export function createPlannerNode(
  provider: StoredProvider,
  options: GenerateResponseOptions,
) {
  return createToolCallingNode({
    node: NODES.planner,
    mode: 'agent',
    systemPrompt: PLANNER_SYSTEM_PROMPT,
    provider,
    options,
    storeResponseAsPlan: true,
    streamResponse: false,
  });
}
