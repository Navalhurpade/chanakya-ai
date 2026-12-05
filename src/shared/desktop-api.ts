import type { ProviderSettings, SaveProviderInput } from './provider-contracts';
import type {
  SaveSearchProviderInput,
  SearchProviderSettings,
} from './search-provider-contracts';
import type { AttachedFile } from './attachment-contracts';
import type {
  MemoryListInput,
  MemoryRecord,
  MemorySaveInput,
  MemorySaveResult,
  MemoryUpdateInput,
} from './memory-contracts';
import type {
  AgentEvent,
  SendMessageInput,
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
    subscribe: (listener: (event: AgentEvent) => void) => () => void;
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
