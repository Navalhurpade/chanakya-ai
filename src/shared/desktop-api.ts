import type {
  ListProviderModelsInput,
  ProviderModelsResult,
  ProviderSettings,
  SaveProviderInput,
  SpeechConnectionTestResult,
  TestSpeechCapabilityInput,
} from './provider-contracts';
import type {
  SaveSearchProviderInput,
  SearchProviderSettings,
} from './search-provider-contracts';
import type { AttachedFile } from './attachment-contracts';
import type { SendEmailInput, SendEmailResult } from './email-contracts';
import type {
  MemoryListInput,
  MemoryRecord,
  MemorySaveInput,
  MemorySaveResult,
  MemoryUpdateInput,
} from './memory-contracts';
import type {
  LocalSpeechSettings,
  VoiceSynthesizeInput,
  VoiceSynthesizeResult,
  VoiceTranscribeInput,
  VoiceTranscribeResult,
} from './voice-contracts';
import type {
  AgentEvent,
  SendMessageInput,
  SetToolPermissionModeInput,
  ToolApprovalDecisionInput,
  UserQuestionAnswerInput,
} from './chat-contracts';
import type {
  TerminalApprovalDecision,
  TerminalApprovalRequest,
  TerminalCommandInput,
  TerminalCommandResult,
  TerminalOutputEvent,
  TerminalSessionInput,
  TerminalSessionResult,
} from './terminal-contracts';
import type { SkillRecord } from './skill-contracts';
import type {
  GoogleAuthState,
  GoogleProfile,
  GoogleWorkspaceServiceId,
  GoogleWorkspaceStatus,
} from './google-auth-contracts';
import type {
  AddMcpServerInput,
  BrowseMcpMarketplaceInput,
  BrowseMcpMarketplaceResult,
  GetMcpMarketplaceServerInput,
  InstallMcpMarketplaceServerInput,
  InstallMcpMarketplaceServerResult,
  McpGetPromptResult,
  McpMarketplaceServer,
  McpPrompt,
  McpResource,
  McpResourceContents,
  McpServerRecord,
  UpdateMcpServerInput,
} from './mcp-contracts';

export type DesktopApi = {
  windowControls: {
    minimize: () => Promise<void>;
    toggleMaximize: () => Promise<boolean>;
    isMaximized: () => Promise<boolean>;
    close: () => Promise<void>;
    onMaximizeChange: (listener: (isMaximized: boolean) => void) => () => void;
  };
  chat: {
    sendMessage: (input: SendMessageInput) => Promise<void>;
    cancelRun: (runId: string) => Promise<boolean>;
    decideToolApproval: (input: ToolApprovalDecisionInput) => Promise<boolean>;
    answerUserQuestions: (input: UserQuestionAnswerInput) => Promise<boolean>;
    setToolPermissionMode: (
      input: SetToolPermissionModeInput,
    ) => Promise<boolean>;
    subscribe: (listener: (event: AgentEvent) => void) => () => void;
  };
  voice: {
    transcribe: (input: VoiceTranscribeInput) => Promise<VoiceTranscribeResult>;
    synthesize: (
      input: VoiceSynthesizeInput,
    ) => Promise<VoiceSynthesizeResult>;
    cancel: (requestId: string) => Promise<boolean>;
    getLocalSettings: () => Promise<LocalSpeechSettings>;
    saveLocalSettings: (
      input: LocalSpeechSettings,
    ) => Promise<LocalSpeechSettings>;
  };
  email: {
    sendDraft: (input: SendEmailInput) => Promise<SendEmailResult>;
  };
  providers: {
    list: () => Promise<ProviderSettings>;
    save: (input: SaveProviderInput) => Promise<ProviderSettings>;
    delete: (providerId: string) => Promise<ProviderSettings>;
    setEnabled: (
      providerId: string,
      enabled: boolean,
    ) => Promise<ProviderSettings>;
    select: (providerId: string | null) => Promise<ProviderSettings>;
    listModels: (
      input: ListProviderModelsInput,
    ) => Promise<ProviderModelsResult>;
    testSpeechCapability: (
      input: TestSpeechCapabilityInput,
    ) => Promise<SpeechConnectionTestResult>;
  };
  searchProvider: {
    get: () => Promise<SearchProviderSettings>;
    save: (input: SaveSearchProviderInput) => Promise<SearchProviderSettings>;
  };
  memory: {
    list: (input: MemoryListInput) => Promise<MemoryRecord[]>;
    save: (input: MemorySaveInput) => Promise<MemorySaveResult>;
    update: (input: MemoryUpdateInput) => Promise<MemoryRecord>;
    delete: (id: string) => Promise<boolean>;
    clearAll: () => Promise<number>;
  };
  skills: {
    list: () => Promise<SkillRecord[]>;
    install: () => Promise<SkillRecord | null>;
    setEnabled: (id: string, enabled: boolean) => Promise<SkillRecord>;
    uninstall: (id: string) => Promise<void>;
  };
  googleAuth: {
    signIn: () => Promise<GoogleProfile>;
    signOut: () => Promise<void>;
    getProfile: () => Promise<GoogleProfile | null>;
    getState: () => Promise<GoogleAuthState>;
    connectService: (
      service: GoogleWorkspaceServiceId,
    ) => Promise<GoogleWorkspaceStatus>;
    disconnectService: (
      service: GoogleWorkspaceServiceId,
    ) => Promise<GoogleWorkspaceStatus>;
    reconnectService: (
      service: GoogleWorkspaceServiceId,
    ) => Promise<GoogleWorkspaceStatus>;
    connectWorkspace: () => Promise<GoogleWorkspaceStatus>;
    disconnectWorkspace: () => Promise<GoogleWorkspaceStatus>;
    getWorkspaceStatus: () => Promise<GoogleWorkspaceStatus>;
    subscribe: (listener: (state: GoogleAuthState) => void) => () => void;
  };
  mcp: {
    listServers: () => Promise<McpServerRecord[]>;
    addServer: (input: AddMcpServerInput) => Promise<McpServerRecord[]>;
    updateServer: (input: UpdateMcpServerInput) => Promise<McpServerRecord[]>;
    removeServer: (id: string) => Promise<McpServerRecord[]>;
    setServerEnabled: (
      id: string,
      enabled: boolean,
    ) => Promise<McpServerRecord[]>;
    connectServer: (id: string) => Promise<McpServerRecord[]>;
    disconnectServer: (id: string) => Promise<McpServerRecord[]>;
    restartServer: (id: string) => Promise<McpServerRecord[]>;
    setToolEnabled: (
      serverId: string,
      toolName: string,
      enabled: boolean,
    ) => Promise<McpServerRecord[]>;
    listResources: (serverId: string) => Promise<McpResource[]>;
    readResource: (
      serverId: string,
      uri: string,
    ) => Promise<McpResourceContents>;
    listPrompts: (serverId: string) => Promise<McpPrompt[]>;
    getPrompt: (
      serverId: string,
      name: string,
      promptArgs?: Record<string, string>,
    ) => Promise<McpGetPromptResult>;
    browseMarketplace: (
      input?: BrowseMcpMarketplaceInput,
    ) => Promise<BrowseMcpMarketplaceResult>;
    getMarketplaceServer: (
      input: GetMcpMarketplaceServerInput,
    ) => Promise<McpMarketplaceServer>;
    installMarketplaceServer: (
      input: InstallMcpMarketplaceServerInput,
    ) => Promise<InstallMcpMarketplaceServerResult>;
    openExternalUrl: (url: string) => Promise<boolean>;
  };
  attachments: {
    pickFiles: () => Promise<AttachedFile[]>;
  };
  terminal: {
    startSession: (
      input: TerminalSessionInput,
    ) => Promise<TerminalSessionResult>;
    executeCommand: (
      input: TerminalCommandInput,
    ) => Promise<TerminalCommandResult>;
    cancelCommand: (sessionId: string) => Promise<boolean>;
    closeSession: (sessionId: string, runId: string) => Promise<boolean>;
    decideApproval: (input: TerminalApprovalDecision) => Promise<boolean>;
    subscribeApproval: (
      listener: (request: TerminalApprovalRequest) => void,
    ) => () => void;
    subscribeOutput: (
      listener: (event: TerminalOutputEvent) => void,
    ) => () => void;
  };
};

declare global {
  interface Window {
    chanakya: DesktopApi;
  }
}
