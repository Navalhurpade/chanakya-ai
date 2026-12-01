import type {
  ToolExecutionContext,
  ToolExecutionResult,
  ToolInvocation,
  ToolRuntime,
} from '../shared/tools-contracts';
import { environmentToolInputSchema } from '../ai/tools/environment.tool';
import type { DesktopTerminalRuntime } from './terminal-runtime';
import { executeFileTool } from './file-runtime';

export function createDesktopToolRuntime(
  terminalRuntime: DesktopTerminalRuntime,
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
      return executeFileTool(invocation, context);
    },
  };
}
