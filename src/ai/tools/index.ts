import { tool, type ToolSet } from 'ai';
import type { z } from 'zod';
import { NODES } from '../../shared/chat-contracts';
import type {
  ToolApprovalRequester,
  ToolRuntime,
} from '../../shared/tools-contracts';
import {
  environmentToolInputSchema,
  environmentToolOutputSchema,
} from './environment.tool';
import { searchToolInputSchema, searchToolOutputSchema } from './search.tool';
import {
  scrapeWebToolInputSchema,
  scrapeWebToolOutputSchema,
} from './web-scraper.tool';
import {
  editFileToolInputSchema,
  editFileToolOutputSchema,
  listFilesToolInputSchema,
  listFilesToolOutputSchema,
  readFileToolInputSchema,
  readFileToolOutputSchema,
  writeFileToolInputSchema,
  writeFileToolOutputSchema,
} from './file.tool';
import {
  createTerminalTool,
  terminalToolInputSchema,
  terminalToolOutputSchema,
} from './terminal.tool';

type ToolScope = 'chat';
export type ToolNode = (typeof NODES)[keyof typeof NODES];

type ToolRegistryContext = {
  runtime: ToolRuntime;
  runId: string;
  conversationId: string;
  signal: AbortSignal;
  requestApproval: ToolApprovalRequester;
  internetEnabled: boolean;
};

type ToolDefinition = {
  scopes: readonly ToolScope[];
  nodes: readonly ToolNode[];
  requiresInternet?: boolean;
  create: (context: ToolRegistryContext) => ToolSet[string];
};

const toolsRegistry = {
  get_environment: {
    scopes: ['chat'],
    nodes: [NODES.quickAssist, NODES.executor],
    create: (context: ToolRegistryContext) =>
      createRuntimeTool(
        'get_environment',
        'Report the host operating system, architecture, default shell executable, and working directory. Call this before terminal commands.',
        environmentToolInputSchema,
        environmentToolOutputSchema,
        context,
      ),
  },
  terminal: {
    scopes: ['chat'],
    nodes: [NODES.quickAssist, NODES.executor],
    create: (context: ToolRegistryContext) => {
      const terminalRuntime = createTerminalTool(
        context.runtime,
        context.requestApproval,
      );

      return tool({
        description:
          'Run a command in the local terminal. The app will request approval before execution; invoke this tool when needed instead of asking for approval in chat.',
        inputSchema: terminalToolInputSchema,
        outputSchema: terminalToolOutputSchema,
        execute: async (input, options) => {
          const result = await terminalRuntime.execute(
            {
              id: options.toolCallId,
              name: 'terminal',
              input,
            },
            {
              signal: options.abortSignal ?? context.signal,
              runId: context.runId,
              conversationId: context.conversationId,
            },
          );
          return terminalToolOutputSchema.parse(result.output);
        },
      });
    },
  },
  search_web: {
    scopes: ['chat'],
    nodes: [NODES.quickAssist, NODES.executor],
    requiresInternet: true,
    create: (context: ToolRegistryContext) =>
      createRuntimeTool(
        'search_web',
        'Search the configured web search provider for current information. Use this for recent or time-sensitive facts and summarize results with their source URLs. Do not use it for tasks that do not need external information.',
        searchToolInputSchema,
        searchToolOutputSchema,
        context,
      ),
  },
  scrape_web: {
    scopes: ['chat'],
    nodes: [NODES.quickAssist, NODES.executor],
    requiresInternet: true,
    create: (context: ToolRegistryContext) =>
      createRuntimeTool(
        'scrape_web',
        'Extract readable Markdown from a web page and optionally crawl same-domain links. Defaults to one page; request more only when needed, up to five. Use this when you need page content, not just search results.',
        scrapeWebToolInputSchema,
        scrapeWebToolOutputSchema,
        context,
      ),
  },
  read_file: {
    scopes: ['chat'],
    nodes: [NODES.executor],
    create: (context: ToolRegistryContext) =>
      createRuntimeTool(
        'read_file',
        'Inspect a file before editing. Read only the relevant line range when possible; output lines are numbered.',
        readFileToolInputSchema,
        readFileToolOutputSchema,
        context,
      ),
  },
  list_files: {
    scopes: ['chat'],
    nodes: [NODES.executor],
    create: (context: ToolRegistryContext) =>
      createRuntimeTool(
        'list_files',
        'List files and directories in sorted order. Use this to discover exact paths before reading or editing; results are bounded by depth and entry count.',
        listFilesToolInputSchema,
        listFilesToolOutputSchema,
        context,
      ),
  },
  edit_file: {
    scopes: ['chat'],
    nodes: [NODES.executor],
    create: (context: ToolRegistryContext) =>
      createRuntimeTool(
        'edit_file',
        'Make a surgical edit by replacing one exact, unique string. Read the file first and include enough surrounding text to uniquely identify the intended change.',
        editFileToolInputSchema,
        editFileToolOutputSchema,
        context,
      ),
  },
  write_file: {
    scopes: ['chat'],
    nodes: [NODES.executor],
    create: (context: ToolRegistryContext) =>
      createRuntimeTool(
        'write_file',
        'Create a new file or overwrite a small configuration file (maximum 32 KB). Prefer edit_file for changes to existing source files.',
        writeFileToolInputSchema,
        writeFileToolOutputSchema,
        context,
      ),
  },
} satisfies Record<string, ToolDefinition>;

function createRuntimeTool<TInput extends z.ZodType, TOutput extends z.ZodType>(
  name: string,
  description: string,
  inputSchema: TInput,
  outputSchema: TOutput,
  context: ToolRegistryContext,
) {
  return tool({
    description,
    inputSchema,
    outputSchema,
    execute: async (input, options) => {
      const result = await context.runtime.execute(
        {
          id: options.toolCallId,
          name,
          input,
        },
        {
          signal: options.abortSignal ?? context.signal,
          runId: context.runId,
          conversationId: context.conversationId,
        },
      );
      return outputSchema.parse(result.output);
    },
  });
}

export function getToolsForNode(
  scope: ToolScope,
  node: ToolNode,
  context: ToolRegistryContext,
): ToolSet {
  return Object.fromEntries(
    Object.entries(toolsRegistry)
      .filter(
        ([, definition]) =>
          definition.scopes.includes(scope) &&
          definition.nodes.some((registeredNode) => registeredNode === node) &&
          (context.internetEnabled ||
            !('requiresInternet' in definition) ||
            !definition.requiresInternet),
      )
      .map(([name, definition]) => [name, definition.create(context)]),
  );
}
