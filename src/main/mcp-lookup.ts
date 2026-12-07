import type {
  FindMcpServerOutput,
  McpLookupCandidate,
} from '../ai/tools/mcp-install.tool';
import type {
  McpMarketplaceServer,
  McpServerRecord,
} from '../shared/mcp-contracts';
import type { McpClientManager } from './mcp-client-manager';
import { sanitizeHttpsUrl, type McpRegistryClient } from './mcp-registry';
import { validatePublicWebPageUrl } from './url-validation';

const LOOKUP_TIMEOUT_MS = 8_000;
const MAX_REMOTE_JSON_BYTES = 512_000;
const MAX_MATCHES = 8;

const NPM_PACKAGE_REGEX =
  /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const PYPI_PACKAGE_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const REGISTRY_NAME_REGEX = /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/;

export class McpServerLookupService {
  constructor(
    private readonly registry: McpRegistryClient,
    private readonly clientManager: McpClientManager,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async find(rawQuery: string): Promise<FindMcpServerOutput> {
    const query = rawQuery.trim();
    if (!query) {
      throw new Error('Provide a server name, package name, or HTTPS link.');
    }

    const installedServers = this.clientManager.listServers();
    const candidates: McpLookupCandidate[] = [];
    const seenKeys = new Set<string>();

    const pushCandidate = (candidate: McpLookupCandidate) => {
      const key = `${candidate.source}:${candidate.serverName.toLowerCase()}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      candidates.push(candidate);
    };

    const parsedLink = parseSupportedLink(query);
    if (parsedLink) {
      await this.lookupFromLink(parsedLink, installedServers, pushCandidate);
    } else {
      await this.lookupFromNameOrPackage(
        query,
        installedServers,
        pushCandidate,
      );
    }

    const bounded = candidates.slice(0, MAX_MATCHES);
    return {
      query,
      matches: bounded,
      ...(bounded.length === 0
        ? {
            message:
              'No matching MCP server or STDIO package was found for that query or link.',
          }
        : {}),
    };
  }

  private async lookupFromLink(
    link: ParsedMcpLink,
    installedServers: McpServerRecord[],
    pushCandidate: (candidate: McpLookupCandidate) => void,
  ) {
    if (link.kind === 'registry') {
      try {
        const exact = await this.registry.getServer(
          link.serverName,
          link.version ?? 'latest',
        );
        pushCandidate(fromRegistryServer(exact, installedServers));
        return;
      } catch {
        const fallback = await this.registry.browse({
          query: link.serverName,
          limit: 12,
        });
        for (const server of fallback.servers) {
          pushCandidate(fromRegistryServer(server, installedServers));
        }
        return;
      }
    }

    if (link.kind === 'github') {
      const normalizedRepoUrl = normalizeRepoUrl(
        `https://github.com/${link.owner}/${link.repo}`,
      );
      const [byOwnerRepo, byRepo] = await Promise.all([
        this.registry.browse({
          query: `${link.owner}/${link.repo}`,
          limit: 12,
        }),
        this.registry.browse({ query: link.repo, limit: 12 }),
      ]);

      const registryMatches = [...byOwnerRepo.servers, ...byRepo.servers];
      const exactRepoMatches = registryMatches.filter(
        (server) =>
          server.repositoryUrl &&
          normalizeRepoUrl(server.repositoryUrl) === normalizedRepoUrl,
      );
      for (const server of exactRepoMatches) {
        pushCandidate(fromRegistryServer(server, installedServers));
      }
      if (exactRepoMatches.length > 0) return;

      const repoCandidates = await this.inspectGithubRepository(
        link.owner,
        link.repo,
        link.branch,
        link.subpath,
        installedServers,
      );
      for (const candidate of repoCandidates) {
        pushCandidate(candidate);
      }

      if (repoCandidates.length === 0) {
        for (const server of registryMatches) {
          pushCandidate(fromRegistryServer(server, installedServers));
        }
      }
      return;
    }

    if (link.kind === 'npm') {
      const browseResult = await this.registry.browse({
        query: link.packageName,
        limit: 12,
      });
      const exactPkgMatches = browseResult.servers.filter((server) =>
        server.packages.some((pkg) => pkg.identifier === link.packageName),
      );
      for (const server of exactPkgMatches) {
        pushCandidate(fromRegistryServer(server, installedServers));
      }
      if (exactPkgMatches.length > 0) return;

      const directNpm = await this.lookupNpmPackage(
        link.packageName,
        installedServers,
      );
      if (directNpm) pushCandidate(directNpm);
      return;
    }

    if (link.kind === 'pypi') {
      const browseResult = await this.registry.browse({
        query: link.packageName,
        limit: 12,
      });
      const exactPkgMatches = browseResult.servers.filter((server) =>
        server.packages.some(
          (pkg) =>
            pkg.identifier.toLowerCase() === link.packageName.toLowerCase(),
        ),
      );
      for (const server of exactPkgMatches) {
        pushCandidate(fromRegistryServer(server, installedServers));
      }
      if (exactPkgMatches.length > 0) return;

      const directPypi = await this.lookupPypiPackage(
        link.packageName,
        installedServers,
      );
      if (directPypi) pushCandidate(directPypi);
      return;
    }

    const searchHint = link.keywords.join(' ').trim() || link.hostname;
    const browseResult = await this.registry.browse({
      query: searchHint,
      limit: 12,
    });
    const urlMatches = browseResult.servers.filter((server) => {
      const target = link.url.replace(/\/+$/, '').toLowerCase();
      return (
        server.websiteUrl?.replace(/\/+$/, '').toLowerCase() === target ||
        server.repositoryUrl?.replace(/\/+$/, '').toLowerCase() === target
      );
    });
    for (const server of urlMatches.length
      ? urlMatches
      : browseResult.servers) {
      pushCandidate(fromRegistryServer(server, installedServers));
    }
  }

  private async lookupFromNameOrPackage(
    query: string,
    installedServers: McpServerRecord[],
    pushCandidate: (candidate: McpLookupCandidate) => void,
  ) {
    if (!query.startsWith('@') && REGISTRY_NAME_REGEX.test(query)) {
      try {
        const exact = await this.registry.getServer(query, 'latest');
        pushCandidate(fromRegistryServer(exact, installedServers));
      } catch {
        // Continue with browse search
      }
    }

    const browseResult = await this.registry.browse({
      query,
      limit: 15,
    });
    if (!browseResult.errorCode) {
      const sorted = browseResult.servers
        .slice()
        .sort((a, b) => Number(b.installable) - Number(a.installable));
      for (const server of sorted) {
        pushCandidate(fromRegistryServer(server, installedServers));
      }
    }

    if (
      NPM_PACKAGE_REGEX.test(query) &&
      (query.startsWith('@') || browseResult.servers.length === 0)
    ) {
      const hasExactRegistryMatch = browseResult.servers.some((server) =>
        server.packages.some((pkg) => pkg.identifier === query),
      );
      if (!hasExactRegistryMatch) {
        const npmCandidate = await this.lookupNpmPackage(
          query,
          installedServers,
        );
        if (npmCandidate) pushCandidate(npmCandidate);
      }
    }
  }

  private async inspectGithubRepository(
    owner: string,
    repo: string,
    branch: string | undefined,
    subpath: string | undefined,
    installedServers: McpServerRecord[],
  ): Promise<McpLookupCandidate[]> {
    const candidates: McpLookupCandidate[] = [];
    const ref = branch || 'HEAD';
    const prefix = subpath ? `${subpath.replace(/^\/+|\/+$/g, '')}/` : '';
    const repoUrl = `https://github.com/${owner}/${repo}`;

    const serverJson = await this.fetchGithubRawJson(
      owner,
      repo,
      ref,
      `${prefix}server.json`,
    );
    if (
      serverJson &&
      typeof serverJson === 'object' &&
      'name' in serverJson &&
      typeof (serverJson as { name?: unknown }).name === 'string'
    ) {
      const regName = (serverJson as { name: string }).name;
      try {
        const official = await this.registry.getServer(regName, 'latest');
        candidates.push(fromRegistryServer(official, installedServers));
        return candidates;
      } catch {
        // Fall through to check packages declared in server.json or package.json
      }
      const rawPackages = (
        serverJson as {
          packages?: Array<{ registryType?: string; identifier?: string }>;
        }
      ).packages;
      for (const pkg of rawPackages ?? []) {
        if (pkg.registryType === 'npm' && pkg.identifier) {
          const npmCandidate = await this.lookupNpmPackage(
            pkg.identifier,
            installedServers,
            repoUrl,
          );
          if (npmCandidate) candidates.push(npmCandidate);
        } else if (pkg.registryType === 'pypi' && pkg.identifier) {
          const pypiCandidate = await this.lookupPypiPackage(
            pkg.identifier,
            installedServers,
            repoUrl,
          );
          if (pypiCandidate) candidates.push(pypiCandidate);
        }
      }
      if (candidates.length > 0) return candidates;
    }

    const pkgJson = await this.fetchGithubRawJson(
      owner,
      repo,
      ref,
      `${prefix}package.json`,
    );
    if (
      pkgJson &&
      typeof pkgJson === 'object' &&
      'name' in pkgJson &&
      typeof (pkgJson as { name?: unknown }).name === 'string' &&
      !(
        'private' in pkgJson &&
        (pkgJson as { private?: unknown }).private === true
      )
    ) {
      const pkgName = (pkgJson as { name: string }).name;
      const npmCandidate = await this.lookupNpmPackage(
        pkgName,
        installedServers,
        repoUrl,
      );
      if (npmCandidate) candidates.push(npmCandidate);
    }

    const pyprojectText = await this.fetchGithubRawText(
      owner,
      repo,
      ref,
      `${prefix}pyproject.toml`,
    );
    if (pyprojectText) {
      const nameMatch = pyprojectText.match(
        /^\s*name\s*=\s*["']([A-Za-z0-9._-]+)["']/m,
      );
      if (nameMatch?.[1]) {
        const pypiCandidate = await this.lookupPypiPackage(
          nameMatch[1],
          installedServers,
          repoUrl,
        );
        if (pypiCandidate) candidates.push(pypiCandidate);
      }
    }

    return candidates;
  }

  private async lookupNpmPackage(
    packageName: string,
    installedServers: McpServerRecord[],
    fallbackRepoUrl?: string,
  ): Promise<McpLookupCandidate | null> {
    if (!NPM_PACKAGE_REGEX.test(packageName)) return null;
    const encoded = packageName.startsWith('@')
      ? `@${encodeURIComponent(packageName.slice(1))}`
      : encodeURIComponent(packageName);
    const data = await this.fetchRemoteJson(
      `https://registry.npmjs.org/${encoded}/latest`,
    );
    if (!data || typeof data !== 'object') return null;

    const record = data as {
      name?: unknown;
      version?: unknown;
      description?: unknown;
      bin?: unknown;
      main?: unknown;
      homepage?: unknown;
      repository?: unknown;
      author?: unknown;
    };
    if (typeof record.name !== 'string' || typeof record.version !== 'string') {
      return null;
    }

    const hasEntrypoint = Boolean(record.bin || record.main);
    const repoUrl =
      extractNpmRepositoryUrl(record.repository) ?? fallbackRepoUrl;
    const websiteUrl =
      typeof record.homepage === 'string'
        ? sanitizeHttpsUrl(record.homepage)
        : undefined;
    const publisher =
      typeof record.author === 'string'
        ? record.author
        : record.author &&
            typeof record.author === 'object' &&
            'name' in record.author &&
            typeof (record.author as { name?: unknown }).name === 'string'
          ? (record.author as { name: string }).name
          : record.name.startsWith('@')
            ? record.name.slice(1).split('/')[0]
            : 'npm';

    const installed = installedServers.find(
      (server) =>
        server.metadata?.packageIdentifier === record.name &&
        server.metadata?.registryType === 'npm',
    );

    return {
      source: 'npm',
      serverName: record.name,
      displayName: record.name,
      description:
        typeof record.description === 'string' && record.description.trim()
          ? record.description.trim().slice(0, 4000)
          : 'npm MCP package (not listed in the official MCP Registry).',
      publisher: publisher.slice(0, 160),
      version: record.version.slice(0, 128),
      ...(repoUrl ? { repositoryUrl: repoUrl } : {}),
      ...(websiteUrl ? { websiteUrl } : {}),
      installable: hasEntrypoint,
      ...(!hasEntrypoint
        ? {
            unsupportedReason:
              'This npm package does not declare a bin or main entrypoint for STDIO execution.',
          }
        : {}),
      alreadyInstalled: Boolean(installed),
      ...(installed
        ? {
            installedServerId: installed.id,
            installedServerStatus: installed.status,
          }
        : {}),
      recommendedPackage: {
        index: 0,
        registryType: 'npm',
        identifier: record.name,
        version: record.version,
        transportType: 'stdio',
      },
      packages: [
        {
          index: 0,
          registryType: 'npm',
          identifier: record.name,
          version: record.version,
          transportType: 'stdio',
          supported: hasEntrypoint,
          ...(!hasEntrypoint
            ? {
                unsupportedReason:
                  'Package has no executable bin or main entrypoint.',
              }
            : {}),
        },
      ],
      requiredInputs: [],
      note: 'Resolved directly from npm registry (not listed in the official MCP Registry). Confirm any required CLI arguments or environment variables from project docs with the user before installing.',
    };
  }

  private async lookupPypiPackage(
    packageName: string,
    installedServers: McpServerRecord[],
    fallbackRepoUrl?: string,
  ): Promise<McpLookupCandidate | null> {
    if (!PYPI_PACKAGE_REGEX.test(packageName)) return null;
    const data = await this.fetchRemoteJson(
      `https://pypi.org/pypi/${encodeURIComponent(packageName)}/json`,
    );
    if (!data || typeof data !== 'object' || !('info' in data)) return null;

    const info = (data as { info?: unknown }).info;
    if (!info || typeof info !== 'object') return null;
    const record = info as {
      name?: unknown;
      version?: unknown;
      summary?: unknown;
      author?: unknown;
      home_page?: unknown;
      project_urls?: unknown;
    };
    if (typeof record.name !== 'string' || typeof record.version !== 'string') {
      return null;
    }

    const projectUrls =
      record.project_urls && typeof record.project_urls === 'object'
        ? Object.values(record.project_urls as Record<string, unknown>).filter(
            (val): val is string => typeof val === 'string',
          )
        : [];
    const githubProjectUrl = projectUrls
      .map((url) => sanitizeHttpsUrl(url))
      .find((url) => url?.includes('github.com'));
    const repoUrl = githubProjectUrl ?? fallbackRepoUrl;
    const websiteUrl =
      typeof record.home_page === 'string'
        ? sanitizeHttpsUrl(record.home_page)
        : undefined;

    const resolvedName = record.name;
    const resolvedVersion = record.version;
    const installed = installedServers.find(
      (server) =>
        server.metadata?.packageIdentifier?.toLowerCase() ===
          resolvedName.toLowerCase() &&
        server.metadata?.registryType === 'pypi',
    );

    return {
      source: 'pypi',
      serverName: resolvedName,
      displayName: resolvedName,
      description:
        typeof record.summary === 'string' && record.summary.trim()
          ? record.summary.trim().slice(0, 4000)
          : 'PyPI MCP package (not listed in the official MCP Registry).',
      publisher:
        typeof record.author === 'string' && record.author.trim()
          ? record.author.trim().slice(0, 160)
          : 'PyPI',
      version: resolvedVersion.slice(0, 128),
      ...(repoUrl ? { repositoryUrl: repoUrl } : {}),
      ...(websiteUrl ? { websiteUrl } : {}),
      installable: true,
      alreadyInstalled: Boolean(installed),
      ...(installed
        ? {
            installedServerId: installed.id,
            installedServerStatus: installed.status,
          }
        : {}),
      recommendedPackage: {
        index: 0,
        registryType: 'pypi',
        identifier: record.name,
        version: record.version,
        transportType: 'stdio',
      },
      packages: [
        {
          index: 0,
          registryType: 'pypi',
          identifier: record.name,
          version: record.version,
          transportType: 'stdio',
          supported: true,
        },
      ],
      requiredInputs: [],
      note: 'Resolved directly from PyPI (not listed in the official MCP Registry). Confirm any required CLI arguments or environment variables from project docs with the user before installing.',
    };
  }

  private async fetchGithubRawJson(
    owner: string,
    repo: string,
    ref: string,
    filePath: string,
  ): Promise<unknown | null> {
    const text = await this.fetchGithubRawText(owner, repo, ref, filePath);
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  private async fetchGithubRawText(
    owner: string,
    repo: string,
    ref: string,
    filePath: string,
  ): Promise<string | null> {
    const cleanPath = filePath.replace(/^\/+/, '');
    const url = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(ref)}/${cleanPath}`;
    return this.fetchRemoteText(url);
  }

  private async fetchRemoteJson(url: string): Promise<unknown | null> {
    const text = await this.fetchRemoteText(url);
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  private async fetchRemoteText(rawUrl: string): Promise<string | null> {
    let safeUrl: string;
    try {
      safeUrl = validatePublicWebPageUrl(rawUrl);
      if (!safeUrl.startsWith('https://')) return null;
    } catch {
      return null;
    }

    try {
      const response = await this.fetchFn(safeUrl, {
        headers: { Accept: 'application/json, text/plain;q=0.9' },
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      });
      if (!response.ok) return null;
      const text = await response.text();
      if (Buffer.byteLength(text, 'utf8') > MAX_REMOTE_JSON_BYTES) {
        return null;
      }
      return text;
    } catch {
      return null;
    }
  }
}

function fromRegistryServer(
  server: McpMarketplaceServer,
  installedServers: McpServerRecord[],
): McpLookupCandidate {
  const recommended =
    server.recommendedPackageIndex !== null
      ? server.packages.find(
          (pkg) => pkg.index === server.recommendedPackageIndex,
        )
      : undefined;

  const installed = installedServers.find(
    (candidate) => candidate.metadata?.registryName === server.name,
  );

  return {
    source: 'official-registry',
    serverName: server.name,
    displayName: server.displayName,
    description: server.description,
    publisher: server.publisher,
    version: server.version,
    ...(server.repositoryUrl ? { repositoryUrl: server.repositoryUrl } : {}),
    ...(server.websiteUrl ? { websiteUrl: server.websiteUrl } : {}),
    installable: server.installable,
    ...(server.unsupportedReason
      ? { unsupportedReason: server.unsupportedReason }
      : {}),
    alreadyInstalled: Boolean(installed),
    ...(installed
      ? {
          installedServerId: installed.id,
          installedServerStatus: installed.status,
        }
      : {}),
    ...(recommended
      ? {
          recommendedPackage: {
            index: recommended.index,
            registryType: recommended.registryType,
            identifier: recommended.identifier,
            ...(recommended.version ? { version: recommended.version } : {}),
            transportType: recommended.transportType,
          },
        }
      : {}),
    packages: server.packages.slice(0, 16).map((pkg) => ({
      index: pkg.index,
      registryType: pkg.registryType,
      identifier: pkg.identifier,
      ...(pkg.version ? { version: pkg.version } : {}),
      transportType: pkg.transportType,
      supported: pkg.supported,
      ...(pkg.unsupportedReason
        ? { unsupportedReason: pkg.unsupportedReason }
        : {}),
    })),
    requiredInputs: (recommended?.inputFields ?? []).slice(0, 64),
  };
}

type ParsedMcpLink =
  | { kind: 'registry'; serverName: string; version?: string }
  | {
      kind: 'github';
      owner: string;
      repo: string;
      branch?: string;
      subpath?: string;
    }
  | { kind: 'npm'; packageName: string }
  | { kind: 'pypi'; packageName: string }
  | { kind: 'web'; url: string; hostname: string; keywords: string[] };

function parseSupportedLink(input: string): ParsedMcpLink | null {
  if (!/^https?:\/\//i.test(input)) return null;
  let url: URL;
  try {
    url = new URL(validatePublicWebPageUrl(input));
  } catch {
    throw new Error(
      'Invalid or unsupported URL. Provide a public HTTPS URL to a GitHub repository, npm package, PyPI project, or the official MCP Registry.',
    );
  }
  if (url.protocol !== 'https:') {
    throw new Error('Only HTTPS links are allowed for MCP server lookup.');
  }

  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split('/').filter(Boolean);

  if (host === 'registry.modelcontextprotocol.io') {
    const serversIdx = segments.indexOf('servers');
    if (serversIdx >= 0 && segments[serversIdx + 1]) {
      const serverName = decodeURIComponent(segments[serversIdx + 1]);
      const versionsIdx = segments.indexOf('versions');
      const version =
        versionsIdx >= 0 && segments[versionsIdx + 1]
          ? decodeURIComponent(segments[versionsIdx + 1])
          : undefined;
      return { kind: 'registry', serverName, version };
    }
  }

  if (host === 'github.com' && segments.length >= 2) {
    const owner = segments[0];
    const repo = segments[1].replace(/\.git$/i, '');
    if (segments[2] === 'tree' && segments[3]) {
      const branch = segments[3];
      const subpath = segments.slice(4).join('/') || undefined;
      return { kind: 'github', owner, repo, branch, subpath };
    }
    return { kind: 'github', owner, repo };
  }

  if (
    (host === 'www.npmjs.com' || host === 'npmjs.com') &&
    segments[0] === 'package' &&
    segments[1]
  ) {
    const packageName =
      segments[1].startsWith('@') && segments[2]
        ? `${segments[1]}/${segments[2]}`
        : segments[1];
    return { kind: 'npm', packageName: decodeURIComponent(packageName) };
  }

  if (host === 'pypi.org' && segments[0] === 'project' && segments[1]) {
    return { kind: 'pypi', packageName: decodeURIComponent(segments[1]) };
  }

  return {
    kind: 'web',
    url: url.toString(),
    hostname: host,
    keywords: segments.slice(0, 3),
  };
}

function normalizeRepoUrl(url: string): string {
  return url
    .trim()
    .toLowerCase()
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');
}

function extractNpmRepositoryUrl(repository: unknown): string | undefined {
  const rawUrl =
    typeof repository === 'string'
      ? repository
      : repository &&
          typeof repository === 'object' &&
          'url' in repository &&
          typeof (repository as { url?: unknown }).url === 'string'
        ? (repository as { url: string }).url
        : undefined;
  if (!rawUrl) return undefined;
  const cleaned = rawUrl
    .replace(/^git\+/i, '')
    .replace(/^git:\/\/github\.com\//i, 'https://github.com/')
    .replace(/\.git$/i, '');
  return sanitizeHttpsUrl(cleaned);
}
