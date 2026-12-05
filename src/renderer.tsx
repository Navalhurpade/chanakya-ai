import {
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
  Lightbulb,
  LockKeyhole,
  MessageCircle,
  MoreHorizontal,
  Moon,
  Paperclip,
  Palette,
  PanelLeft,
  Pencil,
  Plus,
  Search,
  Send,
  Settings,
  Shield,
  Square,
  Sparkles,
  Sun,
  Trash2,
  X,
  Zap,
  Terminal,
  FileText,
  Save,
  List,
  CheckCircle,
  AlertCircle,
  Play,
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
  Provider,
  ProviderKind,
  ProviderSettings,
  SaveProviderInput,
} from './shared/provider-contracts';
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  type AttachedFile,
} from './shared/attachment-contracts';
import type {
  SaveSearchProviderInput,
  SearchProviderSettings,
} from './shared/search-provider-contracts';
import type {
  MemoryListInput,
  MemoryRecord,
  MemoryType,
} from './shared/memory-contracts';
import {
  areUserQuestionAnswersValid,
  NODES,
  type AgentStage,
  type AgentEvent,
  type ChatMode,
  type ChatPromptMessage,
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
import './index.css';

type SettingsTab = 'appearance' | 'providers' | 'memory' | 'skills';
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
        return channel <= 0.04045
          ? channel / 12.92
          : ((channel + 0.055) / 1.055) ** 2.4;
      })
      .reduce(
        (total, channel, index) =>
          total + channel * [0.2126, 0.7152, 0.0722][index],
        0,
      );
  const contrast = (values: number[]) => {
    const [lighter, darker] = [luminance(values), luminance(background)].sort(
      (a, b) => b - a,
    );
    return (lighter + 0.05) / (darker + 0.05);
  };
  if (contrast(rgb) >= 4.5) return color;

  const target = theme === 'dark' ? 255 : 0;
  let low = 0;
  let high = 1;
  for (let iteration = 0; iteration < 20; iteration += 1) {
    const mix = (low + high) / 2;
    const candidate = rgb.map((channel) =>
      Math.round(channel + (target - channel) * mix),
    );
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

function getConversationTitle(
  conversation: { messages: ChatMessage[] } | undefined,
) {
  const firstUserMessage = conversation?.messages.find(
    (message) => message.role === 'user',
  );
  if (!firstUserMessage) return 'New conversation';
  const title =
    firstUserMessage.content ||
    firstUserMessage.attachments?.map((file) => file.name).join(', ') ||
    '';
  if (!title) return 'New conversation';
  return title.length > 34 ? `${title.slice(0, 34).trim()}…` : title;
}

function App() {
  const conversations = useChatStore((state) => state.conversations);
  const deleteConversation = useChatStore((state) => state.deleteConversation);
  const activeId = useChatStore((state) => state.activeId);
  const startNewConversation = useChatStore(
    (state) => state.startNewConversation,
  );
  const selectConversation = useChatStore((state) => state.selectConversation);
  const submitMessage = useChatStore((state) => state.submitMessage);
  const [searchTerm, setSearchTerm] = useState('');
  const [input, setInput] = useState('');
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([]);
  const [attachmentsLoading, setAttachmentsLoading] = useState(false);
  const [internetEnabled, setInternetEnabled] = useState(false);
  const [draftPermissionMode, setDraftPermissionMode] =
    useState<ToolPermissionMode>('ask');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('appearance');
  const [providerSettings, setProviderSettings] = useState<ProviderSettings>(
    initialProviderSettings,
  );
  const [searchProviderSettings, setSearchProviderSettings] =
    useState<SearchProviderSettings>(initialSearchProviderSettings);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingsError, setSettingsError] = useState('');
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [permissionMenuOpen, setPermissionMenuOpen] = useState(false);
  const [chatMode, setChatMode] = useState<ChatMode>('ask');
  const [toast, setToast] = useState('');
  const [activeRun, setActiveRun] = useState<ActiveChatRun | null>(null);
  const [approvalQueue, setApprovalQueue] = useState<PendingApproval[]>([]);
  const [pendingUserQuestion, setPendingUserQuestion] =
    useState<UserQuestionRequest | null>(null);
  const [userQuestionAnswers, setUserQuestionAnswers] = useState<
    Record<string, UserQuestionAnswerValue>
  >({});
  const [userQuestionError, setUserQuestionError] = useState('');
  const [userQuestionSubmitting, setUserQuestionSubmitting] = useState(false);
  const pendingApproval = approvalQueue[0] ?? null;

  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    localStorage.getItem('chanakya-theme') === 'light' ? 'light' : 'dark',
  );
  const [reduceMotion, setReduceMotion] = useState(
    () => localStorage.getItem('chanakya-reduce-motion') === 'true',
  );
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

  const approvalPreview = pendingApproval
    ? getApprovalPreview(pendingApproval)
    : null;
  const searchRef = useRef<HTMLInputElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const chatRef = useRef<HTMLElement>(null);
  const activeRunRef = useRef<ActiveChatRun | null>(null);

  const activeConversation = conversations.find(
    (conversation) => conversation.id === activeId,
  );
  const toolPermissionMode = activeConversation
    ? (activeConversation.toolPermissionMode ?? 'ask')
    : draftPermissionMode;
  const selectedProviderId =
    activeConversation?.providerId ?? providerSettings.selectedProviderId;
  const selectedProvider = providerSettings.providers.find(
    (provider) => provider.id === selectedProviderId && provider.enabled,
  );
  const searchProviderReady = Boolean(
    searchProviderSettings.enabled && searchProviderSettings.url,
  );
  const visibleConversations = useMemo(
    () =>
      conversations.filter((conversation) =>
        getConversationTitle(conversation)
          .toLowerCase()
          .includes(searchTerm.toLowerCase()),
      ),
    [conversations, searchTerm],
  );
  const hasMessages = Boolean(activeConversation?.messages.length);
  const conversationTitle = getConversationTitle(activeConversation);

  useEffect(() => {
    if (hasMessages && chatRef.current) {
      chatRef.current.scrollTop = chatRef.current.scrollHeight;
    }
  }, [activeId, activeConversation?.messages, hasMessages]);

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
        setDraftPermissionMode('ask');
        setPermissionMenuOpen(false);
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
        setApprovalQueue((queue) =>
          queue.filter((approval) => approval.request.runId !== event.runId),
        );
      const clearUserQuestion = () => {
        setPendingUserQuestion((question) =>
          question?.runId === event.runId ? null : question,
        );
        setUserQuestionAnswers({});
        setUserQuestionError('');
      };
      switch (event.type) {
        case 'message-started':
          break;
        case 'text-delta':
          store.appendAssistantDelta(
            event.conversationId,
            event.assistantMessageId,
            event.delta,
          );
          break;
        case 'model-info':
          store.setAssistantModelInfo(
            event.conversationId,
            event.assistantMessageId,
            event.modelInfo,
          );
          break;
        case 'agent-stage':
          store.setAssistantAgentStage(
            event.conversationId,
            event.assistantMessageId,
            event.stage,
          );
          break;
        case 'agent-step-count':
          store.setAssistantAgentStepCount(
            event.conversationId,
            event.assistantMessageId,
            event.stepCount,
          );
          break;
        case 'tool-activity':
          store.upsertAssistantToolActivity(
            event.conversationId,
            event.assistantMessageId,
            event.activity,
          );
          break;
        case 'reasoning-activity':
          store.upsertAssistantReasoningSegment(
            event.conversationId,
            event.assistantMessageId,
            event.activity,
          );
          break;
        case 'tool-approval-requested':
          setApprovalQueue((queue) => [
            ...queue.filter(
              (approval) => approval.request.approvalId !== event.approvalId,
            ),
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
          store.completeAssistantMessage(
            event.conversationId,
            event.assistantMessageId,
          );
          activeRunRef.current = null;
          setActiveRun(null);
          break;
        case 'error':
          clearApproval();
          clearUserQuestion();
          store.failAssistantMessage(
            event.conversationId,
            event.assistantMessageId,
            event.message,
          );
          activeRunRef.current = null;
          setActiveRun(null);
          break;
        case 'generation-cancelled':
          clearApproval();
          clearUserQuestion();
          store.cancelAssistantMessage(
            event.conversationId,
            event.assistantMessageId,
          );
          activeRunRef.current = null;
          setActiveRun(null);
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
    return () => {
      active = false;
    };
  }, []);

  useEffect(
    () =>
      window.chanakya.terminal.subscribeApproval((request) =>
        setApprovalQueue((queue) => [
          ...queue.filter(
            (approval) => approval.request.approvalId !== request.approvalId,
          ),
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
        queue.filter(
          (approval) =>
            approval.request.approvalId !== pendingApproval.request.approvalId,
        ),
      );
    } catch (error) {
      setToast(getErrorMessage(error));
    }
  }

  function setUserQuestionAnswer(
    questionId: string,
    value: UserQuestionAnswerValue,
  ) {
    setUserQuestionAnswers((answers) => ({ ...answers, [questionId]: value }));
    setUserQuestionError('');
  }

  async function submitUserQuestionAnswers(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const request = pendingUserQuestion;
    if (!request || userQuestionSubmitting) return;

    const answers: UserQuestionAnswer[] = request.questions.flatMap(
      (question) => {
        const value = userQuestionAnswers[question.id];
        return value === undefined ? [] : [{ questionId: question.id, value }];
      },
    );
    if (!areUserQuestionAnswersValid(request.questions, answers)) {
      setUserQuestionError(
        'Please answer each required question before continuing.',
      );
      return;
    }

    setUserQuestionSubmitting(true);
    try {
      const accepted = await window.chanakya.chat.answerUserQuestions({
        runId: request.runId,
        requestId: request.requestId,
        answers,
      });
      if (!accepted) {
        setUserQuestionError('This question request is no longer active.');
        return;
      }
      setPendingUserQuestion((current) =>
        current?.requestId === request.requestId ? null : current,
      );
      setUserQuestionAnswers({});
      setUserQuestionError('');
    } catch (error) {
      setUserQuestionError(getErrorMessage(error));
    } finally {
      setUserQuestionSubmitting(false);
    }
  }

  function selectToolPermissionMode(mode: ToolPermissionMode) {
    if (activeId && activeConversation) {
      useChatStore.getState().setConversationToolPermissionMode(activeId, mode);
    } else {
      setDraftPermissionMode(mode);
    }
    setPermissionMenuOpen(false);
  }

  async function showSettings() {
    setSettingsOpen(true);
    setSettingsLoading(true);
    setSettingsError('');
    try {
      const [providers, searchProvider] = await Promise.all([
        window.chanakya.providers.list(),
        window.chanakya.searchProvider.get(),
      ]);
      setProviderSettings(providers);
      setSearchProviderSettings(searchProvider);
    } catch (error) {
      setSettingsError(getErrorMessage(error));
    } finally {
      setSettingsLoading(false);
    }
  }

  async function chooseProvider(providerId: string | null) {
    try {
      const settings = await window.chanakya.providers.select(providerId);
      setProviderSettings(settings);
      if (activeId && providerId) {
        const provider = settings.providers.find(
          (item) => item.id === providerId,
        );
        if (provider) {
          useChatStore.getState().setConversationProvider(activeId, provider);
        }
      }
      setModelMenuOpen(false);
    } catch (error) {
      setToast(getErrorMessage(error));
    }
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if ((!input.trim() && attachedFiles.length === 0) || activeRunRef.current)
      return;
    const messageAttachments = attachedFiles;
    const submitted = submitMessage(
      input,
      selectedProvider
        ? { id: selectedProvider.id, model: selectedProvider.model }
        : null,
      messageAttachments,
      toolPermissionMode,
      chatMode,
    );
    setInput('');
    setAttachedFiles([]);
    if (messageRef.current) messageRef.current.style.height = 'auto';
    if (!submitted || !selectedProvider) return;

    const run: ActiveChatRun = {
      runId: crypto.randomUUID(),
      conversationId: submitted.conversationId,
      assistantMessageId: submitted.assistantMessageId,
    };
    activeRunRef.current = run;
    setActiveRun(run);
    try {
      const conversation = useChatStore
        .getState()
        .conversations.find((item) => item.id === submitted.conversationId);
      const messages =
        conversation?.messages
          .filter(
            (message) =>
              message.id !== submitted.assistantMessageId &&
              (message.role === 'user' || message.role === 'assistant') &&
              message.status !== 'error' &&
              message.status !== 'cancelled' &&
              (message.content.length > 0 ||
                Boolean(message.attachments?.length)),
          )
          .map(
            (message): ChatPromptMessage => ({
              role: message.role === 'user' ? 'user' : 'assistant',
              content: message.content,
              ...(message.attachments?.length
                ? { attachments: message.attachments }
                : {}),
            }),
          ) ?? [];
      await window.chanakya.chat.sendMessage({
        ...run,
        mode: chatMode,
        providerId: selectedProvider.id,
        internetEnabled,
        toolPermissionMode,
        messages,
      });
    } catch (error) {
      useChatStore
        .getState()
        .failAssistantMessage(
          run.conversationId,
          run.assistantMessageId,
          getErrorMessage(error),
        );
      if (activeRunRef.current?.runId === run.runId) {
        activeRunRef.current = null;
        setActiveRun(null);
      }
    }
  }

  async function selectAttachments() {
    setAttachmentsLoading(true);
    try {
      const selected = await window.chanakya.attachments.pickFiles();
      const remaining = MAX_ATTACHMENTS_PER_MESSAGE - attachedFiles.length;
      if (selected.length > remaining) {
        setToast(
          `You can attach up to ${MAX_ATTACHMENTS_PER_MESSAGE} files to a message.`,
        );
      }
      setAttachedFiles((current) => [
        ...current,
        ...selected.slice(0, Math.max(remaining, 0)),
      ]);
    } catch (error) {
      setToast(getErrorMessage(error));
    } finally {
      setAttachmentsLoading(false);
    }
  }

  async function stopGeneration() {
    const run = activeRunRef.current;
    if (!run) return;
    try {
      await window.chanakya.chat.cancelRun(run.runId);
    } catch (error) {
      setToast(getErrorMessage(error));
    }
  }

  function handleInput(event: ChangeEvent<HTMLTextAreaElement>) {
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
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-row">
          <div className="brand-mark">
            <Sparkles size={18} strokeWidth={2} />
          </div>
          <span className="brand-name">
            chanakya<span className="brand-period">.</span>
          </span>
          <button
            className="icon-button sidebar-collapse"
            aria-label="Collapse sidebar"
            title="Collapse sidebar"
          >
            <PanelLeft size={16} />
          </button>
        </div>
        <button
          className="new-chat-button"
          onClick={() => {
            startNewConversation();
            setDraftPermissionMode('ask');
            setPermissionMenuOpen(false);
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
          <div className="section-label">YOUR SPACE</div>
          <div className="history-list">
            {visibleConversations.map((conversation) => (
              <button
                className={`history-item${conversation.id === activeId ? ' active' : ''}`}
                key={conversation.id}
                onClick={() => selectConversation(conversation.id)}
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
          {visibleConversations.length === 0 && (
            <div className="history-empty">
              {searchTerm
                ? 'No conversations found.'
                : 'Your conversations will appear here.'}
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
            <button
              className="icon-button profile-menu"
              aria-label="Workspace menu"
            >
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
            <div className="connection-state">
              <span className="state-dot" />
              <span>
                {selectedProvider
                  ? `Using ${selectedProvider.name}`
                  : 'No model selected'}
              </span>
            </div>
            <button
              className="topbar-settings theme-toggle"
              onClick={toggleTheme}
              title={
                theme === 'dark'
                  ? 'Switch to light mode'
                  : 'Switch to dark mode'
              }
            >
              {theme === 'dark' ? <Lightbulb size={16} /> : <Sun size={16} />}
              <span>Theme</span>
            </button>
            <button className="topbar-settings" onClick={showSettings}>
              <Settings size={16} />
              <span>Settings</span>
            </button>
          </div>
        </header>
        <section className="chat-scroll" ref={chatRef}>
          {!hasMessages ? (
            <Welcome
              onConnect={showSettings}
              onSuggestion={(prompt) => {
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
                  onOpenSettings={showSettings}
                />
              ))}
            </div>
          )}
        </section>
        <footer className="composer-wrap">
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
                  <span
                    className="attachment-chip"
                    key={`${file.name}-${index}`}
                    title={file.name}
                  >
                    <Paperclip size={12} />
                    <span>
                      {file.name}
                      {file.truncated ? ' · text truncated' : ''}
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove ${file.name}`}
                      onClick={() =>
                        setAttachedFiles((current) =>
                          current.filter((_, fileIndex) => fileIndex !== index),
                        )
                      }
                    >
                      <X size={12} />
                    </button>
                  </span>
                ))}
                {attachmentsLoading && (
                  <span className="attachment-processing">
                    Processing documents…
                  </span>
                )}
              </div>
            )}
            {pendingApproval && (
              <section
                className="composer-approval"
                role="region"
                aria-label="Action approval"
                aria-live="polite"
              >
                <div className="approval-intro">
                  <span className="approval-icon" aria-hidden="true">
                    <Shield size={16} />
                  </span>
                  <div>
                    <strong>{getApprovalHeading(pendingApproval)}</strong>
                    <p>{getApprovalDescription(pendingApproval)}</p>
                  </div>
                </div>
                {approvalPreview && (
                  <ApprovalPreviewContent preview={approvalPreview} />
                )}
                <div className="composer-approval-actions">
                  <button
                    type="button"
                    className="approval-deny"
                    onClick={() => void decideToolApproval('deny')}
                  >
                    Not now
                  </button>
                  <button
                    type="button"
                    className="approval-approve"
                    onClick={() => void decideToolApproval('approve')}
                  >
                    Allow once
                  </button>
                </div>
              </section>
            )}
            <div className="composer-bottom">
              <div className="composer-tools">
                <button
                  type="button"
                  className="mode-picker"
                  onClick={() => {
                    setModeMenuOpen((open) => !open);
                    setPermissionMenuOpen(false);
                    setModelMenuOpen(false);
                  }}
                  aria-haspopup="menu"
                  aria-expanded={modeMenuOpen}
                >
                  <Sparkles size={13} />
                  <span>{chatMode === 'agent' ? 'Agent' : 'Ask'}</span>
                  <ChevronDown size={14} />
                </button>
                {modeMenuOpen && (
                  <div className="mode-dropdown" role="menu">
                    <button
                      type="button"
                      className={`mode-option${chatMode === NODES.ask ? ' active' : ''}`}
                      role="menuitemradio"
                      aria-checked={chatMode === NODES.ask}
                      onClick={() => {
                        setChatMode(NODES.ask);
                        setModeMenuOpen(false);
                      }}
                    >
                      <span>Ask</span>
                      <small>Read-Only</small>
                    </button>
                    <button
                      type="button"
                      className={`mode-option${chatMode === 'agent' ? ' active' : ''}`}
                      role="menuitemradio"
                      aria-checked={chatMode === 'agent'}
                      onClick={() => {
                        setChatMode('agent');
                        setModeMenuOpen(false);
                      }}
                    >
                      <span>Agent</span>
                      <small>Available</small>
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  className={`permission-picker mode-picker${toolPermissionMode === 'read-only' ? ' read-only' : ''}`}
                  onClick={() => {
                    setPermissionMenuOpen((open) => !open);
                    setModeMenuOpen(false);
                    setModelMenuOpen(false);
                  }}
                  aria-haspopup="menu"
                  aria-expanded={permissionMenuOpen}
                  aria-label="Tool permissions"
                  title="Choose which actions the agent can take"
                >
                  {toolPermissionMode === 'read-only' ? (
                    <Eye size={13} />
                  ) : (
                    <Shield size={13} />
                  )}
                  <span>
                    {toolPermissionMode === 'allow-conversation'
                      ? 'Allow'
                      : toolPermissionMode === 'read-only'
                        ? 'Read-only'
                        : 'Ask'}
                  </span>
                  <ChevronDown size={14} />
                </button>
                {permissionMenuOpen && (
                  <div className="permission-dropdown" role="menu">
                    <button
                      type="button"
                      className={`mode-option permission-option${toolPermissionMode === 'ask' ? ' active' : ''}`}
                      role="menuitemradio"
                      aria-checked={toolPermissionMode === 'ask'}
                      onClick={() => selectToolPermissionMode('ask')}
                    >
                      <span>Ask before actions</span>
                      <small>Approve each command or file change</small>
                    </button>
                    <button
                      type="button"
                      className={`mode-option permission-option${toolPermissionMode === 'allow-conversation' ? ' active' : ''}`}
                      role="menuitemradio"
                      aria-checked={toolPermissionMode === 'allow-conversation'}
                      onClick={() =>
                        selectToolPermissionMode('allow-conversation')
                      }
                    >
                      <span>Allow for this conversation</span>
                      <small>Skip action approvals in this chat</small>
                    </button>
                    <button
                      type="button"
                      className={`mode-option permission-option${toolPermissionMode === 'read-only' ? ' active' : ''}`}
                      role="menuitemradio"
                      aria-checked={toolPermissionMode === 'read-only'}
                      onClick={() => selectToolPermissionMode('read-only')}
                    >
                      <span>Read-only</span>
                      <small>Disable commands and file changes</small>
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  className="composer-tool"
                  aria-label="Attach files"
                  title="Attach documents"
                  disabled={
                    attachmentsLoading ||
                    activeRun !== null ||
                    attachedFiles.length >= MAX_ATTACHMENTS_PER_MESSAGE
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
                <span className="tool-divider" />
                <button
                  type="button"
                  className="model-picker"
                  onClick={() => {
                    setModelMenuOpen((open) => !open);
                    setModeMenuOpen(false);
                    setPermissionMenuOpen(false);
                  }}
                  aria-expanded={modelMenuOpen}
                >
                  <Circle
                    className={`model-dot${selectedProvider ? ' selected' : ''}`}
                    size={8}
                  />
                  <span>
                    {selectedProvider
                      ? `${selectedProvider.name} · ${selectedProvider.model}`
                      : 'No model selected'}
                  </span>
                  <ChevronDown size={14} />
                </button>
                {modelMenuOpen && (
                  <div className="model-dropdown" role="menu">
                    {providerSettings.providers
                      .filter((provider) => provider.enabled)
                      .map((provider) => (
                        <button
                          className="model-option"
                          key={provider.id}
                          onClick={() => void chooseProvider(provider.id)}
                          role="menuitem"
                        >
                          <span>{provider.name}</span>
                          <small>{provider.model}</small>
                          {provider.id === selectedProviderId && (
                            <span className="model-current">Current</span>
                          )}
                        </button>
                      ))}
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
                    <button
                      type="submit"
                      className="send-button"
                      aria-label="Send message"
                      title="Send message"
                    >
                      <Send size={17} />
                    </button>
                  </>
                )}
              </div>
            </div>
          </form>
          <div className="composer-caption">
            Chanakya can make mistakes. Check important information.
          </div>
        </footer>
      </main>

      {settingsOpen && (
        <SettingsScreen
          activeTab={settingsTab}
          settings={providerSettings}
          searchSettings={searchProviderSettings}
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
          onAccentColorChange={setAccentColor}
          onSelectProvider={(providerId) => void chooseProvider(providerId)}
        />
      )}
      {pendingUserQuestion && (
        <div className="user-question-backdrop">
          <section
            className="user-question-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="user-question-heading"
          >
            <div className="user-question-header">
              <span className="modal-kicker">A QUICK CLARIFICATION</span>
              <h2 id="user-question-heading">
                A few questions before I continue
              </h2>
              <p>
                Answer what you can. Your answers will help me get this right.
              </p>
            </div>
            <form
              className="user-question-form"
              onSubmit={submitUserQuestionAnswers}
            >
              <div className="user-question-list">
                {pendingUserQuestion.questions.map((question) => (
                  <UserQuestionField
                    key={question.id}
                    question={question}
                    value={userQuestionAnswers[question.id]}
                    onChange={(value) =>
                      setUserQuestionAnswer(question.id, value)
                    }
                  />
                ))}
              </div>
              {userQuestionError && (
                <p className="user-question-error" role="alert">
                  {userQuestionError}
                </p>
              )}
              <div className="user-question-actions">
                <button
                  type="button"
                  className="question-cancel"
                  onClick={() => void stopGeneration()}
                >
                  Stop request
                </button>
                <button
                  type="submit"
                  className="question-submit"
                  disabled={userQuestionSubmitting}
                >
                  {userQuestionSubmitting ? 'Sending…' : 'Submit answers'}
                </button>
              </div>
            </form>
          </section>
        </div>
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
}: {
  question: UserQuestion;
  value: UserQuestionAnswerValue | undefined;
  onChange: (value: UserQuestionAnswerValue) => void;
}) {
  const prompt = (
    <legend>
      {question.prompt}
      {question.required && <span className="question-required">Required</span>}
    </legend>
  );
  const description = question.description && (
    <p className="question-description">{question.description}</p>
  );

  if (question.type === 'single-choice') {
    return (
      <fieldset className="user-question-field">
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
      <fieldset className="user-question-field">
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
      <fieldset className="user-question-field">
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
    <fieldset className="user-question-field">
      {prompt}
      {description}
      <div className="question-options question-yes-no">
        <label className="question-option">
          <input
            type="radio"
            name={question.id}
            checked={value === true}
            onChange={() => onChange(true)}
          />
          <span>Yes</span>
        </label>
        <label className="question-option">
          <input
            type="radio"
            name={question.id}
            checked={value === false}
            onChange={() => onChange(false)}
          />
          <span>No</span>
        </label>
      </div>
    </fieldset>
  );
}

function Welcome({
  onConnect,
  onSuggestion,
}: {
  onConnect: () => void;
  onSuggestion: (prompt: string) => void;
}) {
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
          <button
            className="suggestion"
            key={title}
            onClick={() => onSuggestion(prompt)}
          >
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
          First time here? <strong>Connect a model provider</strong> to get
          started.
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
      return 'Allow this file change?';
    case 'write_file':
      return 'Allow this file to be written?';
    case 'terminal':
      return 'Allow this command?';
    default:
      return 'Allow this action?';
  }
}

function getApprovalDescription(approval: PendingApproval): string {
  if (approval.source === 'terminal')
    return 'Chanakya wants to run a command in this workspace.';
  switch (approval.request.toolName) {
    case 'edit_file':
      return 'Review the proposed change before it is applied.';
    case 'write_file':
      return 'Review the file before it is created or replaced.';
    case 'terminal':
      return 'Review the command before it runs in this workspace.';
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
  if (newline < 0)
    return { kind: 'generic', details: approval.request.details };

  let input: unknown;
  try {
    input = JSON.parse(approval.request.details.slice(newline + 1));
  } catch {
    return { kind: 'generic', details: approval.request.details };
  }
  if (!isRecord(input))
    return { kind: 'generic', details: approval.request.details };

  const path = readString(input, 'path');
  if (approval.request.toolName === 'terminal') {
    const command = readString(input, 'command');
    return command
      ? { kind: 'command', command }
      : { kind: 'generic', details: approval.request.details };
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

function ApprovalPreviewContent({ preview }: { preview: ApprovalPreview }) {
  if (preview.kind === 'command') {
    return (
      <div className="approval-preview">
        {preview.workingDirectory && (
          <div className="approval-location">
            <span>Workspace</span>
            <code>{preview.workingDirectory}</code>
          </div>
        )}
        <div className="approval-command">
          <span>Command</span>
          <pre>{preview.command}</pre>
        </div>
      </div>
    );
  }
  if (preview.kind === 'edit') {
    return (
      <div className="approval-preview">
        <div className="approval-location">
          <span>File</span>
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
        <div className="approval-location">
          <span>File</span>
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
      <pre>{preview.details}</pre>
    </div>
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
  onOpenSettings,
}: {
  message: ChatMessage;
  onOpenSettings: () => void;
}) {
  const [currentTime, setCurrentTime] = useState(Date.now());
  const hasActiveReasoning =
    message.reasoningSegments?.some(
      (segment) => segment.status === 'thinking',
    ) ?? false;
  useEffect(() => {
    if (!hasActiveReasoning) return;
    const interval = window.setInterval(() => setCurrentTime(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [hasActiveReasoning]);

  if (message.role === 'user') {
    return (
      <article className="message-row user">
        <div className="message-avatar">N</div>
        <div className="message-content">
          <div className="message-meta">
            You <span>Just now</span>
          </div>
          {message.attachments && message.attachments.length > 0 && (
            <div
              className="message-attachments"
              aria-label="Attached documents"
            >
              {message.attachments.map((file, index) => (
                <span
                  className="attachment-chip"
                  key={`${file.name}-${index}`}
                  title={file.name}
                >
                  <Paperclip size={12} />
                  <span>
                    {file.name}
                    {file.truncated ? ' · text truncated' : ''}
                  </span>
                </span>
              ))}
            </div>
          )}
          {message.content && (
            <MarkdownContent
              content={message.content}
              className="user-markdown"
            />
          )}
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
            Math.floor(
              ((segment.completedAt ?? currentTime) - segment.startedAt) / 1000,
            ),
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
        {message.toolActivities && message.toolActivities.length > 0 && (
          <section
            className="tool-activity-list"
            aria-label="Agent tool activity"
          >
            {message.toolActivities.map((activity) => (
              <details className="tool-activity" key={activity.toolCallId}>
                <summary>
                  <span className="tool-activity-icon">
                    {getToolActivityIcon(activity.toolName)}
                  </span>
                  <span className="tool-activity-name">
                    {getToolActivityLabel(activity)}
                  </span>
                  <span className={`tool-status ${activity.status}`}>
                    {getToolStatusIcon(activity.status)}{' '}
                    {getToolStatusLabel(activity.status)}
                  </span>
                </summary>
                <div className="tool-activity-content">
                  <strong>Input</strong>
                  <pre>{activity.input}</pre>
                  {activity.output && (
                    <>
                      <strong>Output</strong>
                      <pre>{activity.output}</pre>
                    </>
                  )}
                  {activity.error && (
                    <>
                      <strong className="tool-error-label">Error</strong>
                      <pre className="tool-error-output">{activity.error}</pre>
                    </>
                  )}
                </div>
              </details>
            ))}
          </section>
        )}
        {message.content &&
          (message.mode === 'agent' ? (
            <section className="agent-summary">
              <div className="agent-summary-heading">
                <strong>Summary</strong>
                <div className="agent-work-stats">
                  {message.agentStartedAt !== undefined &&
                    message.agentCompletedAt !== undefined && (
                      <span>
                        Worked for{' '}
                        {formatElapsedDuration(
                          Math.max(
                            0,
                            Math.floor(
                              (message.agentCompletedAt -
                                message.agentStartedAt) /
                                1000,
                            ),
                          ),
                        )}
                      </span>
                    )}
                  {message.agentStepCount !== undefined && (
                    <span title="Completed model steps, including tool cycles">
                      {message.agentStepCount}{' '}
                      {message.agentStepCount === 1 ? 'step' : 'steps'}
                    </span>
                  )}
                </div>
              </div>
              <MarkdownContent
                content={message.content}
                className="assistant-text"
              />
            </section>
          ) : (
            <MarkdownContent
              content={message.content}
              className="assistant-text"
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
        {message.status === 'cancelled' && (
          <div className="generation-cancelled">{message.error}</div>
        )}
      </div>
    </article>
  );
}

function MarkdownContent({
  content,
  className,
}: {
  content: string;
  className: string;
}) {
  // Normalize newlines to prevent unwanted blank lines between text lines
  // The model sometimes outputs double newlines (\n\n) which markdown interprets as paragraph breaks
  // Strategy: collapse 2 newlines to single (same paragraph), preserve 3+ as paragraph breaks
  // match.length is character count: 2=\n\n, 3=\n\n\n, 4=\n\n\n\n, etc.
  const normalizedContent = content.replace(
    /(\n{3,}|\n{2})/g,
    (match) => (match.length >= 3 ? '\n\n' : '\n'), // 3+ newlines → paragraph break, 2 newlines → single newline
  );

  return (
    <div className={`markdown-content ${className}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]}>
        {normalizedContent}
      </ReactMarkdown>
    </div>
  );
}

function getAgentStageLabel(
  stage: AgentStage,
  status: ChatMessage['status'],
): string {
  if (status === 'complete')
    return stage === 'summarizing' ? 'Done · summarized' : 'Done';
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

function getToolActivityLabel(
  activity: NonNullable<ChatMessage['toolActivities']>[number],
): string {
  switch (activity.toolName) {
    case 'search_web':
      return activity.status === 'complete'
        ? 'Searched online'
        : 'Searching online';
    case 'read_file':
      return activity.status === 'complete' ? 'Read file' : 'Reading file';
    case 'write_file':
    case 'edit_file':
      return activity.status === 'complete' ? 'Updated file' : 'Writing file';
    case 'list_files':
      return activity.status === 'complete'
        ? 'Reviewed files'
        : 'Reviewing files';
    case 'get_environment':
      return activity.status === 'complete'
        ? 'Checked environment'
        : 'Checking environment';
    case 'manage_todo':
      return activity.status === 'complete'
        ? 'Updated checklist'
        : 'Updating checklist';
    case 'terminal':
      return activity.status === 'complete' ? 'Ran command' : 'Running command';
    default:
      return activity.toolName.replaceAll('_', ' ');
  }
}

function getToolActivityIcon(toolName: string) {
  switch (toolName) {
    case 'search_web':
      return <Globe size={12} />;
    case 'read_file':
      return <FileText size={12} />;
    case 'write_file':
    case 'edit_file':
      return <Save size={12} />;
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

function getToolStatusLabel(
  status: NonNullable<ChatMessage['toolActivities']>[number]['status'],
): string {
  switch (status) {
    case 'complete':
      return 'done';
    case 'error':
      return 'error';
    case 'running':
      return 'running';
    case 'awaiting-approval':
      return 'waiting';
    default:
      return status;
  }
}

function SettingsScreen({
  activeTab,
  settings,
  searchSettings,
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
  onAccentColorChange,
  onSelectProvider,
}: {
  activeTab: SettingsTab;
  settings: ProviderSettings;
  searchSettings: SearchProviderSettings;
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
  onAccentColorChange: (color: string) => void;
  onSelectProvider: (providerId: string) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [editingProvider, setEditingProvider] = useState<Provider | null>(null);
  const [saving, setSaving] = useState(false);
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

  async function removeProvider(providerId: string) {
    setActionError('');
    try {
      onSettingsChange(await window.chanakya.providers.delete(providerId));
    } catch (removeError) {
      setActionError(getErrorMessage(removeError));
    }
  }

  async function updateEnabled(provider: Provider, enabled: boolean) {
    setActionError('');
    try {
      onSettingsChange(
        await window.chanakya.providers.setEnabled(provider.id, enabled),
      );
    } catch (updateError) {
      setActionError(getErrorMessage(updateError));
    }
  }

  const tabs: {
    id: SettingsTab;
    label: string;
    icon: typeof Palette;
  }[] = [
    { id: 'appearance', label: 'Appearance', icon: Palette },
    { id: 'providers', label: 'Providers & search', icon: KeyRound },
    { id: 'memory', label: 'Local memory', icon: Database },
    { id: 'skills', label: 'Skills marketplace', icon: Grid2X2 },
  ];
  const pageInfo: Record<SettingsTab, { number: string; description: string }> =
    {
      appearance: {
        number: '01',
        description: 'Make Chanakya feel at home on your desktop.',
      },
      providers: {
        number: '02',
        description:
          'Configure model access and the web source used in conversations.',
      },
      memory: {
        number: '03',
        description:
          'Manage the preferences, facts, and decisions Chanakya remembers.',
      },
      skills: {
        number: '04',
        description: 'Add and manage skills available to your assistant.',
      },
    };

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
          <button
            className="settings-theme-button"
            onClick={() => onThemeChange(theme === 'dark' ? 'light' : 'dark')}
          >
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
              <h1 id="settings-heading">
                {tabs.find((tab) => tab.id === activeTab)?.label}
              </h1>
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
                        API keys are encrypted with your operating system&apos;s
                        secure credential storage. Saved keys are never sent
                        back to the UI.
                      </p>
                    </div>
                  </div>
                  {(error || actionError) && (
                    <div className="settings-error">{actionError || error}</div>
                  )}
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
                              {providerKinds
                                .find((item) => item.kind === provider.kind)
                                ?.name.slice(0, 1) ?? 'P'}
                            </span>
                            <span className="provider-info">
                              <strong>{provider.name}</strong>
                              <small>{provider.model}</small>
                            </span>
                            <span className="provider-status">
                              {!provider.enabled
                                ? 'Disabled'
                                : provider.hasApiKey
                                  ? 'Key saved'
                                  : 'No API key'}
                            </span>
                          </div>
                          <div className="provider-actions">
                            <button
                              className="provider-action"
                              onClick={() => onSelectProvider(provider.id)}
                              disabled={
                                !provider.enabled ||
                                settings.selectedProviderId === provider.id
                              }
                            >
                              {settings.selectedProviderId === provider.id
                                ? 'Selected'
                                : 'Use model'}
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
                              onClick={() =>
                                void updateEnabled(provider, !provider.enabled)
                              }
                            >
                              {provider.enabled ? 'Disable' : 'Enable'}
                            </button>
                            <button
                              className="provider-action danger"
                              onClick={() => void removeProvider(provider.id)}
                            >
                              Remove
                            </button>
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
                      <p>
                        Connect an HTTP search endpoint. Custom headers are
                        encrypted and never returned to the UI.
                      </p>
                    </div>
                  </div>
                  {error && <div className="settings-error">{error}</div>}
                  {loading ? (
                    <div className="settings-loading">
                      Loading search settings…
                    </div>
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
                            {option === 'light' ? (
                              <Sun size={13} />
                            ) : (
                              <Moon size={13} />
                            )}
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
                    <div
                      className="accent-presets"
                      aria-label="Accent color presets"
                    >
                      {ACCENT_PRESETS.map((preset) => (
                        <button
                          className="accent-preset"
                          key={preset.name}
                          type="button"
                          aria-label={`${preset.name} accent`}
                          aria-pressed={accentColor === preset.color}
                          onClick={() => onAccentColorChange(preset.color)}
                        >
                          <span
                            className="accent-swatch"
                            style={{ backgroundColor: preset.color }}
                          >
                            {accentColor === preset.color && (
                              <Check size={15} />
                            )}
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
                        onChange={(event) =>
                          onAccentColorChange(event.target.value)
                        }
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
            {activeTab === 'memory' && <MemorySettingsPanel />}
            {activeTab === 'skills' && <SkillsSettingsPanel />}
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
            ...new Set(
              result
                .map((memory) => memory.projectId)
                .filter((id): id is string => Boolean(id)),
            ),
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

  async function loadMemories(
    queryValue = query,
    scopeValue = scope,
    projectValue = projectId,
  ) {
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
            ...results
              .map((memory) => memory.projectId)
              .filter((id): id is string => Boolean(id)),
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
      ...(draft.confidence === undefined
        ? {}
        : { confidence: draft.confidence }),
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
        setNotice(
          'An equivalent memory already exists; no duplicate was added.',
        );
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
    if (
      !window.confirm(
        'Clear all saved memories from this device? This cannot be undone.',
      )
    ) {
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
            Memories stay on this device. Relevant items may be added to model
            context; secrets and credentials are rejected.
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
              className={
                scope === 'project' && projectId === id ? 'active' : ''
              }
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

      {(error || notice) && (
        <div className={error ? 'settings-error' : 'memory-notice'}>
          {error || notice}
        </div>
      )}

      {draft && (
        <form
          className="memory-editor"
          onSubmit={(event) => void saveMemory(event)}
        >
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
              onChange={(event) =>
                setDraft({ ...draft, content: event.target.value })
              }
            />
          </label>
          <label className="settings-field">
            <span>Project ID (leave blank for global)</span>
            <input
              value={draft.projectId}
              maxLength={2_048}
              onChange={(event) =>
                setDraft({ ...draft, projectId: event.target.value })
              }
              placeholder="Optional project path or ID"
            />
          </label>
          <div className="memory-editor-actions">
            <button className="provider-action" type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Save memory'}
            </button>
            <button
              className="provider-action"
              type="button"
              onClick={() => setDraft(null)}
              disabled={saving}
            >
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
                    {memory.sourceConversationId &&
                      ` · Source ${memory.sourceConversationId}`}
                  </small>
                </div>
                <span className={`memory-type-pill ${memory.type}`} role="cell">
                  {getMemoryTypeLabel(memory.type)}
                </span>
                <span className="memory-scope-pill" role="cell">
                  {memory.projectId
                    ? getMemoryScopeLabel(memory.projectId)
                    : 'Global'}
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
        <div className="provider-empty">
          {query ? 'No matching memories.' : 'No saved memories yet.'}
        </div>
      )}
      <div className="memory-device-note">
        <LockKeyhole size={13} />
        <span>
          Memories are stored on this device. Workspace memories are only used
          in their assigned workspace.
        </span>
        <button type="button" onClick={() => void clearMemories()}>
          Clear all
        </button>
      </div>
    </section>
  );
}

function getMemoryScopeLabel(projectId: string) {
  return (
    projectId.replace(/\\/g, '/').split('/').filter(Boolean).pop() || projectId
  );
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
        setSkills((current) =>
          [...current, skill].sort((a, b) => a.name.localeCompare(b.name)),
        );
      }
    } catch (installError) {
      setError(getErrorMessage(installError));
    }
  }

  async function toggleSkill(skill: SkillRecord) {
    setBusySkillId(skill.id);
    setError('');
    try {
      const updated = await window.chanakya.skills.setEnabled(
        skill.id,
        !skill.enabled,
      );
      setSkills((current) =>
        current.map((item) => (item.id === updated.id ? updated : item)),
      );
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
          <p>
            Extend Chanakya with built-in skills or install a skill package from
            your device.
          </p>
        </div>
        <button
          className="provider-connect add-provider"
          onClick={() => void installSkill()}
        >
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
                  <span>
                    {skill.source === 'builtin' ? 'Built in' : 'Installed'}
                  </span>
                </div>
                <p>{skill.description}</p>
                {skill.validationStatus !== 'valid' && (
                  <small className="skill-warning">
                    Package {skill.validationStatus}; review before enabling.
                  </small>
                )}
              </div>
              <button
                className={`settings-switch${skill.enabled ? ' enabled' : ''}`}
                role="switch"
                aria-checked={skill.enabled}
                aria-label={`${skill.enabled ? 'Disable' : 'Enable'} ${skill.name}`}
                disabled={
                  busySkillId === skill.id ||
                  (skill.validationStatus !== 'valid' && !skill.enabled)
                }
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
  const [allowPrivateNetwork, setAllowPrivateNetwork] = useState(
    settings.allowPrivateNetwork,
  );
  const [formError, setFormError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError('');
    let parsedHeaders: Record<string, string> | undefined;
    if (customHeaders.trim()) {
      try {
        const parsed: unknown = JSON.parse(customHeaders);
        if (!isStringRecord(parsed)) {
          setFormError(
            'Custom headers must be a JSON object with string values.',
          );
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
        Custom headers (optional JSON){' '}
        {settings.hasCustomHeaders && <span>(saved securely)</span>}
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
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
        />
        <span>Enable web search</span>
      </label>
      {(formError || error) && (
        <div className="settings-error">{formError || error}</div>
      )}
      <div className="provider-form-actions">
        <button type="submit" className="done-button" disabled={saving}>
          {saving ? 'Saving…' : 'Save search provider'}
        </button>
      </div>
    </form>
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
  const [model, setModel] = useState(
    provider?.model ?? defaults?.defaultModel ?? '',
  );
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '');
  const [customHeaders, setCustomHeaders] = useState('');
  const [enabled, setEnabled] = useState(provider?.enabled ?? true);
  const [allowPrivateNetwork, setAllowPrivateNetwork] = useState(
    provider?.allowPrivateNetwork ?? false,
  );
  const [formError, setFormError] = useState('');

  function changeKind(nextKind: ProviderKind) {
    const nextDefaults = providerKinds.find((item) => item.kind === nextKind);
    setKind(nextKind);
    setName(nextDefaults?.name ?? '');
    setModel(nextDefaults?.defaultModel ?? '');
    if (nextKind !== 'custom') setBaseUrl('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError('');
    let parsedHeaders: Record<string, string> | undefined;
    if (customHeaders.trim()) {
      try {
        const parsed: unknown = JSON.parse(customHeaders);
        if (!isStringRecord(parsed)) {
          setFormError(
            'Custom headers must be a JSON object with string values.',
          );
          return;
        }
        parsedHeaders = parsed;
      } catch {
        setFormError('Enter custom headers as valid JSON.');
        return;
      }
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
    };
    await onSave(input);
  }

  return (
    <form className="provider-form" onSubmit={submit}>
      <div className="provider-form-heading">
        <div>
          <span className="modal-kicker">
            {provider ? 'EDIT PROVIDER' : 'NEW PROVIDER'}
          </span>
          <h3>{provider ? 'Update configuration' : 'Add a provider'}</h3>
        </div>
        <button
          type="button"
          className="icon-button modal-close"
          onClick={onCancel}
          aria-label="Close provider form"
        >
          <X size={16} />
        </button>
      </div>
      <label className="settings-field">
        Provider
        <select
          value={kind}
          onChange={(event) => changeKind(event.target.value as ProviderKind)}
        >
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
        <label className="settings-field">
          Model identifier
          <input
            required
            maxLength={160}
            value={model}
            onChange={(event) => setModel(event.target.value)}
            placeholder="e.g. gemini-2.5-flash"
          />
        </label>
      </div>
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
              <small>
                Only enable this for a self-hosted endpoint you trust.
              </small>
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
      <label className="private-network-option enabled-option">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
        />
        <span>Enable this provider</span>
      </label>
      {(formError || error) && (
        <div className="settings-error">{formError || error}</div>
      )}
      <div className="provider-form-actions">
        <button
          type="button"
          className="provider-action"
          onClick={onCancel}
          disabled={saving}
        >
          Cancel
        </button>
        <button type="submit" className="done-button" disabled={saving}>
          {saving ? 'Saving…' : 'Save provider'}
        </button>
      </div>
    </form>
  );
}

const rootElement = document.getElementById('app');
if (!rootElement) throw new Error('Missing #app root element');

createRoot(rootElement).render(<App />);
