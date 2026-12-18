import {
  AudioLines,
  ArrowUpRight,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  Database,
  Eye,
  Globe,
  Grid2X2,
  KeyRound,
  LockKeyhole,
  MessageCircle,
  Minus,
  MoreHorizontal,
  Moon,
  Paperclip,
  Palette,
  PanelRight,
  Pencil,
  Plug,
  Plus,
  Search,
  Send,
  Settings,
  Square,
  Sparkles,
  Sun,
  Trash2,
  Volume2,
  X,
  Zap,
  Terminal,
  FileText,
  Save,
  List,
  CheckCircle,
  AlertCircle,
  Play,
  Copy,
  Download,
} from 'lucide-react';
import {
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createRoot } from 'react-dom/client';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type {
  AudioCapabilityConfig,
  Provider,
  ProviderKind,
  ProviderModel,
  ProviderSettings,
  SaveProviderInput,
  SpeechCapabilityKey,
  SpeechConnectionTestResult,
  SpeechRequestParameters,
} from './shared/provider-contracts';
import { MAX_ATTACHMENTS_PER_MESSAGE, type AttachedFile } from './shared/attachment-contracts';
import type { SaveSearchProviderInput, SearchProviderSettings } from './shared/search-provider-contracts';
import {
  defaultLocalSpeechSettings,
  findLocalSpeechVoice,
  LOCAL_SPEECH_VOICE_PRESETS,
  type LocalSpeechSettings,
} from './shared/voice-contracts';
import type { MemoryListInput, MemoryRecord, MemoryType } from './shared/memory-contracts';
import {
  areUserQuestionAnswersValid,
  AGENT_MODE_SUGGESTION_QUESTION_ID,
  NODES,
  type AgentStage,
  type AgentEvent,
  type ChatMode,
  type ChatPromptMessage,
  type ToolActivity,
  type ToolPermissionMode,
  type ToolApprovalRequest,
  type UserQuestion,
  type UserQuestionAnswer,
  type UserQuestionAnswerValue,
  type UserQuestionRequest,
} from './shared/chat-contracts';
import type { TerminalApprovalRequest } from './shared/terminal-contracts';
import type { ChatMessage } from './stores/chat-store';
import { useChatStore } from './stores/chat-store';
import type { SkillRecord } from './shared/skill-contracts';
import { McpMarketplaceSettingsPanel } from './components/McpMarketplaceSettings';
import { GoogleSettingsPanel } from './components/GoogleSettings';
import { ToolIntegrationIndicators } from './components/ToolIntegrationIndicators';
import { EmailCard } from './components/EmailCards';
import { deriveEmailCardState } from './components/email-card-state';
import { generatedFileInputSchema, type GeneratedFileInput } from './shared/generated-file-contracts';
import {
  useReplayingMessageId,
  VoiceContinuousButton,
  VoicePushToTalkButton,
  VoiceSpeakToggle,
} from './components/VoiceControls';
import { VoiceSessionBar } from './components/VoiceAura';
import {
  cancelDesktopVoiceRequest,
  synthesizeWithDesktopVoice,
  transcribeWithDesktopVoice,
  useDesktopVoice,
} from './voice/use-desktop-voice';
import './index.css';

type SettingsTab = 'appearance' | 'voice' | 'providers' | 'memory' | 'skills' | 'mcp' | 'google';
type MemoryDraft = {
  id?: string;
  type: MemoryType;
  content: string;
  projectId: string;
  confidence?: number;
};
type AccentPreset = { name: string; color: string };
const ACCENT_PRESETS: AccentPreset[] = [
  { name: 'Iris', color: '#7252dc' },
  { name: 'Ocean', color: '#1674aa' },
  { name: 'Jade', color: '#0d8065' },
  { name: 'Rose', color: '#b33460' },
];
const DEFAULT_ACCENT = ACCENT_PRESETS[0].color;

type ActiveChatRun = {
  runId: string;
  conversationId: string;
  assistantMessageId: string;
};
type PendingApproval =
  | { source: 'terminal'; request: TerminalApprovalRequest }
  | { source: 'chat'; request: ToolApprovalRequest };
type PendingAgentContinuation = {
  runId: string;
  conversationId: string;
  ready: boolean;
};
type ApprovalPreview =
  | { kind: 'command'; command: string; workingDirectory?: string }
  | { kind: 'edit'; path: string; before: string; after: string }
  | { kind: 'write'; path: string; content: string }
  | { kind: 'generic'; details: string };

const suggestions = [
  {
    title: 'Make a plan',
    detail: 'Bring a little more focus to your week',
    prompt: 'Help me plan my week with more focus',
    icon: Zap,
    tone: 'mint',
  },
  {
    title: 'Help me write',
    detail: 'Find just the right words',
    prompt: 'Help me write a thoughtful message',
    icon: MessageCircle,
    tone: 'violet',
  },
  {
    title: 'Learn something',
    detail: 'Make a tricky topic feel simple',
    prompt: 'Explain a complex topic in simple terms',
    icon: Sparkles,
    tone: 'amber',
  },
  {
    title: 'Explore an idea',
    detail: 'Start with a spark of curiosity',
    prompt: 'Give me creative ideas for a new project',
    icon: Globe,
    tone: 'blue',
  },
];

const providerKinds: {
  kind: ProviderKind;
  name: string;
  defaultModel: string;
}[] = [
  { kind: 'google', name: 'Google Gemini', defaultModel: 'gemini-2.5-flash' },
  { kind: 'groq', name: 'Groq', defaultModel: 'llama-3.3-70b-versatile' },
  {
    kind: 'openrouter',
    name: 'OpenRouter',
    defaultModel: 'openai/gpt-4o-mini',
  },
  { kind: 'openai', name: 'OpenAI', defaultModel: 'gpt-4o-mini' },
  {
    kind: 'anthropic',
    name: 'Anthropic',
    defaultModel: 'claude-3-7-sonnet-latest',
  },
  {
    kind: 'custom',
    name: 'OpenAI-compatible',
    defaultModel: '',
  },
];

const initialProviderSettings: ProviderSettings = {
  providers: [],
  selectedProviderId: null,
};
const initialSearchProviderSettings: SearchProviderSettings = {
  url: null,
  enabled: false,
  allowPrivateNetwork: false,
  hasCustomHeaders: false,
};
function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong.';
}

function isHexColor(value: string | null): value is string {
  return value !== null && /^#[\da-f]{6}$/i.test(value);
}

function getThemeAccent(color: string, theme: 'dark' | 'light'): string {
  const channels = color.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i);
  if (!channels) return DEFAULT_ACCENT;
  const rgb = channels.slice(1).map((channel) => Number.parseInt(channel, 16));
  const background = theme === 'dark' ? [11, 14, 13] : [255, 255, 255];
  const luminance = (values: number[]) =>
    values
      .map((value) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      })
      .reduce((total, channel, index) => total + channel * [0.2126, 0.7152, 0.0722][index], 0);
  const contrast = (values: number[]) => {
    const [lighter, darker] = [luminance(values), luminance(background)].sort((a, b) => b - a);
    return (lighter + 0.05) / (darker + 0.05);
  };
  if (contrast(rgb) >= 4.5) return color;

  const target = theme === 'dark' ? 255 : 0;
  let low = 0;
  let high = 1;
  for (let iteration = 0; iteration < 20; iteration += 1) {
    const mix = (low + high) / 2;
    const candidate = rgb.map((channel) => Math.round(channel + (target - channel) * mix));
    if (contrast(candidate) >= 4.5) high = mix;
    else low = mix;
  }
  return `#${rgb
    .map((channel) =>
      Math.round(channel + (target - channel) * high)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

function getConversationTitle(conversation: { messages: ChatMessage[] } | undefined) {
  const firstUserMessage = conversation?.messages.find((message) => message.role === 'user');
  if (!firstUserMessage) return 'New conversation';
  const title = firstUserMessage.content || firstUserMessage.attachments?.map((file) => file.name).join(', ') || '';
  if (!title) return 'New conversation';
  return title.length > 34 ? `${title.slice(0, 34).trim()}…` : title;
}

function App() {
  const conversations = useChatStore((state) => state.conversations);
  const deleteConversation = useChatStore((state) => state.deleteConversation);
  const activeId = useChatStore((state) => state.activeId);
  const startNewConversation = useChatStore((state) => state.startNewConversation);
  const selectConversation = useChatStore((state) => state.selectConversation);
  const submitMessage = useChatStore((state) => state.submitMessage);
  const [searchTerm, setSearchTerm] = useState('');
  const [input, setInput] = useState('');
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([]);
  const [attachmentsLoading, setAttachmentsLoading] = useState(false);
  const [internetEnabled, setInternetEnabled] = useState(false);
  const [draftPermissionMode, setDraftPermissionMode] = useState<ToolPermissionMode>('ask');
  const [draftModel, setDraftModel] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('appearance');
  const [windowMaximized, setWindowMaximized] = useState(false);
  const [runMonitorOpen, setRunMonitorOpen] = useState(true);
  const [providerSettings, setProviderSettings] = useState<ProviderSettings>(initialProviderSettings);
  const [searchProviderSettings, setSearchProviderSettings] =
    useState<SearchProviderSettings>(initialSearchProviderSettings);
  const [localSpeechSettings, setLocalSpeechSettings] = useState<LocalSpeechSettings>(() =>
    defaultLocalSpeechSettings(),
  );
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingsError, setSettingsError] = useState('');
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [permissionMenuOpen, setPermissionMenuOpen] = useState(false);
  const [chatMode, setChatMode] = useState<ChatMode>('ask');
  const [speakReplies, setSpeakReplies] = useState(
    () => localStorage.getItem('chanakya-speak-replies') !== 'false',
  );
  const [toast, setToast] = useState('');
  const [activeRun, setActiveRun] = useState<ActiveChatRun | null>(null);
  const [approvalQueue, setApprovalQueue] = useState<PendingApproval[]>([]);
  const [pendingUserQuestion, setPendingUserQuestion] = useState<UserQuestionRequest | null>(null);
  const [userQuestionAnswers, setUserQuestionAnswers] = useState<Record<string, UserQuestionAnswerValue>>({});
  const [userQuestionError, setUserQuestionError] = useState('');
  const [userQuestionSubmitting, setUserQuestionSubmitting] = useState(false);
  const [pendingAgentContinuation, setPendingAgentContinuation] = useState<PendingAgentContinuation | null>(null);
  const pendingApproval = approvalQueue[0] ?? null;

  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    localStorage.getItem('chanakya-theme') === 'light' ? 'light' : 'dark',
  );
  const [reduceMotion, setReduceMotion] = useState(() => localStorage.getItem('chanakya-reduce-motion') === 'true');
  const [accentColor, setAccentColor] = useState(() => {
    const savedAccent = localStorage.getItem('chanakya-accent');
    return isHexColor(savedAccent) ? savedAccent : DEFAULT_ACCENT;
  });
  const toggleTheme = () => {
    setTheme((currentTheme) => (currentTheme === 'dark' ? 'light' : 'dark'));
  };
  useLayoutEffect(() => {
    const root = document.documentElement;
    localStorage.setItem('chanakya-theme', theme);
    localStorage.setItem('chanakya-accent', accentColor);
    localStorage.setItem('chanakya-reduce-motion', String(reduceMotion));
    root.style.setProperty('--accent', getThemeAccent(accentColor, theme));
    root.dataset.reduceMotion = String(reduceMotion);
    if (theme === 'light') {
      root.setAttribute('data-theme', 'light');
      root.style.setProperty('color-scheme', 'light');
    } else {
      root.removeAttribute('data-theme');
      root.style.setProperty('color-scheme', 'dark');
    }
  }, [theme, accentColor, reduceMotion]);

  useEffect(() => {
    const unsubscribe = window.chanakya.windowControls.onMaximizeChange(setWindowMaximized);
    void window.chanakya.windowControls
      .isMaximized()
      .then(setWindowMaximized)
      .catch((error: unknown) => setToast(getErrorMessage(error)));
    return unsubscribe;
  }, []);

  const approvalPreview = pendingApproval ? getApprovalPreview(pendingApproval) : null;
  const searchRef = useRef<HTMLInputElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const chatRef = useRef<HTMLElement>(null);
  const activeRunRef = useRef<ActiveChatRun | null>(null);
  const pendingAgentContinuationRef = useRef<PendingAgentContinuation | null>(null);
  const voiceInputPendingRef = useRef(false);

  const activeConversation = conversations.find((conversation) => conversation.id === activeId);
  const toolPermissionMode = activeConversation
    ? (activeConversation.toolPermissionMode ?? 'ask')
    : draftPermissionMode;
  const selectedProviderId = activeConversation?.providerId ?? providerSettings.selectedProviderId;
  const selectedProvider = providerSettings.providers.find(
    (provider) => provider.id === selectedProviderId && provider.enabled,
  );
  const selectedModel = selectedProvider
    ? activeConversation
      ? activeConversation.providerId === selectedProvider.id
        ? (activeConversation.model ?? selectedProvider.model)
        : selectedProvider.model
      : (draftModel ?? selectedProvider.model)
    : null;
  const selectedProviderRef = useRef<Provider | undefined>(selectedProvider);
  selectedProviderRef.current = selectedProvider;
  const localSpeechSettingsRef = useRef<LocalSpeechSettings>(localSpeechSettings);
  localSpeechSettingsRef.current = localSpeechSettings;
  const chatModeRef = useRef<ChatMode>(chatMode);
  chatModeRef.current = chatMode;
  const localSpeechAvailable = localSpeechSettings.enabled;
  const ttsAvailable = Boolean(
    localSpeechAvailable ||
      (selectedProvider?.capabilities.textToSpeech.enabled &&
        selectedProvider.capabilities.textToSpeech.model.trim()),
  );
  const localVoiceLabel = localSpeechAvailable
    ? `local · ${findLocalSpeechVoice(localSpeechSettings.voice)?.name ?? localSpeechSettings.voice}`
    : undefined;

  const voiceController = useDesktopVoice({
    getSpeechInputError: () => getCurrentSpeechInputError(),
    transcribe: async (recording, { requestId }) => {
      const provider = selectedProviderRef.current;
      const inputError = getCurrentSpeechInputError();
      if (!provider) throw new Error('No model is selected. Choose a provider and model before using voice.');
      if (inputError) throw new Error(inputError);
      return transcribeWithDesktopVoice(provider.id, recording, requestId);
    },
    cancelRequest: cancelDesktopVoiceRequest,
    synthesize: synthesizeWithDesktopVoice,
    onPushToTalkTranscript: (text) => {
      setInput((current) => {
        const existing = current.trim();
        return existing ? `${existing} ${text}` : text;
      });
      voiceInputPendingRef.current = true;
      setToast('Transcription ready — press Enter to send.');
      window.requestAnimationFrame(() => {
        const textarea = messageRef.current;
        if (!textarea) return;
        textarea.focus();
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      });
    },
    submitContinuousTranscript: async (text) => {
      if (activeRunRef.current) {
        throw new Error('A response is already in progress. Wait for it to finish and try again.');
      }
      const accepted = await runChatMessage(text, [], chatModeRef.current, { voiceOrigin: true });
      if (!accepted) {
        throw new Error(
          selectedProviderRef.current
            ? 'The voice message could not be submitted. Check the provider settings and try again.'
            : 'No model is selected. Choose a provider and model before using voice.',
        );
      }
    },
    cancelGeneration: async () => {
      const run = activeRunRef.current;
      if (!run) return;
      try {
        await window.chanakya.chat.cancelRun(run.runId);
      } catch (error) {
        setToast(getErrorMessage(error));
        throw error;
      }
    },
  });

  const replayingMessageId = useReplayingMessageId(voiceController);
  const replayProviderId = activeConversation?.providerId ?? selectedProviderId;
  const canReplayResponses = ttsAvailable && Boolean(replayProviderId);

  const searchProviderReady = Boolean(searchProviderSettings.enabled && searchProviderSettings.url);
  const visibleConversations = useMemo(
    () =>
      conversations.filter((conversation) =>
        getConversationTitle(conversation).toLowerCase().includes(searchTerm.toLowerCase()),
      ),
    [conversations, searchTerm],
  );
  const conversationGroups = useMemo(() => {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayTimestamp = todayStart.getTime();
    const previousWeekTimestamp = todayTimestamp - 7 * 24 * 60 * 60 * 1000;
    const groups = [
      { label: 'TODAY', conversations: [] as typeof visibleConversations },
      {
        label: 'PREVIOUS 7 DAYS',
        conversations: [] as typeof visibleConversations,
      },
      { label: 'OLDER', conversations: [] as typeof visibleConversations },
    ];

    for (const conversation of visibleConversations) {
      if (conversation.updatedAt !== undefined && conversation.updatedAt >= todayTimestamp) {
        groups[0].conversations.push(conversation);
      } else if (conversation.updatedAt !== undefined && conversation.updatedAt >= previousWeekTimestamp) {
        groups[1].conversations.push(conversation);
      } else {
        groups[2].conversations.push(conversation);
      }
    }

    return groups.filter((group) => group.conversations.length > 0);
  }, [visibleConversations]);
  const hasMessages = Boolean(activeConversation?.messages.length);
  const conversationTitle = getConversationTitle(activeConversation);
  const monitorMessage = [...(activeConversation?.messages ?? [])]
    .reverse()
    .find((message) => message.role === 'assistant');
  const monitorIsRunning = activeRun?.conversationId === activeId && monitorMessage?.status === 'streaming';
  const activeRunMessage = useMemo(() => {
    if (!activeRun || activeRun.conversationId !== activeId) return undefined;
    return activeConversation?.messages.find(
      (message) => message.id === activeRun.assistantMessageId,
    );
  }, [activeRun, activeId, activeConversation?.messages]);

  useEffect(() => {
    if (hasMessages && chatRef.current) {
      chatRef.current.scrollTop = chatRef.current.scrollHeight;
    }
  }, [activeId, activeConversation?.messages, hasMessages, pendingApproval, pendingUserQuestion]);

  useLayoutEffect(() => {
    const textarea = messageRef.current;
    if (!textarea) return;
    const maxHeight = 160;
    textarea.style.height = 'auto';
    textarea.style.overflowY = 'hidden';
    const contentHeight = textarea.scrollHeight;
    textarea.style.height = `${Math.min(contentHeight, maxHeight)}px`;
    textarea.style.overflowY = contentHeight > maxHeight ? 'auto' : 'hidden';
  }, [input]);

  useEffect(() => {
    function handleShortcuts(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') setSettingsOpen(false);
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        startNewConversation();
        setChatMode('ask');
        setDraftPermissionMode('ask');
        setDraftModel(null);
        setPermissionMenuOpen(false);
        voiceInputPendingRef.current = false;
        messageRef.current?.focus();
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        searchRef.current?.focus();
      }
    }
    document.addEventListener('keydown', handleShortcuts);
    return () => document.removeEventListener('keydown', handleShortcuts);
  }, [startNewConversation]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    function handleAgentEvent(event: AgentEvent) {
      const run = activeRunRef.current;
      if (!run || run.runId !== event.runId) return;
      const store = useChatStore.getState();
      const clearApproval = () =>
        setApprovalQueue((queue) => queue.filter((approval) => approval.request.runId !== event.runId));
      const clearUserQuestion = () => {
        setPendingUserQuestion((question) => (question?.runId === event.runId ? null : question));
        setUserQuestionAnswers({});
        setUserQuestionError('');
      };
      const settleAgentContinuation = (completed: boolean) => {
        const continuation = pendingAgentContinuationRef.current;
        if (continuation?.runId !== event.runId) return;
        if (completed) {
          const readyContinuation = { ...continuation, ready: true };
          pendingAgentContinuationRef.current = readyContinuation;
          setPendingAgentContinuation(readyContinuation);
          return;
        }
        pendingAgentContinuationRef.current = null;
        setPendingAgentContinuation(null);
        useChatStore.getState().setConversationMode(event.conversationId, 'ask');
        if (useChatStore.getState().activeId === event.conversationId) {
          setChatMode('ask');
        }
        setToast('The Ask response did not finish, so Chanakya could not continue in Agent mode.');
      };
      switch (event.type) {
        case 'message-started':
          break;
        case 'text-delta':
          store.appendAssistantDelta(event.conversationId, event.assistantMessageId, event.delta);
          voiceController.appendAssistantDelta(event.delta);
          break;
        case 'model-info':
          store.setAssistantModelInfo(event.conversationId, event.assistantMessageId, event.modelInfo);
          break;
        case 'agent-stage':
          store.setAssistantAgentStage(event.conversationId, event.assistantMessageId, event.stage);
          break;
        case 'agent-step-count':
          store.setAssistantAgentStepCount(event.conversationId, event.assistantMessageId, event.stepCount);
          voiceController.flushAssistantSpeech();
          break;
        case 'tool-activity':
          store.upsertAssistantToolActivity(event.conversationId, event.assistantMessageId, event.activity);
          // Speak pre-tool narration immediately so it plays while the tool
          // runs instead of waiting for the next streamed text.
          if (event.activity.status === 'running') {
            voiceController.flushAssistantSpeech();
          }
          if (event.activity.status !== 'awaiting-approval') {
            setApprovalQueue((queue) =>
              queue.filter(
                (approval) =>
                  approval.source !== 'chat' ||
                  approval.request.approvalId !== event.activity.toolCallId,
              ),
            );
          }
          break;
        case 'tool-group-activity':
          store.upsertAssistantToolGroupActivity(event.conversationId, event.assistantMessageId, event.activity);
          break;
        case 'reasoning-activity':
          store.upsertAssistantReasoningSegment(event.conversationId, event.assistantMessageId, event.activity);
          break;
        case 'tool-approval-requested':
          setApprovalQueue((queue) => [
            ...queue.filter((approval) => approval.request.approvalId !== event.approvalId),
            { source: 'chat', request: event },
          ]);
          break;
        case 'user-question-requested':
          setPendingUserQuestion(event);
          setUserQuestionAnswers({});
          setUserQuestionError('');
          break;
        case 'message-completed':
          clearApproval();
          clearUserQuestion();
          store.completeAssistantMessage(event.conversationId, event.assistantMessageId);
          settleAgentContinuation(true);
          activeRunRef.current = null;
          setActiveRun(null);
          voiceController.finishAssistantResponse('completed');
          break;
        case 'error':
          clearApproval();
          clearUserQuestion();
          store.failAssistantMessage(event.conversationId, event.assistantMessageId, event.message);
          settleAgentContinuation(false);
          activeRunRef.current = null;
          setActiveRun(null);
          voiceController.finishAssistantResponse('error');
          break;
        case 'generation-cancelled':
          clearApproval();
          clearUserQuestion();
          store.cancelAssistantMessage(event.conversationId, event.assistantMessageId);
          settleAgentContinuation(false);
          activeRunRef.current = null;
          setActiveRun(null);
          voiceController.finishAssistantResponse('cancelled');
          break;
      }
    }

    return window.chanakya.chat.subscribe(handleAgentEvent);
  }, []);

  useEffect(() => {
    let active = true;
    window.chanakya.providers
      .list()
      .then((settings) => {
        if (active) setProviderSettings(settings);
      })
      .catch((error: unknown) => {
        if (active) setSettingsError(getErrorMessage(error));
      });
    window.chanakya.searchProvider
      .get()
      .then((settings) => {
        if (active) setSearchProviderSettings(settings);
      })
      .catch((error: unknown) => {
        if (active) setSettingsError(getErrorMessage(error));
      });
    window.chanakya.voice
      .getLocalSettings()
      .then((settings) => {
        if (active) setLocalSpeechSettings(settings);
      })
      .catch((error: unknown) => {
        if (active) setSettingsError(getErrorMessage(error));
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(
    () =>
      window.chanakya.terminal.subscribeApproval((request) =>
        setApprovalQueue((queue) => [
          ...queue.filter((approval) => approval.request.approvalId !== request.approvalId),
          { source: 'terminal', request },
        ]),
      ),
    [],
  );

  async function decideToolApproval(decision: 'approve' | 'deny') {
    if (!pendingApproval) return;
    try {
      const settled =
        pendingApproval.source === 'terminal'
          ? await window.chanakya.terminal.decideApproval({
              approvalId: pendingApproval.request.approvalId,
              runId: pendingApproval.request.runId,
              decision,
            })
          : await window.chanakya.chat.decideToolApproval({
              approvalId: pendingApproval.request.approvalId,
              runId: pendingApproval.request.runId,
              decision: decision === 'approve' ? 'approved' : 'denied',
            });
      if (!settled) {
        setToast('This approval request is no longer active.');
        return;
      }
      setApprovalQueue((queue) =>
        queue.filter((approval) => approval.request.approvalId !== pendingApproval.request.approvalId),
      );
    } catch (error) {
      setToast(getErrorMessage(error));
    }
  }

  function setUserQuestionAnswer(questionId: string, value: UserQuestionAnswerValue) {
    setUserQuestionAnswers((answers) => ({ ...answers, [questionId]: value }));
    setUserQuestionError('');
  }

  async function submitUserQuestionAnswers(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const request = pendingUserQuestion;
    if (!request || userQuestionSubmitting) return;

    const answers: UserQuestionAnswer[] = request.questions.flatMap((question) => {
      const value = userQuestionAnswers[question.id];
      return value === undefined ? [] : [{ questionId: question.id, value }];
    });
    if (!areUserQuestionAnswersValid(request.questions, answers)) {
      setUserQuestionError('Please answer each required question before continuing.');
      return;
    }

    await submitUserQuestionResponse(request, answers);
  }

  async function submitUserQuestionResponse(
    request: UserQuestionRequest,
    answers: UserQuestionAnswer[],
  ): Promise<boolean> {
    setUserQuestionSubmitting(true);
    try {
      const accepted = await window.chanakya.chat.answerUserQuestions({
        runId: request.runId,
        requestId: request.requestId,
        answers,
      });
      if (!accepted) {
        setUserQuestionError('This question request is no longer active.');
        return false;
      }
      setPendingUserQuestion((current) => (current?.requestId === request.requestId ? null : current));
      setUserQuestionAnswers({});
      setUserQuestionError('');
      return true;
    } catch (error) {
      setUserQuestionError(getErrorMessage(error));
      return false;
    } finally {
      setUserQuestionSubmitting(false);
    }
  }

  async function decideAgentModeSuggestion(decision: 'continue-in-agent' | 'stay-in-ask') {
    const request = pendingUserQuestion;
    const question = request?.questions.find((item) => item.id === AGENT_MODE_SUGGESTION_QUESTION_ID);
    if (!request || question?.type !== 'single-choice' || userQuestionSubmitting) {
      return;
    }

    if (decision === 'continue-in-agent') {
      const continuation = {
        runId: request.runId,
        conversationId: request.conversationId,
        ready: false,
      };
      pendingAgentContinuationRef.current = continuation;
      setPendingAgentContinuation(continuation);
    }

    const answered = await submitUserQuestionResponse(request, [{ questionId: question.id, value: decision }]);
    if (!answered) {
      if (pendingAgentContinuationRef.current?.runId === request.runId) {
        pendingAgentContinuationRef.current = null;
        setPendingAgentContinuation(null);
      }
      return;
    }

    if (decision === 'continue-in-agent' && pendingAgentContinuationRef.current?.runId === request.runId) {
      selectChatMode('agent');
    }
  }

  function selectToolPermissionMode(mode: ToolPermissionMode) {
    if (activeId) {
      useChatStore.getState().setConversationToolPermissionMode(activeId, mode);
      void window.chanakya.chat
        .setToolPermissionMode({ conversationId: activeId, mode })
        .then((updated) => {
          if (!updated || mode === 'ask') return;
          setApprovalQueue((queue) =>
            queue.filter(
              (approval) =>
                approval.source !== 'chat' ||
                approval.request.conversationId !== activeId,
            ),
          );
        })
        .catch((error: unknown) => setToast(getErrorMessage(error)));
    } else {
      setDraftPermissionMode(mode);
    }
    setPermissionMenuOpen(false);
  }

  function selectChatMode(mode: ChatMode) {
    setChatMode(mode);
    if (activeId && activeConversation) {
      useChatStore.getState().setConversationMode(activeId, mode);
    }
  }

  async function showSettings() {
    setSettingsOpen(true);
    setSettingsLoading(true);
    setSettingsError('');
    try {
      const [providers, searchProvider, voiceSettings] = await Promise.all([
        window.chanakya.providers.list(),
        window.chanakya.searchProvider.get(),
        window.chanakya.voice.getLocalSettings(),
      ]);
      setProviderSettings(providers);
      setSearchProviderSettings(searchProvider);
      setLocalSpeechSettings(voiceSettings);
    } catch (error) {
      setSettingsError(getErrorMessage(error));
    } finally {
      setSettingsLoading(false);
    }
  }

  async function minimizeWindow() {
    try {
      await window.chanakya.windowControls.minimize();
    } catch (error) {
      setToast(getErrorMessage(error));
    }
  }

  async function toggleWindowMaximize() {
    try {
      setWindowMaximized(await window.chanakya.windowControls.toggleMaximize());
    } catch (error) {
      setToast(getErrorMessage(error));
    }
  }

  async function closeWindow() {
    try {
      await window.chanakya.windowControls.close();
    } catch (error) {
      setToast(getErrorMessage(error));
    }
  }

  async function chooseModel(providerId: string, model: string) {
    try {
      const settings = await window.chanakya.providers.select(providerId);
      setProviderSettings(settings);
      if (activeId) {
        const provider = settings.providers.find((item) => item.id === providerId && item.enabled);
        if (provider) {
          useChatStore.getState().setConversationProvider(activeId, { id: provider.id, model });
        }
      } else {
        setDraftModel(model);
      }
      setModelMenuOpen(false);
    } catch (error) {
      setToast(getErrorMessage(error));
    }
  }

  async function chooseProvider(providerId: string | null) {
    if (!providerId) return;
    const provider = providerSettings.providers.find((item) => item.id === providerId);
    if (!provider) return;
    await chooseModel(provider.id, provider.model);
  }

  function getCurrentSpeechInputError(): string | null {
    const provider = selectedProviderRef.current;
    if (!provider) {
      return 'No model is selected. Choose a provider and model before using voice.';
    }
    if (!provider.enabled) {
      return 'The selected provider is disabled. Choose an enabled provider before using voice.';
    }
    const capability = provider.capabilities.speechToText;
    if (localSpeechSettingsRef.current.enabled) return null;
    if (!capability.enabled) {
      return `Speech-to-text is not enabled for ${provider.name}. Configure it in provider settings.`;
    }
    if (!capability.model.trim()) {
      return `Speech-to-text for ${provider.name} has no model identifier. Configure it in provider settings.`;
    }
    return null;
  }

  function toggleSpeakReplies() {
    setSpeakReplies((current) => {
      const next = !current;
      localStorage.setItem('chanakya-speak-replies', String(next));
      return next;
    });
  }

  function replayAssistantResponse(messageId: string, content: string) {
    if (replayingMessageId === messageId) {
      void voiceController.interrupt();
      return;
    }
    if (!replayProviderId) {
      setToast('Choose an enabled provider with text-to-speech to replay responses.');
      return;
    }
    voiceController.replayAssistantResponse({
      providerId: replayProviderId,
      text: content,
      messageId,
    });
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if ((!input.trim() && attachedFiles.length === 0) || activeRunRef.current) return;
    const messageAttachments = attachedFiles;
    const messageContent = input;
    const voiceOrigin = voiceInputPendingRef.current;
    voiceInputPendingRef.current = false;
    setInput('');
    setAttachedFiles([]);
    if (messageRef.current) messageRef.current.style.height = 'auto';
    await runChatMessage(messageContent, messageAttachments, chatMode, { voiceOrigin });
  }

  async function runChatMessage(
    content: string,
    messageAttachments: AttachedFile[],
    mode: ChatMode,
    options?: { voiceOrigin?: boolean },
  ): Promise<boolean> {
    if (activeRunRef.current) return false;
    const submitted = submitMessage(
      content,
      selectedProvider
        ? { id: selectedProvider.id, model: selectedModel ?? selectedProvider.model }
        : null,
      messageAttachments,
      toolPermissionMode,
      mode,
    );
    if (!submitted) return false;
    if (!selectedProvider) return false;

    const providerForRun = selectedProvider;
    const run: ActiveChatRun = {
      runId: crypto.randomUUID(),
      conversationId: submitted.conversationId,
      assistantMessageId: submitted.assistantMessageId,
    };
    activeRunRef.current = run;
    setActiveRun(run);
    const shouldSpeak = Boolean(
      (localSpeechSettingsRef.current.enabled ||
        (providerForRun.capabilities.textToSpeech.enabled &&
          providerForRun.capabilities.textToSpeech.model.trim())) &&
        (speakReplies || options?.voiceOrigin),
    );
    voiceController.prepareAssistantResponse({
      providerId: providerForRun.id,
      speak: shouldSpeak,
    });
    try {
      const conversation = useChatStore.getState().conversations.find((item) => item.id === submitted.conversationId);
      const messages =
        conversation?.messages
          .filter(
            (message) =>
              message.id !== submitted.assistantMessageId &&
              (message.role === 'user' || message.role === 'assistant') &&
              message.status !== 'error' &&
              message.status !== 'cancelled' &&
              (message.content.length > 0 || Boolean(message.attachments?.length)),
          )
          .map(
            (message): ChatPromptMessage => ({
              role: message.role === 'user' ? 'user' : 'assistant',
              content: message.content,
              ...(message.attachments?.length ? { attachments: message.attachments } : {}),
            }),
          ) ?? [];
      await window.chanakya.chat.sendMessage({
        ...run,
        mode,
        providerId: providerForRun.id,
        ...(selectedModel ? { model: selectedModel } : {}),
        internetEnabled,
        toolPermissionMode,
        messages,
      });
      return true;
    } catch (error) {
      useChatStore.getState().failAssistantMessage(run.conversationId, run.assistantMessageId, getErrorMessage(error));
      voiceController.finishAssistantResponse('error');
      if (activeRunRef.current?.runId === run.runId) {
        activeRunRef.current = null;
        setActiveRun(null);
      }
      return false;
    }
  }

  useEffect(() => {
    if (!pendingAgentContinuation?.ready || activeRun || activeRunRef.current) {
      return;
    }

    if (activeId !== pendingAgentContinuation.conversationId) {
      selectConversation(pendingAgentContinuation.conversationId);
      return;
    }

    if (!activeConversation || !selectedProvider) {
      pendingAgentContinuationRef.current = null;
      setPendingAgentContinuation(null);
      useChatStore.getState().setConversationMode(pendingAgentContinuation.conversationId, 'ask');
      setChatMode('ask');
      setToast('Choose an available model to continue this task in Agent mode.');
      return;
    }

    pendingAgentContinuationRef.current = null;
    setPendingAgentContinuation(null);
    selectChatMode('agent');
    void runChatMessage('Continue this task in Agent mode.', [], 'agent');
  }, [
    activeConversation,
    activeId,
    activeRun,
    pendingAgentContinuation,
    runChatMessage,
    selectChatMode,
    selectConversation,
    selectedProvider,
  ]);

  async function selectAttachments() {
    setAttachmentsLoading(true);
    try {
      const selected = await window.chanakya.attachments.pickFiles();
      const remaining = MAX_ATTACHMENTS_PER_MESSAGE - attachedFiles.length;
      if (selected.length > remaining) {
        setToast(`You can attach up to ${MAX_ATTACHMENTS_PER_MESSAGE} files to a message.`);
      }
      setAttachedFiles((current) => [...current, ...selected.slice(0, Math.max(remaining, 0))]);
    } catch (error) {
      setToast(getErrorMessage(error));
    } finally {
      setAttachmentsLoading(false);
    }
  }

  async function stopGeneration() {
    await voiceController.interrupt();
  }

  function handleInput(event: ChangeEvent<HTMLTextAreaElement>) {
    voiceInputPendingRef.current = false;
    setInput(event.currentTarget.value);
  }

  function handleInputKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  function handleDeleteChat(conversationId: string) {
    deleteConversation(conversationId);
  }

  return (
    <div className={`app-shell${runMonitorOpen ? '' : ' monitor-closed'}`}>
      <header className="app-titlebar">
        <div className="titlebar-brand">
          <div className="brand-mark">
            <Sparkles size={18} strokeWidth={2} />
          </div>
          <span className="brand-name">Chanakya AI</span>
          <span className="titlebar-divider">/</span>
          <span className="titlebar-workspace">Workspace</span>
        </div>
        <div className="titlebar-actions">
          {/* <span className="workspace-badge">
            <span className="state-dot" />
            Local workspace
          </span> */}
          <button
            type="button"
            className="titlebar-theme-toggle"
            onClick={toggleTheme}
            title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {theme === 'dark' ? <Moon size={15} /> : <Sun size={15} />}
            <span>{theme === 'dark' ? 'Dark' : 'Light'}</span>
          </button>
          <div className="window-controls" role="group" aria-label="Window controls">
            <button type="button" aria-label="Minimize window" title="Minimize" onClick={() => void minimizeWindow()}>
              <Minus size={14} />
            </button>
            <button
              type="button"
              aria-label={windowMaximized ? 'Restore window' : 'Maximize window'}
              title={windowMaximized ? 'Restore' : 'Maximize'}
              onClick={() => void toggleWindowMaximize()}
            >
              {windowMaximized ? <Copy size={12} /> : <Square size={12} />}
            </button>
            <button
              type="button"
              className="window-close"
              aria-label="Close window"
              title="Close"
              onClick={() => void closeWindow()}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      </header>
      <aside className="sidebar">
        <button
          className="new-chat-button"
          onClick={() => {
            startNewConversation();
            setChatMode('ask');
            setDraftPermissionMode('ask');
            setDraftModel(null);
            setPermissionMenuOpen(false);
            voiceInputPendingRef.current = false;
            messageRef.current?.focus();
          }}
        >
          <Plus size={17} />
          <span>New conversation</span>
          <kbd>⌘ K</kbd>
        </button>
        <label className="search-box">
          <Search size={16} />
          <input
            ref={searchRef}
            type="search"
            placeholder="Search conversations"
            value={searchTerm}
            onChange={(event) => setSearchTerm(event.target.value)}
          />
          <kbd>⌘ F</kbd>
        </label>
        <div className="history-area">
          {conversationGroups.map((group) => (
            <section className="history-group" key={group.label}>
              <div className="section-label">{group.label}</div>
              <div className="history-list">
                {group.conversations.map((conversation) => (
                  <button
                    className={`history-item${conversation.id === activeId ? ' active' : ''}`}
                    key={conversation.id}
                    onClick={() => {
                      selectConversation(conversation.id);
                      setChatMode(conversation.mode ?? 'ask');
                    }}
                  >
                    <MessageCircle size={15} />
                    <span>{getConversationTitle(conversation)}</span>
                    <MoreHorizontal
                      className="history-more"
                      size={17}
                      onClick={() => handleDeleteChat(conversation.id)}
                    />
                  </button>
                ))}
              </div>
            </section>
          ))}
          {visibleConversations.length === 0 && (
            <div className="history-empty">
              {searchTerm ? 'No conversations found.' : 'Your conversations will appear here.'}
            </div>
          )}
        </div>
        <div className="sidebar-bottom">
          <div className="local-note">
            <span className="local-dot" />
            <span>Private by design</span>
          </div>
          <button className="settings-button" onClick={showSettings}>
            <Settings size={17} />
            <span>Settings</span>
            <span className="settings-shortcut">↗</span>
          </button>
          <div className="profile-row">
            <div className="avatar">N</div>
            <div className="profile-copy">
              <strong>My workspace</strong>
              <span>Local account</span>
            </div>
            <button className="icon-button profile-menu" aria-label="Workspace menu">
              <MoreHorizontal size={17} />
            </button>
          </div>
        </div>
      </aside>

      <main className="main-panel">
        <header className="topbar">
          <div className="breadcrumbs">
            <span>Workspace</span>
            <ChevronRight size={14} />
            <strong>{conversationTitle}</strong>
          </div>
          <div className="topbar-right">
            <div className="permission-control">
              <button
                className={`permission-trigger${toolPermissionMode === 'read-only' ? ' read-only' : ''}`}
                onClick={() => {
                  setPermissionMenuOpen((open) => !open);
                  setModelMenuOpen(false);
                }}
                aria-haspopup="dialog"
                aria-expanded={permissionMenuOpen}
                aria-label="Conversation permissions"
                title="Choose which actions the agent can take"
              >
                {toolPermissionMode === 'read-only' ? <Eye size={14} /> : <LockKeyhole size={14} />}
                <span>
                  {toolPermissionMode === 'allow-conversation'
                    ? 'Allow in conversation'
                    : toolPermissionMode === 'read-only'
                      ? 'Read-only'
                      : 'Ask before actions'}
                </span>
                <ChevronDown size={13} />
              </button>
              {permissionMenuOpen && (
                <section className="permission-popover" role="dialog" aria-label="Conversation settings">
                  <div className="permission-popover-header">
                    <strong>Conversation settings</strong>
                    <button
                      type="button"
                      className="permission-close"
                      aria-label="Close conversation settings"
                      onClick={() => setPermissionMenuOpen(false)}
                    >
                      <X size={15} />
                    </button>
                  </div>
                  <span className="permission-popover-label">PERMISSION MODE</span>
                  <button
                    type="button"
                    className={`permission-choice${toolPermissionMode === 'ask' ? ' active' : ''}`}
                    aria-pressed={toolPermissionMode === 'ask'}
                    onClick={() => selectToolPermissionMode('ask')}
                  >
                    <span className="permission-choice-title">
                      <span className="permission-radio" />
                      Ask before actions
                    </span>
                    <small>Approve shell commands and file changes individually.</small>
                  </button>
                  <button
                    type="button"
                    className={`permission-choice${toolPermissionMode === 'allow-conversation' ? ' active' : ''}`}
                    aria-pressed={toolPermissionMode === 'allow-conversation'}
                    onClick={() => selectToolPermissionMode('allow-conversation')}
                  >
                    <span className="permission-choice-title">
                      <span className="permission-radio" />
                      Allow in conversation
                    </span>
                    <small>Let Agent act without asking in this thread.</small>
                  </button>
                  <button
                    type="button"
                    className={`permission-choice${toolPermissionMode === 'read-only' ? ' active' : ''}`}
                    aria-pressed={toolPermissionMode === 'read-only'}
                    onClick={() => selectToolPermissionMode('read-only')}
                  >
                    <span className="permission-choice-title">
                      <span className="permission-radio" />
                      Read-only
                    </span>
                    <small>Inspect files and use the web. Never write or run commands.</small>
                  </button>
                  <span className="permission-popover-label model-routing-label">MODEL ROUTING</span>
                  <button
                    type="button"
                    className="model-routing-link"
                    onClick={() => {
                      setPermissionMenuOpen(false);
                      setSettingsTab('providers');
                      void showSettings();
                    }}
                  >
                    {selectedProvider ? `${selectedProvider.name} / ${selectedModel ?? selectedProvider.model}` : 'Choose a model'}
                    <ArrowUpRight size={13} />
                  </button>
                </section>
              )}
            </div>
            <button
              type="button"
              className="topbar-panel-toggle"
              aria-label={runMonitorOpen ? 'Hide run monitor' : 'Show run monitor'}
              aria-pressed={runMonitorOpen}
              title={runMonitorOpen ? 'Hide run monitor' : 'Show run monitor'}
              onClick={() => setRunMonitorOpen((open) => !open)}
            >
              <PanelRight size={16} />
            </button>
          </div>
        </header>
        <section className="chat-scroll" ref={chatRef}>
          {!hasMessages ? (
            <Welcome
              onConnect={showSettings}
              onSuggestion={(prompt) => {
                voiceInputPendingRef.current = false;
                setInput(prompt);
                messageRef.current?.focus();
              }}
            />
          ) : (
            <div className="message-list">
              {activeConversation?.messages.map((message, index) => (
                <Message
                  key={message.id ?? `${activeId}-${index}`}
                  message={message}
                  messageId={message.id ?? `${activeId}-${index}`}
                  conversationId={activeConversation?.id ?? ''}
                  onOpenSettings={showSettings}
                  onReplayResponse={replayAssistantResponse}
                  canReplayResponse={canReplayResponses}
                  replayDisabled={activeRun !== null}
                  replayingMessageId={replayingMessageId}
                  approval={
                    pendingApproval?.source === 'chat' && pendingApproval.request.assistantMessageId === message.id
                      ? pendingApproval
                      : undefined
                  }
                  onApprovalDecision={decideToolApproval}
                  userQuestion={
                    pendingUserQuestion && pendingUserQuestion.assistantMessageId === message.id
                      ? pendingUserQuestion
                      : undefined
                  }
                  userQuestionAnswers={userQuestionAnswers}
                  userQuestionError={userQuestionError}
                  userQuestionSubmitting={userQuestionSubmitting}
                  onUserQuestionAnswer={setUserQuestionAnswer}
                  onUserQuestionSubmit={submitUserQuestionAnswers}
                  onAgentModeSuggestionDecision={decideAgentModeSuggestion}
                />
              ))}
            </div>
          )}
        </section>
        <footer className="composer-wrap">
          <VoiceSessionBar controller={voiceController} />
          <form className="composer" onSubmit={sendMessage}>
            <textarea
              ref={messageRef}
              rows={1}
              placeholder="Ask anything..."
              aria-label="Message"
              value={input}
              onChange={handleInput}
              onKeyDown={handleInputKeyDown}
            />
            {(attachedFiles.length > 0 || attachmentsLoading) && (
              <div className="pending-attachments" aria-live="polite">
                {attachedFiles.map((file, index) => (
                  <span className="attachment-chip" key={`${file.name}-${index}`} title={file.name}>
                    <Paperclip size={12} />
                    <span>
                      {file.name}
                      {file.truncated ? ' · text truncated' : ''}
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove ${file.name}`}
                      onClick={() =>
                        setAttachedFiles((current) => current.filter((_, fileIndex) => fileIndex !== index))
                      }
                    >
                      <X size={12} />
                    </button>
                  </span>
                ))}
                {attachmentsLoading && <span className="attachment-processing">Processing documents…</span>}
              </div>
            )}
            {pendingApproval?.source === 'terminal' && approvalPreview && (
              <ToolApprovalCard approval={pendingApproval} preview={approvalPreview} onDecision={decideToolApproval} />
            )}
            <div className="composer-bottom">
              <div className="composer-tools">
                <div className="mode-toggle" role="group" aria-label="Chat mode">
                  <span className={`mode-toggle-indicator${chatMode === 'agent' ? ' agent' : ''}`} aria-hidden="true" />
                  <button
                    type="button"
                    className={`mode-toggle-option${chatMode === NODES.ask ? ' active' : ''}`}
                    aria-pressed={chatMode === NODES.ask}
                    onClick={() => selectChatMode(NODES.ask)}
                  >
                    <MessageCircle size={13} />
                    Ask
                  </button>
                  <button
                    type="button"
                    className={`mode-toggle-option${chatMode === 'agent' ? ' active' : ''}`}
                    aria-pressed={chatMode === 'agent'}
                    onClick={() => selectChatMode('agent')}
                  >
                    <Zap size={13} />
                    Agent
                  </button>
                </div>
                <button
                  type="button"
                  className="composer-tool"
                  aria-label="Attach files"
                  title="Attach documents"
                  disabled={
                    attachmentsLoading || activeRun !== null || attachedFiles.length >= MAX_ATTACHMENTS_PER_MESSAGE
                  }
                  onClick={() => void selectAttachments()}
                >
                  <Paperclip size={16} />
                </button>
                <button
                  type="button"
                  className={`composer-tool${internetEnabled ? ' active' : ''}`}
                  aria-label="Web search"
                  aria-pressed={internetEnabled}
                  title={
                    searchProviderReady
                      ? internetEnabled
                        ? 'Web search enabled for the next message'
                        : 'Enable web search for the next message'
                      : 'Configure and enable a search provider in Settings first'
                  }
                  disabled={!searchProviderReady}
                  onClick={() => setInternetEnabled((enabled) => !enabled)}
                >
                  <Globe size={16} />
                </button>
                <VoiceContinuousButton
                  controller={voiceController}
                  busyConversation={activeRun !== null}
                />
                <VoiceSpeakToggle
                  enabled={speakReplies}
                  available={ttsAvailable}
                  model={localSpeechAvailable ? localVoiceLabel : selectedProvider?.capabilities.textToSpeech.model}
                  providerName={localSpeechAvailable ? undefined : selectedProvider?.name}
                  onToggle={toggleSpeakReplies}
                />
                <span className="tool-divider" />
                <button
                  type="button"
                  className="model-picker"
                  onClick={() => {
                    setModelMenuOpen((open) => !open);
                    setPermissionMenuOpen(false);
                  }}
                  aria-expanded={modelMenuOpen}
                >
                  <Circle className={`model-dot${selectedProvider ? ' selected' : ''}`} size={8} />
                  <span>
                    {selectedProvider
                      ? `${selectedProvider.name} · ${selectedModel ?? selectedProvider.model}`
                      : 'No model selected'}
                  </span>
                  <ChevronDown size={14} />
                </button>
                {modelMenuOpen && (
                  <div className="model-dropdown" role="menu">
                    {providerSettings.providers
                      .filter((provider) => provider.enabled)
                      .map((provider) => {
                        const choices: ProviderModel[] =
                          provider.models.length > 0
                            ? provider.models
                            : [{ id: provider.model }];
                        return (
                          <div className="model-group" key={provider.id}>
                            <span className="model-group-name">{provider.name}</span>
                            {choices.map((model) => {
                              const isCurrent =
                                provider.id === selectedProviderId &&
                                model.id === (selectedModel ?? provider.model);
                              return (
                                <button
                                  className="model-option"
                                  key={`${provider.id}:${model.id}`}
                                  onClick={() => void chooseModel(provider.id, model.id)}
                                  role="menuitem"
                                  title={
                                    model.contextWindow
                                      ? `${model.contextWindow.toLocaleString()} context tokens`
                                      : model.id
                                  }
                                >
                                  <span>{model.name ?? model.id}</span>
                                  {model.name && <small>{model.id}</small>}
                                  {isCurrent && <span className="model-current">Current</span>}
                                </button>
                              );
                            })}
                          </div>
                        );
                      })}
                    <button
                      className="model-configure"
                      onClick={() => {
                        setModelMenuOpen(false);
                        void showSettings();
                      }}
                    >
                      <Plus size={14} /> Configure providers
                    </button>
                  </div>
                )}
              </div>
              <div className="composer-actions">
                <ToolIntegrationIndicators
                  groupActivities={activeRunMessage?.toolGroupActivities}
                  toolActivities={activeRunMessage?.toolActivities}
                />
                <VoicePushToTalkButton
                  controller={voiceController}
                  disabled={activeRun !== null}
                />
                {activeRun ? (
                  <button
                    type="button"
                    className="send-button stop-button"
                    aria-label="Stop generation"
                    title="Stop generation"
                    onClick={() => void stopGeneration()}
                  >
                    <Square size={13} fill="currentColor" />
                  </button>
                ) : (
                  <>
                    <span className="enter-hint">Enter to send</span>
                    <button type="submit" className="send-button" aria-label="Send message" title="Send message">
                      <Send size={17} />
                    </button>
                  </>
                )}
              </div>
            </div>
          </form>
          <div className="composer-caption">Chanakya can make mistakes. Check important information.</div>
        </footer>
      </main>
      {runMonitorOpen && (
        <RunMonitor
          message={monitorMessage}
          isRunning={monitorIsRunning}
          isPaused={monitorIsRunning && (Boolean(pendingApproval) || Boolean(pendingUserQuestion))}
          provider={selectedProvider}
          conversationModel={activeConversation?.model}
          onOpenSettings={() => {
            setSettingsTab('providers');
            void showSettings();
          }}
        />
      )}
      {settingsOpen && (
        <SettingsScreen
          activeTab={settingsTab}
          settings={providerSettings}
          searchSettings={searchProviderSettings}
          voiceSettings={localSpeechSettings}
          accentColor={accentColor}
          theme={theme}
          reduceMotion={reduceMotion}
          loading={settingsLoading}
          error={settingsError}
          onClose={() => setSettingsOpen(false)}
          onSelectTab={setSettingsTab}
          onThemeChange={setTheme}
          onToggleReduceMotion={() => setReduceMotion((current) => !current)}
          onSettingsChange={setProviderSettings}
          onSearchSettingsChange={(settings) => {
            setSearchProviderSettings(settings);
            if (!settings.enabled) setInternetEnabled(false);
          }}
          onVoiceSettingsChange={setLocalSpeechSettings}
          onAccentColorChange={setAccentColor}
          onSelectProvider={(providerId) => void chooseProvider(providerId)}
        />
      )}
      <div className={`toast${toast ? ' visible' : ''}`} role="status">
        {toast}
      </div>
    </div>
  );
}

function UserQuestionField({
  question,
  value,
  onChange,
  showPrompt = true,
}: {
  question: UserQuestion;
  value: UserQuestionAnswerValue | undefined;
  onChange: (value: UserQuestionAnswerValue) => void;
  showPrompt?: boolean;
}) {
  const prompt = showPrompt && (
    <legend>
      {question.prompt}
      {question.required && <span className="question-required">Required</span>}
    </legend>
  );
  const description = question.description && <p className="question-description">{question.description}</p>;

  if (question.type === 'single-choice') {
    return (
      <fieldset className="user-question-field" aria-label={showPrompt ? undefined : question.prompt}>
        {prompt}
        {description}
        <div className="question-options">
          {question.options.map((option) => (
            <label className="question-option" key={option.value}>
              <input
                type="radio"
                name={question.id}
                value={option.value}
                checked={value === option.value}
                onChange={() => onChange(option.value)}
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
    );
  }

  if (question.type === 'multiple-choice') {
    const selected = Array.isArray(value) ? value : [];
    return (
      <fieldset className="user-question-field" aria-label={showPrompt ? undefined : question.prompt}>
        {prompt}
        {description}
        <div className="question-options">
          {question.options.map((option) => (
            <label className="question-option" key={option.value}>
              <input
                type="checkbox"
                checked={selected.includes(option.value)}
                onChange={(event) =>
                  onChange(
                    event.currentTarget.checked
                      ? [...selected, option.value]
                      : selected.filter((item) => item !== option.value),
                  )
                }
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
    );
  }

  if (question.type === 'text') {
    return (
      <fieldset className="user-question-field" aria-label={showPrompt ? undefined : question.prompt}>
        {prompt}
        {description}
        <textarea
          aria-label={question.prompt}
          aria-required={question.required}
          value={typeof value === 'string' ? value : ''}
          maxLength={4_000}
          placeholder={question.placeholder}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      </fieldset>
    );
  }

  return (
    <fieldset className="user-question-field" aria-label={showPrompt ? undefined : question.prompt}>
      {prompt}
      {description}
      <div className="question-options question-yes-no">
        <label className="question-option">
          <input type="radio" name={question.id} checked={value === true} onChange={() => onChange(true)} />
          <span>Yes</span>
        </label>
        <label className="question-option">
          <input type="radio" name={question.id} checked={value === false} onChange={() => onChange(false)} />
          <span>No</span>
        </label>
      </div>
    </fieldset>
  );
}

function getUserQuestionModeLabel(question: UserQuestion): string {
  switch (question.type) {
    case 'single-choice':
      return 'CHOOSE ONE';
    case 'multiple-choice':
      return 'CHOOSE ANY';
    case 'yes-no':
      return 'YES OR NO';
    case 'text':
      return 'YOUR ANSWER';
  }
}

function AskUserCard({
  request,
  answers,
  error,
  submitting,
  onAnswer,
  onSubmit,
}: {
  request: UserQuestionRequest;
  answers: Record<string, UserQuestionAnswerValue>;
  error: string;
  submitting: boolean;
  onAnswer: (questionId: string, value: UserQuestionAnswerValue) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const inlineContinue = request.questions.length === 1 && request.questions[0].type !== 'text';
  const modeLabel = request.questions.length === 1 ? getUserQuestionModeLabel(request.questions[0]) : 'A FEW QUESTIONS';

  return (
    <section className="ask-user-card" aria-label="Question from Chanakya" aria-live="polite">
      <form className="ask-user-form" onSubmit={onSubmit}>
        <div className="ask-user-header">
          <MessageCircle size={14} aria-hidden="true" />
          <strong>
            {request.questions.length === 1 ? request.questions[0].prompt : 'A few questions before I continue'}
          </strong>
          <span>{modeLabel}</span>
        </div>
        <div className={`ask-user-fields${inlineContinue ? ' has-inline-continue' : ''}`}>
          {request.questions.map((question) => (
            <UserQuestionField
              key={question.id}
              question={question}
              value={answers[question.id]}
              showPrompt={request.questions.length > 1}
              onChange={(value) => onAnswer(question.id, value)}
            />
          ))}
          {inlineContinue && (
            <button type="submit" className="question-submit" disabled={submitting}>
              {submitting ? 'Sending…' : 'Continue'}
            </button>
          )}
        </div>
        {error && (
          <p className="user-question-error" role="alert">
            {error}
          </p>
        )}
        {!inlineContinue && (
          <div className="ask-user-actions">
            <button type="submit" className="question-submit" disabled={submitting}>
              {submitting ? 'Sending…' : 'Continue'}
            </button>
          </div>
        )}
      </form>
    </section>
  );
}

function Welcome({ onConnect, onSuggestion }: { onConnect: () => void; onSuggestion: (prompt: string) => void }) {
  return (
    <div className="welcome">
      <div className="welcome-orb">
        <div className="orb-core">
          <Sparkles size={31} />
        </div>
        <span className="orb-glow" />
      </div>
      <div className="eyebrow">
        <span className="eyebrow-line" />A QUIETER KIND OF AI
        <span className="eyebrow-line" />
      </div>
      <h1>
        Good ideas start
        <br />
        with <span>a conversation.</span>
      </h1>
      <p className="welcome-copy">
        A thoughtful space to explore, create, and get things done.
        <br />
        What would you like to work on today?
      </p>
      <div className="suggestion-grid">
        {suggestions.map(({ title, detail, prompt, icon: Icon, tone }) => (
          <button className="suggestion" key={title} onClick={() => onSuggestion(prompt)}>
            <span className={`suggestion-icon ${tone}`}>
              <Icon size={16} />
            </span>
            <span>
              <strong>{title}</strong>
              <small>{detail}</small>
            </span>
            <ArrowUpRight size={15} />
          </button>
        ))}
      </div>
      <button className="connect-prompt" onClick={onConnect}>
        <span className="connect-icon">
          <Zap size={15} />
        </span>
        <span>
          First time here? <strong>Connect a model provider</strong> to get started.
        </span>
        <ArrowUpRight size={14} />
      </button>
    </div>
  );
}

function getApprovalHeading(approval: PendingApproval): string {
  if (approval.source === 'terminal') return 'Allow this command?';
  switch (approval.request.toolName) {
    case 'edit_file':
      return 'Allow this file edit?';
    case 'write_file':
      return 'Allow this file to be written?';
    case 'terminal':
      return 'Allow this command?';
    case 'install_mcp_server':
      return 'Allow MCP server installation?';
    default:
      return 'Allow this action?';
  }
}

function getApprovalDescription(approval: PendingApproval): string {
  if (approval.source === 'terminal') return 'Chanakya wants to run a command in this workspace.';
  switch (approval.request.toolName) {
    case 'edit_file':
      return 'Review the proposed change before it is applied.';
    case 'write_file':
      return 'Review the file before it is created or replaced.';
    case 'terminal':
      return 'Review the command before it runs in this workspace.';
    case 'install_mcp_server':
      return 'Installing an MCP server downloads and runs third-party software locally via STDIO. Review the server details before allowing.';
    default:
      return 'Review the details before this action runs.';
  }
}

function getApprovalPreview(approval: PendingApproval): ApprovalPreview {
  if (approval.source === 'terminal') {
    return {
      kind: 'command',
      command: approval.request.command,
      workingDirectory: approval.request.workingDirectory,
    };
  }

  const newline = approval.request.details.indexOf('\n');
  if (newline < 0) return { kind: 'generic', details: approval.request.details };

  let input: unknown;
  try {
    input = JSON.parse(approval.request.details.slice(newline + 1));
  } catch {
    return { kind: 'generic', details: approval.request.details };
  }
  if (!isRecord(input)) return { kind: 'generic', details: approval.request.details };

  const path = readString(input, 'path');
  if (approval.request.toolName === 'terminal') {
    const command = readString(input, 'command');
    return command ? { kind: 'command', command } : { kind: 'generic', details: approval.request.details };
  }
  if (approval.request.toolName === 'edit_file') {
    const before = readString(input, 'old_string');
    const after = readString(input, 'new_string');
    return path && before
      ? { kind: 'edit', path, before, after }
      : { kind: 'generic', details: approval.request.details };
  }
  if (approval.request.toolName === 'write_file') {
    const content = readString(input, 'content');
    return path && typeof input.content === 'string'
      ? { kind: 'write', path, content }
      : { kind: 'generic', details: approval.request.details };
  }
  return { kind: 'generic', details: approval.request.details };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value : '';
}

function ApprovalPreviewContent({ preview, toolName }: { preview: ApprovalPreview; toolName: string }) {
  if (preview.kind === 'command') {
    return (
      <div className="approval-preview">
        <div className="approval-resource">
          <Terminal size={13} aria-hidden="true" />
          <code>{toolName}</code>
        </div>
        {preview.workingDirectory && (
          <div className="approval-location">
            <span>Workspace</span>
            <code>{preview.workingDirectory}</code>
          </div>
        )}
        <details className="approval-review">
          <summary>Review command</summary>
          <pre>{preview.command}</pre>
        </details>
      </div>
    );
  }
  if (preview.kind === 'edit') {
    return (
      <div className="approval-preview">
        <div className="approval-resource">
          <FileText size={13} aria-hidden="true" />
          <code>{toolName}</code>
          <code>{preview.path}</code>
        </div>
        <details className="approval-review">
          <summary>Review changes</summary>
          <div className="approval-diff">
            <div>
              <span>Before</span>
              <pre>{preview.before}</pre>
            </div>
            <div>
              <span>After</span>
              <pre>{preview.after || '(empty)'}</pre>
            </div>
          </div>
        </details>
      </div>
    );
  }
  if (preview.kind === 'write') {
    return (
      <div className="approval-preview">
        <div className="approval-resource">
          <FileText size={13} aria-hidden="true" />
          <code>{toolName}</code>
          <code>{preview.path}</code>
        </div>
        <details className="approval-review">
          <summary>Review file contents</summary>
          <pre>{preview.content}</pre>
        </details>
      </div>
    );
  }
  return (
    <div className="approval-preview">
      <div className="approval-resource">
        <FileText size={13} aria-hidden="true" />
        <code>{toolName}</code>
      </div>
      <details className="approval-review">
        <summary>Review details</summary>
        <pre>{preview.details}</pre>
      </details>
    </div>
  );
}

function ToolApprovalCard({
  approval,
  preview,
  onDecision,
}: {
  approval: PendingApproval;
  preview: ApprovalPreview;
  onDecision: (decision: 'approve' | 'deny') => void;
}) {
  const toolName = approval.source === 'terminal' ? 'terminal' : approval.request.toolName;

  return (
    <section className="approval-card" role="region" aria-label="Action approval" aria-live="polite">
      <header className="approval-card-header">
        <div className="approval-card-title">
          <LockKeyhole size={15} aria-hidden="true" />
          <strong>{getApprovalHeading(approval)}</strong>
        </div>
        <span className="approval-required">ACTION REQUIRED</span>
      </header>
      <p className="approval-description">{getApprovalDescription(approval)}</p>
      <ApprovalPreviewContent preview={preview} toolName={toolName} />
      <footer className="approval-card-footer">
        <span className="approval-policy">ASK BEFORE ACTIONS</span>
        <div className="approval-card-actions">
          <button type="button" className="approval-deny" onClick={() => onDecision('deny')}>
            Deny
          </button>
          <button type="button" className="approval-approve" onClick={() => onDecision('approve')}>
            Allow once
          </button>
        </div>
      </footer>
    </section>
  );
}

function formatElapsedDuration(seconds: number): string {
  if (seconds === 0) return '<1s';
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return remainingSeconds ? `${minutes}m ${remainingSeconds}s` : `${minutes}m`;
}

function Message({
  message,
  messageId,
  conversationId,
  onOpenSettings,
  onReplayResponse,
  canReplayResponse,
  replayDisabled,
  replayingMessageId,
  approval,
  onApprovalDecision,
  userQuestion,
  userQuestionAnswers,
  userQuestionError,
  userQuestionSubmitting,
  onUserQuestionAnswer,
  onUserQuestionSubmit,
  onAgentModeSuggestionDecision,
}: {
  message: ChatMessage;
  messageId: string;
  conversationId: string;
  onOpenSettings: () => void;
  onReplayResponse: (messageId: string, content: string) => void;
  canReplayResponse: boolean;
  replayDisabled: boolean;
  replayingMessageId: string | null;
  approval?: PendingApproval;
  onApprovalDecision: (decision: 'approve' | 'deny') => void;
  userQuestion?: UserQuestionRequest;
  userQuestionAnswers: Record<string, UserQuestionAnswerValue>;
  userQuestionError: string;
  userQuestionSubmitting: boolean;
  onUserQuestionAnswer: (questionId: string, value: UserQuestionAnswerValue) => void;
  onUserQuestionSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onAgentModeSuggestionDecision: (decision: 'continue-in-agent' | 'stay-in-ask') => void;
}) {
  const [currentTime, setCurrentTime] = useState(Date.now());
  const hasActiveReasoning = message.reasoningSegments?.some((segment) => segment.status === 'thinking') ?? false;
  const hasRunningTool = message.toolActivities?.some((activity) => activity.status === 'running' || activity.status === 'awaiting-approval') ?? false;
  const isWorking = message.status === 'streaming' && !hasActiveReasoning && !hasRunningTool;
  const replaying = replayingMessageId === messageId;
  const agentModeSuggestion = getAgentModeSuggestionMessage(userQuestion, message.toolActivities);
  useEffect(() => {
    if (!hasActiveReasoning) return;
    const interval = window.setInterval(() => setCurrentTime(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [hasActiveReasoning]);

  if (message.role === 'user') {
    return (
      <article className="message-row user">
        <div className="message-content user-content">
          <div className="user-message-bubble">
            <div className="message-meta">
              You <span>· Just now</span>
            </div>
            {message.attachments && message.attachments.length > 0 && (
              <div className="message-attachments" aria-label="Attached documents">
                {message.attachments.map((file, index) => (
                  <span className="attachment-chip" key={`${file.name}-${index}`} title={file.name}>
                    <Paperclip size={12} />
                    <span>
                      {file.name}
                      {file.truncated ? ' · text truncated' : ''}
                    </span>
                  </span>
                ))}
              </div>
            )}
            {message.content && <MarkdownContent content={message.content} className="user-markdown" />}
          </div>
        </div>
      </article>
    );
  }

  return (
    <article className="message-row assistant">
      <div className="assistant-mark">
        <Sparkles size={17} />
      </div>
      <div className="message-content">
        <div className="message-meta">
          Chanakya
          {message.agentStage && (
            <span className={`agent-stage-label ${message.status ?? ''}`}>
              {getAgentStageLabel(message.agentStage, message.status)}
            </span>
          )}
          {message.modelInfo && (
            <span
              className="model-info-label"
              title={`Model: ${message.modelInfo.model}${message.modelInfo.routedVia ? ` · Routed via: ${message.modelInfo.routedVia}` : ''}`}
            >
              {message.modelInfo.routedVia ?? message.modelInfo.model}
            </span>
          )}
        </div>
        {message.reasoningSegments?.map((segment) => {
          const elapsedSeconds = Math.max(
            0,
            Math.floor(((segment.completedAt ?? currentTime) - segment.startedAt) / 1000),
          );
          const label =
            segment.status === 'thinking'
              ? `Thinking… ${formatElapsedDuration(elapsedSeconds)}`
              : `Thought for ${formatElapsedDuration(elapsedSeconds)}`;
          return segment.status === 'thinking' ? (
            <div className="thinking-summary streaming" key={segment.id}>
              <span className="thinking-indicator" aria-hidden="true" />
              <span>{label}</span>
            </div>
          ) : (
            <details className="thinking-summary complete" key={segment.id}>
              <summary>
                <span className="thinking-indicator" aria-hidden="true" />
                <span>{label}</span>
                <span className="thinking-chevron" aria-hidden="true">
                  ›
                </span>
              </summary>
              <p>{segment.text || 'Reasoning step finished.'}</p>
            </details>
          );
        })}
        {isWorking && <WorkingIndicator />}
        {message.content &&
          (message.mode === 'agent' ? (
            <section className="agent-summary">
              <div className="agent-summary-heading">
                <strong>Summary</strong>
                <div className="agent-work-stats">
                  {message.agentStartedAt !== undefined && message.agentCompletedAt !== undefined && (
                    <span>
                      Worked for{' '}
                      {formatElapsedDuration(
                        Math.max(0, Math.floor((message.agentCompletedAt - message.agentStartedAt) / 1000)),
                      )}
                    </span>
                  )}
                  {message.agentStepCount !== undefined && (
                    <span title="Completed model steps, including tool cycles">
                      {message.agentStepCount} {message.agentStepCount === 1 ? 'step' : 'steps'}
                    </span>
                  )}
                </div>
              </div>
              <MarkdownContent content={message.content} className="assistant-text" />
            </section>
          ) : (
            <MarkdownContent content={message.content} className="assistant-text" />
          ))}
        {message.content && message.status !== 'streaming' && (
          <div className="message-actions">
            <button
              type="button"
              className={`message-replay-button${replaying ? ' active' : ''}`}
              aria-label={replaying ? 'Stop replaying response' : 'Play response aloud'}
              aria-pressed={replaying}
              title={
                !canReplayResponse
                  ? 'Enable text-to-speech in Settings → Voice or provider settings to replay responses.'
                  : replayDisabled
                    ? 'Wait for the current response to finish'
                    : replaying
                      ? 'Stop replaying response'
                      : 'Play response aloud'
              }
              disabled={!canReplayResponse || replayDisabled}
              onClick={() => onReplayResponse(messageId, message.content)}
            >
              <Volume2 size={13} />
            </button>
          </div>
        )}
        {message.toolActivities?.map((activity) => {
          const file = getGeneratedFile(activity);
          if (file) return <GeneratedFileCard key={activity.toolCallId} file={file} />;
          const email = deriveEmailCardState(activity, message.emailCards?.[activity.toolCallId]);
          return email && message.id ? (
            <EmailCard
              key={`email-${activity.toolCallId}`}
              conversationId={conversationId}
              messageId={message.id}
              toolCallId={activity.toolCallId}
              state={email}
            />
          ) : null;
        })}
        {(() => {
          const todoItems = getTodoItemsFromActivities(message.toolActivities);
          return todoItems && todoItems.length > 0 ? <TodoChecklist key="todo-checklist" items={todoItems} /> : null;
        })()}
        {approval && (
          <ToolApprovalCard
            approval={approval}
            preview={getApprovalPreview(approval)}
            onDecision={onApprovalDecision}
          />
        )}
        {userQuestion &&
          (agentModeSuggestion ? (
            <AgentModeSuggestionCard
              message={agentModeSuggestion}
              error={userQuestionError}
              disabled={userQuestionSubmitting}
              onDecision={onAgentModeSuggestionDecision}
            />
          ) : (
            <AskUserCard
              request={userQuestion}
              answers={userQuestionAnswers}
              error={userQuestionError}
              submitting={userQuestionSubmitting}
              onAnswer={onUserQuestionAnswer}
              onSubmit={onUserQuestionSubmit}
            />
          ))}
        {message.status === 'error' && (
          <div className="message-error">
            <strong>Couldn&apos;t generate a response.</strong>
            <p>{message.error}</p>
            {message.error?.includes('model is selected') && (
              <button className="inline-settings" onClick={onOpenSettings}>
                <Settings size={14} /> Open settings
              </button>
            )}
          </div>
        )}
        {message.status === 'cancelled' && <div className="generation-cancelled">{message.error}</div>}
      </div>
    </article>
  );
}

function AgentModeSuggestionCard({
  message,
  error,
  disabled,
  onDecision,
}: {
  message: string;
  error: string;
  disabled: boolean;
  onDecision: (decision: 'continue-in-agent' | 'stay-in-ask') => void;
}) {
  return (
    <section className="agent-mode-suggestion" aria-label="Continue in Agent mode">
      <div className="agent-mode-suggestion-heading">
        <Sparkles size={15} />
        <strong>Chanakya thinks Agent mode fits this task</strong>
      </div>
      <p>{message}</p>
      <div className="agent-mode-suggestion-actions">
        <button type="button" disabled={disabled} onClick={() => onDecision('continue-in-agent')}>
          Continue in Agent mode
          <ChevronRight size={14} />
        </button>
        <button
          type="button"
          className="agent-mode-suggestion-stay"
          disabled={disabled}
          onClick={() => onDecision('stay-in-ask')}
        >
          Stay in Ask mode
        </button>
      </div>
      {error && <p className="agent-mode-suggestion-error">{error}</p>}
    </section>
  );
}

function getAgentModeSuggestionMessage(
  request: UserQuestionRequest | undefined,
  activities: ToolActivity[] | undefined,
): string | null {
  if (
    !request ||
    !activities?.some(
      (activity) =>
        activity.toolCallId === request.requestId &&
        activity.toolName === 'suggest_agent_mode' &&
        activity.status === 'running',
    )
  ) {
    return null;
  }

  const question = request?.questions.find((item) => item.id === AGENT_MODE_SUGGESTION_QUESTION_ID);
  return question?.type === 'single-choice' ? question.prompt : null;
}

function GeneratedFileCard({ file }: { file: GeneratedFileInput }) {
  const [error, setError] = useState('');

  function downloadFile() {
    try {
      const url = URL.createObjectURL(new Blob([file.content], { type: file.contentType }));
      const link = document.createElement('a');
      link.href = url;
      link.download = file.filename;
      link.style.display = 'none';
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      setError('');
    } catch (downloadError) {
      setError(getErrorMessage(downloadError));
    }
  }

  return (
    <section className="generated-file-card" aria-label="Generated file">
      <FileText size={17} />
      <div className="generated-file-copy">
        <strong title={file.filename}>{file.filename}</strong>
        <small>{formatByteCount(file.content)} · Ready to download</small>
        {error && <small className="generated-file-error">{error}</small>}
      </div>
      <button type="button" onClick={downloadFile}>
        <Download size={14} />
        Download
      </button>
    </section>
  );
}

function getGeneratedFile(activity: ToolActivity): GeneratedFileInput | null {
  if (activity.toolName !== 'create_downloadable_file' || activity.status !== 'complete') {
    return null;
  }

  try {
    const input: unknown = JSON.parse(activity.input);
    const parsed = generatedFileInputSchema.safeParse(input);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function RunMonitor({
  message,
  isRunning,
  isPaused,
  provider,
  conversationModel,
  onOpenSettings,
}: {
  message: ChatMessage | undefined;
  isRunning: boolean;
  isPaused: boolean;
  provider: Provider | undefined;
  conversationModel: string | null | undefined;
  onOpenSettings: () => void;
}) {
  const activities = message?.toolActivities ?? [];
  const [selectedActivityId, setSelectedActivityId] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(Date.now());
  useEffect(() => {
    if (!isRunning) return;
    const timer = window.setInterval(() => setCurrentTime(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isRunning]);
  const status = isPaused
    ? 'PAUSED'
    : isRunning
      ? 'RUNNING'
      : message?.status === 'error'
        ? 'ERROR'
        : message?.status === 'cancelled'
          ? 'STOPPED'
          : message?.status === 'complete'
            ? 'COMPLETE'
            : 'IDLE';
  const model = message?.modelInfo?.model ?? conversationModel ?? provider?.model;
  const providerName = message?.modelInfo?.routedVia ?? provider?.name;
  const selectedActivity =
    activities.find((activity) => activity.toolCallId === selectedActivityId) ??
    activities.find((activity) => activity.status === 'awaiting-approval' || activity.status === 'running') ??
    activities.at(-1);
  const runStatus = status === 'COMPLETE' ? 'DONE' : status === 'IDLE' ? 'QUEUED' : status;

  return (
    <aside className="run-monitor" aria-label="Run monitor">
      <header className="run-monitor-header">
        <h2>Run monitor</h2>
        <span className={`run-monitor-state ${status.toLowerCase()}`}>{status}</span>
      </header>
      <div className="run-monitor-context">
        <span>RUN TIMELINE</span>
        {message?.agentStartedAt && (
          <span>
            {formatElapsedDuration(
              Math.max(0, Math.floor(((message.agentCompletedAt ?? currentTime) - message.agentStartedAt) / 1000)),
            )}
          </span>
        )}
      </div>
      <section className="run-monitor-model" aria-label="Model information">
        <div>
          <span>Provider</span>
          <strong>{providerName ?? 'Not selected'}</strong>
        </div>
        <div>
          <span>Model</span>
          <strong>{model ?? 'Choose a model'}</strong>
        </div>
        {!provider && (
          <button type="button" onClick={onOpenSettings}>
            Configure a provider
          </button>
        )}
      </section>
      <div className="run-monitor-section-label">EXECUTION TIMELINE</div>
      {message?.mode === 'agent' || activities.length > 0 ? (
        <section className="run-timeline-list" aria-label="Run timeline">
          {message?.mode === 'agent' && (
            <div className={`run-timeline-row ${runStatus.toLowerCase()}`}>
              <span className="run-timeline-icon">
                <Sparkles size={13} />
              </span>
              <span className="run-timeline-copy">
                <strong>Agent task</strong>
                <small>
                  {message.agentStepCount
                    ? `${message.agentStepCount} model steps completed`
                    : message.agentStage === 'executing'
                      ? 'Executing the request'
                      : 'Preparing response'}
                </small>
              </span>
              <span className={`run-timeline-status ${runStatus.toLowerCase()}`}>{runStatus}</span>
            </div>
          )}
          {activities.map((activity) => (
            <button
              type="button"
              className={`run-timeline-row ${activity.status}${selectedActivity?.toolCallId === activity.toolCallId ? ' selected' : ''}`}
              key={activity.toolCallId}
              aria-pressed={selectedActivity?.toolCallId === activity.toolCallId}
              onClick={() => setSelectedActivityId(activity.toolCallId)}
            >
              <span className={`run-timeline-icon ${activity.status}`}>{getToolActivityIcon(activity.toolName)}</span>
              <span className="run-timeline-copy">
                <strong>{getToolActivityTitle(activity)}</strong>
                <small>{getToolActivitySubtitle(activity)}</small>
              </span>
              <span className={`run-timeline-status ${activity.status}`} title={getToolStatusLabel(activity.status)}>
                {getToolStatusIcon(activity.status)}
                {getToolStatusLabel(activity.status)}
              </span>
            </button>
          ))}
          {selectedActivity && (
            <section className="run-timeline-detail">
              <div className="run-timeline-detail-label">
                {selectedActivity.toolName.replaceAll('_', ' ').toUpperCase()} / INPUT
              </div>
              <pre>{getToolActivityInputSummary(selectedActivity)}</pre>
              <div className="run-timeline-detail-label">OUTPUT</div>
              <pre>
                {selectedActivity.output ??
                  (selectedActivity.status === 'awaiting-approval'
                    ? 'Not run · approval pending'
                    : selectedActivity.status === 'running'
                      ? 'Waiting for tool result'
                      : selectedActivity.status === 'error'
                        ? 'Tool failed · see error details'
                        : 'No output returned')}
              </pre>
              {selectedActivity.error && <p className="run-timeline-error">{selectedActivity.error}</p>}
            </section>
          )}
        </section>
      ) : (
        <div className="run-monitor-empty">
          <Sparkles size={17} />
          <p>{message ? 'No tool calls in this run.' : 'Agent tool calls will appear here as they run.'}</p>
        </div>
      )}
    </aside>
  );
}

function MarkdownContent({ content, className }: { content: string; className: string }) {
  // Normalize line endings and blank-line runs before handing the text to
  // markdown. Models sometimes emit Windows line endings, blank lines padded
  // with spaces, or long runs of newlines; those render as oversized gaps.
  // Keep single blank lines (meaningful for paragraphs/lists) and collapse
  // only runs of two or more blank lines into one paragraph break.
  const normalizedContent = content
    // Fix "1.\nTitle" breaking onto the next line
    .replace(/^(\d+\.)\s*\n+/gm, '$1 ')
    // Collapse 3+ newlines into standard double newlines
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return (
    <div className={`markdown-content ${className}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{normalizedContent}</ReactMarkdown>
    </div>
  );
}

function getAgentStageLabel(stage: AgentStage, status: ChatMessage['status']): string {
  if (status === 'complete') return stage === 'summarizing' ? 'Done · summarized' : 'Done';
  if (status === 'error') return 'Stopped';
  if (status === 'cancelled') return 'Cancelled';
  switch (stage) {
    case 'planning':
      return 'Planning';
    case 'executing':
      return 'Working';
    case 'summarizing':
      return 'Summarizing';
  }
}

function getToolActivityTitle(activity: NonNullable<ChatMessage['toolActivities']>[number]): string {
  if (activity.toolName === 'use_skill') {
    const skillId = getToolActivityRecord(activity.input)?.skill_id;
    return `Using skill${typeof skillId === 'string' ? `: ${skillId}` : ''}`;
  }
  const skillScriptName = getSkillScriptName(activity);
  if (skillScriptName) return `Run skill script: ${skillScriptName}`;

  const target = getToolActivityParameter(activity.input);
  const fileTool = ['read_file', 'edit_file', 'write_file', 'list_files', 'create_downloadable_file'].includes(
    activity.toolName,
  );
  const shortTarget = target
    ? fileTool
      ? target
          .split(/[\\/]/)
          .at(-1)
          ?.replace(/\.[^.]+$/, '')
          .replaceAll(/[-_]/g, ' ')
      : target.replace(/\s+/g, ' ').slice(0, 60)
    : '';
  switch (activity.toolName) {
    case 'search_web':
      return shortTarget ? `Search ${shortTarget}` : 'Search the web';
    case 'read_file':
      return `Read ${shortTarget || 'file'}`;
    case 'edit_file':
      return `Edit ${shortTarget || 'file'}`;
    case 'write_file':
      return `Write ${shortTarget || 'file'}`;
    case 'create_downloadable_file':
      return `Create ${shortTarget || 'download'}`;
    case 'list_files':
      return shortTarget ? `Review ${shortTarget}` : 'Review files';
    case 'get_environment':
      return 'Check environment';
    case 'manage_todo':
      return 'Update checklist';
    case 'terminal':
      return 'Run command';
    case 'find_mcp_server':
      return shortTarget ? `Find MCP server: ${shortTarget}` : 'Find MCP server';
    case 'install_mcp_server':
      return shortTarget ? `Install MCP server: ${shortTarget}` : 'Install MCP server';
    default:
      return activity.toolName.replaceAll('_', ' ');
  }
}

function getToolActivitySubtitle(activity: NonNullable<ChatMessage['toolActivities']>[number]): string {
  if (activity.toolName === 'use_skill' && activity.output) {
    const output = parseToolActivityJson(activity.output);
    if (Array.isArray(output?.scripts) && output.scripts.length) {
      const names = output.scripts
        .filter((script): script is string => typeof script === 'string')
        .map((script) => script.split(/[\\/]/).at(-1))
        .filter((name): name is string => Boolean(name));
      if (names.length) return `Scripts available: ${names.slice(0, 3).join(', ')}`;
    }
    return 'Skill instructions loaded';
  }
  if (getSkillScriptName(activity)) return 'Skill helper script';
  if (activity.toolName === 'suggest_agent_mode' && activity.status === 'running') {
    return 'Waiting for your choice';
  }
  if (activity.status === 'awaiting-approval') return 'Waiting for permission';
  if (activity.status === 'running') return 'Action in progress';
  if (activity.status === 'error') return 'Action failed';
  if (activity.output) return `${activity.toolName} · ${formatByteCount(activity.output)}`;
  return activity.toolName;
}

function getToolActivityInputSummary(activity: NonNullable<ChatMessage['toolActivities']>[number]): string {
  const parameter = getToolActivityParameter(activity.input);
  return parameter || activity.input || 'No input provided';
}

function getToolActivityParameter(input: string): string {
  try {
    const parsed: unknown = JSON.parse(input);
    if (!isRecord(parsed)) return input;
    for (const key of [
      'path',
      'filePath',
      'filename',
      'command',
      'query',
      'url',
      'directory',
      'pattern',
      'skill_id',
      'server_name',
    ]) {
      const value = parsed[key];
      if (typeof value === 'string') return value;
    }
  } catch {
    return input;
  }
  return input;
}

function getToolActivityRecord(input: string): Record<string, unknown> | null {
  const parsed = parseToolActivityJson(input);
  return parsed && !Array.isArray(parsed) ? parsed : null;
}

function parseToolActivityJson(input: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(input);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function getSkillScriptName(activity: NonNullable<ChatMessage['toolActivities']>[number]): string | null {
  if (activity.toolName !== 'terminal') return null;
  const command = getToolActivityRecord(activity.input)?.command;
  if (typeof command !== 'string') return null;

  const tokens = command.match(/"[^"]*"|'[^']*'|[^\s]+/g) ?? [];
  for (const token of tokens) {
    const candidate = token.replace(/^["']|["']$/g, '').replace(/[),;]+$/, '');
    const match = /(?:^|[\\/])skills[\\/]([a-z0-9-]+)[\\/]scripts[\\/](.+)$/i.exec(candidate);
    const scriptName = match?.[2]
      .split(/[\\/]/)
      .at(-1)
      ?.replace(/[),;]+$/, '');
    if (scriptName) return scriptName;
  }
  return null;
}

function formatByteCount(value: string): string {
  const bytes = new TextEncoder().encode(value).length;
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

function getToolActivityIcon(toolName: string) {
  switch (toolName) {
    case 'search_web':
      return <Globe size={12} />;
    case 'read_file':
      return <FileText size={12} />;
    case 'use_skill':
      return <Sparkles size={12} />;
    case 'write_file':
    case 'edit_file':
      return <Save size={12} />;
    case 'create_downloadable_file':
      return <FileText size={12} />;
    case 'list_files':
      return <List size={12} />;
    case 'terminal':
      return <Terminal size={12} />;
    case 'manage_todo':
      return <CheckCircle size={12} />;
    default:
      return <Sparkles size={12} />;
  }
}

function getToolStatusIcon(status: string) {
  switch (status) {
    case 'complete':
      return <CheckCircle size={10} />;
    case 'error':
      return <AlertCircle size={10} />;
    case 'running':
    case 'awaiting-approval':
    default:
      return <Play size={10} />;
  }
}

function getToolStatusLabel(status: NonNullable<ChatMessage['toolActivities']>[number]['status']): string {
  switch (status) {
    case 'complete':
      return 'DONE';
    case 'error':
      return 'ERROR';
    case 'running':
      return 'RUNNING';
    case 'awaiting-approval':
      return 'PAUSED';
    default:
      return status;
  }
}

function getTodoItemsFromActivities(activities: ToolActivity[] | undefined): Array<{ id: string; title: string; completed: boolean }> | null {
  if (!activities) return null;
  const latestTodoActivity = activities
    .filter((a) => a.toolName === 'manage_todo' && a.status === 'complete')
    .at(-1);
  if (!latestTodoActivity || !latestTodoActivity.output) return null;
  try {
    const parsed = JSON.parse(latestTodoActivity.output);
    if (parsed?.items && Array.isArray(parsed.items)) {
      return parsed.items;
    }
  } catch {
    return null;
  }
  return null;
}

function TodoChecklist({ items }: { items: Array<{ id: string; title: string; completed: boolean }> }) {
  const completedCount = items.filter((item) => item.completed).length;
  const totalCount = items.length;
  
  return (
    <section className="todo-checklist" aria-label="Task checklist">
      <div className="todo-checklist-header">
        <List size={14} />
        <strong>Task checklist</strong>
        <span className="todo-progress">{completedCount}/{totalCount}</span>
      </div>
      <ul className="todo-items">
        {items.map((item) => (
          <li key={item.id} className={`todo-item ${item.completed ? 'completed' : ''}`}>
            <span className="todo-checkbox">
              {item.completed ? <Check size={12} /> : <Circle size={12} />}
            </span>
            <span className="todo-title">{item.title}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function WorkingIndicator() {
  return (
    <div className="working-indicator" aria-label="Working">
      <div className="working-spinner">
        <div className="spinner-dot" />
        <div className="spinner-dot" />
        <div className="spinner-dot" />
      </div>
      <span>Working on it…</span>
    </div>
  );
}

function SettingsScreen({
  activeTab,
  settings,
  searchSettings,
  voiceSettings,
  accentColor,
  theme,
  reduceMotion,
  loading,
  error,
  onClose,
  onSelectTab,
  onThemeChange,
  onToggleReduceMotion,
  onSettingsChange,
  onSearchSettingsChange,
  onVoiceSettingsChange,
  onAccentColorChange,
  onSelectProvider,
}: {
  activeTab: SettingsTab;
  settings: ProviderSettings;
  searchSettings: SearchProviderSettings;
  voiceSettings: LocalSpeechSettings;
  accentColor: string;
  theme: 'dark' | 'light';
  reduceMotion: boolean;
  loading: boolean;
  error: string;
  onClose: () => void;
  onSelectTab: (tab: SettingsTab) => void;
  onThemeChange: (theme: 'dark' | 'light') => void;
  onToggleReduceMotion: () => void;
  onSettingsChange: (settings: ProviderSettings) => void;
  onSearchSettingsChange: (settings: SearchProviderSettings) => void;
  onVoiceSettingsChange: (settings: LocalSpeechSettings) => void;
  onAccentColorChange: (color: string) => void;
  onSelectProvider: (providerId: string) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [editingProvider, setEditingProvider] = useState<Provider | null>(null);
  const [saving, setSaving] = useState(false);
  const [savingVoice, setSavingVoice] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState<string | null>(null);
  const [testingSpeech, setTestingSpeech] = useState<string | null>(null);
  const [speechTestResults, setSpeechTestResults] = useState<Record<string, SpeechConnectionTestResult>>({});
  const [actionError, setActionError] = useState('');

  async function saveProvider(input: SaveProviderInput) {
    setSaving(true);
    setActionError('');
    try {
      onSettingsChange(await window.chanakya.providers.save(input));
      setCreating(false);
      setEditingProvider(null);
    } catch (saveError) {
      setActionError(getErrorMessage(saveError));
    } finally {
      setSaving(false);
    }
  }

  async function saveSearchProvider(input: SaveSearchProviderInput) {
    setSaving(true);
    setActionError('');
    try {
      onSearchSettingsChange(await window.chanakya.searchProvider.save(input));
    } catch (saveError) {
      setActionError(getErrorMessage(saveError));
    } finally {
      setSaving(false);
    }
  }

  async function saveVoiceSettings(input: LocalSpeechSettings) {
    setSavingVoice(true);
    setActionError('');
    try {
      onVoiceSettingsChange(await window.chanakya.voice.saveLocalSettings(input));
    } catch (saveError) {
      setActionError(getErrorMessage(saveError));
    } finally {
      setSavingVoice(false);
    }
  }

  async function removeProvider(providerId: string) {
    setActionError('');
    try {
      onSettingsChange(await window.chanakya.providers.delete(providerId));
    } catch (removeError) {
      setActionError(getErrorMessage(removeError));
    }
  }

  async function refreshModels(provider: Provider) {
    setActionError('');
    setRefreshingModels(provider.id);
    try {
      await window.chanakya.providers.listModels({
        providerId: provider.id,
        kind: provider.kind,
        allowPrivateNetwork: provider.allowPrivateNetwork,
      });
      onSettingsChange(await window.chanakya.providers.list());
    } catch (refreshError) {
      setActionError(getErrorMessage(refreshError));
    } finally {
      setRefreshingModels(null);
    }
  }

  async function updateEnabled(provider: Provider, enabled: boolean) {
    setActionError('');
    try {
      onSettingsChange(await window.chanakya.providers.setEnabled(provider.id, enabled));
    } catch (updateError) {
      setActionError(getErrorMessage(updateError));
    }
  }

  async function testProviderSpeech(provider: Provider, capability: SpeechCapabilityKey) {
    const key = `${provider.id}:${capability}`;
    const config = capability === 'speech-to-text' ? provider.capabilities.speechToText : provider.capabilities.textToSpeech;
    setActionError('');
    setTestingSpeech(key);
    try {
      const result = await window.chanakya.providers.testSpeechCapability({
        providerId: provider.id,
        capability,
        kind: provider.kind,
        ...(provider.kind === 'custom' && provider.baseUrl ? { baseUrl: provider.baseUrl } : {}),
        allowPrivateNetwork: provider.allowPrivateNetwork,
        enabled: config.enabled,
        model: config.model,
        ...(config.endpoint ? { endpoint: config.endpoint } : {}),
        parameters: config.parameters,
      });
      setSpeechTestResults((current) => ({ ...current, [key]: result }));
    } catch (testError) {
      setSpeechTestResults((current) => ({
        ...current,
        [key]: { capability, ok: false, message: getErrorMessage(testError) },
      }));
    } finally {
      setTestingSpeech(null);
    }
  }

  const tabs: {
    id: SettingsTab;
    label: string;
    icon: typeof Palette;
  }[] = [
    { id: 'appearance', label: 'Appearance', icon: Palette },
    { id: 'voice', label: 'Voice', icon: AudioLines },
    { id: 'providers', label: 'Providers & search', icon: KeyRound },
    { id: 'memory', label: 'Local memory', icon: Database },
    { id: 'skills', label: 'Skills marketplace', icon: Grid2X2 },
    { id: 'mcp', label: 'MCP marketplace', icon: Plug },
    { id: 'google', label: 'Google account', icon: Globe },
  ];
  const pageInfo: Record<SettingsTab, { number: string; description: string }> = {
    appearance: {
      number: '01',
      description: 'Make Chanakya feel at home on your desktop.',
    },
    voice: {
      number: '02',
      description: 'Choose the bundled local voice used for speaking replies.',
    },
    providers: {
      number: '03',
      description: 'Configure model access and the web source used in conversations.',
    },
    memory: {
      number: '04',
      description: 'Manage the preferences, facts, and decisions Chanakya remembers.',
    },
    skills: {
      number: '05',
      description: 'Add and manage skills available to your assistant.',
    },
    mcp: {
      number: '06',
      description: 'Discover and install local STDIO servers from the official MCP Registry.',
    },
    google: {
      number: '07',
      description: 'Sign in with Google and connect official Workspace MCP services.',
    },
  };
  const selectedVoicePreset = findLocalSpeechVoice(voiceSettings.voice);
  const englishVoicePresets = LOCAL_SPEECH_VOICE_PRESETS.filter((preset) =>
    preset.accent.endsWith('English'),
  );

  return (
    <section className="settings-screen" aria-labelledby="settings-heading">
      <header className="settings-topbar">
        <div className="settings-brand">
          <span className="brand-mark">
            <Sparkles size={17} />
          </span>
          <strong>Chanakya AI</strong>
          <span className="settings-breadcrumb-divider">/</span>
          <span>Settings</span>
        </div>
        <div className="settings-topbar-actions">
          <span className="workspace-badge">
            <span className="state-dot" />
            Local workspace
          </span>
          <button className="settings-theme-button" onClick={() => onThemeChange(theme === 'dark' ? 'light' : 'dark')}>
            {theme === 'dark' ? <Moon size={14} /> : <Sun size={14} />}
            {theme === 'dark' ? 'Dark' : 'Light'}
          </button>
          <button
            className="icon-button settings-window-close"
            onClick={onClose}
            aria-label="Back to workspace"
            title="Back to workspace"
          >
            <X size={16} />
          </button>
        </div>
      </header>
      <div className="settings-layout">
        <aside className="settings-sidebar">
          <button className="settings-back-button" onClick={onClose}>
            <ArrowLeft size={15} />
            Back to workspace
          </button>
          <div className="settings-nav-label">PREFERENCES</div>
          <nav className="settings-navigation" aria-label="Settings sections">
            {tabs.map(({ id, label, icon: Icon }) => (
              <button
                className={`settings-nav-item${activeTab === id ? ' active' : ''}`}
                key={id}
                onClick={() => onSelectTab(id)}
              >
                <Icon size={15} />
                <span>{label}</span>
              </button>
            ))}
          </nav>
          <div className="settings-sidebar-footer">
            <span className="local-dot" />
            Stored on this device
          </div>
        </aside>
        <main className="settings-main">
          <header className="settings-page-heading">
            <div className="settings-page-copy">
              <span className="settings-page-kicker">
                {pageInfo[activeTab].number} <span>/</span> PREFERENCES
              </span>
              <h1 id="settings-heading">{tabs.find((tab) => tab.id === activeTab)?.label}</h1>
              <p>{pageInfo[activeTab].description}</p>
            </div>
            {activeTab === 'providers' && (
              <button
                className="provider-connect add-provider"
                onClick={() => {
                  setActionError('');
                  setEditingProvider(null);
                  setCreating(true);
                }}
              >
                <Plus size={14} /> Add provider
              </button>
            )}
          </header>
          <div className="settings-content">
            {activeTab === 'providers' && (
              <div className="providers-settings-grid">
                <section className="settings-section">
                  <div className="settings-intro">
                    <div>
                      <h3>Provider configurations</h3>
                      <p>
                        API keys are encrypted with your operating system&apos;s secure credential storage. Saved keys
                        are never sent back to the UI. Models are loaded from each provider&apos;s API so you can pick
                        one in chat.
                      </p>
                    </div>
                  </div>
                  {(error || actionError) && <div className="settings-error">{actionError || error}</div>}
                  {loading ? (
                    <div className="settings-loading">Loading providers…</div>
                  ) : settings.providers.length === 0 && !creating ? (
                    <div className="provider-empty">
                      <Sparkles size={18} />
                      <strong>No providers configured</strong>
                      <span>Add a provider to choose a model.</span>
                    </div>
                  ) : (
                    <div className="provider-list">
                      {settings.providers.map((provider) => (
                        <div className="provider-card" key={provider.id}>
                          <div className="provider-card-main">
                            <span className={`provider-logo ${provider.kind}`}>
                              {providerKinds.find((item) => item.kind === provider.kind)?.name.slice(0, 1) ?? 'P'}
                            </span>
                            <span className="provider-info">
                              <strong>{provider.name}</strong>
                              <small>
                                {provider.model}
                                {provider.models.length > 0
                                  ? ` · ${provider.models.length} models`
                                  : ''}
                                {provider.capabilities.speechToText.enabled ? ' · STT' : ''}
                                {provider.capabilities.textToSpeech.enabled ? ' · TTS' : ''}
                              </small>
                            </span>
                            <span className="provider-status">
                              {!provider.enabled ? 'Disabled' : provider.hasApiKey ? 'Key saved' : 'No API key'}
                            </span>
                          </div>
                          <div className="provider-actions">
                            <button
                              className="provider-action"
                              onClick={() => onSelectProvider(provider.id)}
                              disabled={!provider.enabled || settings.selectedProviderId === provider.id}
                            >
                              {settings.selectedProviderId === provider.id ? 'Selected' : 'Use model'}
                            </button>
                            <button
                              className="provider-action"
                              onClick={() => void refreshModels(provider)}
                              disabled={refreshingModels === provider.id}
                            >
                              {refreshingModels === provider.id ? 'Loading…' : 'Refresh models'}
                            </button>
                            <button
                              className="provider-action"
                              onClick={() => {
                                setActionError('');
                                setCreating(false);
                                setEditingProvider(provider);
                              }}
                            >
                              Edit
                            </button>
                            <button
                              className="provider-action"
                              onClick={() => void updateEnabled(provider, !provider.enabled)}
                            >
                              {provider.enabled ? 'Disable' : 'Enable'}
                            </button>
                            <button className="provider-action danger" onClick={() => void removeProvider(provider.id)}>
                              Remove
                            </button>
                          </div>
                          <div className="provider-speech-capabilities">
                            {(['speech-to-text', 'text-to-speech'] as const).map((capability) => {
                              const config =
                                capability === 'speech-to-text'
                                  ? provider.capabilities.speechToText
                                  : provider.capabilities.textToSpeech;
                              const key = `${provider.id}:${capability}`;
                              const result = speechTestResults[key];
                              const label = capability === 'speech-to-text' ? 'Speech-to-text' : 'Text-to-speech';
                              return (
                                <div className="provider-speech-row" key={capability}>
                                  <span className="provider-speech-label">{label}</span>
                                  {config.enabled ? (
                                    <>
                                      <code className="provider-speech-model">{config.model}</code>
                                      <button
                                        type="button"
                                        className="provider-action"
                                        onClick={() => void testProviderSpeech(provider, capability)}
                                        disabled={testingSpeech === key}
                                      >
                                        {testingSpeech === key ? 'Testing…' : 'Test'}
                                      </button>
                                    </>
                                  ) : (
                                    <span className="provider-speech-unavailable">
                                      Not enabled · chat model is not used
                                    </span>
                                  )}
                                  {result && (
                                    <span className={`speech-test-result ${result.ok ? 'ok' : 'error'}`}>
                                      {result.message}
                                    </span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {(creating || editingProvider) && (
                    <ProviderForm
                      provider={editingProvider ?? undefined}
                      saving={saving}
                      error={actionError}
                      onCancel={() => {
                        setCreating(false);
                        setEditingProvider(null);
                        setActionError('');
                      }}
                      onSave={saveProvider}
                    />
                  )}
                </section>
                <section className="settings-section">
                  <div className="settings-intro">
                    <div>
                      <h3>Web search</h3>
                      <p>Connect an HTTP search endpoint. Custom headers are encrypted and never returned to the UI.</p>
                    </div>
                  </div>
                  {error && <div className="settings-error">{error}</div>}
                  {loading ? (
                    <div className="settings-loading">Loading search settings…</div>
                  ) : (
                    <SearchProviderForm
                      settings={searchSettings}
                      saving={saving}
                      error={actionError}
                      onSave={saveSearchProvider}
                    />
                  )}
                </section>
              </div>
            )}
            {activeTab === 'appearance' && (
              <section className="settings-section">
                <div className="appearance-grid">
                  <section className="settings-card theme-card">
                    <div className="settings-card-heading">
                      <h2>Theme</h2>
                      <p>Choose a light or dark workspace.</p>
                    </div>
                    <div className="theme-options">
                      {(['light', 'dark'] as const).map((option) => (
                        <button
                          key={option}
                          className={`theme-option ${option}${theme === option ? ' selected' : ''}`}
                          aria-pressed={theme === option}
                          onClick={() => onThemeChange(option)}
                        >
                          <span className="theme-preview">
                            <span className="theme-preview-sidebar" />
                            <span className="theme-preview-content">
                              <span />
                              <span />
                              <span />
                            </span>
                          </span>
                          <span className="theme-option-label">
                            {option === 'light' ? <Sun size={13} /> : <Moon size={13} />}
                            {option[0].toUpperCase() + option.slice(1)}
                            {theme === option && <Check size={13} />}
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                  <section className="settings-card accent-card">
                    <div className="settings-card-heading">
                      <h2>Accent color</h2>
                      <p>Used for key actions, selected states, and focus.</p>
                    </div>
                    <div className="accent-presets" aria-label="Accent color presets">
                      {ACCENT_PRESETS.map((preset) => (
                        <button
                          className="accent-preset"
                          key={preset.name}
                          type="button"
                          aria-label={`${preset.name} accent`}
                          aria-pressed={accentColor === preset.color}
                          onClick={() => onAccentColorChange(preset.color)}
                        >
                          <span className="accent-swatch" style={{ backgroundColor: preset.color }}>
                            {accentColor === preset.color && <Check size={15} />}
                          </span>
                          {preset.name}
                        </button>
                      ))}
                    </div>
                    <label className="accent-custom">
                      <span>Custom color</span>
                      <input
                        type="color"
                        value={accentColor}
                        onChange={(event) => onAccentColorChange(event.target.value)}
                        aria-label="Choose custom accent color"
                      />
                    </label>
                    <div className="accent-preview">
                      <span>Primary action</span>
                      <span>Selected</span>
                    </div>
                  </section>
                  <section className="settings-card reduce-motion-card">
                    <div>
                      <h2>Reduce motion</h2>
                      <p>Follows the system preference by default.</p>
                    </div>
                    <button
                      className={`settings-switch${reduceMotion ? ' enabled' : ''}`}
                      role="switch"
                      aria-checked={reduceMotion}
                      aria-label="Reduce motion"
                      onClick={onToggleReduceMotion}
                    >
                      <span />
                    </button>
                    <div className="motion-details">
                      <span>180 ms</span> Mode switch
                      <span>200 ms</span> Panel and approval transitions
                      <span>150 ms</span> Control feedback
                    </div>
                  </section>
                </div>
              </section>
            )}
            {activeTab === 'voice' && (
              <section className="settings-section">
                <div className="settings-intro">
                  <div>
                    <h3>Local speech</h3>
                    <p>
                      Speech recognition and spoken replies run on this device with the bundled
                      Moonshine and Kokoro models. No model download or network connection is needed.
                    </p>
                  </div>
                </div>
                {(error || actionError) && <div className="settings-error">{actionError || error}</div>}
                <section className="settings-card voice-settings-card">
                  <div className="settings-card-heading">
                    <h2>Voice preset</h2>
                    <p>
                      Pick the voice Chanakya uses for spoken replies. The default is Michael
                      (American English, male).
                    </p>
                  </div>
                  <label className="settings-field voice-preset-field">
                    <span>Voice preset</span>
                    <select
                      value={voiceSettings.voice}
                      disabled={!voiceSettings.enabled || savingVoice}
                      onChange={(event) =>
                        void saveVoiceSettings({
                          ...voiceSettings,
                          voice: event.target.value as LocalSpeechSettings['voice'],
                        })
                      }
                    >
                      {englishVoicePresets.map((preset) => (
                        <option key={preset.id} value={preset.id}>
                          {preset.name} — {preset.accent} · {preset.gender}
                        </option>
                      ))}
                    </select>
                  </label>
                  {selectedVoicePreset && (
                    <div className="voice-preset-summary">
                      <strong>{selectedVoicePreset.name}</strong>
                      <span>
                        {selectedVoicePreset.accent} · {selectedVoicePreset.gender} ·{' '}
                        <code>{selectedVoicePreset.id}</code>
                      </span>
                    </div>
                  )}
                  <label className="private-network-option enabled-option">
                    <input
                      type="checkbox"
                      checked={voiceSettings.enabled}
                      disabled={savingVoice}
                      onChange={(event) =>
                        void saveVoiceSettings({
                          ...voiceSettings,
                          enabled: event.target.checked,
                        })
                      }
                    />
                    <span>Use bundled local speech for listening and spoken replies</span>
                  </label>
                  <p className="voice-settings-hint">
                    {voiceSettings.enabled
                      ? 'Local speech is active. Disable it to fall back to the speech capabilities configured on your selected provider.'
                      : 'Local speech is off. Voice input and spoken replies use the selected provider’s speech capabilities when enabled.'}
                  </p>
                </section>
              </section>
            )}
            {activeTab === 'memory' && <MemorySettingsPanel />}
            {activeTab === 'skills' && <SkillsSettingsPanel />}
            {activeTab === 'mcp' && <McpMarketplaceSettingsPanel />}
            {activeTab === 'google' && <GoogleSettingsPanel />}
          </div>
        </main>
      </div>
    </section>
  );
}

function MemorySettingsPanel() {
  const [memories, setMemories] = useState<MemoryRecord[]>([]);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<MemoryListInput['scope']>('all');
  const [projectId, setProjectId] = useState('');
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [draft, setDraft] = useState<MemoryDraft | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    window.chanakya.memory
      .list({ scope: 'all', limit: 200 })
      .then((result) => {
        if (active) {
          setMemories(result);
          setProjectIds([
            ...new Set(result.map((memory) => memory.projectId).filter((id): id is string => Boolean(id))),
          ]);
        }
      })
      .catch((loadError: unknown) => {
        if (active) setError(getErrorMessage(loadError));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function loadMemories(queryValue = query, scopeValue = scope, projectValue = projectId) {
    setLoading(true);
    setError('');
    setNotice('');
    if (scopeValue === 'project' && !projectValue.trim()) {
      setLoading(false);
      setError('Enter a project ID to search project-scoped memories.');
      return;
    }
    const input: MemoryListInput = {
      query: queryValue.trim() || undefined,
      scope: scopeValue,
      ...(scopeValue === 'project' ? { projectId: projectValue.trim() } : {}),
      limit: 200,
    };
    try {
      const results = await window.chanakya.memory.list(input);
      setMemories(results);
      if (scopeValue !== 'project') {
        setProjectIds((current) => [
          ...new Set([
            ...current,
            ...results.map((memory) => memory.projectId).filter((id): id is string => Boolean(id)),
          ]),
        ]);
      }
    } catch (loadError) {
      setError(getErrorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }

  async function saveMemory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    setSaving(true);
    setError('');
    setNotice('');
    let duplicate = false;
    const fields = {
      type: draft.type,
      content: draft.content,
      projectId: draft.projectId.trim() || null,
      ...(draft.confidence === undefined ? {} : { confidence: draft.confidence }),
    };
    try {
      if (draft.id) {
        await window.chanakya.memory.update({ id: draft.id, ...fields });
      } else {
        const result = await window.chanakya.memory.save({
          ...fields,
          confidence: draft.confidence ?? 0.8,
        });
        duplicate = result.duplicate;
      }
      setDraft(null);
      await loadMemories();
      if (duplicate) {
        setNotice('An equivalent memory already exists; no duplicate was added.');
      }
    } catch (saveError) {
      setError(getErrorMessage(saveError));
    } finally {
      setSaving(false);
    }
  }

  async function deleteMemory(memory: MemoryRecord) {
    if (!window.confirm('Delete this saved memory?')) return;
    setError('');
    setNotice('');
    try {
      await window.chanakya.memory.delete(memory.id);
      await loadMemories();
    } catch (deleteError) {
      setError(getErrorMessage(deleteError));
    }
  }

  async function clearMemories() {
    if (!window.confirm('Clear all saved memories from this device? This cannot be undone.')) {
      return;
    }
    setError('');
    setNotice('');
    try {
      const deletedCount = await window.chanakya.memory.clearAll();
      setMemories([]);
      setDraft(null);
      setNotice(`${deletedCount} memories cleared.`);
    } catch (clearError) {
      setError(getErrorMessage(clearError));
    }
  }

  return (
    <section className="settings-section">
      <div className="settings-intro memory-intro">
        <div>
          <h3>Local memory</h3>
          <p>
            Memories stay on this device. Relevant items may be added to model context; secrets and credentials are
            rejected.
          </p>
        </div>
        <button
          className="provider-connect"
          type="button"
          onClick={() => setDraft({ type: 'fact', content: '', projectId: '' })}
        >
          <Plus size={13} /> Add memory
        </button>
      </div>

      <form
        className="memory-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          void loadMemories();
        }}
      >
        <label className="memory-search-box">
          <Search size={15} />
          <input
            value={query}
            maxLength={1_000}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search memory..."
            aria-label="Search memory"
          />
        </label>
        <div className="memory-scope-filters" aria-label="Filter by scope">
          <button
            type="button"
            className={scope === 'all' ? 'active' : ''}
            aria-pressed={scope === 'all'}
            onClick={() => {
              setScope('all');
              setProjectId('');
              void loadMemories(query, 'all', '');
            }}
          >
            All scopes
          </button>
          <button
            type="button"
            className={scope === 'global' ? 'active' : ''}
            aria-pressed={scope === 'global'}
            onClick={() => {
              setScope('global');
              setProjectId('');
              void loadMemories(query, 'global', '');
            }}
          >
            Global
          </button>
          {projectIds.map((id) => (
            <button
              type="button"
              className={scope === 'project' && projectId === id ? 'active' : ''}
              aria-pressed={scope === 'project' && projectId === id}
              key={id}
              title={id}
              onClick={() => {
                setScope('project');
                setProjectId(id);
                void loadMemories(query, 'project', id);
              }}
            >
              {getMemoryScopeLabel(id)}
            </button>
          ))}
        </div>
        <span className="memory-count">{memories.length} memories</span>
      </form>

      {(error || notice) && <div className={error ? 'settings-error' : 'memory-notice'}>{error || notice}</div>}

      {draft && (
        <form className="memory-editor" onSubmit={(event) => void saveMemory(event)}>
          <div className="settings-intro">
            <h3>{draft.id ? 'Edit memory' : 'Add memory'}</h3>
          </div>
          <label className="settings-field">
            <span>Type</span>
            <select
              value={draft.type}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  type: event.target.value as MemoryType,
                })
              }
            >
              <option value="fact">Fact</option>
              <option value="preference">Preference</option>
              <option value="decision-experience">Decision / Experience</option>
            </select>
          </label>
          <label className="settings-field">
            <span>Memory</span>
            <textarea
              value={draft.content}
              maxLength={4_000}
              rows={3}
              required
              onChange={(event) => setDraft({ ...draft, content: event.target.value })}
            />
          </label>
          <label className="settings-field">
            <span>Project ID (leave blank for global)</span>
            <input
              value={draft.projectId}
              maxLength={2_048}
              onChange={(event) => setDraft({ ...draft, projectId: event.target.value })}
              placeholder="Optional project path or ID"
            />
          </label>
          <div className="memory-editor-actions">
            <button className="provider-action" type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Save memory'}
            </button>
            <button className="provider-action" type="button" onClick={() => setDraft(null)} disabled={saving}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="settings-loading">Loading memories…</div>
      ) : memories.length ? (
        <div className="memory-table" role="table" aria-label="Saved memories">
          <div className="memory-table-header" role="row">
            <span role="columnheader">Memory</span>
            <span role="columnheader">Type</span>
            <span role="columnheader">Scope</span>
            <span role="columnheader">Updated</span>
            <span role="columnheader">Actions</span>
          </div>
          <div className="memory-list">
            {memories.map((memory) => (
              <article className="memory-row" key={memory.id} role="row">
                <div className="memory-row-content" role="cell">
                  <strong>{memory.content}</strong>
                  <small>
                    Confidence {(memory.confidence * 100).toFixed(0)}%
                    {memory.sourceConversationId && ` · Source ${memory.sourceConversationId}`}
                  </small>
                </div>
                <span className={`memory-type-pill ${memory.type}`} role="cell">
                  {getMemoryTypeLabel(memory.type)}
                </span>
                <span className="memory-scope-pill" role="cell">
                  {memory.projectId ? getMemoryScopeLabel(memory.projectId) : 'Global'}
                </span>
                <span className="memory-updated" role="cell">
                  {getMemoryUpdatedLabel(memory.updatedAt)}
                </span>
                <div className="memory-row-actions" role="cell">
                  <button
                    className="memory-icon-action"
                    type="button"
                    aria-label={`Edit ${memory.content}`}
                    title="Edit memory"
                    onClick={() =>
                      setDraft({
                        id: memory.id,
                        type: memory.type,
                        content: memory.content,
                        projectId: memory.projectId ?? '',
                        confidence: memory.confidence,
                      })
                    }
                  >
                    <Pencil size={14} />
                  </button>
                  <button
                    className="memory-icon-action"
                    type="button"
                    aria-label={`Delete ${memory.content}`}
                    title="Delete memory"
                    onClick={() => void deleteMemory(memory)}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </article>
            ))}
          </div>
        </div>
      ) : (
        <div className="provider-empty">{query ? 'No matching memories.' : 'No saved memories yet.'}</div>
      )}
      <div className="memory-device-note">
        <LockKeyhole size={13} />
        <span>Memories are stored on this device. Workspace memories are only used in their assigned workspace.</span>
        <button type="button" onClick={() => void clearMemories()}>
          Clear all
        </button>
      </div>
    </section>
  );
}

function getMemoryScopeLabel(projectId: string) {
  return projectId.replace(/\\/g, '/').split('/').filter(Boolean).pop() || projectId;
}

function getMemoryUpdatedLabel(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function SkillsSettingsPanel() {
  const [skills, setSkills] = useState<SkillRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busySkillId, setBusySkillId] = useState('');
  const [error, setError] = useState('');

  async function loadSkills() {
    setError('');
    try {
      setSkills(await window.chanakya.skills.list());
    } catch (loadError) {
      setError(getErrorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadSkills();
  }, []);

  async function installSkill() {
    setError('');
    try {
      const skill = await window.chanakya.skills.install();
      if (skill) {
        setSkills((current) => [...current, skill].sort((a, b) => a.name.localeCompare(b.name)));
      }
    } catch (installError) {
      setError(getErrorMessage(installError));
    }
  }

  async function toggleSkill(skill: SkillRecord) {
    setBusySkillId(skill.id);
    setError('');
    try {
      const updated = await window.chanakya.skills.setEnabled(skill.id, !skill.enabled);
      setSkills((current) => current.map((item) => (item.id === updated.id ? updated : item)));
    } catch (toggleError) {
      setError(getErrorMessage(toggleError));
    } finally {
      setBusySkillId('');
    }
  }

  async function uninstallSkill(skill: SkillRecord) {
    if (skill.source === 'builtin') return;
    if (!window.confirm(`Uninstall "${skill.name}"?`)) return;
    setBusySkillId(skill.id);
    setError('');
    try {
      await window.chanakya.skills.uninstall(skill.id);
      setSkills((current) => current.filter((item) => item.id !== skill.id));
    } catch (uninstallError) {
      setError(getErrorMessage(uninstallError));
    } finally {
      setBusySkillId('');
    }
  }

  return (
    <section className="settings-section skills-settings">
      <div className="settings-intro">
        <div>
          <h2>Installed skills</h2>
          <p>Extend Chanakya with built-in skills or install a skill package from your device.</p>
        </div>
        <button className="provider-connect add-provider" onClick={() => void installSkill()}>
          <Plus size={14} /> Add local skill
        </button>
      </div>
      {error && <div className="settings-error">{error}</div>}
      {loading ? (
        <div className="settings-loading">Loading skills…</div>
      ) : skills.length ? (
        <div className="skills-list">
          {skills.map((skill) => (
            <article className="skill-card" key={skill.id}>
              <span className="skill-icon">
                <Zap size={17} />
              </span>
              <div className="skill-copy">
                <div className="skill-title">
                  <strong>{skill.name}</strong>
                  <span>{skill.source === 'builtin' ? 'Built in' : 'Installed'}</span>
                </div>
                <p>{skill.description}</p>
                {skill.validationStatus !== 'valid' && (
                  <small className="skill-warning">Package {skill.validationStatus}; review before enabling.</small>
                )}
              </div>
              <button
                className={`settings-switch${skill.enabled ? ' enabled' : ''}`}
                role="switch"
                aria-checked={skill.enabled}
                aria-label={`${skill.enabled ? 'Disable' : 'Enable'} ${skill.name}`}
                disabled={busySkillId === skill.id || (skill.validationStatus !== 'valid' && !skill.enabled)}
                onClick={() => void toggleSkill(skill)}
              >
                <span />
              </button>
              {skill.source !== 'builtin' && (
                <button
                  className="icon-button skill-remove"
                  aria-label={`Uninstall ${skill.name}`}
                  disabled={busySkillId === skill.id}
                  onClick={() => void uninstallSkill(skill)}
                >
                  <Trash2 size={15} />
                </button>
              )}
            </article>
          ))}
        </div>
      ) : (
        <div className="provider-empty">
          <Grid2X2 size={18} />
          <strong>No skills installed</strong>
          <span>Add a skill package from your device to get started.</span>
        </div>
      )}
    </section>
  );
}

function getMemoryTypeLabel(type: MemoryType) {
  switch (type) {
    case 'fact':
      return 'Fact';
    case 'preference':
      return 'Preference';
    case 'decision-experience':
      return 'Decision / Experience';
  }
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((item) => typeof item === 'string')
  );
}

function SearchProviderForm({
  settings,
  saving,
  error,
  onSave,
}: {
  settings: SearchProviderSettings;
  saving: boolean;
  error: string;
  onSave: (input: SaveSearchProviderInput) => Promise<void>;
}) {
  const [url, setUrl] = useState(settings.url ?? '');
  const [customHeaders, setCustomHeaders] = useState('');
  const [enabled, setEnabled] = useState(settings.enabled);
  const [allowPrivateNetwork, setAllowPrivateNetwork] = useState(settings.allowPrivateNetwork);
  const [formError, setFormError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError('');
    let parsedHeaders: Record<string, string> | undefined;
    if (customHeaders.trim()) {
      try {
        const parsed: unknown = JSON.parse(customHeaders);
        if (!isStringRecord(parsed)) {
          setFormError('Custom headers must be a JSON object with string values.');
          return;
        }
        parsedHeaders = parsed;
      } catch {
        setFormError('Enter custom headers as valid JSON.');
        return;
      }
    }

    await onSave({
      url,
      enabled,
      allowPrivateNetwork,
      ...(parsedHeaders ? { customHeaders: parsedHeaders } : {}),
    });
  }

  return (
    <form className="provider-form" onSubmit={submit}>
      <label className="settings-field">
        Search endpoint URL
        <input
          required
          type="url"
          maxLength={2048}
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="https://your-domain.example/v1/search"
        />
      </label>
      <label className="settings-field">
        Custom headers (optional JSON) {settings.hasCustomHeaders && <span>(saved securely)</span>}
        <textarea
          rows={3}
          value={customHeaders}
          onChange={(event) => setCustomHeaders(event.target.value)}
          placeholder={
            settings.hasCustomHeaders
              ? 'Saved securely · leave blank to keep, enter {} to clear'
              : '{"Authorization": "Bearer YOUR_API_KEY"}'
          }
        />
      </label>
      <label className="private-network-option">
        <input
          type="checkbox"
          checked={allowPrivateNetwork}
          onChange={(event) => setAllowPrivateNetwork(event.target.checked)}
        />
        <span>
          Allow a local/private network endpoint
          <small>Only enable this for a self-hosted endpoint you trust.</small>
        </span>
      </label>
      <label className="private-network-option enabled-option">
        <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
        <span>Enable web search</span>
      </label>
      {(formError || error) && <div className="settings-error">{formError || error}</div>}
      <div className="provider-form-actions">
        <button type="submit" className="done-button" disabled={saving}>
          {saving ? 'Saving…' : 'Save search provider'}
        </button>
      </div>
    </form>
  );
}

type AudioCapabilityDraft = {
  enabled: boolean;
  model: string;
  endpoint: string;
  parameters: string;
};

const DEFAULT_SPEECH_MODEL = 'auto';

function capabilityToDraft(
  capability: AudioCapabilityConfig | undefined,
  defaultModel = DEFAULT_SPEECH_MODEL,
): AudioCapabilityDraft {
  return {
    enabled: capability?.enabled ?? false,
    model: capability?.model?.trim() ? capability.model : defaultModel,
    endpoint: capability?.endpoint ?? '',
    parameters: JSON.stringify(capability?.parameters ?? {}),
  };
}

function parseSpeechParameters(value: string): SpeechRequestParameters {
  if (!value.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('Speech request parameters must be valid JSON.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Speech request parameters must be a JSON object.');
  }
  const result: SpeechRequestParameters = {};
  for (const [name, item] of Object.entries(parsed)) {
    if (typeof item !== 'string' && typeof item !== 'number' && typeof item !== 'boolean') {
      throw new Error(`Parameter "${name}" must be a string, number, or boolean.`);
    }
    if (typeof item === 'number' && !Number.isFinite(item)) {
      throw new Error(`Parameter "${name}" must be a finite number.`);
    }
    result[name] = item;
  }
  return result;
}

function draftToCapability(draft: AudioCapabilityDraft): AudioCapabilityConfig {
  const endpoint = draft.endpoint.trim();
  return {
    enabled: draft.enabled,
    model: draft.model.trim(),
    ...(endpoint ? { endpoint } : {}),
    parameters: parseSpeechParameters(draft.parameters),
  };
}

function SpeechCapabilityFields({
  capability,
  draft,
  baseUrl,
  saving,
  testing,
  result,
  onChange,
  onTest,
}: {
  capability: SpeechCapabilityKey;
  draft: AudioCapabilityDraft;
  baseUrl: string;
  saving: boolean;
  testing: boolean;
  result?: SpeechConnectionTestResult;
  onChange: (next: AudioCapabilityDraft) => void;
  onTest: () => void;
}) {
  const label = capability === 'speech-to-text' ? 'Speech-to-text' : 'Text-to-speech';
  const endpointPath = capability === 'speech-to-text' ? '/audio/transcriptions' : '/audio/speech';
  const base = baseUrl.trim().replace(/\/+$/, '');
  const endpointPlaceholder = `${base || 'https://api.example.com/v1'}${endpointPath}`;

  function update(patch: Partial<AudioCapabilityDraft>) {
    onChange({ ...draft, ...patch });
  }

  return (
    <fieldset className="speech-capability-fields">
      <legend>{label}</legend>
      <label className="private-network-option enabled-option">
        <input
          type="checkbox"
          checked={draft.enabled}
          onChange={(event) =>
            update({
              enabled: event.target.checked,
              ...(event.target.checked && !draft.model.trim()
                ? { model: DEFAULT_SPEECH_MODEL }
                : {}),
            })
          }
        />
        <span>Enable {label.toLowerCase()}</span>
      </label>
      {!draft.enabled && (
        <small className="speech-capability-hint">
          Not configured. Chat completions are never used as a fallback for speech.
        </small>
      )}
      <div className="provider-form-grid">
        <label className="settings-field">
          {label} model identifier
          <input
            required={draft.enabled}
            maxLength={200}
            value={draft.model}
            onChange={(event) => update({ model: event.target.value })}
            placeholder={capability === 'speech-to-text' ? 'e.g. auto or whisper-1' : 'e.g. auto or neural-tts'}
          />
        </label>
        <label className="settings-field">
          Endpoint override (optional)
          <input
            type="url"
            maxLength={2048}
            value={draft.endpoint}
            onChange={(event) => update({ endpoint: event.target.value })}
            placeholder={endpointPlaceholder}
          />
        </label>
      </div>
      <label className="settings-field">
        {label} request parameters (optional JSON object)
        <textarea
          rows={2}
          value={draft.parameters}
          onChange={(event) => update({ parameters: event.target.value })}
          placeholder="{}"
        />
      </label>
      <div className="speech-capability-actions">
        <button
          type="button"
          className="provider-action"
          onClick={onTest}
          disabled={!draft.enabled || testing || saving}
          title={!draft.enabled ? 'Enable this capability before testing it.' : undefined}
        >
          {testing ? 'Testing…' : `Test ${label.toLowerCase()}`}
        </button>
        {result && (
          <span className={`speech-test-result ${result.ok ? 'ok' : 'error'}`}>{result.message}</span>
        )}
      </div>
    </fieldset>
  );
}

function ProviderForm({
  provider,
  saving,
  error,
  onCancel,
  onSave,
}: {
  provider?: Provider;
  saving: boolean;
  error: string;
  onCancel: () => void;
  onSave: (input: SaveProviderInput) => Promise<void>;
}) {
  const initialKind = provider?.kind ?? 'google';
  const defaults = providerKinds.find((item) => item.kind === initialKind);
  const [kind, setKind] = useState<ProviderKind>(initialKind);
  const [name, setName] = useState(provider?.name ?? defaults?.name ?? '');
  const [model, setModel] = useState(provider?.model ?? defaults?.defaultModel ?? '');
  const [models, setModels] = useState<ProviderModel[]>(provider?.models ?? []);
  const [loadingModels, setLoadingModels] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '');
  const [customHeaders, setCustomHeaders] = useState('');
  const [enabled, setEnabled] = useState(provider?.enabled ?? true);
  const [allowPrivateNetwork, setAllowPrivateNetwork] = useState(provider?.allowPrivateNetwork ?? false);
  const [speechToText, setSpeechToText] = useState<AudioCapabilityDraft>(() =>
    capabilityToDraft(provider?.capabilities.speechToText),
  );
  const [textToSpeech, setTextToSpeech] = useState<AudioCapabilityDraft>(() =>
    capabilityToDraft(provider?.capabilities.textToSpeech),
  );
  const [testingSpeech, setTestingSpeech] = useState<SpeechCapabilityKey | null>(null);
  const [speechTestResults, setSpeechTestResults] = useState<
    Partial<Record<SpeechCapabilityKey, SpeechConnectionTestResult>>
  >({});
  const [formError, setFormError] = useState('');

  function changeKind(nextKind: ProviderKind) {
    const nextDefaults = providerKinds.find((item) => item.kind === nextKind);
    setKind(nextKind);
    setName(nextDefaults?.name ?? '');
    setModel(nextDefaults?.defaultModel ?? '');
    setModels([]);
    if (nextKind !== 'custom') setBaseUrl('');
  }

  function readCustomHeaders() {
    if (!customHeaders.trim()) return undefined;
    const parsed: unknown = JSON.parse(customHeaders);
    if (!isStringRecord(parsed)) {
      throw new Error('Custom headers must be a JSON object with string values.');
    }
    return parsed;
  }

  async function loadModels() {
    setFormError('');
    let parsedHeaders: Record<string, string> | undefined;
    try {
      parsedHeaders = readCustomHeaders();
    } catch {
      setFormError('Enter custom headers as valid JSON.');
      return;
    }

    setLoadingModels(true);
    try {
      const result = await window.chanakya.providers.listModels({
        ...(provider ? { providerId: provider.id } : {}),
        kind,
        ...(kind === 'custom' ? { baseUrl } : {}),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        allowPrivateNetwork,
        ...(parsedHeaders ? { customHeaders: parsedHeaders } : {}),
      });
      setModels(result.models);
      if (result.models[0] && !result.models.some((item) => item.id === model)) {
        setModel(result.models[0].id);
      }
    } catch (loadError) {
      setFormError(getErrorMessage(loadError));
    } finally {
      setLoadingModels(false);
    }
  }

  async function testSpeechCapability(capability: SpeechCapabilityKey) {
    setFormError('');
    let parsedHeaders: Record<string, string> | undefined;
    if (customHeaders.trim()) {
      try {
        parsedHeaders = readCustomHeaders();
      } catch {
        setFormError('Enter custom headers as valid JSON.');
        return;
      }
    }
    const draft = capability === 'speech-to-text' ? speechToText : textToSpeech;
    let audioCapability: AudioCapabilityConfig;
    try {
      audioCapability = draftToCapability(draft);
    } catch (parameterError) {
      setFormError(getErrorMessage(parameterError));
      return;
    }
    if (!audioCapability.enabled) {
      setSpeechTestResults((current) => ({
        ...current,
        [capability]: {
          capability,
          ok: false,
          message:
            'This capability is not enabled. Enable it before testing; chat completions are not used for speech.',
        },
      }));
      return;
    }
    if (!audioCapability.model) {
      setSpeechTestResults((current) => ({
        ...current,
        [capability]: {
          capability,
          ok: false,
          message: 'Enter a model identifier for this capability before testing.',
        },
      }));
      return;
    }
    setTestingSpeech(capability);
    try {
      const result = await window.chanakya.providers.testSpeechCapability({
        ...(provider ? { providerId: provider.id } : {}),
        capability,
        kind,
        ...(kind === 'custom' ? { baseUrl } : {}),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        allowPrivateNetwork,
        ...(parsedHeaders ? { customHeaders: parsedHeaders } : {}),
        enabled: audioCapability.enabled,
        model: audioCapability.model,
        ...(audioCapability.endpoint ? { endpoint: audioCapability.endpoint } : {}),
        parameters: audioCapability.parameters,
      });
      setSpeechTestResults((current) => ({ ...current, [capability]: result }));
    } catch (testError) {
      setSpeechTestResults((current) => ({
        ...current,
        [capability]: { capability, ok: false, message: getErrorMessage(testError) },
      }));
    } finally {
      setTestingSpeech(null);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError('');
    let parsedHeaders: Record<string, string> | undefined;
    if (customHeaders.trim()) {
      try {
        parsedHeaders = readCustomHeaders();
      } catch {
        setFormError('Enter custom headers as valid JSON.');
        return;
      }
    }
    let capabilities: Provider['capabilities'];
    try {
      capabilities = {
        chat: provider?.capabilities.chat ?? true,
        speechToText: draftToCapability(speechToText),
        textToSpeech: draftToCapability(textToSpeech),
      };
    } catch (parameterError) {
      setFormError(getErrorMessage(parameterError));
      return;
    }

    const input: SaveProviderInput = {
      ...(provider ? { id: provider.id } : {}),
      kind,
      name,
      model,
      enabled,
      allowPrivateNetwork,
      ...(kind === 'custom' ? { baseUrl } : {}),
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      ...(parsedHeaders ? { customHeaders: parsedHeaders } : {}),
      capabilities,
    };
    await onSave(input);
  }

  return (
    <form className="provider-form" onSubmit={submit}>
      <div className="provider-form-heading">
        <div>
          <span className="modal-kicker">{provider ? 'EDIT PROVIDER' : 'NEW PROVIDER'}</span>
          <h3>{provider ? 'Update configuration' : 'Add a provider'}</h3>
        </div>
        <button type="button" className="icon-button modal-close" onClick={onCancel} aria-label="Close provider form">
          <X size={16} />
        </button>
      </div>
      <label className="settings-field">
        Provider
        <select value={kind} onChange={(event) => changeKind(event.target.value as ProviderKind)}>
          {providerKinds.map((option) => (
            <option value={option.kind} key={option.kind}>
              {option.name}
            </option>
          ))}
        </select>
      </label>
      <div className="provider-form-grid">
        <label className="settings-field">
          Display name
          <input
            required
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="My provider"
          />
        </label>
        <div className="settings-field">
          <label htmlFor="provider-model-id">Model identifier</label>
          <span className="model-field-control">
            <input
              id="provider-model-id"
              required
              maxLength={200}
              value={model}
              onChange={(event) => setModel(event.target.value)}
              placeholder="e.g. gemini-2.5-flash"
              list="provider-model-options"
            />
            <button
              type="button"
              className="provider-action"
              onClick={() => void loadModels()}
              disabled={loadingModels || saving}
            >
              {loadingModels ? 'Loading…' : 'Load models'}
            </button>
          </span>
          {models.length > 0 && (
            <span className="model-field-hint">
              {models.length} model{models.length === 1 ? '' : 's'} loaded from the provider.
            </span>
          )}
        </div>
      </div>
      <datalist id="provider-model-options">
        {models.map((option) => (
          <option key={option.id} value={option.id} label={formatProviderModelLabel(option)} />
        ))}
      </datalist>
      {kind === 'custom' && (
        <>
          <label className="settings-field">
            API base URL
            <input
              required
              type="url"
              maxLength={2048}
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder="https://api.example.com/v1"
            />
          </label>
          <label className="private-network-option">
            <input
              type="checkbox"
              checked={allowPrivateNetwork}
              onChange={(event) => setAllowPrivateNetwork(event.target.checked)}
            />
            <span>
              Allow a local/private network endpoint
              <small>Only enable this for a self-hosted endpoint you trust.</small>
            </span>
          </label>
        </>
      )}
      <label className="settings-field">
        API key {provider?.hasApiKey && <span>(saved securely)</span>}
        <input
          type="password"
          autoComplete="new-password"
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
          placeholder={
            provider?.hasApiKey
              ? 'Saved securely · leave blank to keep'
              : kind === 'custom'
                ? 'Optional for local endpoints'
                : 'Paste your API key'
          }
          required={!provider?.hasApiKey && kind !== 'custom'}
        />
      </label>
      <label className="settings-field">
        Custom headers (optional JSON)
        <textarea
          rows={2}
          value={customHeaders}
          onChange={(event) => setCustomHeaders(event.target.value)}
          placeholder={
            provider?.hasCustomHeaders
              ? 'Saved securely · leave blank to keep, enter {} to clear'
              : '{"X-Provider-Header": "value"}'
          }
        />
      </label>
      <div className="speech-capabilities-section">
        <div className="speech-capabilities-heading">
          <strong>Speech capabilities</strong>
          <small>
            Optional and configured separately from chat. Audio endpoints are never assumed to exist on a chat provider.
          </small>
        </div>
        <SpeechCapabilityFields
          capability="speech-to-text"
          draft={speechToText}
          baseUrl={baseUrl}
          saving={saving}
          testing={testingSpeech === 'speech-to-text'}
          result={speechTestResults['speech-to-text']}
          onChange={setSpeechToText}
          onTest={() => void testSpeechCapability('speech-to-text')}
        />
        <SpeechCapabilityFields
          capability="text-to-speech"
          draft={textToSpeech}
          baseUrl={baseUrl}
          saving={saving}
          testing={testingSpeech === 'text-to-speech'}
          result={speechTestResults['text-to-speech']}
          onChange={setTextToSpeech}
          onTest={() => void testSpeechCapability('text-to-speech')}
        />
      </div>
      <label className="private-network-option enabled-option">
        <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
        <span>Enable this provider</span>
      </label>
      {(formError || error) && <div className="settings-error">{formError || error}</div>}
      <div className="provider-form-actions">
        <button type="button" className="provider-action" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
        <button type="submit" className="done-button" disabled={saving}>
          {saving ? 'Saving…' : 'Save provider'}
        </button>
      </div>
    </form>
  );
}

function formatProviderModelLabel(model: ProviderModel): string {
  const name = model.name ?? model.id;
  return model.contextWindow
    ? `${name} · ${Math.round(model.contextWindow / 1000)}k context`
    : name;
}

const rootElement = document.getElementById('app');
if (!rootElement) throw new Error('Missing #app root element');

createRoot(rootElement).render(<App />);
