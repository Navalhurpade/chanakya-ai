import { z } from 'zod';

export const mcpChannels = {
  listServers: 'mcp:list-servers',
  addServer: 'mcp:add-server',
  updateServer: 'mcp:update-server',
  removeServer: 'mcp:remove-server',
  setServerEnabled: 'mcp:set-server-enabled',
  connectServer: 'mcp:connect-server',
  disconnectServer: 'mcp:disconnect-server',
  restartServer: 'mcp:restart-server',
  setToolEnabled: 'mcp:set-tool-enabled',
  listResources: 'mcp:list-resources',
  readResource: 'mcp:read-resource',
  listPrompts: 'mcp:list-prompts',
  getPrompt: 'mcp:get-prompt',
  browseMarketplace: 'mcp:browse-marketplace',
  getMarketplaceServer: 'mcp:get-marketplace-server',
  installMarketplaceServer: 'mcp:install-marketplace-server',
  openExternalUrl: 'mcp:open-external-url',
} as const;

const serverIdSchema = z.string().uuid();
const environmentSchema = z
  .record(
    z
      .string()
      .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
      .max(128),
    z.string().max(4096),
  )
  .refine((environment) => Object.keys(environment).length <= 32)
  .refine(
    (environment) =>
      new TextEncoder().encode(JSON.stringify(environment)).byteLength <=
      32_000,
  );

export const mcpServerMetadataSchema = z.object({
  source: z
    .enum(['marketplace', 'custom', 'google-workspace'])
    .default('custom'),
  googleService: z.enum(['gmail', 'drive', 'calendar']).optional(),
  registryName: z.string().min(1).max(256).optional(),
  title: z.string().min(1).max(160).optional(),
  description: z.string().max(4000).optional(),
  publisher: z.string().max(160).optional(),
  version: z.string().max(128).optional(),
  registryType: z.string().max(64).optional(),
  packageIdentifier: z.string().max(256).optional(),
  repositoryUrl: z.string().max(512).optional(),
  websiteUrl: z.string().max(512).optional(),
  iconUrl: z.string().max(512).optional(),
  installDirectory: z.string().max(4096).optional(),
  installedAt: z.string().max(64).optional(),
});

const serverConfigFields = {
  name: z.string().trim().min(1).max(80),
  transportType: z.enum(['stdio', 'sse', 'streamable-http']).default('stdio'),
  url: z.string().trim().max(4096).optional(),
  namePrefix: z.string().trim().max(32).optional(),
  command: z.string().trim().max(4096).optional(),
  args: z.array(z.string().max(8192)).max(128).default([]),
  workingDirectory: z.string().trim().max(4096).optional(),
  env: environmentSchema.default({}),
  metadata: mcpServerMetadataSchema.optional(),
};

function validateTransport(
  config: {
    transportType: 'stdio' | 'sse' | 'streamable-http';
    url?: string;
    command?: string;
    workingDirectory?: string;
  },
  context: z.RefinementCtx,
) {
  if (config.transportType === 'stdio') {
    if (!config.command) {
      context.addIssue({
        code: 'custom',
        message: 'A STDIO MCP server requires a command.',
        path: ['command'],
      });
    }
    if (!config.workingDirectory) {
      context.addIssue({
        code: 'custom',
        message: 'A STDIO MCP server requires a working directory.',
        path: ['workingDirectory'],
      });
    }
    return;
  }
  if (!config.url) {
    context.addIssue({
      code: 'custom',
      message: 'A remote MCP server requires a URL.',
      path: ['url'],
    });
  }
}

export const addMcpServerInputSchema = z
  .object({
    ...serverConfigFields,
    enabled: z.boolean().default(true),
  })
  .superRefine(validateTransport);

export const updateMcpServerInputSchema = z
  .object({
    id: serverIdSchema,
    ...serverConfigFields,
  })
  .superRefine(validateTransport);

export const mcpServerIdInputSchema = z.object({ id: serverIdSchema });
export const setMcpServerEnabledInputSchema = mcpServerIdInputSchema.extend({
  enabled: z.boolean(),
});
export const setMcpToolEnabledInputSchema = z.object({
  serverId: serverIdSchema,
  toolName: z.string().min(1).max(128),
  enabled: z.boolean(),
});

export const mcpServerConfigSchema = z
  .object({
    id: serverIdSchema,
    ...serverConfigFields,
    enabled: z.boolean(),
  })
  .superRefine(validateTransport);

export const mcpToolRecordSchema = z.object({
  id: z.string().min(1).max(256),
  serverId: serverIdSchema,
  serverName: z.string().min(1).max(80),
  name: z.string().min(1).max(128),
  description: z.string().max(5000),
  inputSchema: z.record(z.string(), z.unknown()),
  enabled: z.boolean(),
});

export const mcpServerRecordSchema = z.object({
  id: serverIdSchema,
  name: z.string().min(1).max(80),
  transportType: z.enum(['stdio', 'sse', 'streamable-http']),
  url: z.string().max(4096).optional(),
  namePrefix: z.string().max(32).optional(),
  command: z.string().max(4096).optional(),
  args: z.array(z.string().max(8192)).max(128).optional(),
  workingDirectory: z.string().max(4096).optional(),
  enabled: z.boolean(),
  hasEnvironment: z.boolean(),
  status: z.enum([
    'disabled',
    'disconnected',
    'connecting',
    'connected',
    'error',
  ]),
  error: z.string().max(2000).optional(),
  capabilities: z.object({
    tools: z.boolean(),
    resources: z.boolean(),
    prompts: z.boolean(),
  }),
  tools: z.array(mcpToolRecordSchema).max(500),
  metadata: mcpServerMetadataSchema.optional(),
});

export const mcpServerListResultSchema = z
  .array(mcpServerRecordSchema)
  .max(500);

export type McpServerMetadata = z.infer<typeof mcpServerMetadataSchema>;
export type AddMcpServerInput = z.input<typeof addMcpServerInputSchema>;
export type UpdateMcpServerInput = z.input<typeof updateMcpServerInputSchema>;
export type McpServerConfig = z.infer<typeof mcpServerConfigSchema>;
export type McpToolRecord = z.infer<typeof mcpToolRecordSchema>;
export type McpServerRecord = z.infer<typeof mcpServerRecordSchema>;

export const mcpMarketplaceInputFormatSchema = z.enum([
  'string',
  'number',
  'boolean',
  'filepath',
]);

export const mcpMarketplaceInputFieldSchema = z.object({
  key: z.string().min(1).max(256),
  name: z.string().min(1).max(256),
  label: z.string().min(1).max(256),
  targetKind: z.enum(['env', 'runtimeArg', 'packageArg', 'variable']),
  description: z.string().max(2000).optional(),
  defaultValue: z.string().max(2048).optional(),
  placeholder: z.string().max(512).optional(),
  isRequired: z.boolean(),
  isSecret: z.boolean(),
  format: mcpMarketplaceInputFormatSchema,
  choices: z.array(z.string().max(512)).max(100).optional(),
});

export const mcpMarketplaceArgumentSchema = z.object({
  type: z.enum(['positional', 'named']),
  name: z.string().max(256).optional(),
  valueHint: z.string().max(256).optional(),
  value: z.string().max(2048).optional(),
  defaultValue: z.string().max(2048).optional(),
  description: z.string().max(2000).optional(),
  isRequired: z.boolean(),
  isRepeated: z.boolean(),
  format: mcpMarketplaceInputFormatSchema,
});

export const mcpMarketplaceEnvVarSchema = z.object({
  name: z.string().min(1).max(128),
  description: z.string().max(2000).optional(),
  defaultValue: z.string().max(2048).optional(),
  placeholder: z.string().max(512).optional(),
  value: z.string().max(2048).optional(),
  isRequired: z.boolean(),
  isSecret: z.boolean(),
  format: mcpMarketplaceInputFormatSchema,
  choices: z.array(z.string().max(512)).max(100).optional(),
});

export const mcpMarketplacePackageSchema = z.object({
  index: z.number().int().min(0),
  registryType: z.string().min(1).max(64),
  registryBaseUrl: z.string().max(512).optional(),
  identifier: z.string().min(1).max(512),
  version: z.string().max(128).optional(),
  runtimeHint: z.string().max(64).optional(),
  transportType: z.string().min(1).max(64),
  supported: z.boolean(),
  unsupportedReason: z.string().max(512).optional(),
  runtimeArguments: z.array(mcpMarketplaceArgumentSchema).max(64),
  packageArguments: z.array(mcpMarketplaceArgumentSchema).max(64),
  environmentVariables: z.array(mcpMarketplaceEnvVarSchema).max(64),
  inputFields: z.array(mcpMarketplaceInputFieldSchema).max(128),
});

export const mcpMarketplaceRemoteSchema = z.object({
  type: z.string().min(1).max(64),
  url: z.string().max(512),
});

export const mcpMarketplaceServerSchema = z.object({
  name: z.string().min(1).max(256),
  displayName: z.string().min(1).max(160),
  description: z.string().max(4000),
  publisher: z.string().min(1).max(160),
  version: z.string().min(1).max(128),
  status: z.enum(['active', 'deprecated', 'deleted']).default('active'),
  isLatest: z.boolean(),
  updatedAt: z.string().max(64).optional(),
  publishedAt: z.string().max(64).optional(),
  repositoryUrl: z.string().max(512).optional(),
  repositorySource: z.string().max(64).optional(),
  websiteUrl: z.string().max(512).optional(),
  iconUrl: z.string().max(512).optional(),
  packages: z.array(mcpMarketplacePackageSchema).max(32),
  remotes: z.array(mcpMarketplaceRemoteSchema).max(16),
  recommendedPackageIndex: z.number().int().min(0).nullable(),
  installable: z.boolean(),
  unsupportedReason: z.string().max(512).optional(),
  availablePackageTypes: z.array(z.string().max(64)).max(16),
});

export const mcpMarketplaceFilterSchema = z.enum([
  'all',
  'stdio',
  'npm',
  'pypi',
  'oci',
  'remote',
]);

export const browseMcpMarketplaceInputSchema = z.object({
  query: z.string().max(200).default(''),
  cursor: z.string().max(512).optional(),
  limit: z.number().int().min(1).max(50).default(24),
  filter: mcpMarketplaceFilterSchema.default('all'),
});

export const browseMcpMarketplaceResultSchema = z.object({
  servers: z.array(mcpMarketplaceServerSchema).max(200),
  nextCursor: z.string().max(512).optional(),
  hasMore: z.boolean(),
  errorCode: z.enum(['network', 'unavailable', 'invalid']).optional(),
  errorMessage: z.string().max(1000).optional(),
});

export const getMcpMarketplaceServerInputSchema = z.object({
  serverName: z.string().trim().min(1).max(256),
  version: z.string().trim().min(1).max(128).default('latest'),
});

export const installMcpMarketplaceServerInputSchema = z.object({
  serverName: z.string().trim().min(1).max(256),
  version: z.string().trim().min(1).max(128).default('latest'),
  packageIndex: z.number().int().min(0).optional(),
  displayName: z.string().trim().min(1).max(80).optional(),
  envValues: environmentSchema.default({}),
  argValues: z
    .record(z.string().min(1).max(256), z.string().max(4096))
    .default({}),
  acknowledgedThirdPartyRisk: z.boolean(),
});

export const installMcpMarketplaceServerResultSchema = z.object({
  serverId: serverIdSchema,
  servers: mcpServerListResultSchema,
  connected: z.boolean(),
  connectionError: z.string().max(2000).optional(),
});

export const openExternalUrlInputSchema = z.object({
  url: z.string().trim().min(1).max(2048),
});

export type McpMarketplaceInputField = z.infer<
  typeof mcpMarketplaceInputFieldSchema
>;
export type McpMarketplaceArgument = z.infer<
  typeof mcpMarketplaceArgumentSchema
>;
export type McpMarketplaceEnvVar = z.infer<typeof mcpMarketplaceEnvVarSchema>;
export type McpMarketplacePackage = z.infer<typeof mcpMarketplacePackageSchema>;
export type McpMarketplaceRemote = z.infer<typeof mcpMarketplaceRemoteSchema>;
export type McpMarketplaceServer = z.infer<typeof mcpMarketplaceServerSchema>;
export type McpMarketplaceFilter = z.infer<typeof mcpMarketplaceFilterSchema>;
export type BrowseMcpMarketplaceInput = z.input<
  typeof browseMcpMarketplaceInputSchema
>;
export type BrowseMcpMarketplaceResult = z.infer<
  typeof browseMcpMarketplaceResultSchema
>;
export type GetMcpMarketplaceServerInput = z.input<
  typeof getMcpMarketplaceServerInputSchema
>;
export type InstallMcpMarketplaceServerInput = z.input<
  typeof installMcpMarketplaceServerInputSchema
>;
export type InstallMcpMarketplaceServerResult = z.infer<
  typeof installMcpMarketplaceServerResultSchema
>;

export const mcpResourceTemplateSchema = z.object({
  uriTemplate: z.string().min(1).max(2000),
  name: z.string().min(1).max(256),
  description: z.string().max(5000).optional(),
});

export const mcpResourceSchema = z.object({
  uri: z.string().min(1).max(2000),
  name: z.string().min(1).max(256),
  description: z.string().max(5000).optional(),
  mimeType: z.string().max(256).optional(),
});

export const mcpResourceContentsSchema = z.object({
  uri: z.string().min(1).max(2000),
  mimeType: z.string().max(256).optional(),
  text: z.string().optional(),
  blob: z.string().optional(),
});

export const mcpPromptSchema = z.object({
  name: z.string().min(1).max(256),
  description: z.string().max(5000).optional(),
  arguments: z
    .array(
      z.object({
        name: z.string().min(1).max(256),
        description: z.string().max(5000).optional(),
        required: z.boolean().default(false),
      }),
    )
    .default([]),
});

export const mcpPromptMessageSchema = z.object({
  role: z.enum(['user', 'assistant', 'system']),
  content: z.string(),
});

export const mcpGetPromptResultSchema = z.object({
  messages: z.array(mcpPromptMessageSchema),
  description: z.string().max(5000).optional(),
});

export const listMcpResourcesInputSchema = z.object({
  serverId: serverIdSchema,
});

export const readMcpResourceInputSchema = z.object({
  serverId: serverIdSchema,
  uri: z.string().min(1).max(2000),
});

export const listMcpPromptsInputSchema = z.object({
  serverId: serverIdSchema,
});

export const getMcpPromptInputSchema = z.object({
  serverId: serverIdSchema,
  name: z.string().min(1).max(256),
  arguments: z.record(z.string(), z.string()).default({}),
});

export type McpResourceTemplate = z.infer<typeof mcpResourceTemplateSchema>;
export type McpResource = z.infer<typeof mcpResourceSchema>;
export type McpResourceContents = z.infer<typeof mcpResourceContentsSchema>;
export type McpPrompt = z.infer<typeof mcpPromptSchema>;
export type McpPromptMessage = z.infer<typeof mcpPromptMessageSchema>;
export type McpGetPromptResult = z.infer<typeof mcpGetPromptResultSchema>;
export type ListMcpResourcesInput = z.input<typeof listMcpResourcesInputSchema>;
export type ReadMcpResourceInput = z.input<typeof readMcpResourceInputSchema>;
export type ListMcpPromptsInput = z.input<typeof listMcpPromptsInputSchema>;
export type GetMcpPromptInput = z.input<typeof getMcpPromptInputSchema>;
