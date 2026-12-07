import type { UserQuestion, UserQuestionAnswer } from './chat-contracts';
import type { McpToolRecord } from './mcp-contracts';
import type {
  FindMcpServerOutput,
  InstallMcpServerInput,
  InstallMcpServerOutput,
} from '../ai/tools/mcp-install.tool';

export type ToolExecutionContext = {
  signal: AbortSignal;
  runId?: string;
  conversationId?: string;
};

export type ToolInvocation = {
  id: string;
  name: string;
  input: unknown;
};

export type ToolExecutionResult = {
  output: unknown;
};

export type AvailableSkill = {
  id: string;
  name: string;
  description: string;
};

export type LoadedSkill = AvailableSkill & {
  instructions: string;
  scripts: string[];
};

export interface ToolRuntime {
  execute(
    invocation: ToolInvocation,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult>;
  getAvailableSkills?(): Promise<AvailableSkill[]>;
  loadEnabledSkill?(id: string): Promise<LoadedSkill>;
  getAvailableMcpTools?(): McpToolRecord[];
  executeMcpTool?(
    toolId: string,
    input: unknown,
    context: ToolExecutionContext,
  ): Promise<unknown>;
  findMcpServer?(query: string): Promise<FindMcpServerOutput>;
  installMcpServer?(
    input: InstallMcpServerInput,
  ): Promise<InstallMcpServerOutput>;
  getConversationContext?(
    conversationId: string,
    latestUserMessage: string,
  ): string | undefined;
}

export type ToolApprovalDecision = 'approved' | 'denied';

export type ToolApprovalRequest = {
  approvalId: string;
  runId: string;
  conversationId: string;
  toolName: string;
  details: string;
};

export type ToolApprovalRequester = (
  request: ToolApprovalRequest,
  context: ToolExecutionContext,
) => Promise<ToolApprovalDecision>;

export type UserQuestionRequester = (
  request: { requestId: string; questions: UserQuestion[] },
  context: ToolExecutionContext,
) => Promise<UserQuestionAnswer[]>;
