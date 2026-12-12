import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import * as fs from 'node:fs';
import path from 'node:path';
import type { McpServerConfig } from '../shared/mcp-contracts';

type ProcessCallbacks = {
  onExit: () => void;
  onError: (error: Error) => void;
};

type ManagedProcess = {
  transport: StdioClientTransport;
  callbacks: ProcessCallbacks;
};

export interface McpProcessController {
  start(
    config: McpServerConfig,
    callbacks: ProcessCallbacks,
  ): StdioClientTransport;
  restart(
    config: McpServerConfig,
    callbacks: ProcessCallbacks,
  ): Promise<StdioClientTransport>;
  stop(serverId: string, expectedTransport?: Transport): Promise<void>;
  stopAll(): Promise<void>;
  isManaged(serverId: string, transport: Transport): boolean;
}

export class McpStdioProcessManager implements McpProcessController {
  private readonly processes = new Map<string, ManagedProcess>();

  start(
    config: McpServerConfig,
    callbacks: ProcessCallbacks,
  ): StdioClientTransport {
    if (this.processes.has(config.id)) {
      throw new Error(
        `MCP server "${config.name}" is already starting or running.`,
      );
    }

    if (!config.command) {
      throw new Error('A STDIO MCP server requires an executable command.');
    }
    if (!config.workingDirectory) {
      throw new Error('A STDIO MCP server requires a working directory.');
    }
    const command = validateExecutablePath(config.command);
    const workingDirectory = validateWorkingDirectory(config.workingDirectory);
    const args = validateArguments(config.args ?? []);
    const env = validateEnvironment(config.env);
    const transport = new StdioClientTransport({
      command,
      args,
      cwd: workingDirectory,
      env,
      stderr: 'pipe',
      maxBufferSize: 2_000_000,
    });
    const managed = { transport, callbacks };

    transport.onerror = (error) => callbacks.onError(error);
    transport.onclose = () => {
      if (this.processes.get(config.id) !== managed) return;
      this.processes.delete(config.id);
      callbacks.onExit();
    };
    transport.stderr?.on('data', () => {});
    this.processes.set(config.id, managed);
    return transport;
  }

  async restart(
    config: McpServerConfig,
    callbacks: ProcessCallbacks,
  ): Promise<StdioClientTransport> {
    await this.stop(config.id);
    return this.start(config, callbacks);
  }

  async stop(serverId: string, expectedTransport?: Transport): Promise<void> {
    const process = this.processes.get(serverId);
    if (
      !process ||
      (expectedTransport && process.transport !== expectedTransport)
    ) {
      return;
    }
    this.processes.delete(serverId);
    await process.transport.close();
  }

  async stopAll(): Promise<void> {
    const serverIds = [...this.processes.keys()];
    const results = await Promise.allSettled(
      serverIds.map((serverId) => this.stop(serverId)),
    );
    const failures = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (failures.length) {
      throw new Error(
        `Failed to stop ${failures.length} MCP server process(es): ${failures
          .map(({ reason }) => errorMessage(reason))
          .join('; ')}`,
      );
    }
  }

  isManaged(serverId: string, transport: Transport): boolean {
    return this.processes.get(serverId)?.transport === transport;
  }
}

function validateExecutablePath(command: string): string {
  if (!path.isAbsolute(command) || command.includes('\0')) {
    throw new Error('The MCP executable must be an absolute, valid path.');
  }
  const resolved = path.resolve(command);
  let realPath: string;
  try {
    realPath = fs.realpathSync(resolved);
  } catch {
    throw new Error(`The MCP executable does not exist: ${resolved}`);
  }
  const stat = fs.statSync(realPath);
  if (!stat.isFile()) {
    throw new Error('The MCP executable path must point to a file.');
  }
  if (process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(realPath)) {
    throw new Error(
      'Script wrappers are not allowed as MCP executables; use the runtime executable directly.',
    );
  }
  if (process.platform !== 'win32') {
    fs.accessSync(realPath, fs.constants.X_OK);
  }
  return realPath;
}

function validateWorkingDirectory(directory: string): string {
  if (!path.isAbsolute(directory) || directory.includes('\0')) {
    throw new Error('The MCP working directory must be an absolute path.');
  }
  const realPath = fs.realpathSync(path.resolve(directory));
  if (!fs.statSync(realPath).isDirectory()) {
    throw new Error('The MCP working directory must be an existing directory.');
  }
  return realPath;
}

function validateArguments(args: string[]): string[] {
  const totalLength = args.reduce((total, arg) => total + arg.length, 0);
  if (args.some((arg) => arg.includes('\0')) || totalLength > 32_000) {
    throw new Error('The MCP server arguments are invalid or too large.');
  }
  return [...args];
}

function validateEnvironment(environment: Record<string, string>) {
  const entries = Object.entries(environment);
  if (
    entries.length > 32 ||
    entries.some(
      ([name, value]) =>
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ||
        name.length > 128 ||
        value.includes('\0') ||
        value.length > 4096,
    )
  ) {
    throw new Error('The MCP server environment variables are invalid.');
  }
  return Object.fromEntries(entries);
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message.slice(0, 500)
    : String(error).slice(0, 500);
}
