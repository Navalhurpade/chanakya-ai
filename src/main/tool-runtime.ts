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
import type { DesktopTerminalRuntime } from './terminal-runtime';
import { executeFileTool } from './file-runtime';

type SearchProviderLoader = () => Promise<StoredSearchProvider>;

export function createDesktopToolRuntime(
  terminalRuntime: DesktopTerminalRuntime,
  loadSearchProvider: SearchProviderLoader,
): ToolRuntime {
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
      return executeFileTool(invocation, context);
    },
  };
}
