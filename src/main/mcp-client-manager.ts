import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { z } from 'zod';
import {
  mcpGetPromptResultSchema,
  mcpResourceContentsSchema,
  mcpServerConfigSchema,
  type AddMcpServerInput,
  type GetMcpPromptInput,
  type McpGetPromptResult,
  type McpPrompt,
  type McpResource,
  type McpResourceContents,
  type McpResourceTemplate,
  type McpServerConfig,
  type McpServerRecord,
  type McpToolRecord,
  type ReadMcpResourceInput,
  type UpdateMcpServerInput,
} from '../shared/mcp-contracts';
import type { GoogleWorkspaceServiceId } from '../shared/google-auth-contracts';
import type { ToolExecutionContext } from '../shared/tools-contracts';
import {
  McpStdioProcessManager,
  type McpProcessController,
} from './mcp-process-manager';
import { McpStore, type PersistedMcpServer } from './mcp-store';
import {
  GoogleWorkspaceTransport,
  type GoogleElicitationDecision,
  type GoogleElicitationRequest,
} from './google-workspace-transport';

const CONNECTION_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_TOOLS_PER_SERVER = 500;
const MAX_SCHEMA_BYTES = 64_000;
const MAX_TOOL_METADATA_BYTES = 1_000_000;
const MAX_TOOL_INPUT_BYTES = 1_000_000;
const MAX_TOOL_OUTPUT_BYTES = 1_000_000;
const TOOL_OUTPUT_PREVIEW_LENGTH = 40_000;
const DRIVE_DOWNLOAD_TIMEOUT_MS = 120_000;
// Base64 inflates the payload by roughly a third. Reject clearly oversized
// downloads before decoding them into memory.
const MAX_DRIVE_DOWNLOAD_CONTENT_LENGTH = 36 * 1024 * 1024;

export type DriveFileDownload = {
  fileId: string;
  title: string;
  mimeType: string;
  content: string;
};

type ToolMetadata = {
  record: McpToolRecord;
  // The name the underlying MCP server knows the tool by. It differs from
  // record.name when a namePrefix is applied for namespacing in Chanakya.
  remoteName: string;
  inputValidator: z.ZodType;
};

type ResourceMetadata = {
  record: McpResource;
  template?: McpResourceTemplate;
};

type PromptMetadata = {
  record: McpPrompt;
};

type ActiveConnection = {
  client: Client;
  transport: Transport;
  tools: Map<string, ToolMetadata>;
  resources: Map<string, ResourceMetadata>;
  prompts: Map<string, PromptMetadata>;
  internal: boolean;
};

export type GoogleMcpAuthorization = {
  getAccessToken(service: GoogleWorkspaceServiceId): Promise<string>;
  refreshAccessToken(
    service: GoogleWorkspaceServiceId,
  ): Promise<string | undefined>;
  requestElicitation?: (
    request: GoogleElicitationRequest,
    options: { signal: AbortSignal },
  ) => Promise<GoogleElicitationDecision>;
};

type ManagedServer = {
  config: McpServerConfig;
  status: McpServerRecord['status'];
  error?: string;
  generation: number;
  connectionPromise?: Promise<McpServerRecord>;
  connection?: ActiveConnection;
  transport?: Transport;
  client?: Client;
  discoveredTools: Map<string, ToolMetadata>;
  toolEnabled: Map<string, boolean>;
  capabilities: McpServerRecord['capabilities'];
  internal: boolean;
};

type ClientFactory = () => Client;

export class McpClientManager {
  private readonly servers = new Map<string, ManagedServer>();

  constructor(
    private readonly processManager: McpProcessController = new McpStdioProcessManager(),
    private readonly createClient: ClientFactory = () =>
      new Client({ name: 'chanakya-ai', version: '1.0.0' }),
    private readonly store: McpStore | undefined = undefined,
    private readonly googleAuthorization?: GoogleMcpAuthorization,
  ) {}

  /**
   * Hydrates the in-memory server registry from persisted global
   * configuration. Enabled servers are loaded as 'disconnected' and must be
   * connected separately (see startup auto-connect). This does not start any
   * server process.
   */
  async initialize(): Promise<McpServerRecord[]> {
    if (!this.store) return this.listServers();
    const persisted = await this.store.load();
    for (const { config, toolEnabled } of persisted) {
      this.servers.set(config.id, {
        ...createManagedServer(config),
        toolEnabled: new Map(Object.entries(toolEnabled)),
      });
    }
    return this.listServers();
  }

  private async persist(): Promise<void> {
    if (!this.store) return;
    const servers: PersistedMcpServer[] = [...this.servers.values()]
      .filter((server) => !server.internal)
      .map((server) => ({
        config: server.config,
        toolEnabled: Object.fromEntries(server.toolEnabled),
      }));
    await this.store.save(servers);
  }

  async addServer(
    input: AddMcpServerInput,
    id: string,
  ): Promise<McpServerRecord[]> {
    const config = mcpServerConfigSchema.parse({ ...input, id });
    if (this.servers.size >= 100) {
      throw new Error('Chanakya can configure at most 100 MCP servers.');
    }
    if (this.servers.has(config.id)) {
      throw new Error(`MCP server "${config.name}" already exists.`);
    }
    this.servers.set(config.id, createManagedServer(config));
    await this.persist();
    return this.listServers();
  }

  /**
   * Registers a server owned by a built-in integration. Internal servers are
   * not persisted to the user's MCP configuration, are hidden from the MCP
   * marketplace, and never participate in generic startup auto-connect.
   */
  async addInternalServer(
    input: AddMcpServerInput,
    id: string,
  ): Promise<McpServerRecord> {
    const config = mcpServerConfigSchema.parse({ ...input, id });
    if (this.servers.has(config.id)) {
      throw new Error(`MCP server "${config.name}" already exists.`);
    }
    const managed = createManagedServer(config);
    managed.internal = true;
    this.servers.set(config.id, managed);
    return this.getServerRecord(config.id)!;
  }

  async updateServer(input: UpdateMcpServerInput): Promise<McpServerRecord[]> {
    const current = this.requireServer(input.id);
    await this.disconnectServer(input.id);
    const config = mcpServerConfigSchema.parse({
      ...input,
      metadata: input.metadata ?? current.config.metadata,
      enabled: current.config.enabled,
    });
    const updated = createManagedServer(config);
    updated.toolEnabled = current.toolEnabled;
    this.servers.set(config.id, updated);
    await this.persist();
    return this.listServers();
  }

  getServerConfig(id: string): McpServerConfig | undefined {
    return this.servers.get(id)?.config;
  }

  async removeServer(id: string): Promise<McpServerRecord[]> {
    await this.disconnectServer(id);
    this.servers.delete(id);
    await this.persist();
    return this.listServers();
  }

  async setServerEnabled(
    id: string,
    enabled: boolean,
  ): Promise<McpServerRecord[]> {
    const server = this.requireServer(id);
    if (server.config.enabled === enabled) return this.listServers();
    server.config = mcpServerConfigSchema.parse({
      ...server.config,
      enabled,
    });
    if (!enabled) {
      await this.disconnectServer(id);
      server.status = 'disabled';
    } else {
      server.status = 'disconnected';
    }
    await this.persist();
    return this.listServers();
  }

  async connectServer(id: string): Promise<McpServerRecord[]> {
    const server = this.requireServer(id);
    if (!server.config.enabled) {
      throw new Error('This MCP server is disabled.');
    }
    if (server.status === 'connected' && server.connection) {
      return this.listServers();
    }
    if (server.connectionPromise) {
      await server.connectionPromise;
      return this.listServers();
    }

    const generation = ++server.generation;
    server.status = 'connecting';
    server.error = undefined;
    const pending = this.connectServerInternal(server, generation);
    server.connectionPromise = pending;
    try {
      await pending;
    } finally {
      if (server.connectionPromise === pending) {
        server.connectionPromise = undefined;
      }
    }
    return this.listServers();
  }

  async disconnectServer(id: string): Promise<McpServerRecord[]> {
    const server = this.requireServer(id);
    server.generation += 1;
    const client = server.client;
    const transport = server.transport;
    server.connection = undefined;
    server.connectionPromise = undefined;
    server.client = undefined;
    server.transport = undefined;
    server.status = server.config.enabled ? 'disconnected' : 'disabled';
    server.error = undefined;
    server.capabilities = emptyCapabilities();

    try {
      if (client) await client.close();
      else if (transport) await this.processManager.stop(id, transport);
    } finally {
      if (transport) await this.processManager.stop(id, transport);
    }
    return this.listServers();
  }

  async restartServer(id: string): Promise<McpServerRecord[]> {
    await this.disconnectServer(id);
    return this.connectServer(id);
  }

  async setToolEnabled(
    serverId: string,
    toolName: string,
    enabled: boolean,
  ): Promise<McpServerRecord[]> {
    const server = this.requireServer(serverId);
    if (!server.connection?.tools.has(toolName)) {
      if (!server.discoveredTools.has(toolName)) {
        throw new Error(`MCP tool "${toolName}" has not been discovered.`);
      }
    }
    if (!server.discoveredTools.has(toolName)) {
      throw new Error(`MCP tool "${toolName}" is not currently discovered.`);
    }
    server.toolEnabled.set(toolName, enabled);
    await this.persist();
    return this.listServers();
  }

  getAvailableTools(): McpToolRecord[] {
    const tools: McpToolRecord[] = [];
    for (const server of this.servers.values()) {
      if (!server.config.enabled || server.status !== 'connected') continue;
      for (const [toolName, metadata] of server.connection?.tools ?? []) {
        if (server.toolEnabled.get(toolName) === false) continue;
        // Drive's raw download returns a whole file as base64. The model only
        // needs the file ID; prepare_email downloads the bytes in the main
        // process, so keep this tool out of the model's context.
        if (
          server.config.metadata?.source === 'google-workspace' &&
          server.config.metadata.googleService === 'drive' &&
          metadata.remoteName === 'download_file_content'
        ) {
          continue;
        }
        tools.push({ ...metadata.record, enabled: true });
      }
    }
    return tools;
  }

  getResources(serverId: string): McpResource[] {
    const server = this.requireServer(serverId);
    if (
      !server.config.enabled ||
      server.status !== 'connected' ||
      !server.connection
    ) {
      return [];
    }
    return [...server.connection.resources.values()].map(
      ({ record }) => record,
    );
  }

  async readResource(
    input: ReadMcpResourceInput,
  ): Promise<McpResourceContents> {
    const server = this.requireServer(input.serverId);
    if (
      !server.config.enabled ||
      server.status !== 'connected' ||
      !server.connection
    ) {
      throw new Error('The MCP server is unavailable or disconnected.');
    }
    const metadata = server.connection.resources.get(input.uri);
    if (!metadata) {
      throw new Error(`MCP resource "${input.uri}" was not discovered.`);
    }
    const result = mcpResourceContentsSchema.parse(
      await server.connection.client.readResource({ uri: input.uri }),
    );
    return result;
  }

  listPrompts(serverId: string): McpPrompt[] {
    const server = this.requireServer(serverId);
    if (
      !server.config.enabled ||
      server.status !== 'connected' ||
      !server.connection
    ) {
      return [];
    }
    return [...server.connection.prompts.values()].map(({ record }) => record);
  }

  async getPrompt(input: GetMcpPromptInput): Promise<McpGetPromptResult> {
    const server = this.requireServer(input.serverId);
    if (
      !server.config.enabled ||
      server.status !== 'connected' ||
      !server.connection
    ) {
      throw new Error('The MCP server is unavailable or disconnected.');
    }
    const metadata = server.connection.prompts.get(input.name);
    if (!metadata) {
      throw new Error(`MCP prompt "${input.name}" was not discovered.`);
    }
    const result = mcpGetPromptResultSchema.parse(
      await server.connection.client.getPrompt({
        name: input.name,
        arguments: input.arguments,
      }),
    );
    return result;
  }

  async executeTool(
    toolId: string,
    input: unknown,
    context: ToolExecutionContext,
  ): Promise<unknown> {
    const server = [...this.servers.values()].find((candidate) =>
      candidate.connection
        ? [...candidate.connection.tools.values()].some(
            ({ record }) => record.id === toolId,
          )
        : false,
    );
    if (!server || !server.config.enabled || server.status !== 'connected') {
      throw new Error('The MCP tool server is unavailable or disabled.');
    }
    const metadata = [...(server.connection?.tools.values() ?? [])].find(
      ({ record }) => record.id === toolId,
    );
    if (!metadata || server.toolEnabled.get(metadata.record.name) === false) {
      throw new Error('The MCP tool is unavailable or disabled.');
    }

    const parsedInput = metadata.inputValidator.parse(input);
    if (
      typeof parsedInput !== 'object' ||
      parsedInput === null ||
      Array.isArray(parsedInput)
    ) {
      throw new Error('The MCP tool input must be a JSON object.');
    }
    if (Buffer.byteLength(JSON.stringify(parsedInput)) > MAX_TOOL_INPUT_BYTES) {
      throw new Error('The MCP tool input exceeds the 1 MB limit.');
    }
    const connection = server.connection;
    if (!connection) {
      throw new Error('The MCP tool server is no longer connected.');
    }

    try {
      const result = CallToolResultSchema.parse(
        await connection.client.callTool(
          {
            name: metadata.remoteName,
            arguments: parsedInput as Record<string, unknown>,
          },
          CallToolResultSchema,
          { signal: context.signal, timeout: REQUEST_TIMEOUT_MS },
        ),
      );
      if (result.isError) {
        const errorDetails = JSON.stringify(limitOutput(result), null, 2);
        // Log detailed error information
        console.error(`[MCP Tool Error] ${metadata.record.name}`, {
          server: server.config.name || 'unidentified',
          error: errorDetails.slice(0, 5000), // Limit to avoid flooding logs
        });

        throw new Error(
          `MCP tool "${metadata.record.name}" reported an error: ${errorDetails.slice(0, 2000)}`,
        );
      }
      return limitOutput(result);
    } catch (error) {
      // Provide more detailed error context
      if (error instanceof Error && error.message.includes('MCP tool')) {
        console.error(`[MCP Tool Error] ${metadata.record.name}`, {
          server: server.config.name || 'unidentified',
          input: JSON.stringify(parsedInput, null, 2).slice(0, 2000),
          error: error.message,
          stack: error.stack?.slice(0, 1000),
        });
      }
      throw error;
    }
  }

  /**
   * Downloads a Drive file as base64 without the generic tool-output cap, so
   * the main process can attach the real bytes to an email. The bytes never
   * pass through the model or the renderer.
   */
  async downloadDriveFile(
    fileId: string,
    signal?: AbortSignal,
  ): Promise<DriveFileDownload> {
    const driveServer = [...this.servers.values()].find(
      (candidate) =>
        candidate.config.metadata?.source === 'google-workspace' &&
        candidate.config.metadata.googleService === 'drive',
    );
    const server =
      driveServer?.config.enabled &&
      driveServer.status === 'connected' &&
      driveServer.connection
        ? driveServer
        : undefined;
    const connection = server?.connection;
    if (!server || !connection) {
      throw new Error(
        'Google Drive is not connected. Connect Google Drive in Settings, then try again.',
      );
    }
    const metadata = [...connection.tools.values()].find(
      ({ remoteName }) => remoteName === 'download_file_content',
    );
    if (
      !metadata ||
      server.toolEnabled.get(metadata.record.name) === false
    ) {
      throw new Error(
        'Google Drive file download is unavailable. Reconnect Google Drive and enable its download_file_content tool, then try again.',
      );
    }

    const result = CallToolResultSchema.parse(
      await connection.client.callTool(
        {
          name: 'download_file_content',
          arguments: { fileId, exportMimeType: 'application/pdf' },
        },
        CallToolResultSchema,
        { signal, timeout: DRIVE_DOWNLOAD_TIMEOUT_MS },
      ),
    );
    if (result.isError) {
      throw new Error(
        readCallToolText(result) || 'Google Drive did not return the file.',
      );
    }
    const download = parseDriveFileContent(result);
    if (!download) {
      throw new Error('Google Drive returned no file content.');
    }
    if (download.content.length > MAX_DRIVE_DOWNLOAD_CONTENT_LENGTH) {
      throw new Error('The Google Drive file is too large to attach.');
    }
    return { ...download, fileId };
  }

  listServers(): McpServerRecord[] {
    return [...this.servers.values()]
      .filter((server) => !server.internal)
      .map((server) => this.buildServerRecord(server));
  }

  getServerRecord(id: string): McpServerRecord | undefined {
    const server = this.servers.get(id);
    return server ? this.buildServerRecord(server) : undefined;
  }

  private buildServerRecord(server: ManagedServer): McpServerRecord {
    const tools = [...server.discoveredTools].map(([name, metadata]) => ({
      ...metadata.record,
      enabled: server.toolEnabled.get(name) !== false,
    }));
    return {
      id: server.config.id,
      name: server.config.name,
      transportType: server.config.transportType,
      ...(server.config.url ? { url: server.config.url } : {}),
      ...(server.config.namePrefix
        ? { namePrefix: server.config.namePrefix }
        : {}),
      command: server.config.command,
      args: server.config.args,
      workingDirectory: server.config.workingDirectory,
      enabled: server.config.enabled,
      hasEnvironment: Object.keys(server.config.env).length > 0,
      status: server.status,
      ...(server.error ? { error: server.error } : {}),
      capabilities: server.capabilities,
      tools,
      ...(server.config.metadata ? { metadata: server.config.metadata } : {}),
    };
  }

  async dispose(): Promise<void> {
    const ids = [...this.servers.keys()];
    const results = await Promise.allSettled(
      ids.map(async (id) => {
        await this.disconnectServer(id);
      }),
    );
    const failures = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (failures.length) {
      throw new Error(
        `Failed to disconnect ${failures.length} MCP server(s): ${failures
          .map(({ reason }) => safeError(reason))
          .join('; ')}`,
      );
    }
  }

  private async connectServerInternal(
    server: ManagedServer,
    generation: number,
  ): Promise<McpServerRecord> {
    const id = server.config.id;
    let transport: Transport | undefined;
    try {
      if (server.config.transportType === 'sse') {
        if (!server.config.url) {
          throw new Error('SSE transport requires a URL.');
        }
        transport = new SSEClientTransport(new URL(server.config.url), {
          requestInit: { headers: { Accept: 'text/event-stream' } },
        });
      } else if (server.config.transportType === 'streamable-http') {
        if (!server.config.url) {
          throw new Error('Streamable HTTP transport requires a URL.');
        }
        if (server.config.metadata?.source === 'google-workspace') {
          const service = server.config.metadata.googleService;
          const authorization = this.googleAuthorization;
          if (!service || !authorization) {
            throw new Error(
              'Google Workspace authorization is unavailable for this server.',
            );
          }
          transport = new GoogleWorkspaceTransport({
            url: server.config.url,
            serverName: server.config.name,
            getAccessToken: () => authorization.getAccessToken(service),
            onUnauthorized: () => authorization.refreshAccessToken(service),
            ...(authorization.requestElicitation
              ? { requestElicitation: authorization.requestElicitation }
              : {}),
            // Drive may return whole files as base64 for email attachments.
            ...(service === 'drive'
              ? {
                  maxResponseBytes:
                    MAX_DRIVE_DOWNLOAD_CONTENT_LENGTH + 1_000_000,
                }
              : {}),
          });
        } else {
          transport = new StreamableHTTPClientTransport(
            new URL(server.config.url),
            {
              requestInit: {
                headers: {
                  Accept: 'application/json, text/event-stream',
                },
              },
            },
          );
        }
      } else {
        transport = this.processManager.start(server.config, {
          onExit: () => this.handleProcessExit(server, generation, transport),
          onError: (error) => {
            if (server.generation !== generation) return;
            server.error = safeError(error);
          },
        });
      }
      server.transport = transport;
      const client = this.createClient();
      server.client = client;
      await client.connect(transport, { timeout: CONNECTION_TIMEOUT_MS });

      this.assertCurrentConnection(server, generation, transport);

      const tools = await discoverTools(client, server.config);
      this.assertCurrentConnection(server, generation, transport);
      server.discoveredTools = tools;
      for (const toolName of tools.keys()) {
        if (!server.toolEnabled.has(toolName)) {
          server.toolEnabled.set(toolName, true);
        }
      }

      const resources = await discoverResources(client, server.config);
      this.assertCurrentConnection(server, generation, transport);
      const prompts = await discoverPrompts(client, server.config);
      this.assertCurrentConnection(server, generation, transport);

      const active: ActiveConnection = {
        client,
        transport,
        tools,
        resources,
        prompts,
        internal: server.internal,
      };
      server.connection = active;
      server.capabilities = {
        tools: Boolean(client.getServerCapabilities()?.tools),
        resources: Boolean(client.getServerCapabilities()?.resources),
        prompts: Boolean(client.getServerCapabilities()?.prompts),
      };
      server.status = 'connected';
      server.error = undefined;
      return this.getServerRecord(id)!;
    } catch (error) {
      if (server.generation === generation) {
        server.connection = undefined;
        server.client = undefined;
        server.transport = undefined;
        server.status = server.config.enabled ? 'error' : 'disabled';
        server.error = safeError(error);
      }
      if (transport) await this.processManager.stop(id, transport);
      throw error;
    }
  }

  private handleProcessExit(
    server: ManagedServer,
    generation: number,
    transport: Transport | undefined,
  ) {
    if (
      server.generation !== generation ||
      !transport ||
      server.transport !== transport
    ) {
      return;
    }
    server.connection = undefined;
    server.client = undefined;
    server.transport = undefined;
    server.connectionPromise = undefined;
    server.status = server.config.enabled ? 'disconnected' : 'disabled';
    server.error ??= 'The MCP server process exited unexpectedly.';
  }

  private assertCurrentConnection(
    server: ManagedServer,
    generation: number,
    transport: Transport,
  ) {
    const isManagedProcess =
      server.config.transportType === 'stdio'
        ? this.processManager.isManaged(server.config.id, transport)
        : true;
    if (
      server.generation !== generation ||
      !server.config.enabled ||
      server.transport !== transport ||
      !isManagedProcess
    ) {
      throw new Error('The MCP server connection was cancelled or closed.');
    }
  }

  private requireServer(id: string): ManagedServer {
    const server = this.servers.get(id);
    if (!server) throw new Error(`MCP server "${id}" was not found.`);
    return server;
  }
}

function createManagedServer(config: McpServerConfig): ManagedServer {
  return {
    config,
    status: config.enabled ? 'disconnected' : 'disabled',
    generation: 0,
    discoveredTools: new Map(),
    toolEnabled: new Map(),
    capabilities: emptyCapabilities(),
    internal: false,
  };
}

function emptyCapabilities(): McpServerRecord['capabilities'] {
  return { tools: false, resources: false, prompts: false };
}

function createNamespacedToolId(serverId: string, toolName: string): string {
  const serverPart = serverId.replaceAll('-', '');
  const namePart =
    toolName.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 8) || 'tool';
  const hash = createHash('sha256').update(toolName).digest('hex').slice(0, 16);
  return `mcp_${serverPart}_${namePart}_${hash}`;
}

async function discoverTools(
  client: Client,
  config: McpServerConfig,
): Promise<Map<string, ToolMetadata>> {
  const found = new Map<string, ToolMetadata>();
  let cursor: string | undefined;
  let totalMetadataBytes = 0;
  const seenCursors = new Set<string>();
  let pageCount = 0;
  do {
    pageCount += 1;
    if (pageCount > MAX_TOOLS_PER_SERVER) {
      throw new Error(
        `MCP server "${config.name}" returned too many tool pages.`,
      );
    }
    const response = await client.listTools(cursor ? { cursor } : undefined, {
      timeout: REQUEST_TIMEOUT_MS,
    });
    for (const tool of response.tools) {
      if (found.size >= MAX_TOOLS_PER_SERVER) {
        throw new Error(`MCP server "${config.name}" exposes too many tools.`);
      }
      const toolName = config.namePrefix
        ? `${config.namePrefix}_${tool.name}`
        : tool.name;
      if (
        !toolName ||
        toolName.length > 128 ||
        found.has(toolName) ||
        (tool.description?.length ?? 0) > 5000
      ) {
        throw new Error(
          `MCP server "${config.name}" returned invalid tool metadata.`,
        );
      }
      const serializedSchema = JSON.stringify(tool.inputSchema);
      const schemaBytes = Buffer.byteLength(serializedSchema);
      if (schemaBytes > MAX_SCHEMA_BYTES) {
        throw new Error(
          `MCP tool "${toolName}" has an oversized input schema.`,
        );
      }
      totalMetadataBytes +=
        schemaBytes + toolName.length + (tool.description?.length ?? 0);
      if (totalMetadataBytes > MAX_TOOL_METADATA_BYTES) {
        throw new Error(
          `MCP server "${config.name}" returned too much tool metadata.`,
        );
      }

      let inputValidator: z.ZodType;
      try {
        inputValidator = z.fromJSONSchema(
          tool.inputSchema as Parameters<typeof z.fromJSONSchema>[0],
        );
      } catch (error) {
        throw new Error(
          `MCP tool "${toolName}" has an unsupported input schema: ${safeError(error)}`,
        );
      }
      const metadata: McpToolRecord = {
        id: createNamespacedToolId(config.id, tool.name),
        serverId: config.id,
        serverName: config.name,
        name: toolName,
        description: tool.description ?? '',
        inputSchema: tool.inputSchema,
        enabled: true,
      };
      if ([...found.values()].some(({ record }) => record.id === metadata.id)) {
        throw new Error(
          `MCP server "${config.name}" returned colliding tool identifiers.`,
        );
      }
      found.set(toolName, {
        record: metadata,
        remoteName: tool.name,
        inputValidator,
      });
    }
    cursor = response.nextCursor;
    if (cursor && seenCursors.has(cursor)) {
      throw new Error(`MCP server "${config.name}" repeated a tool cursor.`);
    }
    if (cursor) seenCursors.add(cursor);
  } while (cursor);
  return found;
}

async function discoverResources(
  client: Client,
  config: McpServerConfig,
): Promise<Map<string, ResourceMetadata>> {
  const found = new Map<string, ResourceMetadata>();
  const capabilities = client.getServerCapabilities()?.resources;
  if (!capabilities) return found;

  let cursor: string | undefined;
  let pageCount = 0;
  do {
    pageCount += 1;
    if (pageCount > 50) {
      throw new Error(
        `MCP server "${config.name}" returned too many resource pages.`,
      );
    }
    const response = await client.listResources(
      cursor ? { cursor } : undefined,
      {
        timeout: REQUEST_TIMEOUT_MS,
      },
    );
    for (const resource of response.resources) {
      if (found.size >= 500) {
        throw new Error(
          `MCP server "${config.name}" exposes too many resources.`,
        );
      }
      if (!resource.uri || resource.uri.length > 2000) {
        throw new Error(
          `MCP server "${config.name}" returned invalid resource metadata.`,
        );
      }
      const record: McpResource = {
        uri: resource.uri,
        name: resource.name ?? resource.uri,
        description: resource.description ?? undefined,
        mimeType: resource.mimeType ?? undefined,
      };
      found.set(resource.uri, { record });
    }
    cursor = response.nextCursor;
  } while (cursor);
  return found;
}

async function discoverPrompts(
  client: Client,
  config: McpServerConfig,
): Promise<Map<string, PromptMetadata>> {
  const found = new Map<string, PromptMetadata>();
  const capabilities = client.getServerCapabilities()?.prompts;
  if (!capabilities) return found;

  let cursor: string | undefined;
  let pageCount = 0;
  do {
    pageCount += 1;
    if (pageCount > 50) {
      throw new Error(
        `MCP server "${config.name}" returned too many prompt pages.`,
      );
    }
    const response = await client.listPrompts(cursor ? { cursor } : undefined, {
      timeout: REQUEST_TIMEOUT_MS,
    });
    for (const prompt of response.prompts) {
      if (found.size >= 500) {
        throw new Error(
          `MCP server "${config.name}" exposes too many prompts.`,
        );
      }
      if (!prompt.name || prompt.name.length > 256) {
        throw new Error(
          `MCP server "${config.name}" returned invalid prompt metadata.`,
        );
      }
      const record: McpPrompt = {
        name: prompt.name,
        description: prompt.description ?? undefined,
        arguments: (prompt.arguments ?? []).map((arg) => ({
          name: arg.name,
          description: arg.description ?? undefined,
          required: arg.required ?? false,
        })),
      };
      found.set(prompt.name, { record });
    }
    cursor = response.nextCursor;
  } while (cursor);
  return found;
}

function limitOutput(value: unknown): unknown {
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized) <= MAX_TOOL_OUTPUT_BYTES) return value;
  return {
    truncated: true,
    message: 'MCP tool output exceeded the 1 MB limit and was truncated.',
    preview: serialized.slice(0, TOOL_OUTPUT_PREVIEW_LENGTH),
  };
}

export function parseDriveFileContent(
  result: unknown,
): Omit<DriveFileDownload, 'fileId'> | undefined {
  const record = asRecord(result);
  const candidates: Record<string, unknown>[] = [
    asRecord(record.structuredContent),
    record,
  ];
  for (const item of Array.isArray(record.content) ? record.content : []) {
    const text = asRecord(item).text;
    if (typeof text !== 'string') continue;
    try {
      candidates.push(asRecord(JSON.parse(text)));
    } catch {
      // Non-JSON text is not file content.
    }
  }

  for (const candidate of candidates) {
    if (
      typeof candidate.title === 'string' &&
      typeof candidate.mimeType === 'string' &&
      typeof candidate.content === 'string' &&
      candidate.content.length > 0
    ) {
      return {
        title: candidate.title,
        mimeType: candidate.mimeType,
        content: candidate.content,
      };
    }
  }
  return undefined;
}

function readCallToolText(result: unknown): string {
  const content = asRecord(result).content;
  if (!Array.isArray(content)) return '';
  return content
    .map((item) => asRecord(item).text)
    .filter((text): text is string => typeof text === 'string')
    .join('\n')
    .slice(0, 1_000);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 2000);
}
