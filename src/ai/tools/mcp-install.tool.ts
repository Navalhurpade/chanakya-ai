import { z } from 'zod';
import { mcpMarketplaceInputFieldSchema } from '../../shared/mcp-contracts';

const envKeySchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
  .max(128);

export const findMcpServerToolInputSchema = z.object({
  query: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .describe(
      'Server name, search keywords, canonical registry ID (e.g. io.github.owner/name), npm/PyPI package name, or an HTTPS link (GitHub repository, npmjs.com, pypi.org, or registry.modelcontextprotocol.io).',
    ),
});

export const mcpLookupCandidateSchema = z.object({
  source: z.enum(['official-registry', 'npm', 'pypi']),
  serverName: z.string().min(1).max(256),
  displayName: z.string().min(1).max(160),
  description: z.string().max(4000),
  publisher: z.string().min(1).max(160),
  version: z.string().min(1).max(128),
  repositoryUrl: z.string().max(512).optional(),
  websiteUrl: z.string().max(512).optional(),
  installable: z.boolean(),
  unsupportedReason: z.string().max(512).optional(),
  alreadyInstalled: z.boolean(),
  installedServerId: z.string().uuid().optional(),
  installedServerStatus: z
    .enum(['disabled', 'disconnected', 'connecting', 'connected', 'error'])
    .optional(),
  recommendedPackage: z
    .object({
      index: z.number().int().min(0),
      registryType: z.string().min(1).max(64),
      identifier: z.string().min(1).max(512),
      version: z.string().max(128).optional(),
      transportType: z.string().min(1).max(64),
    })
    .optional(),
  packages: z
    .array(
      z.object({
        index: z.number().int().min(0),
        registryType: z.string().min(1).max(64),
        identifier: z.string().min(1).max(512),
        version: z.string().max(128).optional(),
        transportType: z.string().min(1).max(64),
        supported: z.boolean(),
        unsupportedReason: z.string().max(512).optional(),
      }),
    )
    .max(16),
  requiredInputs: z.array(mcpMarketplaceInputFieldSchema).max(64),
  note: z.string().max(500).optional(),
});

export const findMcpServerToolOutputSchema = z.object({
  query: z.string().max(512),
  matches: z.array(mcpLookupCandidateSchema).max(8),
  message: z.string().max(500).optional(),
});

export const installMcpServerToolInputSchema = z.object({
  source: z
    .enum(['official-registry', 'npm', 'pypi'])
    .describe(
      'Candidate source returned by find_mcp_server ("official-registry", "npm", or "pypi").',
    ),
  server_name: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .describe(
      'Exact serverName returned by find_mcp_server (canonical registry name for official-registry, or exact package identifier for npm/pypi).',
    ),
  version: z.string().trim().min(1).max(128).default('latest'),
  package_index: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      'Optional package index from find_mcp_server when multiple STDIO packages exist.',
    ),
  display_name: z.string().trim().min(1).max(80).optional(),
  repository_url: z.string().trim().max(512).optional(),
  website_url: z.string().trim().max(512).optional(),
  description: z.string().trim().max(2000).optional(),
  env: z
    .record(envKeySchema, z.string().max(4096))
    .default({})
    .describe(
      'Environment variables (such as API tokens or workspace paths) provided by the user.',
    ),
  args: z
    .record(z.string().min(1).max(256), z.string().max(4096))
    .default({})
    .describe(
      'Values for package or runtime argument fields returned in requiredInputs, keyed by field key.',
    ),
  cli_args: z
    .array(z.string().max(4096))
    .max(32)
    .default([])
    .describe(
      'Optional positional or flag arguments for direct npm/pypi packages that have no official registry packageArguments.',
    ),
  user_confirmed: z
    .boolean()
    .describe(
      'Must be true only after presenting the server details and third-party notice to the user and receiving their explicit confirmation.',
    ),
});

export const installMcpServerToolOutputSchema = z.object({
  serverId: z.string().uuid(),
  name: z.string().min(1).max(80),
  status: z.enum([
    'disabled',
    'disconnected',
    'connecting',
    'connected',
    'error',
  ]),
  connected: z.boolean(),
  connectionError: z.string().max(2000).optional(),
  packageType: z.string().min(1).max(64),
  packageIdentifier: z.string().min(1).max(512),
  version: z.string().min(1).max(128),
  envKeysConfigured: z.array(z.string().max(128)).max(64),
  discoveredTools: z
    .array(
      z.object({
        name: z.string().max(128),
        description: z.string().max(1000),
        enabled: z.boolean(),
      }),
    )
    .max(200),
});

export type FindMcpServerInput = z.input<typeof findMcpServerToolInputSchema>;
export type FindMcpServerOutput = z.infer<typeof findMcpServerToolOutputSchema>;
export type McpLookupCandidate = z.infer<typeof mcpLookupCandidateSchema>;
export type InstallMcpServerInput = z.input<
  typeof installMcpServerToolInputSchema
>;
export type InstallMcpServerOutput = z.infer<
  typeof installMcpServerToolOutputSchema
>;
