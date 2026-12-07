import { z } from 'zod';
import {
  mcpMarketplaceServerSchema,
  type BrowseMcpMarketplaceInput,
  type BrowseMcpMarketplaceResult,
  type McpMarketplaceArgument,
  type McpMarketplaceEnvVar,
  type McpMarketplaceFilter,
  type McpMarketplaceInputField,
  type McpMarketplacePackage,
  type McpMarketplaceRemote,
  type McpMarketplaceServer,
} from '../shared/mcp-contracts';

export const OFFICIAL_MCP_REGISTRY_BASE_URL =
  'https://registry.modelcontextprotocol.io';
const REGISTRY_API_VERSION = 'v0.1';
const REQUEST_TIMEOUT_MS = 12_000;
const CATALOG_CACHE_TTL_MS = 5 * 60 * 1000;
const CATALOG_WARM_PAGE_LIMIT = 100;
const CATALOG_WARM_MAX_PAGES = 4;

const SUPPORTED_STDIO_PACKAGE_TYPES = new Set(['npm', 'pypi', 'oci']);
const PACKAGE_TYPE_PRIORITY: Record<string, number> = {
  npm: 0,
  pypi: 1,
  oci: 2,
};

const NPX_WRAPPER_FLAGS = new Set([
  '-y',
  '--yes',
  '-q',
  '--quiet',
  '--no',
  '--no-install',
]);
const UVX_WRAPPER_FLAGS = new Set(['-q', '--quiet', '--refresh']);

const rawInputSchema = z.object({
  description: z.string().optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  placeholder: z.string().optional(),
  value: z.union([z.string(), z.number(), z.boolean()]).optional(),
  isRequired: z.boolean().optional(),
  isSecret: z.boolean().optional(),
  format: z.string().optional(),
  choices: z.array(z.union([z.string(), z.number(), z.boolean()])).optional(),
});

const rawInputWithVariablesSchema = rawInputSchema.extend({
  variables: z.record(z.string(), rawInputSchema).optional(),
});

const rawArgumentSchema = rawInputWithVariablesSchema.extend({
  type: z.enum(['positional', 'named']),
  name: z.string().optional(),
  valueHint: z.string().optional(),
  isRepeated: z.boolean().optional(),
});

const rawKeyValueSchema = rawInputWithVariablesSchema.extend({
  name: z.string(),
});

const rawPackageSchema = z.object({
  registryType: z.string(),
  registryBaseUrl: z.string().optional(),
  identifier: z.string(),
  version: z.string().optional(),
  runtimeHint: z.string().optional(),
  transport: z.object({
    type: z.string(),
  }),
  runtimeArguments: z.array(rawArgumentSchema).optional(),
  packageArguments: z.array(rawArgumentSchema).optional(),
  environmentVariables: z.array(rawKeyValueSchema).optional(),
});

const rawRemoteSchema = z.object({
  type: z.string(),
  url: z.string().optional(),
});

const rawIconSchema = z.object({
  src: z.string(),
  mimeType: z.string().optional(),
  sizes: z.array(z.string()).optional(),
  theme: z.string().optional(),
});

const rawServerResponseSchema = z.object({
  server: z.object({
    name: z.string(),
    title: z.string().optional(),
    description: z.string().default(''),
    version: z.string().default('latest'),
    websiteUrl: z.string().optional(),
    icons: z.array(rawIconSchema).optional(),
    repository: z
      .object({
        url: z.string().optional(),
        source: z.string().optional(),
        subfolder: z.string().optional(),
      })
      .optional(),
    packages: z.array(rawPackageSchema).optional(),
    remotes: z.array(rawRemoteSchema).optional(),
  }),
  _meta: z
    .object({
      'io.modelcontextprotocol.registry/official': z
        .object({
          status: z.enum(['active', 'deprecated', 'deleted']).optional(),
          publishedAt: z.string().optional(),
          updatedAt: z.string().optional(),
          isLatest: z.boolean().optional(),
        })
        .optional(),
    })
    .optional(),
});

const rawServerListResponseSchema = z.object({
  servers: z.array(rawServerResponseSchema),
  metadata: z
    .object({
      nextCursor: z.string().optional(),
      count: z.number().optional(),
    })
    .optional(),
});

type RawServerResponse = z.infer<typeof rawServerResponseSchema>;
type RawPackage = z.infer<typeof rawPackageSchema>;
type RawArgument = z.infer<typeof rawArgumentSchema>;
type RawInput = z.infer<typeof rawInputSchema>;

export class McpRegistryError extends Error {
  constructor(
    public readonly code: 'network' | 'unavailable' | 'invalid',
    message: string,
  ) {
    super(message);
    this.name = 'McpRegistryError';
  }
}

export class McpRegistryClient {
  private cachedCatalog: McpMarketplaceServer[] = [];
  private catalogCachedAt = 0;
  private catalogWarmPromise: Promise<McpMarketplaceServer[]> | null = null;

  constructor(
    private readonly baseUrl: string = OFFICIAL_MCP_REGISTRY_BASE_URL,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async browse(
    input: BrowseMcpMarketplaceInput,
  ): Promise<BrowseMcpMarketplaceResult> {
    const query = (input.query ?? '').trim();
    const limit = input.limit ?? 24;
    const filter = input.filter ?? 'all';
    const cursor = input.cursor?.trim() || undefined;

    try {
      if (!query && filter === 'all') {
        const page = await this.fetchServerPage({ limit, cursor });
        this.mergeIntoCache(page.servers);
        return {
          servers: page.servers,
          ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
          hasMore: Boolean(page.nextCursor),
        };
      }

      if (cursor?.startsWith('api:')) {
        const apiCursor = cursor.slice(4);
        const page = await this.fetchServerPage({
          limit,
          cursor: apiCursor,
          ...(query.length >= 3 ? { search: query } : {}),
        });
        this.mergeIntoCache(page.servers);
        const filtered = filterServers(page.servers, query, filter);
        return {
          servers: filtered,
          ...(page.nextCursor ? { nextCursor: `api:${page.nextCursor}` } : {}),
          hasMore: Boolean(page.nextCursor),
        };
      }

      if (cursor?.startsWith('local:')) {
        const offset = Number.parseInt(cursor.slice(6), 10);
        const catalog = await this.ensureWarmCatalog();
        const matching = filterServers(catalog, query, filter);
        const slice = matching.slice(offset, offset + limit);
        const nextOffset = offset + slice.length;
        return {
          servers: slice,
          ...(nextOffset < matching.length
            ? { nextCursor: `local:${nextOffset}` }
            : {}),
          hasMore: nextOffset < matching.length,
        };
      }

      const [apiPage, warmCatalog] = await Promise.all([
        query.length >= 3
          ? this.fetchServerPage({ limit: 50, search: query })
          : Promise.resolve({
              servers: [] as McpMarketplaceServer[],
              nextCursor: undefined,
            }),
        this.ensureWarmCatalog(),
      ]);

      this.mergeIntoCache(apiPage.servers);
      const merged = deduplicateServers([...apiPage.servers, ...warmCatalog]);
      const matching = filterServers(merged, query, filter);
      const slice = matching.slice(0, limit);

      let nextCursor: string | undefined;
      if (matching.length > limit) {
        nextCursor = `local:${limit}`;
      } else if (apiPage.nextCursor) {
        nextCursor = `api:${apiPage.nextCursor}`;
      }

      return {
        servers: slice,
        ...(nextCursor ? { nextCursor } : {}),
        hasMore: Boolean(nextCursor),
      };
    } catch (error) {
      if (error instanceof McpRegistryError) {
        return {
          servers: [],
          hasMore: false,
          errorCode: error.code,
          errorMessage: error.message,
        };
      }
      return {
        servers: [],
        hasMore: false,
        errorCode: 'network',
        errorMessage:
          error instanceof Error
            ? error.message
            : 'Failed to reach the official MCP Registry.',
      };
    }
  }

  async getServer(
    serverName: string,
    version = 'latest',
  ): Promise<McpMarketplaceServer> {
    const encodedName = encodeURIComponent(serverName);
    const encodedVersion = encodeURIComponent(version || 'latest');
    const url = `${this.baseUrl}/${REGISTRY_API_VERSION}/servers/${encodedName}/versions/${encodedVersion}`;
    const raw = await this.fetchJson(url);
    const parsed = rawServerResponseSchema.safeParse(raw);
    if (!parsed.success) {
      throw new McpRegistryError(
        'invalid',
        `The official MCP Registry returned unexpected metadata for "${serverName}".`,
      );
    }
    const normalized = normalizeServerResponse(parsed.data);
    this.mergeIntoCache([normalized]);
    return normalized;
  }

  private async fetchServerPage(params: {
    limit: number;
    cursor?: string;
    search?: string;
  }): Promise<{ servers: McpMarketplaceServer[]; nextCursor?: string }> {
    const url = new URL(`${this.baseUrl}/${REGISTRY_API_VERSION}/servers`);
    url.searchParams.set('version', 'latest');
    url.searchParams.set('limit', String(params.limit));
    if (params.cursor) url.searchParams.set('cursor', params.cursor);
    if (params.search && params.search.trim().length >= 3) {
      url.searchParams.set('search', params.search.trim());
    }

    const raw = await this.fetchJson(url.toString());
    const parsed = rawServerListResponseSchema.safeParse(raw);
    if (!parsed.success) {
      throw new McpRegistryError(
        'invalid',
        'The official MCP Registry returned an unexpected response format.',
      );
    }

    const servers = parsed.data.servers
      .filter(
        (entry) =>
          entry._meta?.['io.modelcontextprotocol.registry/official']?.status !==
          'deleted',
      )
      .map(normalizeServerResponse);

    return {
      servers,
      nextCursor: parsed.data.metadata?.nextCursor,
    };
  }

  private async ensureWarmCatalog(): Promise<McpMarketplaceServer[]> {
    const fresh =
      this.cachedCatalog.length > 0 &&
      Date.now() - this.catalogCachedAt < CATALOG_CACHE_TTL_MS;
    if (fresh) return this.cachedCatalog;
    if (this.catalogWarmPromise) return this.catalogWarmPromise;

    this.catalogWarmPromise = (async () => {
      const collected: McpMarketplaceServer[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < CATALOG_WARM_MAX_PAGES; page += 1) {
        const response = await this.fetchServerPage({
          limit: CATALOG_WARM_PAGE_LIMIT,
          cursor,
        });
        collected.push(...response.servers);
        cursor = response.nextCursor;
        if (!cursor) break;
      }
      this.mergeIntoCache(collected);
      this.catalogCachedAt = Date.now();
      return this.cachedCatalog;
    })().finally(() => {
      this.catalogWarmPromise = null;
    });

    return this.catalogWarmPromise;
  }

  private mergeIntoCache(servers: McpMarketplaceServer[]) {
    if (!servers.length) return;
    this.cachedCatalog = deduplicateServers([
      ...servers,
      ...this.cachedCatalog,
    ]);
    if (!this.catalogCachedAt) {
      this.catalogCachedAt = Date.now();
    }
  }

  private async fetchJson(url: string): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchFn(url, {
        headers: {
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      if (
        error instanceof Error &&
        (error.name === 'TimeoutError' || error.name === 'AbortError')
      ) {
        throw new McpRegistryError(
          'network',
          'Timed out while connecting to the official MCP Registry.',
        );
      }
      throw new McpRegistryError(
        'network',
        'Unable to reach the official MCP Registry. Check your internet connection and try again.',
      );
    }

    if (!response.ok) {
      if (response.status >= 500 || response.status === 429) {
        throw new McpRegistryError(
          'unavailable',
          `The official MCP Registry is temporarily unavailable (HTTP ${response.status}).`,
        );
      }
      if (response.status === 404) {
        throw new McpRegistryError(
          'unavailable',
          'The requested MCP server was not found in the official Registry.',
        );
      }
      throw new McpRegistryError(
        'invalid',
        `The official MCP Registry rejected the request (HTTP ${response.status}).`,
      );
    }

    try {
      return await response.json();
    } catch {
      throw new McpRegistryError(
        'invalid',
        'The official MCP Registry returned unreadable JSON.',
      );
    }
  }
}

export function normalizeServerResponse(
  raw: RawServerResponse,
): McpMarketplaceServer {
  const { server } = raw;
  const officialMeta = raw._meta?.['io.modelcontextprotocol.registry/official'];
  const repositoryUrl = sanitizeHttpsUrl(server.repository?.url);
  const websiteUrl = sanitizeHttpsUrl(server.websiteUrl);
  const iconUrl = pickIconUrl(server.icons);
  const publisher = derivePublisher(server.name, repositoryUrl);
  const displayName = deriveDisplayName(server.name, server.title);

  const normalizedPackages = (server.packages ?? []).map((pkg, index) =>
    normalizePackage(pkg, index),
  );
  const remotes: McpMarketplaceRemote[] = (server.remotes ?? []).map(
    (remote) => ({
      type: remote.type,
      url: remote.url ?? '',
    }),
  );

  const supportedPackages = normalizedPackages.filter((pkg) => pkg.supported);
  const recommendedPackage = supportedPackages
    .slice()
    .sort(
      (a, b) =>
        (PACKAGE_TYPE_PRIORITY[a.registryType] ?? 99) -
        (PACKAGE_TYPE_PRIORITY[b.registryType] ?? 99),
    )[0];

  const installable = Boolean(recommendedPackage);
  const unsupportedReason = installable
    ? undefined
    : buildServerUnsupportedReason(normalizedPackages, remotes);
  const availablePackageTypes = Array.from(
    new Set(normalizedPackages.map((pkg) => pkg.registryType.toLowerCase())),
  );

  return mcpMarketplaceServerSchema.parse({
    name: server.name,
    displayName,
    description: server.description.trim() || 'No description provided.',
    publisher,
    version: server.version || 'latest',
    status: officialMeta?.status ?? 'active',
    isLatest: officialMeta?.isLatest ?? true,
    ...(officialMeta?.updatedAt ? { updatedAt: officialMeta.updatedAt } : {}),
    ...(officialMeta?.publishedAt
      ? { publishedAt: officialMeta.publishedAt }
      : {}),
    ...(repositoryUrl ? { repositoryUrl } : {}),
    ...(server.repository?.source
      ? { repositorySource: server.repository.source }
      : {}),
    ...(websiteUrl ? { websiteUrl } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    packages: normalizedPackages,
    remotes,
    recommendedPackageIndex: recommendedPackage
      ? recommendedPackage.index
      : null,
    installable,
    ...(unsupportedReason ? { unsupportedReason } : {}),
    availablePackageTypes,
  });
}

function normalizePackage(
  raw: RawPackage,
  index: number,
): McpMarketplacePackage {
  const registryType = raw.registryType.toLowerCase();
  const transportType = raw.transport.type.toLowerCase();
  const registryBaseUrl = sanitizeHttpsUrl(raw.registryBaseUrl);

  let supported = true;
  let unsupportedReason: string | undefined;

  if (transportType !== 'stdio') {
    supported = false;
    unsupportedReason = `Uses "${raw.transport.type}" transport; Chanakya supports local STDIO MCP servers only.`;
  } else if (!SUPPORTED_STDIO_PACKAGE_TYPES.has(registryType)) {
    supported = false;
    unsupportedReason = `Package format "${raw.registryType}" is not supported for automatic installation yet (supported: npm, PyPI, OCI).`;
  }

  const runtimeArguments = (raw.runtimeArguments ?? []).map(normalizeArgument);
  const packageArguments = (raw.packageArguments ?? []).map(normalizeArgument);
  const environmentVariables = (raw.environmentVariables ?? []).map(
    normalizeEnvVar,
  );
  const inputFields = collectPackageInputFields(
    raw,
    registryType,
    runtimeArguments,
    packageArguments,
    environmentVariables,
  );

  return {
    index,
    registryType,
    ...(registryBaseUrl ? { registryBaseUrl } : {}),
    identifier: raw.identifier,
    ...(raw.version ? { version: raw.version } : {}),
    ...(raw.runtimeHint ? { runtimeHint: raw.runtimeHint } : {}),
    transportType,
    supported,
    ...(unsupportedReason ? { unsupportedReason } : {}),
    runtimeArguments,
    packageArguments,
    environmentVariables,
    inputFields,
  };
}

function normalizeArgument(arg: RawArgument): McpMarketplaceArgument {
  return {
    type: arg.type,
    ...(arg.name ? { name: arg.name } : {}),
    ...(arg.valueHint ? { valueHint: arg.valueHint } : {}),
    ...(arg.value !== undefined ? { value: String(arg.value) } : {}),
    ...(arg.default !== undefined ? { defaultValue: String(arg.default) } : {}),
    ...(arg.description ? { description: arg.description } : {}),
    isRequired: arg.isRequired ?? false,
    isRepeated: arg.isRepeated ?? false,
    format: normalizeInputFormat(arg.format),
  };
}

function normalizeEnvVar(
  env: z.infer<typeof rawKeyValueSchema>,
): McpMarketplaceEnvVar {
  return {
    name: env.name,
    ...(env.description ? { description: env.description } : {}),
    ...(env.default !== undefined ? { defaultValue: String(env.default) } : {}),
    ...(env.placeholder ? { placeholder: env.placeholder } : {}),
    ...(env.value !== undefined ? { value: String(env.value) } : {}),
    isRequired: env.isRequired ?? false,
    isSecret: env.isSecret ?? false,
    format: normalizeInputFormat(env.format),
    ...(env.choices?.length
      ? { choices: env.choices.map((choice) => String(choice)) }
      : {}),
  };
}

function collectPackageInputFields(
  raw: RawPackage,
  registryType: string,
  _runtimeArgs: McpMarketplaceArgument[],
  _packageArgs: McpMarketplaceArgument[],
  _envVars: McpMarketplaceEnvVar[],
): McpMarketplaceInputField[] {
  const fields: McpMarketplaceInputField[] = [];
  const seenKeys = new Set<string>();

  const pushField = (field: McpMarketplaceInputField) => {
    if (seenKeys.has(field.key)) return;
    seenKeys.add(field.key);
    fields.push(field);
  };

  for (const env of raw.environmentVariables ?? []) {
    const fixedValue = env.value !== undefined ? String(env.value) : undefined;
    if (fixedValue !== undefined) {
      addTemplateVariableFields(fixedValue, env.variables, pushField);
      continue;
    }
    pushField({
      key: `env:${env.name}`,
      name: env.name,
      label: env.name,
      targetKind: 'env',
      ...(env.description ? { description: env.description } : {}),
      ...(env.default !== undefined
        ? { defaultValue: String(env.default) }
        : {}),
      ...(env.placeholder ? { placeholder: env.placeholder } : {}),
      isRequired: env.isRequired ?? false,
      isSecret: env.isSecret ?? false,
      format: normalizeInputFormat(env.format),
      ...(env.choices?.length
        ? { choices: env.choices.map((choice) => String(choice)) }
        : {}),
    });
  }

  const runtimeHint = raw.runtimeHint?.toLowerCase();
  const rawRuntimeArgs = raw.runtimeArguments ?? [];
  rawRuntimeArgs.forEach((arg, idx) => {
    if (shouldSkipWrapperRuntimeArg(registryType, runtimeHint, arg)) {
      return;
    }
    collectArgInputFields(arg, idx, 'runtimeArg', pushField);
  });

  (raw.packageArguments ?? []).forEach((arg, idx) => {
    collectArgInputFields(arg, idx, 'packageArg', pushField);
  });

  return fields;
}

export function shouldSkipWrapperRuntimeArg(
  registryType: string,
  runtimeHint: string | undefined,
  arg: { type: string; value?: unknown; name?: string },
): boolean {
  const val = arg.value !== undefined ? String(arg.value) : '';
  if (
    registryType === 'npm' &&
    (!runtimeHint || runtimeHint === 'npx' || runtimeHint === 'npm')
  ) {
    if (arg.type === 'positional' && NPX_WRAPPER_FLAGS.has(val)) return true;
    if (arg.type === 'named' && arg.name && NPX_WRAPPER_FLAGS.has(arg.name)) {
      return true;
    }
  }
  if (
    registryType === 'pypi' &&
    (!runtimeHint || runtimeHint === 'uvx' || runtimeHint === 'pipx')
  ) {
    if (arg.type === 'positional' && UVX_WRAPPER_FLAGS.has(val)) return true;
    if (arg.type === 'named' && arg.name && UVX_WRAPPER_FLAGS.has(arg.name)) {
      return true;
    }
  }
  return false;
}

function collectArgInputFields(
  arg: RawArgument,
  index: number,
  targetKind: 'runtimeArg' | 'packageArg',
  pushField: (field: McpMarketplaceInputField) => void,
) {
  const fixedValue = arg.value !== undefined ? String(arg.value) : undefined;
  if (fixedValue !== undefined) {
    addTemplateVariableFields(fixedValue, arg.variables, pushField);
    return;
  }

  const keyName =
    arg.type === 'named'
      ? arg.name || `arg_${index}`
      : arg.valueHint || `arg_${index}`;
  const label =
    arg.type === 'named'
      ? arg.name || `Argument ${index + 1}`
      : arg.valueHint || `Argument ${index + 1}`;

  pushField({
    key: `${targetKind}:${index}:${keyName}`,
    name: keyName,
    label,
    targetKind,
    ...(arg.description ? { description: arg.description } : {}),
    ...(arg.default !== undefined ? { defaultValue: String(arg.default) } : {}),
    ...(arg.placeholder ? { placeholder: arg.placeholder } : {}),
    isRequired: arg.isRequired ?? false,
    isSecret: arg.isSecret ?? false,
    format: normalizeInputFormat(arg.format),
    ...(arg.choices?.length
      ? { choices: arg.choices.map((choice) => String(choice)) }
      : {}),
  });
}

function addTemplateVariableFields(
  template: string,
  variables: Record<string, RawInput> | undefined,
  pushField: (field: McpMarketplaceInputField) => void,
) {
  const matches = template.matchAll(/\{([A-Za-z0-9_.-]+)\}/g);
  for (const match of matches) {
    const varName = match[1];
    const meta = variables?.[varName];
    pushField({
      key: `var:${varName}`,
      name: varName,
      label: varName,
      targetKind: 'variable',
      ...(meta?.description ? { description: meta.description } : {}),
      ...(meta?.default !== undefined
        ? { defaultValue: String(meta.default) }
        : {}),
      ...(meta?.placeholder ? { placeholder: meta.placeholder } : {}),
      isRequired: meta?.isRequired ?? true,
      isSecret: meta?.isSecret ?? false,
      format: normalizeInputFormat(meta?.format),
      ...(meta?.choices?.length
        ? { choices: meta.choices.map((choice) => String(choice)) }
        : {}),
    });
  }
}

function normalizeInputFormat(
  rawFormat: string | undefined,
): 'string' | 'number' | 'boolean' | 'filepath' {
  switch (rawFormat) {
    case 'number':
    case 'boolean':
    case 'filepath':
      return rawFormat;
    default:
      return 'string';
  }
}

function buildServerUnsupportedReason(
  packages: McpMarketplacePackage[],
  remotes: McpMarketplaceRemote[],
): string {
  if (packages.length === 0 && remotes.length > 0) {
    const remoteTypes = Array.from(
      new Set(remotes.map((remote) => remote.type)),
    ).join(', ');
    return `Remote-only server (${remoteTypes}). Chanakya currently supports local STDIO MCP servers only.`;
  }
  if (packages.length > 0) {
    const reasons = Array.from(
      new Set(
        packages
          .map((pkg) => pkg.unsupportedReason)
          .filter((reason): reason is string => Boolean(reason)),
      ),
    );
    if (reasons.length > 0) return reasons.join(' ');
  }
  return 'No supported STDIO package metadata was provided by the official Registry.';
}

function deriveDisplayName(name: string, title?: string): string {
  if (title && title.trim()) return title.trim().slice(0, 160);
  const slashIndex = name.indexOf('/');
  const short = slashIndex >= 0 ? name.slice(slashIndex + 1) : name;
  return short.trim() || name;
}

function derivePublisher(name: string, repositoryUrl?: string): string {
  if (repositoryUrl) {
    try {
      const parsed = new URL(repositoryUrl);
      const segments = parsed.pathname.split('/').filter(Boolean);
      if (segments.length >= 1) {
        return segments[0].slice(0, 160);
      }
    } catch {
      // fall back to reverse-DNS prefix
    }
  }
  const slashIndex = name.indexOf('/');
  const prefix = slashIndex > 0 ? name.slice(0, slashIndex) : name;
  const segments = prefix.split('.').filter(Boolean);
  if (segments.length >= 2) {
    if (segments[0] === 'io' && segments[1] === 'github' && segments[2]) {
      return segments[2];
    }
    return segments[segments.length - 1];
  }
  return prefix;
}

function pickIconUrl(
  icons: z.infer<typeof rawIconSchema>[] | undefined,
): string | undefined {
  if (!icons?.length) return undefined;
  for (const icon of icons) {
    const safeUrl = sanitizeHttpsUrl(icon.src);
    if (safeUrl) return safeUrl;
  }
  return undefined;
}

export function sanitizeHttpsUrl(
  rawUrl: string | undefined,
): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return undefined;
    if (parsed.username || parsed.password) return undefined;
    return parsed.toString().slice(0, 512);
  } catch {
    return undefined;
  }
}

function deduplicateServers(
  servers: McpMarketplaceServer[],
): McpMarketplaceServer[] {
  const byName = new Map<string, McpMarketplaceServer>();
  for (const server of servers) {
    if (!byName.has(server.name)) {
      byName.set(server.name, server);
    }
  }
  return [...byName.values()];
}

function filterServers(
  servers: McpMarketplaceServer[],
  query: string,
  filter: McpMarketplaceFilter,
): McpMarketplaceServer[] {
  const normalizedQuery = query.trim().toLowerCase();
  return servers.filter((server) => {
    if (!matchesFilter(server, filter)) return false;
    if (!normalizedQuery) return true;
    const haystack = [
      server.name,
      server.displayName,
      server.description,
      server.publisher,
      ...server.packages.map((pkg) => pkg.identifier),
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });
}

function matchesFilter(
  server: McpMarketplaceServer,
  filter: McpMarketplaceFilter,
): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'stdio':
      return server.installable;
    case 'npm':
      return server.packages.some(
        (pkg) => pkg.supported && pkg.registryType === 'npm',
      );
    case 'pypi':
      return server.packages.some(
        (pkg) => pkg.supported && pkg.registryType === 'pypi',
      );
    case 'oci':
      return server.packages.some(
        (pkg) => pkg.supported && pkg.registryType === 'oci',
      );
    case 'remote':
      return !server.installable && server.remotes.length > 0;
  }
}
