import { execFile as execFileCallback } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fsSync from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  InstallMcpServerInput,
  InstallMcpServerOutput,
} from '../ai/tools/mcp-install.tool';
import type {
  InstallMcpMarketplaceServerInput,
  InstallMcpMarketplaceServerResult,
  McpMarketplaceArgument,
  McpMarketplacePackage,
  McpServerConfig,
} from '../shared/mcp-contracts';
import type { McpClientManager } from './mcp-client-manager';
import {
  sanitizeHttpsUrl,
  shouldSkipWrapperRuntimeArg,
  type McpRegistryClient,
} from './mcp-registry';

const execFile = promisify(execFileCallback);

const NPM_PACKAGE_REGEX =
  /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const PYPI_PACKAGE_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const OCI_IMAGE_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$/;
const VERSION_REGEX = /^[A-Za-z0-9._+-]+$/;
const ENV_NAME_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;

const NPM_INSTALL_TIMEOUT_MS = 120_000;
const PYPI_INSTALL_TIMEOUT_MS = 180_000;
const OCI_PULL_TIMEOUT_MS = 180_000;

export class McpMarketplaceInstaller {
  readonly packagesRootDir: string;

  constructor(
    userDataDir: string,
    private readonly registry: McpRegistryClient,
    private readonly clientManager: McpClientManager,
  ) {
    this.packagesRootDir = path.resolve(userDataDir, 'mcp-packages');
  }

  async install(
    input: InstallMcpMarketplaceServerInput,
  ): Promise<InstallMcpMarketplaceServerResult> {
    if (!input.acknowledgedThirdPartyRisk) {
      throw new Error(
        'Please review and acknowledge the third-party software notice before installing.',
      );
    }

    const server = await this.registry.getServer(
      input.serverName,
      input.version ?? 'latest',
    );
    if (server.status === 'deleted') {
      throw new Error(
        `MCP server "${server.displayName}" has been removed from the official Registry.`,
      );
    }

    const existing = this.clientManager
      .listServers()
      .find((candidate) => candidate.metadata?.registryName === server.name);
    if (existing) {
      throw new Error(
        `"${server.displayName}" is already installed (${existing.name}).`,
      );
    }

    const chosenPackage = selectPackage(
      server.packages,
      input.packageIndex,
      server.recommendedPackageIndex,
    );
    if (!chosenPackage.supported) {
      throw new Error(
        chosenPackage.unsupportedReason ||
          server.unsupportedReason ||
          'This MCP server package cannot be installed with STDIO.',
      );
    }

    const env = resolveEnvironmentVariables(
      chosenPackage,
      input.envValues ?? {},
      input.argValues ?? {},
    );
    const { runtimeArgs, packageArgs } = resolvePackageArguments(
      chosenPackage,
      input.argValues ?? {},
    );

    const serverId = randomUUID();
    const installDir = path.join(this.packagesRootDir, serverId);
    await fs.mkdir(installDir, { recursive: true });

    let launchSpec: { command: string; args: string[] };
    try {
      switch (chosenPackage.registryType) {
        case 'npm':
          launchSpec = await installNpmPackage(
            chosenPackage,
            installDir,
            runtimeArgs,
            packageArgs,
          );
          break;
        case 'pypi':
          launchSpec = await installPypiPackage(
            chosenPackage,
            installDir,
            runtimeArgs,
            packageArgs,
          );
          break;
        case 'oci':
          launchSpec = await installOciPackage(
            chosenPackage,
            env,
            runtimeArgs,
            packageArgs,
          );
          break;
        default:
          throw new Error(
            `Package type "${chosenPackage.registryType}" is not supported.`,
          );
      }

      const displayName = buildUniqueServerName(
        input.displayName || server.displayName,
        this.clientManager.listServers().map((item) => item.name),
      );

      await this.clientManager.addServer(
        {
          name: displayName,
          command: launchSpec.command,
          args: launchSpec.args,
          workingDirectory: installDir,
          env,
          enabled: true,
          metadata: {
            source: 'marketplace',
            registryName: server.name,
            title: server.displayName,
            description: server.description.slice(0, 4000),
            publisher: server.publisher,
            version: chosenPackage.version || server.version,
            registryType: chosenPackage.registryType,
            packageIdentifier: chosenPackage.identifier,
            ...(server.repositoryUrl
              ? { repositoryUrl: server.repositoryUrl }
              : {}),
            ...(server.websiteUrl ? { websiteUrl: server.websiteUrl } : {}),
            ...(server.iconUrl ? { iconUrl: server.iconUrl } : {}),
            installDirectory: installDir,
            installedAt: new Date().toISOString(),
          },
        },
        serverId,
      );
    } catch (error) {
      await fs.rm(installDir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }

    let connected = false;
    let connectionError: string | undefined;
    try {
      await this.clientManager.connectServer(serverId);
      connected = true;
    } catch (error) {
      connectionError = error instanceof Error ? error.message : String(error);
    }

    return {
      serverId,
      servers: this.clientManager.listServers(),
      connected,
      ...(connectionError ? { connectionError } : {}),
    };
  }

  async cleanupServerDirectory(config: McpServerConfig | undefined) {
    const installDir = config?.metadata?.installDirectory;
    if (!installDir) return;
    const resolved = path.resolve(installDir);
    const relative = path.relative(this.packagesRootDir, resolved);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      return;
    }
    await fs.rm(resolved, { recursive: true, force: true }).catch(() => {});
  }

  async installFromAgentTool(
    input: InstallMcpServerInput,
  ): Promise<InstallMcpServerOutput> {
    if (!input.user_confirmed) {
      throw new Error(
        'Cannot install an MCP server until the user has explicitly confirmed the server details and third-party software notice.',
      );
    }

    if (input.source === 'official-registry') {
      const result = await this.install({
        serverName: input.server_name,
        version: input.version ?? 'latest',
        packageIndex: input.package_index,
        displayName: input.display_name,
        envValues: input.env ?? {},
        argValues: input.args ?? {},
        acknowledgedThirdPartyRisk: true,
      });
      const installed = result.servers.find(
        (server) => server.id === result.serverId,
      );
      if (!installed) {
        throw new Error('Installed MCP server record could not be loaded.');
      }
      return {
        serverId: installed.id,
        name: installed.name,
        status: installed.status,
        connected: result.connected,
        ...(result.connectionError
          ? { connectionError: result.connectionError }
          : {}),
        packageType: installed.metadata?.registryType ?? 'stdio',
        packageIdentifier:
          installed.metadata?.packageIdentifier ?? input.server_name,
        version: installed.metadata?.version ?? input.version ?? 'latest',
        envKeysConfigured: Object.keys(input.env ?? {}),
        discoveredTools: installed.tools.map((tool) => ({
          name: tool.name,
          description: tool.description.slice(0, 1000),
          enabled: tool.enabled,
        })),
      };
    }

    return this.installDirectPackage(input);
  }

  private async installDirectPackage(
    input: InstallMcpServerInput,
  ): Promise<InstallMcpServerOutput> {
    const registryType = input.source;
    const identifier = input.server_name.trim();
    const version =
      input.version && input.version !== 'latest' ? input.version : undefined;

    const existing = this.clientManager
      .listServers()
      .find(
        (candidate) =>
          candidate.metadata?.packageIdentifier === identifier &&
          candidate.metadata?.registryType === registryType,
      );
    if (existing) {
      throw new Error(
        `Package "${identifier}" is already installed (${existing.name}).`,
      );
    }

    const env = validateDirectEnv(input.env ?? {});
    const cliArgs = validateDirectCliArgs(input.cli_args ?? []);

    const directPkg: McpMarketplacePackage = {
      index: 0,
      registryType,
      identifier,
      ...(version ? { version } : {}),
      transportType: 'stdio',
      supported: true,
      runtimeArguments: [],
      packageArguments: [],
      environmentVariables: [],
      inputFields: [],
    };

    const serverId = randomUUID();
    const installDir = path.join(this.packagesRootDir, serverId);
    await fs.mkdir(installDir, { recursive: true });

    let launchSpec: { command: string; args: string[] };
    try {
      if (registryType === 'npm') {
        launchSpec = await installNpmPackage(
          directPkg,
          installDir,
          [],
          cliArgs,
        );
      } else {
        launchSpec = await installPypiPackage(
          directPkg,
          installDir,
          [],
          cliArgs,
        );
      }

      const safeRepoUrl = sanitizeHttpsUrl(input.repository_url);
      const safeWebsiteUrl = sanitizeHttpsUrl(input.website_url);
      const displayName = buildUniqueServerName(
        input.display_name || deriveShortPackageTitle(identifier),
        this.clientManager.listServers().map((item) => item.name),
      );

      await this.clientManager.addServer(
        {
          name: displayName,
          command: launchSpec.command,
          args: launchSpec.args,
          workingDirectory: installDir,
          env,
          enabled: true,
          metadata: {
            source: 'marketplace',
            registryName: `${registryType}:${identifier}`,
            title: displayName,
            ...(input.description
              ? { description: input.description.slice(0, 4000) }
              : {}),
            version: version ?? 'latest',
            registryType,
            packageIdentifier: identifier,
            ...(safeRepoUrl ? { repositoryUrl: safeRepoUrl } : {}),
            ...(safeWebsiteUrl ? { websiteUrl: safeWebsiteUrl } : {}),
            installDirectory: installDir,
            installedAt: new Date().toISOString(),
          },
        },
        serverId,
      );
    } catch (error) {
      await fs.rm(installDir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }

    let connected = false;
    let connectionError: string | undefined;
    try {
      await this.clientManager.connectServer(serverId);
      connected = true;
    } catch (error) {
      connectionError = error instanceof Error ? error.message : String(error);
    }

    const installed = this.clientManager
      .listServers()
      .find((server) => server.id === serverId);
    if (!installed) {
      throw new Error('Installed MCP server record could not be loaded.');
    }

    return {
      serverId: installed.id,
      name: installed.name,
      status: installed.status,
      connected,
      ...(connectionError ? { connectionError } : {}),
      packageType: registryType,
      packageIdentifier: identifier,
      version: version ?? 'latest',
      envKeysConfigured: Object.keys(env),
      discoveredTools: installed.tools.map((tool) => ({
        name: tool.name,
        description: tool.description.slice(0, 1000),
        enabled: tool.enabled,
      })),
    };
  }
}

function selectPackage(
  packages: McpMarketplacePackage[],
  requestedIndex: number | undefined,
  recommendedIndex: number | null,
): McpMarketplacePackage {
  if (packages.length === 0) {
    throw new Error(
      'This server does not list any downloadable STDIO packages. Remote HTTP/SSE servers are not supported.',
    );
  }
  if (requestedIndex !== undefined) {
    const found = packages.find((pkg) => pkg.index === requestedIndex);
    if (!found) {
      throw new Error('The selected package option was not found.');
    }
    return found;
  }
  if (recommendedIndex !== null) {
    const recommended = packages.find((pkg) => pkg.index === recommendedIndex);
    if (recommended) return recommended;
  }
  return packages[0];
}

function resolveEnvironmentVariables(
  pkg: McpMarketplacePackage,
  providedEnv: Record<string, string>,
  providedArgs: Record<string, string>,
): Record<string, string> {
  const resolved: Record<string, string> = {};

  for (const envVar of pkg.environmentVariables) {
    if (!ENV_NAME_REGEX.test(envVar.name)) {
      throw new Error(`Invalid environment variable name: "${envVar.name}".`);
    }
    let value: string | undefined;
    if (envVar.value !== undefined) {
      value = substituteTemplateVariables(envVar.value, providedArgs);
    } else {
      const candidate = providedEnv[envVar.name];
      value =
        candidate !== undefined && candidate !== ''
          ? candidate
          : envVar.defaultValue;
    }

    if (envVar.isRequired && (!value || !value.trim())) {
      throw new Error(
        `Environment variable "${envVar.name}" is required to install this server.`,
      );
    }
    if (value !== undefined && value !== '') {
      if (value.includes('\0')) {
        throw new Error(
          `Environment variable "${envVar.name}" contains an invalid null byte.`,
        );
      }
      resolved[envVar.name] = value;
    }
  }

  for (const [name, value] of Object.entries(providedEnv)) {
    if (!ENV_NAME_REGEX.test(name)) {
      throw new Error(`Invalid environment variable name: "${name}".`);
    }
    if (value.includes('\0')) {
      throw new Error(
        `Environment variable "${name}" contains an invalid null byte.`,
      );
    }
    if (value !== '' && resolved[name] === undefined) {
      resolved[name] = value;
    }
  }

  return resolved;
}

function resolvePackageArguments(
  pkg: McpMarketplacePackage,
  providedArgs: Record<string, string>,
): { runtimeArgs: string[]; packageArgs: string[] } {
  const runtimeArgs: string[] = [];
  const packageArgs: string[] = [];

  pkg.runtimeArguments.forEach((arg, index) => {
    if (shouldSkipWrapperRuntimeArg(pkg.registryType, pkg.runtimeHint, arg)) {
      return;
    }
    runtimeArgs.push(
      ...resolveSingleArgument(arg, index, 'runtimeArg', providedArgs),
    );
  });

  pkg.packageArguments.forEach((arg, index) => {
    packageArgs.push(
      ...resolveSingleArgument(arg, index, 'packageArg', providedArgs),
    );
  });

  return { runtimeArgs, packageArgs };
}

function resolveSingleArgument(
  arg: McpMarketplaceArgument,
  index: number,
  targetKind: 'runtimeArg' | 'packageArg',
  providedArgs: Record<string, string>,
): string[] {
  const keyName =
    arg.type === 'named'
      ? arg.name || `arg_${index}`
      : arg.valueHint || `arg_${index}`;
  const fieldKey = `${targetKind}:${index}:${keyName}`;

  let rawValue: string | undefined;
  if (arg.value !== undefined) {
    rawValue = substituteTemplateVariables(arg.value, providedArgs);
  } else {
    const candidate = providedArgs[fieldKey];
    rawValue =
      candidate !== undefined && candidate !== ''
        ? candidate
        : arg.defaultValue;
  }

  if (arg.isRequired && (!rawValue || !rawValue.trim())) {
    throw new Error(
      `Argument "${keyName}" is required to configure this server.`,
    );
  }

  if (rawValue === undefined || rawValue === '') return [];
  if (rawValue.includes('\0')) {
    throw new Error(`Argument "${keyName}" contains an invalid null byte.`);
  }

  if (arg.type === 'named') {
    if (!arg.name) return [];
    if (arg.format === 'boolean') {
      return rawValue === 'true' ? [arg.name] : [];
    }
    return [arg.name, rawValue];
  }

  return [rawValue];
}

function substituteTemplateVariables(
  template: string,
  providedArgs: Record<string, string>,
): string {
  return template.replace(
    /\{([A-Za-z0-9_.-]+)\}/g,
    (_match, varName: string) => {
      const val = providedArgs[`var:${varName}`] ?? providedArgs[varName];
      if (val === undefined || val === '') {
        throw new Error(
          `Required configuration value "${varName}" was not provided.`,
        );
      }
      if (val.includes('\0')) {
        throw new Error(
          `Configuration value "${varName}" contains an invalid null byte.`,
        );
      }
      return val;
    },
  );
}

async function installNpmPackage(
  pkg: McpMarketplacePackage,
  installDir: string,
  runtimeArgs: string[],
  packageArgs: string[],
): Promise<{ command: string; args: string[] }> {
  if (!NPM_PACKAGE_REGEX.test(pkg.identifier)) {
    throw new Error(`Invalid npm package identifier: "${pkg.identifier}".`);
  }
  if (pkg.version && !VERSION_REGEX.test(pkg.version)) {
    throw new Error(`Invalid npm package version: "${pkg.version}".`);
  }

  const nodeExe = await findNodeExecutable();
  if (!nodeExe) {
    throw new Error(
      'Node.js was not found on this device. Install Node.js to run npm-based MCP servers.',
    );
  }
  const npmCliJs = await findNpmCliScript(nodeExe);
  if (!npmCliJs) {
    throw new Error(
      'npm CLI script (npm-cli.js) was not found alongside Node.js. Ensure npm is installed.',
    );
  }

  await fs.writeFile(
    path.join(installDir, 'package.json'),
    JSON.stringify({ name: 'chanakya-mcp-pkg', private: true }, null, 2),
    'utf8',
  );

  const packageSpec = pkg.version
    ? `${pkg.identifier}@${pkg.version}`
    : pkg.identifier;
  const npmArgs = [
    npmCliJs,
    'install',
    '--prefix',
    installDir,
    '--no-save',
    '--no-audit',
    '--no-fund',
    '--loglevel=error',
    ...(pkg.registryBaseUrl ? [`--registry=${pkg.registryBaseUrl}`] : []),
    packageSpec,
  ];

  await runInstallerCommand(
    nodeExe,
    npmArgs,
    installDir,
    NPM_INSTALL_TIMEOUT_MS,
    'npm install',
  );

  const entryPoint = await resolveNpmEntrypoint(installDir, pkg.identifier);
  const safeRuntimeArgs =
    pkg.runtimeHint?.toLowerCase() === 'node' ? runtimeArgs : [];

  return {
    command: nodeExe,
    args: [...safeRuntimeArgs, entryPoint, ...packageArgs],
  };
}

async function resolveNpmEntrypoint(
  installDir: string,
  packageName: string,
): Promise<string> {
  const packageRoot = path.join(
    installDir,
    'node_modules',
    ...packageName.split('/'),
  );
  const pkgJsonPath = path.join(packageRoot, 'package.json');
  let rawPkgJson: string;
  try {
    rawPkgJson = await fs.readFile(pkgJsonPath, 'utf8');
  } catch {
    throw new Error(
      `Installed npm package "${packageName}" did not contain a package.json manifest.`,
    );
  }

  const parsed = JSON.parse(rawPkgJson) as {
    bin?: string | Record<string, string>;
    main?: string;
  };
  const unscopedName = packageName.includes('/')
    ? packageName.split('/')[1]
    : packageName;

  let relativeEntry: string | undefined;
  if (typeof parsed.bin === 'string') {
    relativeEntry = parsed.bin;
  } else if (parsed.bin && typeof parsed.bin === 'object') {
    relativeEntry = parsed.bin[unscopedName] ?? Object.values(parsed.bin)[0];
  } else if (typeof parsed.main === 'string') {
    relativeEntry = parsed.main;
  }

  if (!relativeEntry) {
    throw new Error(
      `Installed npm package "${packageName}" does not declare an executable entrypoint.`,
    );
  }

  const resolvedEntry = path.resolve(packageRoot, relativeEntry);
  const realInstallRoot = fsSync.realpathSync(installDir);
  const realEntry = fsSync.realpathSync(resolvedEntry);
  const relToInstall = path.relative(realInstallRoot, realEntry);
  if (
    !relToInstall ||
    relToInstall.startsWith('..') ||
    path.isAbsolute(relToInstall)
  ) {
    throw new Error(
      `Package entrypoint "${relativeEntry}" resolves outside the installation directory.`,
    );
  }
  if (!fsSync.statSync(realEntry).isFile()) {
    throw new Error(
      `Package entrypoint "${relativeEntry}" is not a regular file.`,
    );
  }
  return realEntry;
}

async function installPypiPackage(
  pkg: McpMarketplacePackage,
  installDir: string,
  _runtimeArgs: string[],
  packageArgs: string[],
): Promise<{ command: string; args: string[] }> {
  if (!PYPI_PACKAGE_REGEX.test(pkg.identifier)) {
    throw new Error(`Invalid PyPI package identifier: "${pkg.identifier}".`);
  }
  if (pkg.version && !VERSION_REGEX.test(pkg.version)) {
    throw new Error(`Invalid PyPI package version: "${pkg.version}".`);
  }

  const venvDir = path.join(installDir, '.venv');
  const venvBinDir = path.join(
    venvDir,
    process.platform === 'win32' ? 'Scripts' : 'bin',
  );
  const venvPython = path.join(
    venvBinDir,
    process.platform === 'win32' ? 'python.exe' : 'python',
  );

  const uvExe = await findWorkingExecutable(
    process.platform === 'win32' ? ['uv.exe'] : ['uv'],
    ['--version'],
  );
  const pythonExe = uvExe
    ? null
    : await findWorkingExecutable(
        process.platform === 'win32'
          ? ['python.exe', 'python3.exe']
          : ['python3', 'python'],
        ['--version'],
      );

  if (!uvExe && !pythonExe) {
    throw new Error(
      'Neither uv nor Python was found on this device. Install Python 3 or uv to run PyPI MCP servers.',
    );
  }

  const pkgSpec = pkg.version
    ? `${pkg.identifier}==${pkg.version}`
    : pkg.identifier;

  if (uvExe) {
    await runInstallerCommand(
      uvExe,
      ['venv', venvDir],
      installDir,
      PYPI_INSTALL_TIMEOUT_MS,
      'uv venv',
    );
  } else if (pythonExe) {
    await runInstallerCommand(
      pythonExe,
      ['-m', 'venv', venvDir],
      installDir,
      PYPI_INSTALL_TIMEOUT_MS,
      'python -m venv',
    );
  }

  const realVenvPython = fsSync.realpathSync(venvPython);
  const beforeBinaries = await listDirectoryFiles(venvBinDir);

  if (uvExe) {
    await runInstallerCommand(
      uvExe,
      [
        'pip',
        'install',
        '--python',
        realVenvPython,
        ...(pkg.registryBaseUrl ? ['--index-url', pkg.registryBaseUrl] : []),
        pkgSpec,
      ],
      installDir,
      PYPI_INSTALL_TIMEOUT_MS,
      'uv pip install',
    );
  } else {
    await runInstallerCommand(
      realVenvPython,
      [
        '-m',
        'pip',
        'install',
        '--no-input',
        ...(pkg.registryBaseUrl ? ['--index-url', pkg.registryBaseUrl] : []),
        pkgSpec,
      ],
      installDir,
      PYPI_INSTALL_TIMEOUT_MS,
      'pip install',
    );
  }

  const afterBinaries = await listDirectoryFiles(venvBinDir);
  const addedScripts = [...afterBinaries].filter(
    (file) => !beforeBinaries.has(file) && isAcceptableScriptBinary(file),
  );

  if (addedScripts.length > 0) {
    const preferred = pickPreferredScript(addedScripts, pkg.identifier);
    const scriptPath = fsSync.realpathSync(path.join(venvBinDir, preferred));
    return {
      command: scriptPath,
      args: packageArgs,
    };
  }

  const moduleName = pkg.identifier.replace(/-/g, '_');
  return {
    command: realVenvPython,
    args: ['-m', moduleName, ...packageArgs],
  };
}

async function installOciPackage(
  pkg: McpMarketplacePackage,
  env: Record<string, string>,
  runtimeArgs: string[],
  packageArgs: string[],
): Promise<{ command: string; args: string[] }> {
  if (!OCI_IMAGE_REGEX.test(pkg.identifier) || pkg.identifier.startsWith('-')) {
    throw new Error(
      `Invalid OCI container image reference: "${pkg.identifier}".`,
    );
  }
  if (pkg.version && !VERSION_REGEX.test(pkg.version)) {
    throw new Error(`Invalid OCI image tag: "${pkg.version}".`);
  }

  const dockerExe = await findWorkingExecutable(
    process.platform === 'win32' ? ['docker.exe'] : ['docker'],
    ['--version'],
  );
  if (!dockerExe) {
    throw new Error(
      'Docker was not found on this device. Install Docker to run OCI container MCP servers.',
    );
  }

  const hasTagOrDigest =
    pkg.identifier.includes(':') || pkg.identifier.includes('@');
  const imageRef =
    pkg.version && !hasTagOrDigest
      ? `${pkg.identifier}:${pkg.version}`
      : pkg.identifier;

  await runInstallerCommand(
    dockerExe,
    ['pull', imageRef],
    process.cwd(),
    OCI_PULL_TIMEOUT_MS,
    'docker pull',
  );

  // Pass only env variable names (-e VAR) so secret values stay in encrypted
  // process environment and never appear inside command arguments.
  const envFlags = Object.keys(env).flatMap((name) => ['-e', name]);
  return {
    command: dockerExe,
    args: [
      'run',
      '-i',
      '--rm',
      ...envFlags,
      ...runtimeArgs,
      imageRef,
      ...packageArgs,
    ],
  };
}

async function runInstallerCommand(
  executable: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  label: string,
): Promise<void> {
  try {
    await execFile(executable, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (error) {
    const details =
      error &&
      typeof error === 'object' &&
      'stderr' in error &&
      typeof (error as { stderr?: unknown }).stderr === 'string' &&
      (error as { stderr: string }).stderr.trim()
        ? (error as { stderr: string }).stderr.trim().slice(0, 600)
        : error instanceof Error
          ? error.message.slice(0, 600)
          : String(error).slice(0, 600);
    throw new Error(`${label} failed: ${details}`);
  }
}

async function findNodeExecutable(): Promise<string | null> {
  const candidates = process.platform === 'win32' ? ['node.exe'] : ['node'];
  const extraDirs =
    process.platform === 'win32'
      ? ['C:\\Program Files\\nodejs', 'C:\\Program Files (x86)\\nodejs']
      : ['/usr/local/bin', '/usr/bin', '/opt/homebrew/bin'];
  return findWorkingExecutable(candidates, ['--version'], extraDirs);
}

async function findNpmCliScript(nodeExe: string): Promise<string | null> {
  const nodeDir = path.dirname(nodeExe);
  const candidates = [
    path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(nodeDir, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    '/usr/share/nodejs/npm/bin/npm-cli.js',
    '/usr/lib/node_modules/npm/bin/npm-cli.js',
  ];
  for (const candidate of candidates) {
    try {
      const real = fsSync.realpathSync(candidate);
      if (fsSync.statSync(real).isFile()) return real;
    } catch {
      // continue searching
    }
  }
  return null;
}

async function findWorkingExecutable(
  names: string[],
  probeArgs: string[],
  extraDirs: string[] = [],
): Promise<string | null> {
  const pathDirs = (process.env.PATH ?? '')
    .split(path.delimiter)
    .filter(Boolean);
  const searchDirs = [...pathDirs, ...extraDirs];

  for (const dir of searchDirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        const real = fsSync.realpathSync(candidate);
        if (!fsSync.statSync(real).isFile()) continue;
        if (process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(real)) {
          continue;
        }
        if (process.platform !== 'win32') {
          fsSync.accessSync(real, fsSync.constants.X_OK);
        }
        await execFile(real, probeArgs, {
          timeout: 5_000,
          windowsHide: true,
        });
        return real;
      } catch {
        // try next candidate
      }
    }
  }
  return null;
}

async function listDirectoryFiles(dir: string): Promise<Set<string>> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return new Set(
      entries.filter((entry) => entry.isFile()).map((entry) => entry.name),
    );
  } catch {
    return new Set();
  }
}

function isAcceptableScriptBinary(filename: string): boolean {
  const lower = filename.toLowerCase();
  if (process.platform === 'win32') {
    return (
      lower.endsWith('.exe') &&
      !lower.startsWith('python') &&
      !lower.startsWith('pip')
    );
  }
  return (
    !lower.startsWith('python') &&
    !lower.startsWith('pip') &&
    !lower.startsWith('activate')
  );
}

function pickPreferredScript(scripts: string[], identifier: string): string {
  const normalizedId = identifier.toLowerCase().replace(/[^a-z0-9]/g, '');
  const match = scripts.find((name) =>
    name
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .includes(normalizedId),
  );
  return match ?? scripts[0];
}

function buildUniqueServerName(
  baseName: string,
  existingNames: string[],
): string {
  const trimmed = baseName.trim().slice(0, 80) || 'MCP Server';
  const existing = new Set(existingNames.map((name) => name.toLowerCase()));
  if (!existing.has(trimmed.toLowerCase())) return trimmed;

  for (let suffix = 2; suffix < 100; suffix += 1) {
    const tag = ` (${suffix})`;
    const candidate = `${trimmed.slice(0, 80 - tag.length)}${tag}`;
    if (!existing.has(candidate.toLowerCase())) return candidate;
  }
  return trimmed;
}

function validateDirectEnv(
  provided: Record<string, string>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(provided)) {
    if (!ENV_NAME_REGEX.test(name)) {
      throw new Error(`Invalid environment variable name: "${name}".`);
    }
    if (value.includes('\0')) {
      throw new Error(
        `Environment variable "${name}" contains an invalid null byte.`,
      );
    }
    if (value !== '') {
      result[name] = value;
    }
  }
  return result;
}

function validateDirectCliArgs(args: string[]): string[] {
  const result: string[] = [];
  for (const arg of args) {
    if (arg.includes('\0')) {
      throw new Error('Server arguments cannot contain null bytes.');
    }
    result.push(arg);
  }
  return result;
}

function deriveShortPackageTitle(identifier: string): string {
  const slashIndex = identifier.indexOf('/');
  const base = slashIndex >= 0 ? identifier.slice(slashIndex + 1) : identifier;
  return base.slice(0, 80) || identifier.slice(0, 80);
}
