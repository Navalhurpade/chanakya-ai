import { NODES } from '../../../shared/chat-contracts';
import type { StoredProvider } from '../../../shared/provider-contracts';
import type { GenerateResponseOptions } from '../../engine';
import { createToolCallingNode } from '../createToolCallingNode';
import {
  EXECUTOR_TOOL_INVENTORY,
  getPermissionModeGuidance,
  getWebToolAvailabilityGuidance,
  WEB_TOOL_SELECTION_GUIDANCE,
} from '../../tool-guidance';

const PLANNER_SYSTEM_PROMPT =
  "You are the planning step of a local desktop agent. Return a short plan of at most three numbered steps. Keep it simple and specific. Use the supplied environment details rather than assuming an operating system. You have no executable tools: treat the inventory below as read-only planning information, and describe which capability the executor should use. Never write shell commands, invoke tools, perform actions, ask questions, request approval, or answer the user's request. Return only the plan.";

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
