import { tool, type ToolSet } from 'ai';
import type { z } from 'zod';
import { NODES } from '../../shared/chat-contracts';
import type { ToolApprovalRequester, ToolRuntime } from '../../shared/tools-contracts';
import {
  environmentToolInputSchema,
  environmentToolOutputSchema,
} from './environment.tool';
import {
  editFileToolInputSchema,
  editFileToolOutputSchema,
  readFileToolInputSchema,
  readFileToolOutputSchema,
  writeFileToolInputSchema,
  writeFileToolOutputSchema,
} from './file.tool';
import { createTerminalTool, terminalToolInputSchema, terminalToolOutputSchema } from './terminal.tool';

type ToolScope = 'chat';
export type ToolNode = (typeof NODES)[keyof typeof NODES];

type ToolRegistryContext = {
  runtime: ToolRuntime;
  runId: string;
  conversationId: string;
  signal: AbortSignal;
  requestApproval: ToolApprovalRequester;
};

type ToolDefinition = {
  scopes: readonly ToolScope[];
  nodes: readonly ToolNode[];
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
      const terminalRuntime = createTerminalTool(context.runtime, context.requestApproval);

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
  read_file: {
    scopes: ['chat'],
    nodes: [NODES.executor],
    create: (context: ToolRegistryContext) =>
      createRuntimeTool(
        'read_file',
        'Read a file, optionally selecting a line range. Output lines are numbered.',
        readFileToolInputSchema,
        readFileToolOutputSchema,
        context,
      ),
  },
  edit_file: {
    scopes: ['chat'],
    nodes: [NODES.executor],
    create: (context: ToolRegistryContext) =>
      createRuntimeTool(
        'edit_file',
        'Replace one exact, unique string in a file.',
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
        'Create a new file or overwrite a small configuration file (maximum 32 KB).',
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

export function getToolsForNode(scope: ToolScope, node: ToolNode, context: ToolRegistryContext): ToolSet {
  return Object.fromEntries(
    Object.entries(toolsRegistry)
      .filter(
        ([, definition]) =>
          definition.scopes.includes(scope) && definition.nodes.some((registeredNode) => registeredNode === node),
      )
      .map(([name, definition]) => [name, definition.create(context)]),
  );
}
