import type { UserQuestion, UserQuestionAnswer } from './chat-contracts';
import type {
  EmailDriveAttachment,
  EmailMessagePayload,
  SendEmailResult,
} from './email-contracts';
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
  sendEmail?(
    input: EmailMessagePayload,
    context: ToolExecutionContext,
  ): Promise<SendEmailResult>;
  downloadDriveAttachment?(
    fileId: string,
    context: ToolExecutionContext,
  ): Promise<EmailDriveAttachment>;
  findMcpServer?(query: string): Promise<FindMcpServerOutput>;
  installMcpServer?(
    input: InstallMcpServerInput,
  ): Promise<InstallMcpServerOutput>;
  getConversationContext?(
    conversationId: string,
    latestUserMessage: string,
  ): string | undefined;
  getAvailableToolGroups(): ToolGroup[];
  getToolGroupState(conversationId: string): ToolGroupState;
  beginToolGroupRun(
    conversationId: string,
    preloadedGroupIds: readonly string[],
  ): void;
  loadToolGroups(
    groupIds: string[],
    conversationId: string,
  ): Promise<{
    loaded: string[];
    alreadyLoaded: string[];
    unavailable: string[];
  }>;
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

export type ToolGroup = {
  id: string;
  pluginId: string;
  pluginName: string;
  displayName: string;
  description?: string;
  iconUrl?: string;
  keywords: string[];
  capabilities: string[];
  /** Built-in groups organize native tools and are not user-facing integrations. */
  internal?: boolean;
};

export type ToolGroupMetadata = {
  groupId?: string;
  capability?: string;
  /** Built-in groups organize native tools and are not user-facing integrations. */
  internal?: boolean;
};

export type ToolGroupState = {
  loadedGroups: Set<string>;
  activeGroups: Set<string>;
  groupLoadCount: Map<string, number>;
};
