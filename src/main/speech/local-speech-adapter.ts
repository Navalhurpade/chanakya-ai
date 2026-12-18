import type { LocalSpeechVoiceId } from '../../shared/voice-contracts';
import type { LocalSpeechEngine } from './local-speech-engine';
import {
  SpeechProviderError,
  type SpeechToTextAdapter,
  type SpeechToTextRequest,
  type SpeechToTextResult,
  type TextToSpeechAdapter,
  type TextToSpeechRequest,
  type TextToSpeechResult,
} from './speech-adapter';

export type LocalSpeechTextToTextRuntime = Pick<
  LocalSpeechEngine,
  'transcribeWav'
>;

export type LocalSpeechTextToSpeechRuntime = Pick<
  LocalSpeechEngine,
  'synthesize'
>;

export type LocalTextToSpeechAdapterOptions = {
  voiceId: LocalSpeechVoiceId;
  speed?: number;
};

function cancelled(capability: 'speech-to-text' | 'text-to-speech') {
  return new SpeechProviderError(
    `The local ${capability === 'speech-to-text' ? 'speech-to-text' : 'text-to-speech'} request was cancelled.`,
    capability,
  );
}

export function createLocalSpeechToTextAdapter(
  runtime: LocalSpeechTextToTextRuntime,
): SpeechToTextAdapter {
  const capability = 'speech-to-text' as const;
  return {
    capability,
    async transcribe(
      request: SpeechToTextRequest,
    ): Promise<SpeechToTextResult> {
      if (request.signal?.aborted) throw cancelled(capability);
      if (request.audio.byteLength === 0) {
        throw new SpeechProviderError(
          'Speech-to-text request has no audio data.',
          capability,
        );
      }
      try {
        const text = await runtime.transcribeWav(request.audio);
        if (request.signal?.aborted) throw cancelled(capability);
        return { text };
      } catch (error) {
        if (error instanceof SpeechProviderError) throw error;
        throw new SpeechProviderError(
          error instanceof Error && error.message.trim()
            ? error.message
            : 'Local speech-to-text failed.',
          capability,
        );
      }
    },
  };
}

export function createLocalTextToSpeechAdapter(
  runtime: LocalSpeechTextToSpeechRuntime,
  options: LocalTextToSpeechAdapterOptions,
): TextToSpeechAdapter {
  const capability = 'text-to-speech' as const;
  return {
    capability,
    async synthesize(
      request: TextToSpeechRequest,
    ): Promise<TextToSpeechResult> {
      if (request.signal?.aborted) throw cancelled(capability);
      if (!request.text.trim()) {
        throw new SpeechProviderError(
          'Text-to-speech request has no text.',
          capability,
        );
      }
      try {
        const result = await runtime.synthesize(request.text, {
          voiceId: options.voiceId,
          ...(options.speed !== undefined ? { speed: options.speed } : {}),
        });
        if (request.signal?.aborted) throw cancelled(capability);
        return result;
      } catch (error) {
        if (error instanceof SpeechProviderError) throw error;
        throw new SpeechProviderError(
          error instanceof Error && error.message.trim()
            ? error.message
            : 'Local text-to-speech failed.',
          capability,
        );
      }
    },
  };
}
