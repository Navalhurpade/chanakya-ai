import type { McpToolRecord } from '../../shared/mcp-contracts';
import { getMcpToolGroupId, getNativeToolGroupId } from './index';
import { PRELOADED_TOOL_GROUP_IDS } from './tool-group-selector';

const PRELOADED_GROUPS = new Set<string>(PRELOADED_TOOL_GROUP_IDS);

/**
 * Returns the subset of defined tools that may be exposed to the model for the
 * current step. Inactive tools stay defined internally so a later step can
 * activate their group, but they are neither described to the model nor
 * executable while inactive.
 */
export function getActiveToolNames(
  toolNames: readonly string[],
  mcpTools: readonly McpToolRecord[],
  loadedGroupIds: ReadonlySet<string>,
): string[] {
  const mcpToolsById = new Map(mcpTools.map((tool) => [tool.id, tool]));

  return toolNames.filter((toolName) => {
    const nativeGroupId = getNativeToolGroupId(toolName);
    if (nativeGroupId) {
      return (
        PRELOADED_GROUPS.has(nativeGroupId) || loadedGroupIds.has(nativeGroupId)
      );
    }

    const mcpTool = mcpToolsById.get(toolName);
    if (mcpTool) {
      const groupId = getMcpToolGroupId(mcpTool);
      return !groupId || loadedGroupIds.has(groupId);
    }

    // Ungrouped native tools (for example load_tool_groups) are always active.
    return true;
  });
}
