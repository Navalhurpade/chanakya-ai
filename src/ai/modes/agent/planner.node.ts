import { NODES } from '../../../shared/chat-contracts';
import type { StoredProvider } from '../../../shared/provider-contracts';
import type { GenerateResponseOptions } from '../../engine';
import { createToolCallingNode } from '../createToolCallingNode';
import {
  EXECUTOR_TOOL_INVENTORY,
  getPermissionModeGuidance,
  getWebToolAvailabilityGuidance,
  USER_CLARIFICATION_GUIDANCE,
  WEB_TOOL_SELECTION_GUIDANCE,
} from '../../tool-guidance';

const PLANNER_SYSTEM_PROMPT =
  "You are the planning step of a local desktop agent. Return a short plan of at most three numbered steps. Keep it simple and specific. Use the supplied environment details rather than assuming an operating system. Treat the inventory below as planning information; do not perform actions or write shell commands. If clarification is needed or the user explicitly asks to be questioned before proceeding, call ask_user instead of putting questions in the plan or text. After receiving answers, carry their relevant details into the plan for the executor. Never request action approval or answer the user's request. Return only the plan.";

export function createPlannerNode(
  provider: StoredProvider,
  options: GenerateResponseOptions,
  environmentContext: string,
) {
  return createToolCallingNode({
    node: NODES.planner,
    mode: 'agent',
    systemPrompt: [
      PLANNER_SYSTEM_PROMPT,
      USER_CLARIFICATION_GUIDANCE,
      EXECUTOR_TOOL_INVENTORY,
      WEB_TOOL_SELECTION_GUIDANCE,
      getWebToolAvailabilityGuidance(options.internetEnabled),
      getPermissionModeGuidance(options.toolPermissionMode),
      environmentContext,
    ].join('\n\n'),
    provider,
    options,
    storeResponseAsPlan: true,
    streamResponse: false,
  });
}
