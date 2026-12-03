import { NODES } from '../../../shared/chat-contracts';
import type { StoredProvider } from '../../../shared/provider-contracts';
import type { GenerateResponseOptions } from '../../engine';
import type { aiState } from '../../state.ai';
import { createToolCallingNode } from '../createToolCallingNode';
import {
  EXECUTOR_TOOL_INVENTORY,
  getPermissionModeGuidance,
  getWebToolAvailabilityGuidance,
  USER_CLARIFICATION_GUIDANCE,
  WEB_TOOL_SELECTION_GUIDANCE,
} from '../../tool-guidance';

const EXECUTOR_SYSTEM_PROMPT = (
  state: typeof aiState.State,
  environmentContext: string,
  options: GenerateResponseOptions,
) =>
  `Carry out the user's request by following this plan and using the available tools. Use the supplied environment details for command syntax and paths; call get_environment again only if you need to verify them. Do not guess the OS or shell. Do not merely describe the work or ask whether to do it. Invoke tools directly when they are needed. If important information is missing and blocks safe or correct execution, use ask_user to ask concise structured questions, then continue with the answers. In Ask mode, the app requests action approval inline; do not ask for approval in chat. For information requests, use read-only actions and stop once you have enough evidence. Report only verified results or specific blockers.\n\n${USER_CLARIFICATION_GUIDANCE}\n\n${EXECUTOR_TOOL_INVENTORY}\n\n${WEB_TOOL_SELECTION_GUIDANCE}\n\n${getWebToolAvailabilityGuidance(options.internetEnabled)}\n\n${getPermissionModeGuidance(options.toolPermissionMode)}\n\n${environmentContext}\n\nPlan:\n${state.plan}`;

export function createExecutorNode(
  provider: StoredProvider,
  options: GenerateResponseOptions,
  environmentContext: string,
) {
  return createToolCallingNode({
    node: NODES.executor,
    mode: 'agent',
    systemPrompt: (state) =>
      EXECUTOR_SYSTEM_PROMPT(state, environmentContext, options),
    provider,
    options,
    streamResponse: false,
  });
}
