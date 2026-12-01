import { NODES } from '../../../shared/chat-contracts';
import type { StoredProvider } from '../../../shared/provider-contracts';
import type { GenerateResponseOptions } from '../../engine';
import type { aiState } from '../../state.ai';
import { createToolCallingNode } from '../createToolCallingNode';

const EXECUTOR_SYSTEM_PROMPT = (state: typeof aiState.State) =>
  `Carry out the user's request by following this plan and using the available tools. Before any terminal command, call get_environment and use its operating system, shell, and working directory to choose valid command syntax and paths. Do not guess the OS or shell. Do not merely describe the work or ask whether to do it. Never ask for tool approval in chat; invoke the tool and let the app show its approval dialog. For information requests, use read-only actions and stop once you have enough evidence. Report only verified results or specific blockers.\n\nPlan:\n${state.plan}`;

export function createExecutorNode(
  provider: StoredProvider,
  options: GenerateResponseOptions,
) {
  return createToolCallingNode({
    node: NODES.executor,
    mode: 'agent',
    systemPrompt: EXECUTOR_SYSTEM_PROMPT,
    provider,
    options,
    streamResponse: false,
  });
}
