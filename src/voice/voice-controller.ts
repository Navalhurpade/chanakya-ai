import {
  createAudioRecorder,
  VoiceInputError,
  type AudioRecorder,
  type AudioRecorderOptions,
  type AudioRecording,
} from './audio-recorder';
import {
  createContinuousListener,
  type ContinuousListener,
  type ContinuousListenerCallbacks,
} from './continuous-listener';
import {
  createSpeechChunker,
  splitSpeechChunks,
  type SpeechChunker,
} from './speech-text';
import {
  createSpeechPlaybackQueue,
  type SpeechAudio,
  type SpeechPlaybackQueue,
} from './speech-playback-queue';

export type VoiceState =
  | 'idle'
  | 'listening'
  | 'recording'
  | 'transcribing'
  | 'thinking'
  | 'speaking'
  | 'error';

export type AssistantResponseFinishReason = 'completed' | 'error' | 'cancelled';

export type VoiceSnapshot = {
  state: VoiceState;
  error: string | null;
  transcript: string;
  audioLevel: number;
  continuous: boolean;
  replayingMessageId: string | null;
};

export type VoiceControllerDeps = {
  createRecorder?: (options: AudioRecorderOptions) => AudioRecorder;
  createListener?: (
    callbacks: ContinuousListenerCallbacks,
  ) => ContinuousListener;
  synthesize: (job: {
    requestId: string;
    providerId: string;
    text: string;
  }) => Promise<SpeechAudio>;
  cancelSynthesis?: (requestId: string) => void;
  playAudio: (
    audio: SpeechAudio,
    context: { signal: AbortSignal; requestId: string },
  ) => Promise<void>;
  generateRequestId?: () => string;
  transcribe: (
    recording: AudioRecording,
    context: { requestId: string },
  ) => Promise<{ text: string } | string>;
  cancelTranscription?: (requestId: string) => void;
  getSpeechInputError?: () => string | null;
  onPushToTalkTranscript: (text: string) => void;
  submitContinuousTranscript: (text: string) => Promise<void> | void;
  cancelGeneration: () => Promise<void> | void;
};

export type VoiceController = {
  getSnapshot(): VoiceSnapshot;
  subscribe(listener: (snapshot: VoiceSnapshot) => void): () => void;
  togglePushToTalk(): Promise<void>;
  startPushToTalk(): Promise<void>;
  stopPushToTalk(): Promise<void>;
  toggleContinuous(): Promise<void>;
  startContinuous(): Promise<void>;
  stopSession(): Promise<void>;
  interrupt(): Promise<void>;
  dismissError(): void;
  prepareAssistantResponse(options: {
    providerId: string;
    speak: boolean;
  }): void;
  appendAssistantDelta(delta: string): void;
  flushAssistantSpeech(): void;
  finishAssistantResponse(reason: AssistantResponseFinishReason): void;
  replayAssistantResponse(options: {
    providerId: string;
    text: string;
    messageId?: string;
  }): void;
  dispose(): void;
};

function defaultRequestId(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (value) => {
    const random = Math.floor(Math.random() * 16);
    const digit = value === 'x' ? random : (random & 0x3) | 0x8;
    return digit.toString(16);
  });
}

function errorMessage(error: unknown): string {
  if (error instanceof VoiceInputError) return error.message;
  if (error instanceof Error && error.message.trim()) return error.message;
  return 'Voice interaction failed. Check your microphone and speech provider settings and try again.';
}

export function createVoiceController(
  deps: VoiceControllerDeps,
): VoiceController {
  const generateRequestId = deps.generateRequestId ?? defaultRequestId;
  const createRecorder =
    deps.createRecorder ??
    ((options: AudioRecorderOptions) => createAudioRecorder(options));
  const createListener = deps.createListener ?? createContinuousListener;

  const listeners = new Set<(snapshot: VoiceSnapshot) => void>();
  let snapshot: VoiceSnapshot = {
    state: 'idle',
    error: null,
    transcript: '',
    audioLevel: 0,
    continuous: false,
    replayingMessageId: null,
  };

  let disposed = false;
  let sessionToken = 0;
  let activeRecorder: AudioRecorder | null = null;
  let activeRecorderReady = false;
  let activeListener: ContinuousListener | null = null;
  let continuousCaptureActive = false;
  let activeTranscription: { requestId: string; token: number } | null = null;
  let responseInProgress = false;
  let responseSpeak = false;
  let responseProviderId = '';
  const speechChunker: SpeechChunker = createSpeechChunker();

  function notify() {
    for (const listener of listeners) listener(snapshot);
  }

  function update(patch: Partial<VoiceSnapshot>) {
    const next = { ...snapshot, ...patch };
    if (
      next.state === snapshot.state &&
      next.error === snapshot.error &&
      next.transcript === snapshot.transcript &&
      next.audioLevel === snapshot.audioLevel &&
      next.continuous === snapshot.continuous &&
      next.replayingMessageId === snapshot.replayingMessageId
    ) {
      return;
    }
    snapshot = next;
    notify();
  }

  function setVoiceState(state: VoiceState, error: string | null = null) {
    update({ state, error });
  }

  function setReplayingMessageId(messageId: string | null) {
    update({ replayingMessageId: messageId });
  }

  function pauseContinuousCapture() {
    if (!continuousCaptureActive) return;
    continuousCaptureActive = false;
    try {
      activeListener?.pause();
    } catch {
      // Ignore pause errors.
    }
  }

  function failContinuous(message: string) {
    const listener = activeListener;
    activeListener = null;
    continuousCaptureActive = false;
    sessionToken += 1;
    if (listener) {
      try {
        listener.pause();
      } catch {
        // Ignore pause errors during failure cleanup.
      }
      void listener.stop().catch(() => {});
    }
    update({
      state: 'error',
      error: message,
      continuous: false,
      audioLevel: 0,
    });
  }

  function setAudioLevel(level: number) {
    const normalized = Number.isFinite(level)
      ? Math.round(Math.max(0, Math.min(1, level)) * 100) / 100
      : 0;
    update({ audioLevel: normalized });
  }

  function cancelActiveTranscription() {
    const active = activeTranscription;
    activeTranscription = null;
    if (!active) return;
    try {
      deps.cancelTranscription?.(active.requestId);
    } catch {
      // Cancellation is best effort.
    }
  }

  function enqueueSpeechChunks(chunks: string[]) {
    if (!responseProviderId) return;
    for (const chunk of chunks) {
      speechQueue.enqueue(chunk, responseProviderId);
    }
  }

  function completeSpeechCycle() {
    responseSpeak = false;
    speechChunker.reset();
    if (snapshot.replayingMessageId !== null) {
      setReplayingMessageId(null);
    }
    if (disposed) return;
    if (snapshot.continuous) {
      if (snapshot.state === 'error') return;
      void resumeContinuousListening(sessionToken);
      return;
    }
    if (snapshot.state === 'thinking' || snapshot.state === 'speaking') {
      update({ state: 'idle', error: null, audioLevel: 0 });
    }
  }

  const speechQueue: SpeechPlaybackQueue = createSpeechPlaybackQueue({
    synthesize: deps.synthesize,
    ...(deps.cancelSynthesis ? { cancelSynthesis: deps.cancelSynthesis } : {}),
    playAudio: deps.playAudio,
    generateRequestId,
    onPlaybackStart() {
      if (disposed) return;
      if (
        snapshot.state === 'idle' ||
        snapshot.state === 'thinking' ||
        snapshot.state === 'speaking'
      ) {
        setVoiceState('speaking');
      }
    },
    onIdle() {
      if (disposed) return;
      if (responseInProgress) {
        if (snapshot.state === 'speaking') {
          setVoiceState('thinking');
        }
        return;
      }
      completeSpeechCycle();
    },
    onError(error) {
      if (disposed) return;
      responseInProgress = false;
      responseSpeak = false;
      speechChunker.reset();
      if (snapshot.replayingMessageId !== null) {
        setReplayingMessageId(null);
      }
      const message = `Voice playback failed: ${error.message}`;
      if (snapshot.continuous) {
        failContinuous(message);
      } else {
        update({
          state: 'error',
          error: message,
          audioLevel: 0,
        });
      }
    },
  });

  async function resumeContinuousListening(token: number) {
    if (
      disposed ||
      token !== sessionToken ||
      !snapshot.continuous ||
      snapshot.state === 'error'
    ) {
      return;
    }
    if (!activeListener) return;
    if (snapshot.state === 'listening' && continuousCaptureActive) return;
    setAudioLevel(0);
    setVoiceState('listening');
    continuousCaptureActive = true;
    try {
      activeListener.resume();
    } catch (error) {
      continuousCaptureActive = false;
      if (disposed || token !== sessionToken) return;
      setVoiceState('error', errorMessage(error));
      setAudioLevel(0);
    }
  }

  async function handleContinuousUtterance(
    token: number,
    recording: AudioRecording,
  ) {
    if (
      disposed ||
      token !== sessionToken ||
      !snapshot.continuous ||
      snapshot.state !== 'listening'
    ) {
      return;
    }
    pauseContinuousCapture();
    setAudioLevel(0);
    update({ state: 'transcribing', error: null, transcript: '' });
    const requestId = generateRequestId();
    activeTranscription = { requestId, token };
    try {
      const result = await deps.transcribe(recording, { requestId });
      if (
        disposed ||
        token !== sessionToken ||
        activeTranscription?.requestId !== requestId
      ) {
        return;
      }
      activeTranscription = null;
      const text = (typeof result === 'string' ? result : result.text).trim();
      if (!text) {
        await resumeContinuousListening(token);
        return;
      }
      update({ transcript: text });
      setVoiceState('thinking');
      await deps.submitContinuousTranscript(text);
    } catch (error) {
      if (disposed || token !== sessionToken) return;
      if (activeTranscription?.requestId === requestId) {
        activeTranscription = null;
      }
      failContinuous(errorMessage(error));
    } finally {
      if (activeTranscription?.requestId === requestId) {
        activeTranscription = null;
      }
    }
  }

  async function startPushToTalk() {
    if (disposed || snapshot.continuous) return;
    if (
      snapshot.state === 'recording' ||
      snapshot.state === 'listening' ||
      snapshot.state === 'transcribing' ||
      snapshot.state === 'thinking' ||
      snapshot.state === 'speaking'
    ) {
      return;
    }
    const inputError = deps.getSpeechInputError?.() ?? null;
    if (inputError) {
      update({
        state: 'error',
        error: inputError,
        continuous: false,
        audioLevel: 0,
      });
      return;
    }

    const token = ++sessionToken;
    let recorder: AudioRecorder;
    try {
      recorder = createRecorder({
        onLevel(level) {
          if (token === sessionToken && snapshot.state === 'recording') {
            setAudioLevel(level);
          }
        },
      });
    } catch (error) {
      setVoiceState('error', errorMessage(error));
      return;
    }
    activeRecorder = recorder;
    activeRecorderReady = false;
    update({
      state: 'recording',
      error: null,
      transcript: '',
      audioLevel: 0,
    });
    try {
      await recorder.start();
    } catch (error) {
      if (token !== sessionToken || disposed) return;
      if (activeRecorder === recorder) activeRecorder = null;
      activeRecorderReady = false;
      setVoiceState('error', errorMessage(error));
      setAudioLevel(0);
      return;
    }
    if (token !== sessionToken || disposed) {
      recorder.cancel();
      return;
    }
    if (activeRecorder === recorder) activeRecorderReady = true;
  }

  async function stopPushToTalk() {
    if (disposed || snapshot.state !== 'recording' || !activeRecorder) {
      return;
    }
    const token = sessionToken;
    const recorder = activeRecorder;
    if (!activeRecorderReady) {
      // The microphone permission prompt or recorder startup is still pending.
      // Treat Stop as a cancel instead of attempting to stop an inactive
      // MediaRecorder.
      sessionToken += 1;
      activeRecorder = null;
      activeRecorderReady = false;
      try {
        recorder.cancel();
      } catch {
        // Ignore cancellation errors during startup.
      }
      update({ state: 'idle', error: null, audioLevel: 0 });
      return;
    }
    update({ state: 'transcribing', error: null, audioLevel: 0 });

    let recording: AudioRecording;
    try {
      recording = await recorder.stop();
    } catch (error) {
      if (token !== sessionToken || disposed) return;
      if (activeRecorder === recorder) {
        activeRecorder = null;
        activeRecorderReady = false;
      }
      setVoiceState('error', errorMessage(error));
      setAudioLevel(0);
      return;
    }
    if (token !== sessionToken || disposed) return;
    if (activeRecorder === recorder) {
      activeRecorder = null;
      activeRecorderReady = false;
    }

    const requestId = generateRequestId();
    activeTranscription = { requestId, token };
    try {
      const result = await deps.transcribe(recording, { requestId });
      if (
        disposed ||
        token !== sessionToken ||
        activeTranscription?.requestId !== requestId
      ) {
        return;
      }
      activeTranscription = null;
      const text = (typeof result === 'string' ? result : result.text).trim();
      if (!text) {
        setVoiceState('error', 'No speech was recognized. Try speaking again.');
        setAudioLevel(0);
        return;
      }
      update({ transcript: text });
      try {
        deps.onPushToTalkTranscript(text);
      } catch (error) {
        setVoiceState('error', errorMessage(error));
        return;
      }
      setVoiceState('idle');
      setAudioLevel(0);
    } catch (error) {
      if (token !== sessionToken || disposed) return;
      setVoiceState('error', errorMessage(error));
      setAudioLevel(0);
    } finally {
      if (activeTranscription?.requestId === requestId) {
        activeTranscription = null;
      }
    }
  }

  async function startContinuous() {
    if (disposed || snapshot.continuous) return;
    if (snapshot.state !== 'idle' && snapshot.state !== 'error') return;

    const inputError = deps.getSpeechInputError?.() ?? null;
    if (inputError) {
      update({
        state: 'error',
        error: inputError,
        continuous: false,
        audioLevel: 0,
      });
      return;
    }

    const oldListener = activeListener;
    activeListener = null;
    continuousCaptureActive = false;
    if (oldListener) {
      try {
        await oldListener.stop();
      } catch {
        // Ignore cleanup errors from a previous failed session.
      }
    }

    const token = ++sessionToken;
    responseInProgress = false;
    responseSpeak = false;
    speechChunker.reset();
    if (snapshot.replayingMessageId !== null) {
      setReplayingMessageId(null);
    }
    speechQueue.cancelAll();

    let listener: ContinuousListener;
    try {
      listener = createListener({
        onUtterance(recording) {
          void handleContinuousUtterance(token, recording);
        },
        onLevel(level) {
          if (disposed || token !== sessionToken || !snapshot.continuous) {
            return;
          }
          setAudioLevel(level);
        },
        onError(error) {
          if (disposed || token !== sessionToken) return;
          if (snapshot.state !== 'listening') return;
          failContinuous(errorMessage(error));
        },
      });
    } catch (error) {
      update({
        state: 'error',
        error: errorMessage(error),
        continuous: false,
        audioLevel: 0,
      });
      return;
    }
    activeListener = listener;
    update({
      state: 'listening',
      error: null,
      transcript: '',
      audioLevel: 0,
      continuous: true,
    });

    try {
      await listener.start();
    } catch (error) {
      try {
        await listener.stop();
      } catch {
        // Ignore cleanup errors.
      }
      if (token !== sessionToken || disposed) return;
      if (activeListener === listener) activeListener = null;
      update({
        state: 'error',
        error: errorMessage(error),
        continuous: false,
        audioLevel: 0,
      });
      return;
    }
    if (token !== sessionToken || disposed) {
      try {
        await listener.stop();
      } catch {
        // Ignore cleanup errors.
      }
      if (activeListener === listener) activeListener = null;
      continuousCaptureActive = false;
      return;
    }
    continuousCaptureActive = true;
  }

  async function stopSession() {
    if (disposed) return;
    const wasContinuous = snapshot.continuous;
    const activeState = snapshot.state;
    sessionToken += 1;
    responseInProgress = false;
    responseSpeak = false;
    speechChunker.reset();
    if (snapshot.replayingMessageId !== null) {
      setReplayingMessageId(null);
    }
    speechQueue.cancelAll();
    cancelActiveTranscription();

    const recorder = activeRecorder;
    activeRecorder = null;
    activeRecorderReady = false;
    if (recorder) {
      try {
        recorder.dispose();
      } catch {
        // Ignore recorder cleanup errors.
      }
    }

    const listener = activeListener;
    activeListener = null;
    continuousCaptureActive = false;
    if (listener) {
      try {
        await listener.stop();
      } catch {
        // Ignore listener cleanup errors.
      }
    }

    const shouldCancelGeneration =
      wasContinuous ||
      activeState === 'recording' ||
      activeState === 'listening' ||
      activeState === 'transcribing' ||
      activeState === 'thinking' ||
      activeState === 'speaking';
    let cancelError: unknown;
    if (shouldCancelGeneration) {
      try {
        await deps.cancelGeneration();
      } catch (error) {
        cancelError = error;
      }
    }
    if (disposed) return;
    if (cancelError) {
      update({
        state: 'error',
        error: errorMessage(cancelError),
        continuous: false,
        transcript: '',
        audioLevel: 0,
      });
      return;
    }
    update({
      state: 'idle',
      error: null,
      transcript: '',
      audioLevel: 0,
      continuous: false,
    });
  }

  async function interrupt() {
    if (disposed) return;
    const wasContinuous = snapshot.continuous;
    const wasPttOperation =
      !wasContinuous &&
      (snapshot.state === 'recording' || snapshot.state === 'transcribing');

    responseInProgress = false;
    responseSpeak = false;
    speechChunker.reset();
    if (snapshot.replayingMessageId !== null) {
      setReplayingMessageId(null);
    }
    speechQueue.cancelAll();
    cancelActiveTranscription();

    const recorder = activeRecorder;
    activeRecorder = null;
    activeRecorderReady = false;
    if (recorder) {
      try {
        recorder.cancel();
      } catch {
        // Ignore recorder cancellation errors.
      }
    }
    if (wasPttOperation) sessionToken += 1;

    let cancelError: unknown;
    try {
      await deps.cancelGeneration();
    } catch (error) {
      cancelError = error;
    }
    if (disposed) return;
    if (cancelError) {
      setVoiceState('error', errorMessage(cancelError));
      setAudioLevel(0);
      return;
    }
    if (wasContinuous && snapshot.continuous) {
      await resumeContinuousListening(sessionToken);
    } else {
      setVoiceState('idle');
      setAudioLevel(0);
    }
  }

  function prepareAssistantResponse(options: {
    providerId: string;
    speak: boolean;
  }) {
    if (disposed) return;
    responseInProgress = true;
    responseSpeak = options.speak;
    responseProviderId = options.providerId;
    speechChunker.reset();
    if (snapshot.replayingMessageId !== null) {
      setReplayingMessageId(null);
    }
    speechQueue.cancelAll();
    if (snapshot.continuous) {
      pauseContinuousCapture();
      setVoiceState('thinking');
    } else if (options.speak) {
      if (
        snapshot.state === 'idle' ||
        snapshot.state === 'thinking' ||
        snapshot.state === 'speaking' ||
        snapshot.state === 'error'
      ) {
        setVoiceState('thinking');
      }
    } else if (
      snapshot.state === 'thinking' ||
      snapshot.state === 'speaking' ||
      snapshot.state === 'error'
    ) {
      update({ state: 'idle', error: null, audioLevel: 0 });
    }
  }

  function appendAssistantDelta(delta: string) {
    if (disposed || !responseInProgress || !responseSpeak || !delta) return;
    const chunks = speechChunker.push(delta);
    if (chunks.length > 0) enqueueSpeechChunks(chunks);
  }

  // Speak whatever narration has streamed so far at a natural pause (for
  // example before the agent blocks on a tool call) instead of holding short
  // sentences until more text arrives.
  function flushAssistantSpeech() {
    if (disposed || !responseInProgress || !responseSpeak) return;
    const chunks = speechChunker.flush();
    if (chunks.length > 0) enqueueSpeechChunks(chunks);
  }

  function finishAssistantResponse(reason: AssistantResponseFinishReason) {
    if (disposed || !responseInProgress) return;
    responseInProgress = false;
    if (reason === 'completed') {
      if (responseSpeak) {
        const finalChunks = speechChunker.flush();
        if (finalChunks.length > 0) enqueueSpeechChunks(finalChunks);
      }
      if (!responseSpeak || speechQueue.isIdle()) {
        completeSpeechCycle();
      }
      return;
    }

    const voiceResponseActive =
      responseSpeak ||
      snapshot.continuous ||
      snapshot.state === 'thinking' ||
      snapshot.state === 'speaking';
    responseSpeak = false;
    speechChunker.reset();
    if (snapshot.replayingMessageId !== null) {
      setReplayingMessageId(null);
    }
    speechQueue.cancelAll();
    if (reason === 'error') {
      if (!voiceResponseActive) return;
      const message =
        'The assistant response failed. Check the provider settings and try again.';
      if (snapshot.continuous) {
        failContinuous(message);
      } else {
        update({
          state: 'error',
          error: message,
          audioLevel: 0,
        });
      }
      return;
    }
    if (snapshot.continuous) {
      if (snapshot.state !== 'error') {
        void resumeContinuousListening(sessionToken);
      }
    } else if (snapshot.state === 'thinking' || snapshot.state === 'speaking') {
      update({ state: 'idle', error: null, audioLevel: 0 });
    }
  }

  function replayAssistantResponse(options: {
    providerId: string;
    text: string;
    messageId?: string;
  }) {
    if (disposed || responseInProgress) return;
    if (snapshot.state === 'recording' || snapshot.state === 'transcribing') {
      return;
    }
    const providerId = options.providerId.trim();
    if (!providerId) return;
    const chunks = splitSpeechChunks(options.text);
    if (chunks.length === 0) return;

    responseInProgress = false;
    responseSpeak = true;
    responseProviderId = providerId;
    speechChunker.reset();
    if (snapshot.continuous) {
      pauseContinuousCapture();
    }
    speechQueue.cancelAll();
    update({
      state: 'thinking',
      error: null,
      audioLevel: 0,
      replayingMessageId: options.messageId ?? null,
    });
    for (const chunk of chunks) {
      speechQueue.enqueue(chunk, providerId);
    }
  }

  return {
    getSnapshot() {
      return snapshot;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async togglePushToTalk() {
      if (disposed) return;
      if (snapshot.state === 'recording') {
        await stopPushToTalk();
        return;
      }
      if (snapshot.continuous) return;
      if (
        snapshot.state === 'listening' ||
        snapshot.state === 'transcribing' ||
        snapshot.state === 'thinking' ||
        snapshot.state === 'speaking'
      ) {
        return;
      }
      await startPushToTalk();
    },

    startPushToTalk,
    stopPushToTalk,

    async toggleContinuous() {
      if (disposed) return;
      if (snapshot.continuous) {
        await stopSession();
        return;
      }
      if (snapshot.state !== 'idle' && snapshot.state !== 'error') return;
      await startContinuous();
    },

    startContinuous,
    stopSession,
    interrupt,

    dismissError() {
      if (disposed || snapshot.state !== 'error') return;
      if (snapshot.continuous) {
        void stopSession();
        return;
      }
      update({ state: 'idle', error: null, audioLevel: 0 });
    },

    prepareAssistantResponse,
    appendAssistantDelta,
    flushAssistantSpeech,
    finishAssistantResponse,
    replayAssistantResponse,

    dispose() {
      if (disposed) return;
      disposed = true;
      sessionToken += 1;
      responseInProgress = false;
      responseSpeak = false;
      speechChunker.reset();
      if (snapshot.replayingMessageId !== null) {
        setReplayingMessageId(null);
      }
      speechQueue.cancelAll();
      cancelActiveTranscription();
      const recorder = activeRecorder;
      activeRecorder = null;
      activeRecorderReady = false;
      if (recorder) {
        try {
          recorder.dispose();
        } catch {
          // Ignore recorder cleanup errors.
        }
      }
      const listener = activeListener;
      activeListener = null;
      continuousCaptureActive = false;
      if (listener) {
        void listener.stop().catch(() => {});
      }
      listeners.clear();
    },
  };
}
