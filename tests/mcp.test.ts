import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { McpServerConfig } from '../src/shared/mcp-contracts';
import type { McpToolRecord } from '../src/shared/mcp-contracts';
import type { ToolExecutionContext } from '../src/shared/tools-contracts';
import { getToolsForNode } from '../src/ai/tools';
import { NODES } from '../src/shared/chat-contracts';
import type { ToolRuntime } from '../src/shared/tools-contracts';
import { McpClientManager } from '../src/main/mcp-client-manager';
import {
  McpStdioProcessManager,
  type McpProcessController,
} from '../src/main/mcp-process-manager';
import { McpStore } from '../src/main/mcp-store';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const toolSchema = {
  type: 'object',
  properties: { query: { type: 'string', minLength: 1 } },
  required: ['query'],
};

class FakeClient {
  connectCount = 0;
  callCount = 0;
  closeCount = 0;
  toolOutput = 'result';
  lastCall?: { name: string; arguments?: Record<string, unknown> };

  async connect() {
    this.connectCount += 1;
  }

  async close() {
    this.closeCount += 1;
  }

  getServerCapabilities() {
    return { tools: {} };
  }

  async listTools() {
    return {
      tools: [
        {
          name: 'search',
          description: 'Search external data.',
          inputSchema: toolSchema,
        },
      ],
    };
  }

  async callTool(params: {
    name: string;
    arguments?: Record<string, unknown>;
  }) {
    this.callCount += 1;
    this.lastCall = params;
    return {
      content: [{ type: 'text' as const, text: this.toolOutput }],
    };
  }
}

class FakeProcessManager implements McpProcessController {
  private readonly processes = new Map<
    string,
    {
      transport: StdioClientTransport;
      onExit: () => void;
    }
  >();

  start(
    config: McpServerConfig,
    callbacks: { onExit: () => void; onError: (error: Error) => void },
  ) {
    const transport = {} as StdioClientTransport;
    this.processes.set(config.id, { transport, onExit: callbacks.onExit });
    return transport;
  }

  async restart(
    config: McpServerConfig,
    callbacks: { onExit: () => void; onError: (error: Error) => void },
  ) {
    await this.stop(config.id);
    return this.start(config, callbacks);
  }

  async stop(serverId: string, expectedTransport?: StdioClientTransport) {
    const process = this.processes.get(serverId);
    if (
      !process ||
      (expectedTransport && process.transport !== expectedTransport)
    ) {
      return;
    }
    this.processes.delete(serverId);
    process.onExit();
  }

  async stopAll() {
    for (const id of this.processes.keys()) await this.stop(id);
  }

  crash(serverId: string) {
    const process = this.processes.get(serverId);
    if (!process) return;
    this.processes.delete(serverId);
    process.onExit();
  }

  isManaged(serverId: string, transport: StdioClientTransport) {
    return this.processes.get(serverId)?.transport === transport;
  }
}

function createManager() {
  const processes = new FakeProcessManager();
  const clients: FakeClient[] = [];
  const manager = new McpClientManager(processes, () => {
    const client = new FakeClient();
    clients.push(client);
    return client as unknown as Client;
  });
  return { manager, processes, clients };
}

function addServer(manager: McpClientManager) {
  const id = randomUUID();
  manager.addServer(
    {
      name: 'Test server',
      command: 'node',
      args: [],
      workingDirectory: process.cwd(),
      enabled: true,
    },
    id,
  );
  return id;
}

const executionContext: ToolExecutionContext = {
  signal: new AbortController().signal,
};

test('discovers namespaced tools and deduplicates concurrent connects', async () => {
  const { manager, clients } = createManager();
  const firstId = addServer(manager);
  const secondId = addServer(manager);

  await Promise.all([
    manager.connectServer(firstId),
    manager.connectServer(firstId),
  ]);
  await manager.connectServer(secondId);

  assert.equal(clients.length, 2);
  assert.deepEqual(
    clients.map(({ connectCount }) => connectCount),
    [1, 1],
  );
  const tools = manager.getAvailableTools();
  assert.equal(tools.length, 2);
  assert.notEqual(tools[0].id, tools[1].id);
  assert.ok(tools.every(({ id }) => id.startsWith('mcp_') && id.length <= 64));
});

test('calls server tools by their unprefixed name when a prefix is configured', async () => {
  const { manager, clients } = createManager();
  const id = randomUUID();
  manager.addServer(
    {
      name: 'Gmail',
      command: 'node',
      args: [],
      workingDirectory: process.cwd(),
      namePrefix: 'gmail',
      enabled: true,
    },
    id,
  );
  await manager.connectServer(id);
  const tool = manager.getAvailableTools()[0];
  assert.equal(tool.name, 'gmail_search');

  await manager.executeTool(tool.id, { query: 'hello' }, executionContext);

  assert.equal(clients[0].lastCall?.name, 'search');
});

test('disabled servers and tools are unavailable at discovery and execution', async () => {
  const { manager, clients } = createManager();
  const serverId = addServer(manager);
  await manager.connectServer(serverId);
  const tool = manager.getAvailableTools()[0];

  manager.setToolEnabled(serverId, tool.name, false);
  assert.equal(manager.getAvailableTools().length, 0);
  await assert.rejects(
    manager.executeTool(tool.id, { query: 'hello' }, executionContext),
    /unavailable or disabled/,
  );
  assert.equal(clients[0].callCount, 0);

  manager.setToolEnabled(serverId, tool.name, true);
  await manager.setServerEnabled(serverId, false);
  assert.equal(manager.getAvailableTools().length, 0);
  await assert.rejects(
    manager.executeTool(tool.id, { query: 'hello' }, executionContext),
    /unavailable or disabled/,
  );
});

test('revalidates tool arguments before sending them to the server', async () => {
  const { manager, clients } = createManager();
  const serverId = addServer(manager);
  await manager.connectServer(serverId);
  const tool = manager.getAvailableTools()[0];

  await assert.rejects(
    manager.executeTool(tool.id, { query: '' }, executionContext),
  );
  assert.equal(clients[0].callCount, 0);
});

test('bounds MCP tool output before returning it to the model', async () => {
  const { manager, clients } = createManager();
  const serverId = addServer(manager);
  await manager.connectServer(serverId);
  const tool = manager.getAvailableTools()[0];
  clients[0].toolOutput = 'x'.repeat(1_100_000);

  const result = await manager.executeTool(
    tool.id,
    { query: 'hello' },
    executionContext,
  );

  assert.equal((result as { truncated?: boolean }).truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 1_000_000);
});

test('disconnect immediately removes registered tools', async () => {
  const { manager, clients } = createManager();
  const serverId = addServer(manager);
  await manager.connectServer(serverId);
  const tool = manager.getAvailableTools()[0];

  await manager.disconnectServer(serverId);

  assert.equal(manager.getAvailableTools().length, 0);
  assert.equal(clients[0].closeCount, 1);
  await assert.rejects(
    manager.executeTool(tool.id, { query: 'hello' }, executionContext),
    /unavailable or disabled/,
  );
});

test('unexpected process exit immediately removes discovered tools', async () => {
  const { manager, processes } = createManager();
  const serverId = addServer(manager);
  await manager.connectServer(serverId);

  processes.crash(serverId);

  assert.equal(manager.getAvailableTools().length, 0);
  assert.equal(manager.listServers()[0].status, 'disconnected');
});

test('restart replaces the old client and registers tools once', async () => {
  const { manager, clients } = createManager();
  const serverId = addServer(manager);
  await manager.connectServer(serverId);
  const initialToolId = manager.getAvailableTools()[0].id;

  await manager.restartServer(serverId);

  assert.equal(clients.length, 2);
  assert.equal(clients[0].closeCount, 1);
  assert.equal(manager.getAvailableTools().length, 1);
  assert.equal(manager.getAvailableTools()[0].id, initialToolId);
});

test('MCP tools are Agent-only and use the existing approval gate', async () => {
  const tool: McpToolRecord = {
    id: 'mcp_test_search',
    serverId: randomUUID(),
    serverName: 's'.repeat(80),
    name: 't'.repeat(128),
    description: 'Search external data.',
    inputSchema: toolSchema,
    enabled: true,
  };
  let executions = 0;
  let approvalToolName = '';
  const runtime: ToolRuntime = {
    async execute() {
      return { output: null };
    },
    getAvailableMcpTools: () => [tool],
    async executeMcpTool() {
      executions += 1;
      return { content: 'ok' };
    },
  };
  const controller = new AbortController();
  const context: Parameters<typeof getToolsForNode>[2] = {
    runtime,
    runId: randomUUID(),
    conversationId: randomUUID(),
    signal: controller.signal,
    requestApproval: async (request) => {
      approvalToolName = request.toolName;
      return 'denied';
    },
    requestUserQuestions: async () => [],
    internetEnabled: true,
    getToolPermissionMode: () => 'ask',
  };

  const askTools = getToolsForNode('chat', NODES.ask, context);
  const agentTools = getToolsForNode('chat', NODES.executor, context);
  const readOnlyTools = getToolsForNode('chat', NODES.executor, {
    ...context,
    getToolPermissionMode: () => 'read-only',
  });
  assert.equal(askTools[tool.id], undefined);
  assert.ok(agentTools[tool.id]);
  assert.equal(readOnlyTools[tool.id], undefined);

  const execute = (
    agentTools[tool.id] as unknown as {
      execute: (
        input: unknown,
        options: { toolCallId: string; abortSignal: AbortSignal },
      ) => Promise<unknown>;
    }
  ).execute;
  await assert.rejects(
    execute(
      { query: 'hello' },
      {
        toolCallId: randomUUID(),
        abortSignal: controller.signal,
      },
    ),
    /Permission denied/,
  );
  assert.equal(executions, 0);
  assert.ok(approvalToolName.length <= 128);
});

test('STDIO process manager rejects relative executable paths', () => {
  const processes = new McpStdioProcessManager();
  const id = randomUUID();
  assert.throws(
    () =>
      processes.start(
        {
          id,
          name: 'Invalid server',
          command: 'node',
          args: [],
          workingDirectory: process.cwd(),
          env: {},
          enabled: true,
        },
        { onExit: () => {}, onError: () => {} },
      ),
    /absolute, valid path/,
  );
});

async function createTempStore(): Promise<{ store: McpStore; dir: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-mcp-test-'));
  const fakeStorage = {
    isAsyncEncryptionAvailable: async () => true,
    encryptString: (input: string) => Buffer.from(`encrypted:${input}`),
    decryptStringAsync: async (input: Buffer) => ({
      result: input.toString().replace(/^encrypted:/, ''),
    }),
  } as unknown as typeof import('electron').safeStorage;
  return { store: new McpStore(dir, fakeStorage), dir };
}

function createManagerWithStore(
  store: McpStore,
  clients: FakeClient[],
): McpClientManager {
  return new McpClientManager(
    new FakeProcessManager(),
    () => {
      const client = new FakeClient();
      clients.push(client);
      return client as unknown as Client;
    },
    store,
  );
}

test('McpStore round-trips encrypted server configuration and tool enablement', async () => {
  const { store, dir } = await createTempStore();
  try {
    const id = randomUUID();
    const config: McpServerConfig = {
      id,
      name: 'Persistent server',
      command: '/usr/bin/node',
      args: ['--version'],
      workingDirectory: os.tmpdir(),
      env: { SECRET: 'do-not-log' },
      enabled: true,
    };
    await store.save([{ config, toolEnabled: { search: false } }]);

    const loaded = await store.load();
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].config.id, id);
    assert.equal(loaded[0].config.name, 'Persistent server');
    assert.equal(loaded[0].config.enabled, true);
    assert.deepEqual(loaded[0].config.env, { SECRET: 'do-not-log' });
    assert.deepEqual(loaded[0].toolEnabled, { search: false });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('manager.initialize hydrates persisted servers without connecting them', async () => {
  const { store, dir } = await createTempStore();
  const clients: FakeClient[] = [];
  try {
    const id = randomUUID();
    await store.save([
      {
        config: {
          id,
          name: 'Hydrated server',
          command: '/usr/bin/node',
          args: [],
          workingDirectory: os.tmpdir(),
          env: {},
          enabled: true,
        },
        toolEnabled: {},
      },
    ]);

    const manager = createManagerWithStore(store, clients);
    await manager.initialize();

    const servers = manager.listServers();
    assert.equal(servers.length, 1);
    assert.equal(servers[0].id, id);
    assert.equal(servers[0].name, 'Hydrated server');
    assert.equal(servers[0].enabled, true);
    // initialize must not start a server process.
    assert.equal(servers[0].status, 'disconnected');
    assert.equal(clients.length, 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('persistence survives across manager instances including tool enablement', async () => {
  const { store, dir } = await createTempStore();
  const clients: FakeClient[] = [];
  try {
    const id = randomUUID();
    const manager = createManagerWithStore(store, clients);
    await manager.addServer(
      {
        name: 'Cross-instance server',
        command: '/usr/bin/node',
        args: [],
        workingDirectory: os.tmpdir(),
        env: {},
        enabled: true,
      },
      id,
    );
    await manager.connectServer(id);
    const tool = manager.getAvailableTools()[0];
    assert.ok(tool);
    await manager.setToolEnabled(id, tool.name, false);

    // A new manager instance backed by the same store loads the persisted
    // state; the disabled tool stays disabled after reconnect.
    const manager2 = createManagerWithStore(store, clients);
    await manager2.initialize();
    const servers = manager2.listServers();
    assert.equal(servers.length, 1);
    assert.equal(servers[0].enabled, true);
    assert.equal(servers[0].status, 'disconnected');

    await manager2.connectServer(id);
    assert.equal(manager2.getAvailableTools().length, 0);
    await assert.rejects(
      manager2.executeTool(tool.id, { query: 'hello' }, executionContext),
      /unavailable or disabled/,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('disabled servers are not auto-connected and remain unavailable', async () => {
  const { store, dir } = await createTempStore();
  const clients: FakeClient[] = [];
  try {
    const id = randomUUID();
    await store.save([
      {
        config: {
          id,
          name: 'Disabled server',
          command: '/usr/bin/node',
          args: [],
          workingDirectory: os.tmpdir(),
          env: {},
          enabled: false,
        },
        toolEnabled: {},
      },
    ]);

    const manager = createManagerWithStore(store, clients);
    await manager.initialize();
    const servers = manager.listServers();
    assert.equal(servers[0].enabled, false);
    assert.equal(servers[0].status, 'disabled');
    assert.equal(clients.length, 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
