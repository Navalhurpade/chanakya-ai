import type {
  ToolExecutionContext,
  ToolExecutionResult,
  ToolInvocation,
  ToolRuntime,
} from '../shared/tools-contracts';
import type { StoredSearchProvider } from '../shared/search-provider-contracts';
import { environmentToolInputSchema } from '../ai/tools/environment.tool';
import {
  executeSearchRequest,
  searchToolInputSchema,
} from '../ai/tools/search.tool';
import {
  crawlToMarkdown,
  scrapeWebToolInputSchema,
} from '../ai/tools/web-scraper.tool';
import {
  todoToolInputSchema,
  todoToolOutputSchema,
} from '../ai/tools/todo.tool';
import type { DesktopTerminalRuntime } from './terminal-runtime';
import { executeFileTool } from './file-runtime';

type SearchProviderLoader = () => Promise<StoredSearchProvider>;
type TodoItem = {
  id: string;
  title: string;
  completed: boolean;
};
type ConversationTodoList = {
  nextId: number;
  items: TodoItem[];
};

export function createDesktopToolRuntime(
  terminalRuntime: DesktopTerminalRuntime,
  loadSearchProvider: SearchProviderLoader,
): ToolRuntime {
  const todoLists = new Map<string, ConversationTodoList>();

  return {
    async execute(
      invocation: ToolInvocation,
      context: ToolExecutionContext,
    ): Promise<ToolExecutionResult> {
      if (invocation.name === 'terminal')
        return terminalRuntime.execute(invocation, context);
      if (invocation.name === 'get_environment') {
        environmentToolInputSchema.parse(invocation.input);
        return { output: terminalRuntime.getEnvironmentInfo() };
      }
      if (invocation.name === 'search_web') {
        const input = searchToolInputSchema.parse(invocation.input);
        const searchProvider = await loadSearchProvider();
        return {
          output: await executeSearchRequest(
            searchProvider.url,
            searchProvider.customHeaders,
            input,
            context.signal,
          ),
        };
      }
      if (invocation.name === 'scrape_web') {
        const input = scrapeWebToolInputSchema.parse(invocation.input);
        return {
          output: await crawlToMarkdown(input.url, {
            maxPages: input.max_pages,
            excludePaths: input.exclude_paths,
            signal: context.signal,
          }),
        };
      }
      if (invocation.name === 'manage_todo') {
        const conversationId = context.conversationId;
        if (!conversationId) {
          throw new Error(
            'Checklist operations require an active conversation.',
          );
        }

        const input = todoToolInputSchema.parse(invocation.input);
        const list = todoLists.get(conversationId) ?? {
          nextId: 1,
          items: [],
        };
        switch (input.action) {
          case 'add':
            if (list.items.length >= 50) {
              throw new Error('A task checklist can contain at most 50 items.');
            }
            list.items.push({
              id: `todo-${list.nextId++}`,
              title: input.title,
              completed: false,
            });
            break;
          case 'list':
            break;
          case 'complete': {
            const item = list.items.find(({ id }) => id === input.item_id);
            if (!item) {
              throw new Error(
                `Checklist item "${input.item_id}" was not found.`,
              );
            }
            item.completed = true;
            break;
          }
          case 'remove': {
            const itemIndex = list.items.findIndex(
              ({ id }) => id === input.item_id,
            );
            if (itemIndex < 0) {
              throw new Error(
                `Checklist item "${input.item_id}" was not found.`,
              );
            }
            list.items.splice(itemIndex, 1);
            break;
          }
        }
        todoLists.set(conversationId, list);
        return {
          output: todoToolOutputSchema.parse({ items: list.items }),
        };
      }
      return executeFileTool(invocation, context);
    },
    getConversationContext(conversationId) {
      const activeItems = todoLists
        .get(conversationId)
        ?.items.filter((item) => !item.completed);
      if (!activeItems?.length) return undefined;

      return [
        'Unfinished checklist items carried over from this conversation:',
        ...activeItems.map((item) => `- [${item.id}] ${item.title}`),
        'These items are automatically included in your context. Do not call manage_todo with action "list" just to retrieve them. Continue the outstanding work when relevant, and update or remove items as they are completed or no longer needed.',
      ].join('\n');
    },
  };
}
