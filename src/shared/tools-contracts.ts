import type { UserQuestion, UserQuestionAnswer } from './chat-contracts';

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

export interface ToolRuntime {
  execute(
    invocation: ToolInvocation,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult>;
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
