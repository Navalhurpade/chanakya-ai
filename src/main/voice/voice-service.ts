import type {
  SpeechToTextAdapter,
  TextToSpeechAdapter,
} from '../speech/speech-adapter';

export type VoiceTranscribeRequest = {
  requestId: string;
  providerId: string;
  audio: Uint8Array;
  fileName?: string;
  mimeType?: string;
};

export type VoiceSynthesizeRequest = {
  requestId: string;
  providerId: string;
  text: string;
};

export type VoiceServiceDeps = {
  loadTranscriber: (providerId: string) => Promise<SpeechToTextAdapter>;
  loadSynthesizer: (providerId: string) => Promise<TextToSpeechAdapter>;
};

export type VoiceService = {
  transcribe(input: VoiceTranscribeRequest): Promise<{ text: string }>;
  synthesize(
    input: VoiceSynthesizeRequest,
  ): Promise<{ audio: Uint8Array; mimeType: string }>;
  cancel(requestId: string): boolean;
  cancelAll(): void;
};

const MAX_CONCURRENT_REQUESTS = 8;

export function createVoiceService(deps: VoiceServiceDeps): VoiceService {
  const active = new Map<string, AbortController>();

  function begin(requestId: string) {
    if (active.has(requestId)) {
      throw new Error('This voice request is already running.');
    }
    if (active.size >= MAX_CONCURRENT_REQUESTS) {
      throw new Error(
        'Too many voice requests are running. Wait for one to finish and try again.',
      );
    }
    const controller = new AbortController();
    active.set(requestId, controller);
    return controller;
  }

  function end(requestId: string, controller: AbortController) {
    if (active.get(requestId) === controller) {
      active.delete(requestId);
    }
  }

  function checkCancelled(controller: AbortController) {
    if (controller.signal.aborted) {
      throw new Error('The voice request was cancelled.');
    }
  }

  return {
    async transcribe(input) {
      const controller = begin(input.requestId);
      try {
        const adapter = await deps.loadTranscriber(input.providerId);
        checkCancelled(controller);
        const result = await adapter.transcribe({
          audio: input.audio,
          ...(input.fileName ? { fileName: input.fileName } : {}),
          ...(input.mimeType ? { mimeType: input.mimeType } : {}),
          signal: controller.signal,
        });
        checkCancelled(controller);
        return { text: result.text };
      } finally {
        end(input.requestId, controller);
      }
    },

    async synthesize(input) {
      const controller = begin(input.requestId);
      try {
        const adapter = await deps.loadSynthesizer(input.providerId);
        checkCancelled(controller);
        const result = await adapter.synthesize({
          text: input.text,
          signal: controller.signal,
        });
        checkCancelled(controller);
        return { audio: result.audio, mimeType: result.mimeType };
      } finally {
        end(input.requestId, controller);
      }
    },

    cancel(requestId) {
      const controller = active.get(requestId);
      if (!controller) return false;
      controller.abort();
      return true;
    },

    cancelAll() {
      for (const controller of active.values()) {
        controller.abort();
      }
    },
  };
}
