import type { ToolActivity, ToolGroupActivity } from '../shared/chat-contracts';

/**
 * Presentation-level status for a single integration shown in the composer.
 * This is derived from real activity events and is never used for permissions.
 */
export type IntegrationIndicatorStatus =
  | 'loading'
  | 'active'
  | 'complete'
  | 'error'
  | 'unavailable'
  | 'idle';

export type IntegrationIndicator = {
  key: string;
  pluginName: string;
  displayName: string;
  iconUrl?: string;
  status: IntegrationIndicatorStatus;
  toolCount: number;
};

type KnownIntegration = {
  pluginName: string;
  displayName: string;
};

const KNOWN_INTEGRATIONS: Record<string, KnownIntegration> = {
  gmail: { pluginName: 'Google Workspace', displayName: 'Gmail' },
  'google-drive': {
    pluginName: 'Google Workspace',
    displayName: 'Google Drive',
  },
  'google-calendar': {
    pluginName: 'Google Workspace',
    displayName: 'Google Calendar',
  },
  'google-workspace': {
    pluginName: 'Google Workspace',
    displayName: 'Google Workspace',
  },
  github: { pluginName: 'GitHub', displayName: 'GitHub' },
  slack: { pluginName: 'Slack', displayName: 'Slack' },
  notion: { pluginName: 'Notion', displayName: 'Notion' },
};

export function getKnownIntegration(key: string): KnownIntegration | undefined {
  return KNOWN_INTEGRATIONS[key];
}

/**
 * Maps a tool group id, plugin name, display name, or tool name to a stable
 * integration key. Multiple tool groups that belong to the same integration
 * (for example Gmail search and Gmail read) collapse to one key so the composer
 * shows a single icon per integration.
 */
export function detectIntegrationKey(
  ...values: Array<string | undefined>
): string | undefined {
  const haystack = values.filter(Boolean).join(' ').toLowerCase();
  if (!haystack) return undefined;
  if (haystack.includes('gmail')) return 'gmail';
  if (haystack.includes('drive')) return 'google-drive';
  if (haystack.includes('calendar')) return 'google-calendar';
  if (haystack.includes('github')) return 'github';
  if (haystack.includes('slack')) return 'slack';
  if (haystack.includes('notion')) return 'notion';
  if (haystack.includes('google')) return 'google-workspace';
  return undefined;
}

type Accumulator = {
  key: string;
  pluginName: string;
  displayName: string;
  iconUrl?: string;
  order: number;
  loadingGroups: Set<string>;
  hasGroupError: boolean;
  hasGroupUnavailable: boolean;
  hasRunningTools: boolean;
  hasToolError: boolean;
  hasCompletedTools: boolean;
  toolCount: number;
};

function resolveStatus(accumulator: Accumulator): IntegrationIndicatorStatus {
  if (accumulator.hasRunningTools) return 'active';
  if (accumulator.hasToolError || accumulator.hasGroupError) return 'error';
  if (accumulator.loadingGroups.size > 0) return 'loading';
  if (accumulator.hasCompletedTools) return 'complete';
  if (accumulator.hasGroupUnavailable) return 'unavailable';
  return 'idle';
}

const STATUS_ORDER: Record<IntegrationIndicatorStatus, number> = {
  active: 0,
  loading: 1,
  error: 2,
  unavailable: 3,
  complete: 4,
  idle: 5,
};

function createAccumulatorFactory(map: Map<string, Accumulator>) {
  return (
    key: string,
    identity?: { pluginName?: string; displayName?: string; iconUrl?: string },
  ): Accumulator => {
    const existing = map.get(key);
    if (existing) {
      if (identity?.iconUrl) existing.iconUrl = identity.iconUrl;
      return existing;
    }

    const known = KNOWN_INTEGRATIONS[key];
    const accumulator: Accumulator = {
      key,
      pluginName: known?.pluginName ?? identity?.pluginName ?? 'Integration',
      displayName: known?.displayName ?? identity?.displayName ?? key,
      ...(identity?.iconUrl ? { iconUrl: identity.iconUrl } : {}),
      order: map.size,
      loadingGroups: new Set<string>(),
      hasGroupError: false,
      hasGroupUnavailable: false,
      hasRunningTools: false,
      hasToolError: false,
      hasCompletedTools: false,
      toolCount: 0,
    };
    map.set(key, accumulator);
    return accumulator;
  };
}

/**
 * Builds the compact integration activity indicators for the composer from the
 * live tool-group and tool-execution events of the current assistant message.
 */
export function buildIntegrationIndicators(
  groupActivities?: ToolGroupActivity[],
  toolActivities?: ToolActivity[],
): IntegrationIndicator[] {
  const accumulators = new Map<string, Accumulator>();
  const ensure = createAccumulatorFactory(accumulators);

  for (const activity of groupActivities ?? []) {
    const key =
      detectIntegrationKey(
        activity.groupId,
        activity.pluginName,
        activity.displayName,
      ) ?? `group:${activity.groupId}`;
    const accumulator = ensure(key, {
      pluginName: activity.pluginName,
      displayName: activity.displayName,
      iconUrl: activity.iconUrl,
    });

    switch (activity.status) {
      case 'loading':
        accumulator.loadingGroups.add(activity.groupId);
        break;
      case 'loaded':
        accumulator.loadingGroups.delete(activity.groupId);
        break;
      case 'error':
        accumulator.loadingGroups.delete(activity.groupId);
        accumulator.hasGroupError = true;
        break;
      case 'unavailable':
        accumulator.loadingGroups.delete(activity.groupId);
        accumulator.hasGroupUnavailable = true;
        break;
    }
  }

  const knownKeys = new Set(accumulators.keys());

  for (const activity of toolActivities ?? []) {
    let key = detectIntegrationKey(
      activity.groupId,
      activity.displayName,
      activity.pluginName,
      activity.toolName,
    );
    // MCP tools use opaque `mcp_` namespaced ids. If a single integration was
    // loaded for this message, an MCP execution without explicit metadata can
    // only belong to that integration. Native tools must never be guessed.
    if (!key && knownKeys.size === 1 && activity.toolName.startsWith('mcp_')) {
      key = Array.from(knownKeys)[0];
    }
    if (!key) continue;

    const accumulator = ensure(key, {
      pluginName: activity.pluginName,
      displayName: activity.displayName,
      iconUrl: activity.iconUrl,
    });
    accumulator.toolCount += 1;

    if (
      activity.status === 'running' ||
      activity.status === 'awaiting-approval'
    ) {
      accumulator.hasRunningTools = true;
    } else if (activity.status === 'error') {
      accumulator.hasToolError = true;
    } else if (activity.status === 'complete') {
      accumulator.hasCompletedTools = true;
    }
  }

  return Array.from(accumulators.values())
    .sort((left, right) => {
      const byStatus =
        STATUS_ORDER[resolveStatus(left)] - STATUS_ORDER[resolveStatus(right)];
      return byStatus !== 0 ? byStatus : left.order - right.order;
    })
    .map((accumulator) => ({
      key: accumulator.key,
      pluginName: accumulator.pluginName,
      displayName: accumulator.displayName,
      ...(accumulator.iconUrl ? { iconUrl: accumulator.iconUrl } : {}),
      status: resolveStatus(accumulator),
      toolCount: accumulator.toolCount,
    }));
}

export function splitIntegrationIndicators(
  indicators: IntegrationIndicator[],
  maxVisible = 3,
): { visible: IntegrationIndicator[]; overflow: IntegrationIndicator[] } {
  const limit = Math.max(0, Math.floor(maxVisible));
  return {
    visible: indicators.slice(0, limit),
    overflow: indicators.slice(limit),
  };
}

export const INTEGRATION_STATUS_LABELS: Record<
  IntegrationIndicatorStatus,
  string
> = {
  loading: 'Loading',
  active: 'Working',
  complete: 'Done',
  error: 'Failed',
  unavailable: 'Unavailable',
  idle: 'Ready',
};
