import type { ToolGroup } from '../../shared/tools-contracts';

const MAX_TOOL_GROUP_LOADS_PER_RUN = 10;

/**
 * Built-in tool groups use the same on-demand activation as plugin/MCP groups.
 * Registry tools without group metadata are always active.
 */
export const BUILTIN_TOOL_GROUP_IDS = {
  core: 'builtin.core',
  web: 'builtin.web',
  skills: 'builtin.skills',
  environment: 'builtin.environment',
  filesystem: 'builtin.filesystem',
  memory: 'builtin.memory',
  mcpManagement: 'builtin.mcp_management',
  terminal: 'builtin.terminal',
} as const;

/** Groups whose tool schemas are always exposed, without a loader call. */
export const PRELOADED_TOOL_GROUP_IDS = [
  BUILTIN_TOOL_GROUP_IDS.core,
  BUILTIN_TOOL_GROUP_IDS.web,
  BUILTIN_TOOL_GROUP_IDS.skills,
  BUILTIN_TOOL_GROUP_IDS.environment,
] as const;

type IntentRule = {
  keywords: string[];
  groupId: string;
  priority: number;
};

const INTENT_RULES: IntentRule[] = [
  {
    keywords: [
      'web',
      'search',
      'google',
      'internet',
      'online',
      'latest',
      'news',
      'article',
      'url',
      'http',
      'website',
      'research',
      'look up',
      'lookup',
      'browse',
      'scrape',
      'fetch',
      'weather',
      'price',
      'stock',
      'current events',
      'documentation',
      'docs',
      'tutorial',
      'guide',
      'release notes',
      'changelog',
    ],
    groupId: BUILTIN_TOOL_GROUP_IDS.web,
    priority: 6,
  },
  {
    keywords: [
      'skill',
      'skills',
      'workflow',
      'runbook',
      'playbook',
      'procedure',
    ],
    groupId: BUILTIN_TOOL_GROUP_IDS.skills,
    priority: 6,
  },
  {
    keywords: [
      'environment',
      'operating system',
      'platform',
      'shell',
      'terminal',
      'command',
      'run',
      'execute',
      'npm',
      'pnpm',
      'yarn',
      'bun',
      'git',
      'install',
      'build',
      'test',
      'tests',
      'download',
      'downloadable',
      'export',
      'deliverable',
      'csv',
      'report',
      'generate a file',
      'create a file',
      'make a file',
      'json file',
      'markdown file',
      'html file',
      'text file',
    ],
    groupId: BUILTIN_TOOL_GROUP_IDS.environment,
    priority: 6,
  },
  {
    keywords: [
      'file',
      'files',
      'folder',
      'directory',
      'repo',
      'repository',
      'codebase',
      'source code',
      'code',
      'script',
      'config',
      'package.json',
      'read',
      'edit',
      'write',
      'modify',
      'refactor',
      'fix',
      'bug',
      'test',
      'tests',
      'build',
      'compile',
      'typecheck',
      'lint',
      'component',
      'module',
      'function',
      'class',
      'project',
      'workspace',
      'path',
      'add',
      'implement',
      'create',
      'update',
      'change',
      'remove',
      'delete',
      'rename',
      'move',
      'copy',
      'style',
      'ui',
      'page',
      'screen',
      'button',
      'api',
      'endpoint',
      'database',
      'schema',
      'migration',
      'error',
      'issue',
      'app',
      'application',
      'frontend',
      'backend',
      'server',
      'css',
      'html',
      'tsx',
      'typescript',
      'javascript',
      'python',
      'rust',
      'node',
      'npm',
      'package',
      'library',
      'dependency',
      'dependencies',
    ],
    groupId: BUILTIN_TOOL_GROUP_IDS.filesystem,
    priority: 6,
  },
  {
    keywords: [
      'terminal',
      'command',
      'run',
      'execute',
      'shell',
      'git',
      'npm',
      'pnpm',
      'yarn',
      'bun',
      'build',
      'test',
      'tests',
    ],
    groupId: BUILTIN_TOOL_GROUP_IDS.terminal,
    priority: 7,
  },
  {
    keywords: [
      'memory',
      'memories',
      'remember',
      'preference',
      'preferences',
      'save this',
      'save that',
      'for future',
      'note that',
      'my name',
      'i like',
      'i use',
      'i am using',
      'i prefer',
      'we use',
      'our project',
      'my project',
      'decision',
      'decided',
      'project uses',
      'tech stack',
      'update memory',
      'delete memory',
      'forget',
    ],
    groupId: BUILTIN_TOOL_GROUP_IDS.memory,
    priority: 6,
  },
  {
    keywords: [
      'mcp',
      'model context protocol',
      'install server',
      'connect server',
      'mcp server',
    ],
    groupId: BUILTIN_TOOL_GROUP_IDS.mcpManagement,
    priority: 6,
  },
  {
    keywords: ['gmail', 'email', 'mail', 'message', 'inbox', 'send', 'reply'],
    groupId: 'gmail',
    priority: 10,
  },
  {
    keywords: ['drive', 'file', 'document', 'spreadsheet', 'google drive'],
    groupId: 'google-drive',
    priority: 10,
  },
  {
    keywords: ['calendar', 'event', 'schedule', 'meeting', 'appointment'],
    groupId: 'google-calendar',
    priority: 10,
  },
  {
    keywords: [
      'github',
      'repo',
      'repository',
      'pull request',
      'issue',
      'commit',
    ],
    groupId: 'github',
    priority: 8,
  },
  {
    keywords: ['slack', 'channel', 'message', 'workspace'],
    groupId: 'slack',
    priority: 8,
  },
  {
    keywords: ['notion', 'page', 'database', 'wiki'],
    groupId: 'notion',
    priority: 8,
  },
];

function matchesKeyword(message: string, keyword: string): boolean {
  const normalized = keyword.toLowerCase();
  if (normalized.includes(' ')) return message.includes(normalized);
  const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}[a-z0-9]*`).test(message);
}

export interface SelectedGroup {
  groupId: string;
  keywords: string[];
  displayName: string;
  pluginName: string;
}

export interface SelectionResult {
  groups: string[];
  details: SelectedGroup[];
}

export class ToolGroupSelector {
  private availableGroups: Map<string, ToolGroup> = new Map();

  registerGroup(group: ToolGroup): void {
    this.availableGroups.set(group.id, group);
  }

  selectGroupsForRequest(
    userMessage: string,
    conversationId: string,
    previouslyLoaded: Set<string>,
    availableGroupIds?: ReadonlySet<string>,
  ): SelectionResult {
    const message = userMessage.toLowerCase();
    const selected = new Set<string>();
    const details: SelectedGroup[] = [];

    for (const rule of INTENT_RULES) {
      if (!this.availableGroups.has(rule.groupId)) continue;
      if (availableGroupIds && !availableGroupIds.has(rule.groupId)) continue;
      if (previouslyLoaded.has(rule.groupId)) continue;

      const matchedKeywords = rule.keywords.filter((keyword) =>
        matchesKeyword(message, keyword),
      );

      if (matchedKeywords.length > 0) {
        selected.add(rule.groupId);
        const group = this.availableGroups.get(rule.groupId)!;
        details.push({
          groupId: rule.groupId,
          keywords: matchedKeywords,
          displayName: group.displayName,
          pluginName: group.pluginName,
        });
      }
    }

    return {
      groups: Array.from(selected),
      details,
    };
  }

  validateGroupLoadRequest(
    groupIds: string[],
    conversationId: string,
    loadedGroups: Set<string>,
    availableGroupIds?: ReadonlySet<string>,
  ): {
    valid: string[];
    unavailable: string[];
    alreadyLoaded: string[];
    limitReached: boolean;
  } {
    const valid: string[] = [];
    const unavailable: string[] = [];
    const alreadyLoaded: string[] = [];
    const requested = new Set<string>();
    const remainingSlots = Math.max(
      0,
      MAX_TOOL_GROUP_LOADS_PER_RUN - loadedGroups.size,
    );

    for (const groupId of groupIds) {
      if (requested.has(groupId)) continue;
      requested.add(groupId);

      if (
        !this.availableGroups.has(groupId) ||
        (availableGroupIds && !availableGroupIds.has(groupId))
      ) {
        unavailable.push(groupId);
        continue;
      }

      if (loadedGroups.has(groupId)) {
        alreadyLoaded.push(groupId);
        continue;
      }

      if (valid.length >= remainingSlots) {
        unavailable.push(groupId);
        continue;
      }

      valid.push(groupId);
    }

    return {
      valid,
      unavailable,
      alreadyLoaded,
      limitReached: unavailable.length > 0 && valid.length >= remainingSlots,
    };
  }

  getGroupById(id: string): ToolGroup | undefined {
    return this.availableGroups.get(id);
  }

  getAllGroups(): ToolGroup[] {
    return Array.from(this.availableGroups.values());
  }

  getGroupsByPlugin(pluginId: string): ToolGroup[] {
    return Array.from(this.availableGroups.values()).filter(
      (group) => group.pluginId === pluginId,
    );
  }
}

export function buildToolGroupCatalogue(groups: ToolGroup[]): string {
  const preloaded = new Set<string>(PRELOADED_TOOL_GROUP_IDS);
  const lines = groups.map((group) => {
    const description =
      group.description ??
      `${group.displayName} tools from ${group.pluginName}.`;
    const state = preloaded.has(group.id) ? ' (always active)' : '';
    return `- ${group.id}${state}: ${description}`;
  });

  return [
    'Available tool groups (individual tool schemas are loaded on demand):',
    ...lines,
    'If a task needs a capability that is not currently available, call load_tool_groups with one or more group IDs before continuing. Activated tools become available on the next model step and stay active for the rest of this run. Do not invent tools or tell the user a capability is unavailable until you have tried loading its group.',
  ].join('\n');
}

export function createToolGroupSelector(): ToolGroupSelector {
  const selector = new ToolGroupSelector();

  selector.registerGroup({
    id: BUILTIN_TOOL_GROUP_IDS.core,
    pluginId: 'chanakya',
    pluginName: 'Chanakya',
    displayName: 'Core',
    description:
      'Ask clarification questions, manage the conversation checklist, and suggest Agent mode.',
    keywords: ['clarify', 'question', 'todo', 'checklist'],
    capabilities: ['read'],
    internal: true,
  });

  selector.registerGroup({
    id: BUILTIN_TOOL_GROUP_IDS.web,
    pluginId: 'chanakya',
    pluginName: 'Chanakya',
    displayName: 'Web',
    description: 'Search the public web and scrape page content.',
    keywords: ['web', 'search', 'scrape', 'internet', 'url', 'http'],
    capabilities: ['search', 'read'],
    internal: true,
  });

  selector.registerGroup({
    id: BUILTIN_TOOL_GROUP_IDS.skills,
    pluginId: 'chanakya',
    pluginName: 'Chanakya',
    displayName: 'Skills',
    description: 'Load the instructions for an enabled skill.',
    keywords: ['skill', 'skills', 'workflow'],
    capabilities: ['read'],
    internal: true,
  });

  selector.registerGroup({
    id: BUILTIN_TOOL_GROUP_IDS.environment,
    pluginId: 'chanakya',
    pluginName: 'Chanakya',
    displayName: 'Environment & Output',
    description:
      'Read host environment details and create downloadable text files.',
    keywords: ['environment', 'platform', 'shell', 'download', 'csv', 'report'],
    capabilities: ['read', 'write'],
    internal: true,
  });

  selector.registerGroup({
    id: BUILTIN_TOOL_GROUP_IDS.filesystem,
    pluginId: 'chanakya',
    pluginName: 'Chanakya',
    displayName: 'Filesystem',
    description: 'List, read, edit, and write workspace files.',
    keywords: ['file', 'files', 'folder', 'directory', 'code', 'project'],
    capabilities: ['read', 'write'],
    internal: true,
  });

  selector.registerGroup({
    id: BUILTIN_TOOL_GROUP_IDS.memory,
    pluginId: 'chanakya',
    pluginName: 'Chanakya',
    displayName: 'Memory',
    description: 'Search, save, update, and delete local memories.',
    keywords: ['memory', 'remember', 'preference', 'decision'],
    capabilities: ['search', 'write'],
    internal: true,
  });

  selector.registerGroup({
    id: BUILTIN_TOOL_GROUP_IDS.mcpManagement,
    pluginId: 'chanakya',
    pluginName: 'Chanakya',
    displayName: 'MCP Management',
    description: 'Find and install MCP servers.',
    keywords: ['mcp', 'model context protocol', 'install server'],
    capabilities: ['read', 'write'],
    internal: true,
  });

  selector.registerGroup({
    id: BUILTIN_TOOL_GROUP_IDS.terminal,
    pluginId: 'chanakya',
    pluginName: 'Chanakya',
    displayName: 'Terminal',
    description:
      'Run local shell commands for builds, tests, and project work.',
    keywords: ['terminal', 'command', 'run', 'shell', 'git'],
    capabilities: ['write'],
    internal: true,
  });

  selector.registerGroup({
    id: 'gmail',
    pluginId: 'google-workspace',
    pluginName: 'Google Workspace',
    displayName: 'Gmail',
    description: 'Search, read, and send Gmail messages.',
    iconUrl: undefined,
    keywords: ['gmail', 'email', 'mail'],
    capabilities: ['search', 'read', 'write'],
  });

  selector.registerGroup({
    id: 'google-drive',
    pluginId: 'google-workspace',
    pluginName: 'Google Workspace',
    displayName: 'Google Drive',
    description: 'Search, read, and write Google Drive files.',
    iconUrl: undefined,
    keywords: ['drive', 'file', 'document'],
    capabilities: ['search', 'read', 'write'],
  });

  selector.registerGroup({
    id: 'google-calendar',
    pluginId: 'google-workspace',
    pluginName: 'Google Workspace',
    displayName: 'Google Calendar',
    description: 'Read and manage Google Calendar events.',
    iconUrl: undefined,
    keywords: ['calendar', 'event', 'schedule'],
    capabilities: ['read', 'write'],
  });

  selector.registerGroup({
    id: 'github',
    pluginId: 'github',
    pluginName: 'GitHub',
    displayName: 'GitHub',
    description: 'Search repositories, issues, and pull requests.',
    iconUrl: undefined,
    keywords: ['github', 'repo', 'repository'],
    capabilities: ['read', 'write'],
  });

  selector.registerGroup({
    id: 'slack',
    pluginId: 'slack',
    pluginName: 'Slack',
    displayName: 'Slack',
    description: 'Read channels and send Slack messages.',
    iconUrl: undefined,
    keywords: ['slack', 'channel', 'message'],
    capabilities: ['read', 'write'],
  });

  selector.registerGroup({
    id: 'notion',
    pluginId: 'notion',
    pluginName: 'Notion',
    displayName: 'Notion',
    description: 'Search and edit Notion pages and databases.',
    iconUrl: undefined,
    keywords: ['notion', 'page', 'database'],
    capabilities: ['read', 'write'],
  });

  return selector;
}
