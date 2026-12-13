import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type {
  AgentStage,
  ChatMode,
  ModelInfo,
  ReasoningSegment,
  ToolActivity,
  ToolGroupActivity,
  ToolPermissionMode,
} from '../shared/chat-contracts';
import type { AttachedFile } from '../shared/attachment-contracts';
import type { EmailCardState } from '../shared/email-contracts';

export type ChatMessage = {
  id?: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  attachments?: AttachedFile[];
  status?: 'streaming' | 'complete' | 'error' | 'cancelled';
  error?: string;
  mode?: ChatMode;
  agentStartedAt?: number;
  agentCompletedAt?: number;
  agentStepCount?: number;
  agentStage?: AgentStage;
  modelInfo?: ModelInfo;
  toolActivities?: ToolActivity[];
  toolGroupActivities?: ToolGroupActivity[];
  reasoningSegments?: ReasoningSegment[];
  emailCards?: Record<string, EmailCardState>;
};

export type Conversation = {
  id: string;
  updatedAt?: number;
  model: string | null;
  providerId?: string;
  toolPermissionMode?: ToolPermissionMode;
  mode?: ChatMode;
  messages: ChatMessage[];
};

type SelectedProvider = {
  id: string;
  model: string;
};

type ChatStore = {
  conversations: Conversation[];
  activeId: string | null;
  startNewConversation: () => void;
  selectConversation: (id: string) => void;
  setConversationProvider: (
    conversationId: string,
    provider: SelectedProvider,
  ) => void;
  setConversationToolPermissionMode: (
    conversationId: string,
    mode: ToolPermissionMode,
  ) => void;
  setConversationMode: (conversationId: string, mode: ChatMode) => void;
  submitMessage: (
    content: string,
    provider: SelectedProvider | null,
    attachments?: AttachedFile[],
    toolPermissionMode?: ToolPermissionMode,
    mode?: ChatMode,
  ) => { conversationId: string; assistantMessageId: string } | null;
  appendAssistantDelta: (
    conversationId: string,
    messageId: string,
    delta: string,
  ) => void;
  setAssistantAgentStage: (
    conversationId: string,
    messageId: string,
    stage: AgentStage,
  ) => void;
  setAssistantAgentStepCount: (
    conversationId: string,
    messageId: string,
    stepCount: number,
  ) => void;
  setAssistantModelInfo: (
    conversationId: string,
    messageId: string,
    modelInfo: ModelInfo,
  ) => void;
  upsertAssistantToolActivity: (
    conversationId: string,
    messageId: string,
    activity: ToolActivity,
  ) => void;
  upsertAssistantReasoningSegment: (
    conversationId: string,
    messageId: string,
    activity: ReasoningSegment,
  ) => void;
  upsertAssistantToolGroupActivity: (
    conversationId: string,
    messageId: string,
    activity: ToolGroupActivity,
  ) => void;
  transitionEmailCard: (
    conversationId: string,
    messageId: string,
    toolCallId: string,
    base: EmailCardState,
    transition: (current: EmailCardState) => EmailCardState | null,
  ) => EmailCardState | null;
  completeAssistantMessage: (conversationId: string, messageId: string) => void;
  failAssistantMessage: (
    conversationId: string,
    messageId: string,
    error: string,
  ) => void;
  cancelAssistantMessage: (conversationId: string, messageId: string) => void;
  deleteConversation: (conversationId: string) => void;
};

function readLegacyConversations(): Conversation[] {
  try {
    const saved: unknown = JSON.parse(
      localStorage.getItem('chanakya-conversations-v1') ?? '[]',
    );
    if (!Array.isArray(saved)) return [];
    return saved.filter(
      (item): item is Conversation =>
        typeof item === 'object' &&
        item !== null &&
        typeof item.id === 'string' &&
        Array.isArray(item.messages),
    );
  } catch {
    return [];
  }
}

export const useChatStore = create<ChatStore>()(
  persist(
    (set) => ({
      conversations: readLegacyConversations(),
      activeId: null,
      startNewConversation: () => set({ activeId: null }),
      selectConversation: (id) => set({ activeId: id }),
      setConversationProvider: (conversationId, provider) =>
        set((state) => ({
          conversations: state.conversations.map((conversation) =>
            conversation.id === conversationId
              ? {
                  ...conversation,
                  providerId: provider.id,
                  model: provider.model,
                }
              : conversation,
          ),
        })),
      setConversationToolPermissionMode: (conversationId, toolPermissionMode) =>
        set((state) => ({
          conversations: state.conversations.map((conversation) =>
            conversation.id === conversationId
              ? { ...conversation, toolPermissionMode }
              : conversation,
          ),
        })),
      setConversationMode: (conversationId, mode) =>
        set((state) => ({
          conversations: state.conversations.map((conversation) =>
            conversation.id === conversationId
              ? { ...conversation, mode }
              : conversation,
          ),
        })),
      submitMessage: (
        content,
        provider,
        attachments = [],
        toolPermissionMode = 'ask',
        mode = 'ask',
      ) => {
        let result: {
          conversationId: string;
          assistantMessageId: string;
        } | null = null;
        set((state) => {
          const text = content.trim();
          if (!text && attachments.length === 0) return state;

          const id = state.activeId ?? crypto.randomUUID();
          const assistantMessageId = crypto.randomUUID();
          const current = state.conversations.find(
            (conversation) => conversation.id === id,
          ) ?? {
            id,
            model: provider?.model ?? null,
            ...(provider ? { providerId: provider.id } : {}),
            messages: [],
          };
          const nextConversation: Conversation = {
            ...current,
            updatedAt: Date.now(),
            ...(provider
              ? { providerId: provider.id, model: provider.model }
              : {}),
            toolPermissionMode,
            mode,
            messages: [
              ...current.messages,
              {
                id: crypto.randomUUID(),
                role: 'user',
                content: text,
                ...(attachments.length ? { attachments } : {}),
              },
              {
                id: assistantMessageId,
                role: 'assistant',
                content: '',
                status: provider ? 'streaming' : 'error',
                mode,
                ...(provider && mode === 'agent'
                  ? { agentStartedAt: Date.now(), agentStepCount: 0 }
                  : {}),
                ...(!provider
                  ? {
                      error:
                        'No model is selected. Choose a provider from the model menu.',
                    }
                  : {}),
              },
            ],
          };

          result = { conversationId: id, assistantMessageId };
          return {
            activeId: id,
            conversations: [
              nextConversation,
              ...state.conversations.filter(
                (conversation) => conversation.id !== id,
              ),
            ],
          };
        });
        return result;
      },
      appendAssistantDelta: (conversationId, messageId, delta) =>
        set((state) => ({
          conversations: state.conversations.map((conversation) =>
            conversation.id === conversationId
              ? {
                  ...conversation,
                  messages: conversation.messages.map((message) =>
                    message.id === messageId && message.status === 'streaming'
                      ? { ...message, content: message.content + delta }
                      : message,
                  ),
                }
              : conversation,
          ),
        })),
      setAssistantAgentStage: (conversationId, messageId, stage) =>
        set((state) => ({
          conversations: state.conversations.map((conversation) =>
            conversation.id === conversationId
              ? {
                  ...conversation,
                  messages: conversation.messages.map((message) =>
                    message.id === messageId
                      ? { ...message, agentStage: stage }
                      : message,
                  ),
                }
              : conversation,
          ),
        })),
      setAssistantAgentStepCount: (conversationId, messageId, stepCount) =>
        set((state) => ({
          conversations: state.conversations.map((conversation) =>
            conversation.id === conversationId
              ? {
                  ...conversation,
                  messages: conversation.messages.map((message) =>
                    message.id === messageId
                      ? { ...message, agentStepCount: stepCount }
                      : message,
                  ),
                }
              : conversation,
          ),
        })),
      setAssistantModelInfo: (conversationId, messageId, modelInfo) =>
        set((state) => ({
          conversations: state.conversations.map((conversation) =>
            conversation.id === conversationId
              ? {
                  ...conversation,
                  messages: conversation.messages.map((message) =>
                    message.id === messageId
                      ? { ...message, modelInfo }
                      : message,
                  ),
                }
              : conversation,
          ),
        })),
      upsertAssistantToolActivity: (conversationId, messageId, activity) =>
        set((state) => ({
          conversations: state.conversations.map((conversation) =>
            conversation.id === conversationId
              ? {
                  ...conversation,
                  messages: conversation.messages.map((message) => {
                    if (message.id !== messageId) return message;
                    const activities = message.toolActivities ?? [];
                    const existingIndex = activities.findIndex(
                      (item) => item.toolCallId === activity.toolCallId,
                    );
                    return {
                      ...message,
                      toolActivities:
                        existingIndex < 0
                          ? [...activities, activity]
                          : activities.map((item, index) =>
                              index === existingIndex ? activity : item,
                            ),
                    };
                  }),
                }
              : conversation,
          ),
        })),
      upsertAssistantReasoningSegment: (conversationId, messageId, activity) =>
        set((state) => ({
          conversations: state.conversations.map((conversation) =>
            conversation.id === conversationId
              ? {
                  ...conversation,
                  messages: conversation.messages.map((message) => {
                    if (message.id !== messageId) return message;
                    const segments = message.reasoningSegments ?? [];
                    const existingIndex = segments.findIndex(
                      (item) => item.id === activity.id,
                    );
                    return {
                      ...message,
                      reasoningSegments:
                        existingIndex < 0
                          ? [...segments, activity]
                          : segments.map((item, index) =>
                              index === existingIndex ? activity : item,
                            ),
                    };
                  }),
                }
              : conversation,
          ),
        })),
      upsertAssistantToolGroupActivity: (conversationId, messageId, activity) =>
        set((state) => ({
          conversations: state.conversations.map((conversation) =>
            conversation.id === conversationId
              ? {
                  ...conversation,
                  messages: conversation.messages.map((message) => {
                    if (message.id !== messageId) return message;
                    const groupActivities = message.toolGroupActivities ?? [];
                    const existingIndex = groupActivities.findIndex(
                      (item) => item.groupId === activity.groupId,
                    );
                    return {
                      ...message,
                      toolGroupActivities:
                        existingIndex < 0
                          ? [...groupActivities, activity]
                          : groupActivities.map((item, index) =>
                              index === existingIndex ? activity : item,
                            ),
                    };
                  }),
                }
              : conversation,
          ),
        })),
      transitionEmailCard: (
        conversationId,
        messageId,
        toolCallId,
        base,
        transition,
      ) => {
        let next: EmailCardState | null = null;
        set((state) => ({
          conversations: state.conversations.map((conversation) =>
            conversation.id === conversationId
              ? {
                  ...conversation,
                  messages: conversation.messages.map((message) => {
                    if (message.id !== messageId) return message;
                    const candidate = transition(
                      message.emailCards?.[toolCallId] ?? base,
                    );
                    if (!candidate) return message;
                    next = candidate;
                    return {
                      ...message,
                      emailCards: {
                        ...message.emailCards,
                        [toolCallId]: candidate,
                      },
                    };
                  }),
                }
              : conversation,
          ),
        }));
        return next;
      },
      completeAssistantMessage: (conversationId, messageId) =>
        set((state) => ({
          conversations: state.conversations.map((conversation) =>
            conversation.id === conversationId
              ? {
                  ...conversation,
                  messages: conversation.messages.map((message) =>
                    message.id === messageId && message.status === 'streaming'
                      ? {
                          ...message,
                          status: 'complete',
                          ...(message.agentStartedAt !== undefined
                            ? { agentCompletedAt: Date.now() }
                            : {}),
                        }
                      : message,
                  ),
                }
              : conversation,
          ),
        })),
      failAssistantMessage: (conversationId, messageId, error) =>
        set((state) => ({
          conversations: state.conversations.map((conversation) =>
            conversation.id === conversationId
              ? {
                  ...conversation,
                  messages: conversation.messages.map((message) =>
                    message.id === messageId
                      ? {
                          ...message,
                          status: 'error',
                          error,
                          ...(message.agentStartedAt !== undefined
                            ? { agentCompletedAt: Date.now() }
                            : {}),
                        }
                      : message,
                  ),
                }
              : conversation,
          ),
        })),
      cancelAssistantMessage: (conversationId, messageId) =>
        set((state) => ({
          conversations: state.conversations.map((conversation) =>
            conversation.id === conversationId
              ? {
                  ...conversation,
                  messages: conversation.messages.map((message) =>
                    message.id === messageId && message.status === 'streaming'
                      ? {
                          ...message,
                          status: 'cancelled',
                          error: 'Generation stopped.',
                          ...(message.agentStartedAt !== undefined
                            ? { agentCompletedAt: Date.now() }
                            : {}),
                        }
                      : message,
                  ),
                }
              : conversation,
          ),
        })),
      deleteConversation: (conversationId) =>
        set((state) => ({
          conversations: state.conversations.filter(
            (c) => c.id !== conversationId,
          ),
        })),
    }),
    {
      name: 'chanakya-chat-state-v2',
      partialize: (state) => ({
        conversations: state.conversations,
        activeId: state.activeId,
      }),
    },
  ),
);
