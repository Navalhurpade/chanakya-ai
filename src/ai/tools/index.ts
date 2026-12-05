import { tool, type ToolSet } from 'ai';
import type { z } from 'zod';
import {
  AGENT_MODE_SUGGESTION_QUESTION_ID,
  NODES,
  type ToolPermissionMode,
} from '../../shared/chat-contracts';
import type {
  ToolApprovalRequester,
  ToolRuntime,
  UserQuestionRequester,
} from '../../shared/tools-contracts';
import {
  agentModeSuggestionToolInputSchema,
  agentModeSuggestionToolOutputSchema,
} from './agent-mode-suggestion.tool';
import {
  askUserToolInputSchema,
  askUserToolOutputSchema,
} from './ask-user.tool';
import {
  generatedFileInputSchema,
  generatedFileOutputSchema,
} from '../../shared/generated-file-contracts';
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
  terminalToolInputSchema,
  terminalToolOutputSchema,
} from './terminal.tool';
import { todoToolInputSchema, todoToolOutputSchema } from './todo.tool';
import {
  memoryDeleteToolInputSchema,
  memoryDeleteToolOutputSchema,
  memorySaveToolInputSchema,
  memorySaveToolOutputSchema,
  memorySearchToolInputSchema,
  memorySearchToolOutputSchema,
  memoryUpdateToolInputSchema,
  memoryUpdateToolOutputSchema,
} from './memory.tool';
import {
  useSkillToolInputSchema,
  useSkillToolOutputSchema,
} from './use-skill.tool';

type ToolScope = 'chat';
export type ToolNode = (typeof NODES)[keyof typeof NODES];

type ToolRegistryContext = {
  runtime: ToolRuntime;
  runId: string;
  conversationId: string;
  signal: AbortSignal;
  requestApproval: ToolApprovalRequester;
  requestUserQuestions: UserQuestionRequester;
  internetEnabled: boolean;
  toolPermissionMode: ToolPermissionMode;
};

type ToolDefinition = {
  scopes: readonly ToolScope[];
  nodes: readonly ToolNode[];
  requiresInternet?: boolean;
  permission?: 'action';
  create: (context: ToolRegistryContext) => ToolSet[string];
};

const toolsRegistry = {
  get_environment: {
    scopes: ['chat'],
    nodes: [NODES.ask, NODES.executor],
    create: (context: ToolRegistryContext) =>
      createRuntimeTool(
        'get_environment',
        'Report the host operating system, architecture, default shell executable, and working directory. Call this before terminal commands.',
        environmentToolInputSchema,
        environmentToolOutputSchema,
        context,
      ),
  },
  ask_user: {
    scopes: ['chat'],
    nodes: [NODES.ask, NODES.executor],
    create: (context: ToolRegistryContext) =>
      tool({
        description:
          'Ask the user a structured set of clarification questions when important information is missing. Ask only what is needed, group related questions into one call, and wait for the user answers before continuing. Use single-choice, multiple-choice, text, or yes-no question types.',
        inputSchema: askUserToolInputSchema,
        outputSchema: askUserToolOutputSchema,
        execute: async ({ questions }, options) => ({
          answers: await context.requestUserQuestions(
            { requestId: options.toolCallId, questions },
            {
              signal: options.abortSignal ?? context.signal,
              runId: context.runId,
              conversationId: context.conversationId,
            },
          ),
        }),
      }),
  },
  suggest_agent_mode: {
    scopes: ['chat'],
    nodes: [NODES.ask],
    create: (context: ToolRegistryContext) =>
      tool({
        description:
          'Suggest continuing in Agent mode when the task needs workspace changes or would benefit from active tool use. Write a brief, task-specific explanation of what you can do next. This tool pauses and waits for the user to choose Continue in Agent mode or Stay in Ask mode. Do not continue generating until they choose, and do not ask again for the same request if they stay in Ask mode.',
        inputSchema: agentModeSuggestionToolInputSchema,
        outputSchema: agentModeSuggestionToolOutputSchema,
        execute: async ({ message }, options) => {
          const answers = await context.requestUserQuestions(
            {
              requestId: options.toolCallId,
              questions: [
                {
                  id: AGENT_MODE_SUGGESTION_QUESTION_ID,
                  type: 'single-choice',
                  prompt: message,
                  required: true,
                  description:
                    'Choose how you would like Chanakya to continue.',
                  options: [
                    {
                      value: 'continue-in-agent',
                      label: 'Continue in Agent mode',
                    },
                    { value: 'stay-in-ask', label: 'Stay in Ask mode' },
                  ],
                },
              ],
            },
            {
              signal: options.abortSignal ?? context.signal,
              runId: context.runId,
              conversationId: context.conversationId,
            },
          );
          const answer = answers.find(
            ({ questionId }) =>
              questionId === AGENT_MODE_SUGGESTION_QUESTION_ID,
          )?.value;
          if (answer !== 'continue-in-agent' && answer !== 'stay-in-ask') {
            throw new Error('The Agent mode suggestion returned no decision.');
          }
          return { decision: answer };
        },
      }),
  },
  create_downloadable_file: {
    scopes: ['chat'],
    nodes: [NODES.ask, NODES.executor],
    create: () =>
      tool({
        description:
          'Create a standalone text-based deliverable (such as Markdown, CSV, JSON, HTML, or source code) and show it in chat for the user to download. This does not write to the workspace; use file tools for project changes. Provide a safe filename with extension, matching MIME type, and complete content (up to 16,000 characters).',
        inputSchema: generatedFileInputSchema,
        outputSchema: generatedFileOutputSchema,
        execute: async ({ filename, content, contentType }) => ({
          filename,
          contentType,
          bytes: Buffer.byteLength(content, 'utf8'),
        }),
      }),
  },
  memory_search: {
    scopes: ['chat'],
    nodes: [NODES.ask, NODES.executor],
    create: (context: ToolRegistryContext) =>
      createRuntimeTool(
        'memory_search',
        'Search Chanakya local memories for relevant facts, preferences, decisions, and experiences. Relevant saved memories may already be included in the system context; search explicitly only when you need more detail or a specific past item.',
        memorySearchToolInputSchema,
        memorySearchToolOutputSchema,
        context,
      ),
  },
  memory_save: {
    scopes: ['chat'],
    nodes: [NODES.executor],
    permission: 'action',
    create: (context: ToolRegistryContext) =>
      createRuntimeTool(
        'memory_save',
        'Save one durable, useful fact, preference, decision, or experience. Search first when related memories may exist. Exact duplicates are not added; conflicting memories are never silently overwritten. Do not save secrets, credentials, temporary details, or irrelevant conversation content.',
        memorySaveToolInputSchema,
        memorySaveToolOutputSchema,
        context,
        'action',
      ),
  },
  memory_update: {
    scopes: ['chat'],
    nodes: [NODES.executor],
    permission: 'action',
    create: (context: ToolRegistryContext) =>
      createRuntimeTool(
        'memory_update',
        'Update an existing memory by ID only when the user requests it or its information has clearly changed. Do not silently replace conflicting user information; clarify uncertainty first.',
        memoryUpdateToolInputSchema,
        memoryUpdateToolOutputSchema,
        context,
        'action',
      ),
  },
  memory_delete: {
    scopes: ['chat'],
    nodes: [NODES.executor],
    permission: 'action',
    create: (context: ToolRegistryContext) =>
      createRuntimeTool(
        'memory_delete',
        'Delete one existing memory by ID when the user asks or when it is clearly no longer useful.',
        memoryDeleteToolInputSchema,
        memoryDeleteToolOutputSchema,
        context,
        'action',
      ),
  },
  manage_todo: {
    scopes: ['chat'],
    nodes: [NODES.executor],
    create: (context: ToolRegistryContext) =>
      createRuntimeTool(
        'manage_todo',
        'Manage the current conversation checklist. Add items before starting multi-step work, mark items complete only after verifying them, and remove items that are no longer needed. Unfinished items are automatically included in future turns, so use list only when you need to inspect completed items too.',
        todoToolInputSchema,
        todoToolOutputSchema,
        context,
      ),
  },
  use_skill: {
    scopes: ['chat'],
    nodes: [NODES.executor],
    create: (context: ToolRegistryContext) =>
      tool({
        description:
          'Load the task-specific instructions for one enabled skill. Use this when an available skill matches the user request. The result may list helper script paths; run a script only when the skill instructions require it and the permission policy allows the terminal action.',
        inputSchema: useSkillToolInputSchema,
        outputSchema: useSkillToolOutputSchema,
        execute: async ({ skill_id }) => {
          if (!context.runtime.loadEnabledSkill) {
            throw new Error('Skill loading is unavailable.');
          }
          return useSkillToolOutputSchema.parse(
            await context.runtime.loadEnabledSkill(skill_id),
          );
        },
      }),
  },
  terminal: {
    scopes: ['chat'],
    nodes: [NODES.executor],
    permission: 'action',
    create: (context: ToolRegistryContext) =>
      createRuntimeTool(
        'terminal',
        'Run local shell commands for project work such as tests and builds. Do not use curl, wget, Invoke-WebRequest, or similar commands for ordinary web research; use search_web or scrape_web instead. The selected permission policy controls whether approval is required.',
        terminalToolInputSchema,
        terminalToolOutputSchema,
        context,
        'action',
      ),
  },
  search_web: {
    scopes: ['chat'],
    nodes: [NODES.ask, NODES.executor],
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
    nodes: [NODES.ask, NODES.executor],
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
    nodes: [NODES.ask, NODES.executor],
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
    nodes: [NODES.ask, NODES.executor],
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
    permission: 'action',
    create: (context: ToolRegistryContext) =>
      createRuntimeTool(
        'edit_file',
        'Make a surgical edit by replacing one exact, unique string. Read the file first and include enough surrounding text to uniquely identify the intended change.',
        editFileToolInputSchema,
        editFileToolOutputSchema,
        context,
        'action',
      ),
  },
  write_file: {
    scopes: ['chat'],
    nodes: [NODES.executor],
    permission: 'action',
    create: (context: ToolRegistryContext) =>
      createRuntimeTool(
        'write_file',
        'Create a new file or overwrite a small configuration file (maximum 32 KB). Prefer edit_file for changes to existing source files.',
        writeFileToolInputSchema,
        writeFileToolOutputSchema,
        context,
        'action',
      ),
  },
} satisfies Record<string, ToolDefinition>;

function createRuntimeTool<TInput extends z.ZodType, TOutput extends z.ZodType>(
  name: string,
  description: string,
  inputSchema: TInput,
  outputSchema: TOutput,
  context: ToolRegistryContext,
  permission?: 'action',
) {
  return tool({
    description,
    inputSchema,
    outputSchema,
    execute: async (input, options) => {
      const signal = options.abortSignal ?? context.signal;
      if (permission === 'action') {
        if (context.toolPermissionMode === 'read-only') {
          throw new Error(`${name} is unavailable in read-only mode.`);
        }
        if (context.toolPermissionMode === 'ask') {
          const decision = await context.requestApproval(
            {
              approvalId: options.toolCallId,
              runId: context.runId,
              conversationId: context.conversationId,
              toolName: name,
              details: formatToolApprovalDetails(name, input),
            },
            {
              signal,
              runId: context.runId,
              conversationId: context.conversationId,
            },
          );
          if (decision === 'denied') {
            throw new Error(
              `Permission denied for ${name}. Do not retry this action or work around the denial.`,
            );
          }
        }
      }

      const result = await context.runtime.execute(
        {
          id: options.toolCallId,
          name,
          input,
        },
        {
          signal,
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
          (context.toolPermissionMode !== 'read-only' ||
            !('permission' in definition) ||
            definition.permission !== 'action') &&
          (context.internetEnabled ||
            !('requiresInternet' in definition) ||
            !definition.requiresInternet),
      )
      .map(([name, definition]) => [name, definition.create(context)]),
  );
}

function formatToolApprovalDetails(name: string, input: unknown): string {
  const formatted = `${name}\n${JSON.stringify(input, null, 2) ?? String(input)}`;
  if (formatted.length <= 48_000) return formatted;
  return `${formatted.slice(0, 47_960)}\n... details truncated ...`;
}
