export type SpeechAudio = {
  audio: Uint8Array;
  mimeType: string;
};

export type SpeechSynthesisJob = {
  requestId: string;
  providerId: string;
  text: string;
};

export type SpeechQueueState = 'idle' | 'synthesizing' | 'playing';

export type SpeechPlaybackQueueOptions = {
  synthesize: (job: SpeechSynthesisJob) => Promise<SpeechAudio>;
  cancelSynthesis?: (requestId: string) => void;
  playAudio: (
    audio: SpeechAudio,
    context: { signal: AbortSignal; requestId: string },
  ) => Promise<void>;
  generateRequestId?: () => string;
  onPlaybackStart?: () => void;
  onIdle?: () => void;
  onError?: (error: Error) => void;
  onStateChange?: (state: SpeechQueueState) => void;
};

export type SpeechPlaybackQueue = {
  enqueue(text: string, providerId: string): void;
  cancelAll(): void;
  isIdle(): boolean;
  getState(): SpeechQueueState;
};

type InternalJob = {
  id: number;
  requestId: string;
  providerId: string;
  text: string;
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

export function createSpeechPlaybackQueue(
  options: SpeechPlaybackQueueOptions,
): SpeechPlaybackQueue {
  const generateRequestId = options.generateRequestId ?? defaultRequestId;
  let generation = 0;
  let jobSequence = 0;
  let running = false;
  let queueState: SpeechQueueState = 'idle';
  let jobs: InternalJob[] = [];
  const synthEntries = new Map<
    number,
    { job: InternalJob; promise: Promise<SpeechAudio> }
  >();
  const inFlightRequests = new Set<string>();
  let activePlayback: { jobId: number; controller: AbortController } | null =
    null;

  function setState(next: SpeechQueueState) {
    if (queueState === next) return;
    queueState = next;
    options.onStateChange?.(next);
  }

  function startSynthesis(job: InternalJob): Promise<SpeechAudio> {
    inFlightRequests.add(job.requestId);
    const promise = options.synthesize({
      requestId: job.requestId,
      providerId: job.providerId,
      text: job.text,
    });
    // Mark the promise handled even when it is prefetched and not awaited
    // until the previous chunk finishes playing.
    void promise.then(
      () => {
        inFlightRequests.delete(job.requestId);
      },
      () => {
        inFlightRequests.delete(job.requestId);
      },
    );
    return promise;
  }

  function ensureSynthesis(job: InternalJob) {
    const existing = synthEntries.get(job.id);
    if (existing) return existing;
    const entry = { job, promise: startSynthesis(job) };
    synthEntries.set(job.id, entry);
    return entry;
  }

  function prefetchNext() {
    const next = jobs[0];
    if (next && !synthEntries.has(next.id)) {
      ensureSynthesis(next);
    }
  }

  function cancelPendingSynthesis() {
    for (const requestId of inFlightRequests) {
      try {
        options.cancelSynthesis?.(requestId);
      } catch {
        // Cancellation is best effort.
      }
    }
    inFlightRequests.clear();
    synthEntries.clear();
    jobs = [];
    if (activePlayback) {
      activePlayback.controller.abort();
      activePlayback = null;
    }
  }

  async function pump() {
    if (running) return;
    running = true;
    const myGeneration = generation;
    try {
      while (myGeneration === generation && jobs.length > 0) {
        const job = jobs[0];
        const entry = ensureSynthesis(job);
        setState('synthesizing');
        const audio = await entry.promise;
        synthEntries.delete(job.id);
        if (myGeneration !== generation) return;
        jobs.shift();
        prefetchNext();
        if (myGeneration !== generation) return;

        setState('playing');
        options.onPlaybackStart?.();
        const controller = new AbortController();
        activePlayback = { jobId: job.id, controller };
        try {
          await options.playAudio(audio, {
            signal: controller.signal,
            requestId: job.requestId,
          });
        } finally {
          if (activePlayback?.jobId === job.id) activePlayback = null;
        }
        if (myGeneration !== generation) return;
      }
      if (myGeneration !== generation) return;
      running = false;
      setState('idle');
      options.onIdle?.();
    } catch (error) {
      if (myGeneration !== generation) return;
      running = false;
      cancelPendingSynthesis();
      setState('idle');
      options.onError?.(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  return {
    enqueue(text, providerId) {
      const trimmed = text.trim();
      if (!trimmed) return;
      jobs.push({
        id: ++jobSequence,
        requestId: generateRequestId(),
        providerId,
        text: trimmed,
      });
      if (!running) {
        void pump();
      }
    },

    cancelAll() {
      generation += 1;
      running = false;
      cancelPendingSynthesis();
      setState('idle');
    },

    isIdle() {
      return !running && jobs.length === 0 && synthEntries.size === 0;
    },

    getState() {
      return queueState;
    },
  };
}
