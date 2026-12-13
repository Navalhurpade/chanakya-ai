import assert from 'node:assert/strict';
import test from 'node:test';
import { NODES } from '../src/shared/chat-contracts';
import type { McpToolRecord } from '../src/shared/mcp-contracts';
import { getNativeToolGroupId, getToolsForNode } from '../src/ai/tools';
import { getActiveToolNames } from '../src/ai/tools/tool-activation';
import {
  BUILTIN_TOOL_GROUP_IDS,
  PRELOADED_TOOL_GROUP_IDS,
  buildToolGroupCatalogue,
  createToolGroupSelector,
} from '../src/ai/tools/tool-group-selector';
import { createDesktopToolRuntime } from '../src/main/tool-runtime';

const context = (
  overrides: {
    internetEnabled?: boolean;
    toolPermissionMode?: 'ask' | 'allow-conversation' | 'read-only';
    mcpTools?: McpToolRecord[];
  } = {},
) =>
  ({
    runtime: {
      execute: async () => ({ output: {} }),
      getAvailableMcpTools: () => overrides.mcpTools ?? [],
    },
    runId: 'run-id',
    conversationId: 'conversation-id',
    signal: new AbortController().signal,
    requestApproval: async () => 'approved',
    requestUserQuestions: async () => [],
    internetEnabled: overrides.internetEnabled ?? true,
    getToolPermissionMode: () => overrides.toolPermissionMode ?? 'allow-conversation',
  }) as never;

const mcpTool = (overrides: Partial<McpToolRecord> = {}): McpToolRecord => ({
  id: 'mcp_github_search',
  serverId: '00000000-0000-0000-0000-000000000000',
  serverName: 'github',
  name: 'search',
  description: 'Search GitHub',
  inputSchema: { type: 'object', properties: {} },
  enabled: true,
  ...overrides,
});

test('maps native tools to the documented built-in groups', () => {
  assert.equal(getNativeToolGroupId('ask_user'), BUILTIN_TOOL_GROUP_IDS.core);
  assert.equal(
    getNativeToolGroupId('manage_todo'),
    BUILTIN_TOOL_GROUP_IDS.core,
  );
  assert.equal(getNativeToolGroupId('search_web'), BUILTIN_TOOL_GROUP_IDS.web);
  assert.equal(
    getNativeToolGroupId('use_skill'),
    BUILTIN_TOOL_GROUP_IDS.skills,
  );
  assert.equal(
    getNativeToolGroupId('get_environment'),
    BUILTIN_TOOL_GROUP_IDS.environment,
  );
  assert.equal(
    getNativeToolGroupId('read_file'),
    BUILTIN_TOOL_GROUP_IDS.filesystem,
  );
  assert.equal(
    getNativeToolGroupId('memory_search'),
    BUILTIN_TOOL_GROUP_IDS.memory,
  );
  assert.equal(
    getNativeToolGroupId('memory_delete'),
    BUILTIN_TOOL_GROUP_IDS.memory,
  );
  assert.equal(
    getNativeToolGroupId('find_mcp_server'),
    BUILTIN_TOOL_GROUP_IDS.mcpManagement,
  );
  assert.equal(
    getNativeToolGroupId('terminal'),
    BUILTIN_TOOL_GROUP_IDS.terminal,
  );
  assert.equal(getNativeToolGroupId('load_tool_groups'), undefined);
});

test('preloaded groups are active and on-demand tools stay hidden', () => {
  const tools = getToolsForNode(
    'chat',
    NODES.executor,
    context(),
    undefined,
    true,
  );
  const active = new Set(
    getActiveToolNames(
      Object.keys(tools),
      [],
      new Set(PRELOADED_TOOL_GROUP_IDS),
    ),
  );

  for (const toolName of [
    'ask_user',
    'manage_todo',
    'load_tool_groups',
    'search_web',
    'scrape_web',
    'use_skill',
    'get_environment',
    'create_downloadable_file',
  ]) {
    assert.ok(active.has(toolName), `${toolName} should be active`);
  }

  for (const toolName of [
    'list_files',
    'read_file',
    'edit_file',
    'write_file',
    'memory_search',
    'memory_save',
    'memory_update',
    'memory_delete',
    'find_mcp_server',
    'install_mcp_server',
    'terminal',
  ]) {
    assert.ok(!active.has(toolName), `${toolName} should be inactive`);
  }
});

test('loading a group activates its tools for the remainder of the run', () => {
  const tools = getToolsForNode(
    'chat',
    NODES.executor,
    context(),
    undefined,
    true,
  );
  const names = Object.keys(tools);
  const loaded = new Set<string>([
    ...PRELOADED_TOOL_GROUP_IDS,
    BUILTIN_TOOL_GROUP_IDS.filesystem,
    BUILTIN_TOOL_GROUP_IDS.memory,
  ]);
  const active = new Set(getActiveToolNames(names, [], loaded));

  assert.ok(active.has('read_file'));
  assert.ok(active.has('write_file'));
  assert.ok(active.has('memory_search'));
  assert.ok(active.has('memory_save'));
  assert.ok(!active.has('terminal'));
  assert.ok(!active.has('find_mcp_server'));

  loaded.add(BUILTIN_TOOL_GROUP_IDS.terminal);
  const afterTerminal = new Set(getActiveToolNames(names, [], loaded));
  assert.ok(afterTerminal.has('terminal'));
  assert.ok(afterTerminal.has('read_file'));
  assert.ok(afterTerminal.has('memory_search'));
});

test('MCP tools follow their group activation and unknown servers stay available', () => {
  const githubTool = mcpTool();
  const customTool = mcpTool({
    id: 'mcp_custom_echo',
    serverName: 'custom-server',
    name: 'echo',
  });
  const mcpTools = [githubTool, customTool];
  const names = [githubTool.id, customTool.id, 'load_tool_groups'];

  const before = new Set(
    getActiveToolNames(names, mcpTools, new Set(PRELOADED_TOOL_GROUP_IDS)),
  );
  assert.ok(!before.has(githubTool.id));
  assert.ok(before.has(customTool.id));
  assert.ok(before.has('load_tool_groups'));

  const after = new Set(
    getActiveToolNames(
      names,
      mcpTools,
      new Set([...PRELOADED_TOOL_GROUP_IDS, 'github']),
    ),
  );
  assert.ok(after.has(githubTool.id));
});

test('Ask mode stays read-only and isolated from MCP tools', () => {
  const askTools = getToolsForNode(
    'chat',
    NODES.ask,
    context({ mcpTools: [mcpTool()] }),
  );

  assert.ok('memory_search' in askTools);
  assert.ok('read_file' in askTools);
  assert.ok('list_files' in askTools);
  assert.ok(!('load_tool_groups' in askTools));
  assert.ok(!('memory_save' in askTools));
  assert.ok(!('memory_update' in askTools));
  assert.ok(!('memory_delete' in askTools));
  assert.ok(!('terminal' in askTools));
  assert.ok(!('edit_file' in askTools));
  assert.ok(!('write_file' in askTools));
  assert.ok(!('mcp_github_search' in askTools));
});

test('validates multiple groups, duplicates, and unavailable integrations', () => {
  const selector = createToolGroupSelector();
  const available = new Set(selector.getAllGroups().map((group) => group.id));
  const loaded = new Set<string>(PRELOADED_TOOL_GROUP_IDS);

  const multiple = selector.validateGroupLoadRequest(
    [
      BUILTIN_TOOL_GROUP_IDS.filesystem,
      BUILTIN_TOOL_GROUP_IDS.memory,
      BUILTIN_TOOL_GROUP_IDS.filesystem,
    ],
    'conversation-id',
    loaded,
    available,
  );
  assert.deepEqual(multiple.valid, [
    BUILTIN_TOOL_GROUP_IDS.filesystem,
    BUILTIN_TOOL_GROUP_IDS.memory,
  ]);
  assert.deepEqual(multiple.unavailable, []);

  const already = selector.validateGroupLoadRequest(
    [BUILTIN_TOOL_GROUP_IDS.core],
    'conversation-id',
    loaded,
    available,
  );
  assert.deepEqual(already.alreadyLoaded, [BUILTIN_TOOL_GROUP_IDS.core]);

  const unavailable = selector.validateGroupLoadRequest(
    ['github'],
    'conversation-id',
    loaded,
    new Set([...available].filter((id) => id !== 'github')),
  );
  assert.deepEqual(unavailable.unavailable, ['github']);
});

test('keyword misses do not prevent discovering and activating a group', () => {
  const selector = createToolGroupSelector();
  const available = new Set(selector.getAllGroups().map((group) => group.id));
  const result = selector.selectGroupsForRequest(
    'hello there',
    'conversation-id',
    new Set(PRELOADED_TOOL_GROUP_IDS),
    available,
  );
  assert.deepEqual(result.groups, []);

  const tools = getToolsForNode(
    'chat',
    NODES.executor,
    context(),
    undefined,
    true,
  );
  const active = new Set(
    getActiveToolNames(
      Object.keys(tools),
      [],
      new Set(PRELOADED_TOOL_GROUP_IDS),
    ),
  );
  assert.ok(active.has('load_tool_groups'));

  const catalogue = buildToolGroupCatalogue(selector.getAllGroups());
  assert.match(catalogue, /- builtin\.filesystem:/);
  assert.match(catalogue, /- builtin\.core \(always active\):/);
  assert.match(catalogue, /load_tool_groups/);
});

test('runtime scopes activation to a run and reports unavailable groups', async () => {
  const activities: Array<{ groupId: string; status: string }> = [];
  const runtime = createDesktopToolRuntime(
    {} as never,
    async () => {
      throw new Error('Search should not be used.');
    },
    {} as never,
    undefined,
    { getAvailableTools: () => [] } as never,
    undefined,
    undefined,
    (activity) => activities.push(activity),
  );

  runtime.beginToolGroupRun('conversation-id', PRELOADED_TOOL_GROUP_IDS);
  assert.deepEqual(
    [...runtime.getToolGroupState('conversation-id').loadedGroups].sort(),
    [...PRELOADED_TOOL_GROUP_IDS].sort(),
  );

  const first = await runtime.loadToolGroups(
    [
      BUILTIN_TOOL_GROUP_IDS.filesystem,
      BUILTIN_TOOL_GROUP_IDS.memory,
      BUILTIN_TOOL_GROUP_IDS.filesystem,
      'github',
    ],
    'conversation-id',
  );
  assert.deepEqual(first.loaded, [
    BUILTIN_TOOL_GROUP_IDS.filesystem,
    BUILTIN_TOOL_GROUP_IDS.memory,
  ]);
  assert.deepEqual(first.unavailable, ['github']);
  assert.deepEqual(first.alreadyLoaded, []);
  assert.deepEqual(
    activities.map(({ groupId, status }) => ({ groupId, status })),
    [{ groupId: 'github', status: 'unavailable' }],
  );

  const second = await runtime.loadToolGroups(
    [BUILTIN_TOOL_GROUP_IDS.filesystem, BUILTIN_TOOL_GROUP_IDS.core],
    'conversation-id',
  );
  assert.deepEqual(second.loaded, []);
  assert.deepEqual(second.alreadyLoaded, [
    BUILTIN_TOOL_GROUP_IDS.filesystem,
    BUILTIN_TOOL_GROUP_IDS.core,
  ]);

  runtime.beginToolGroupRun('conversation-id', PRELOADED_TOOL_GROUP_IDS);
  assert.deepEqual(
    [...runtime.getToolGroupState('conversation-id').loadedGroups].sort(),
    [...PRELOADED_TOOL_GROUP_IDS].sort(),
  );
});

test('connected integrations emit group activity while built-ins stay hidden', async () => {
  const activities: Array<{ groupId: string; status: string }> = [];
  const runtime = createDesktopToolRuntime(
    {} as never,
    async () => {
      throw new Error('Search should not be used.');
    },
    {} as never,
    undefined,
    { getAvailableTools: () => [mcpTool()] } as never,
    undefined,
    undefined,
    (activity) => activities.push(activity),
  );

  runtime.beginToolGroupRun('conversation-id', PRELOADED_TOOL_GROUP_IDS);
  await runtime.loadToolGroups(
    [BUILTIN_TOOL_GROUP_IDS.filesystem, 'github'],
    'conversation-id',
  );

  assert.deepEqual(
    activities
      .filter((activity) => activity.groupId === 'github')
      .map(({ groupId, status }) => ({ groupId, status })),
    [
      { groupId: 'github', status: 'loading' },
      { groupId: 'github', status: 'loaded' },
    ],
  );
  assert.ok(activityIsMissing(activities, BUILTIN_TOOL_GROUP_IDS.filesystem));
});

function activityIsMissing(
  activities: Array<{ groupId: string; status: string }>,
  groupId: string,
) {
  return !activities.some((activity) => activity.groupId === groupId);
}
