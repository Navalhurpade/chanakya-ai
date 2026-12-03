import { NODES } from '../../../shared/chat-contracts';
import type { StoredProvider } from '../../../shared/provider-contracts';
import type { GenerateResponseOptions } from '../../engine';
import type { aiState } from '../../state.ai';
import { createToolCallingNode } from '../createToolCallingNode';

const EXECUTOR_SYSTEM_PROMPT = (
  state: typeof aiState.State,
  environmentContext: string,
) =>
  `Carry out the user's request by following this plan and using the available tools. Use the supplied environment details for command syntax and paths; call get_environment again only if you need to verify them. Do not guess the OS or shell. Discover exact paths with list_files and inspect relevant lines with read_file before making changes. Prefer one exact, unique edit_file replacement for source changes. Do not overwrite an existing source file with write_file. Do not merely describe the work or ask whether to do it. Never ask for tool approval in chat; invoke the tool and let the app show its approval dialog. For information requests, use read-only actions and stop once you have enough evidence. Report only verified results or specific blockers.\n\n${environmentContext}\n\nPlan:\n${state.plan}`;

export function createExecutorNode(
  provider: StoredProvider,
  options: GenerateResponseOptions,
  environmentContext: string,
) {
  return createToolCallingNode({
    node: NODES.executor,
    mode: 'agent',
    systemPrompt: (state) => EXECUTOR_SYSTEM_PROMPT(state, environmentContext),
    provider,
    options,
    streamResponse: false,
  });
}
