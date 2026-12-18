import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { decodeWavPcm16, encodeWavPcm16 } from '../../shared/audio-wav';
import {
  localSpeechVoiceSpeakerId,
  type LocalSpeechVoiceId,
} from '../../shared/voice-contracts';
import { SpeechProviderError } from './speech-adapter';

type SherpaStream = {
  acceptWaveform(waveform: { samples: Float32Array; sampleRate: number }): void;
};

type SherpaOfflineRecognizer = {
  createStream(): SherpaStream;
  decodeAsync(stream: SherpaStream): Promise<{ text?: string }>;
};

type SherpaOfflineTts = {
  generateAsync(request: {
    text: string;
    sid: number;
    speed: number;
    enableExternalBuffer?: boolean;
  }): Promise<{ samples: Float32Array; sampleRate: number }>;
};

export type SherpaModule = {
  OfflineRecognizer: {
    createAsync(config: unknown): Promise<SherpaOfflineRecognizer>;
  };
  OfflineTts: {
    createAsync(config: unknown): Promise<SherpaOfflineTts>;
  };
};

export type LocalSpeechEngineOptions = {
  modelsDir: string;
  sttDir?: string;
  ttsDir?: string;
  numThreads?: number;
  loadSherpa?: () => SherpaModule;
};

export type LocalSpeechSynthesisOptions = {
  voiceId: LocalSpeechVoiceId;
  speed?: number;
};

export type LocalSpeechEngine = {
  warmup(): Promise<void>;
  transcribeWav(audio: Uint8Array): Promise<string>;
  synthesize(
    text: string,
    options: LocalSpeechSynthesisOptions,
  ): Promise<{ audio: Uint8Array; mimeType: string }>;
  dispose(): void;
};

function defaultLoadSherpa(): SherpaModule {
  const require = createRequire(
    typeof __filename === 'string' ? __filename : import.meta.url,
  );
  return require('sherpa-onnx-node') as SherpaModule;
}

function defaultThreadCount(): number {
  const available =
    typeof os.availableParallelism === 'function'
      ? os.availableParallelism()
      : os.cpus().length;
  return Math.max(1, Math.min(4, available));
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim()
    ? error.message
    : 'Local speech model failed to load.';
}

// The bundled English Kokoro lexicons omit a few common contractions and treat
// typographic dashes as out-of-vocabulary words. Normalize them so the model
// does not silently skip those words.
export function normalizeLocalSpeechText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s*[\u2013\u2014]\s*/g, ', ')
    .replace(/\b(what|that)'s\b/gi, (match) => `${match.slice(0, -2)} is`)
    .replace(/\bthat'll\b/gi, (match) => `${match.slice(0, -3)} will`)
    .replace(/\s+/g, ' ')
    .trim();
}

export function createLocalSpeechEngine(
  options: LocalSpeechEngineOptions,
): LocalSpeechEngine {
  const loadSherpa = options.loadSherpa ?? defaultLoadSherpa;
  const numThreads = options.numThreads ?? defaultThreadCount();
  const sttDir = options.sttDir ?? path.join(options.modelsDir, 'stt');
  const ttsDir = options.ttsDir ?? path.join(options.modelsDir, 'tts');

  let sherpa: SherpaModule | null = null;
  let recognizerPromise: Promise<SherpaOfflineRecognizer> | null = null;
  let ttsPromise: Promise<SherpaOfflineTts> | null = null;

  function getSherpa(): SherpaModule {
    if (sherpa) return sherpa;
    try {
      sherpa = loadSherpa();
      return sherpa;
    } catch (error) {
      throw new SpeechProviderError(
        `The bundled local speech runtime could not be loaded: ${errorMessage(error)}`,
        'speech-to-text',
      );
    }
  }

  function getRecognizer(): Promise<SherpaOfflineRecognizer> {
    if (!recognizerPromise) {
      recognizerPromise = (async () => {
        const module = getSherpa();
        try {
          return await module.OfflineRecognizer.createAsync({
            featConfig: { sampleRate: 16_000, featureDim: 80 },
            modelConfig: {
              moonshine: {
                encoder: path.join(sttDir, 'encoder_model.ort'),
                mergedDecoder: path.join(sttDir, 'decoder_model_merged.ort'),
              },
              tokens: path.join(sttDir, 'tokens.txt'),
              numThreads,
              provider: 'cpu',
              debug: 0,
            },
            decodingMethod: 'greedy_search',
          });
        } catch (error) {
          throw new SpeechProviderError(
            `The bundled speech-to-text model could not be loaded: ${errorMessage(error)}`,
            'speech-to-text',
          );
        }
      })().catch((error: unknown) => {
        recognizerPromise = null;
        throw error;
      });
    }
    return recognizerPromise;
  }

  function getTts(): Promise<SherpaOfflineTts> {
    if (!ttsPromise) {
      ttsPromise = (async () => {
        const module = getSherpa();
        try {
          return await module.OfflineTts.createAsync({
            model: {
              kokoro: {
                model: path.join(ttsDir, 'model.int8.onnx'),
                voices: path.join(ttsDir, 'voices.bin'),
                tokens: path.join(ttsDir, 'tokens.txt'),
                lexicon: [
                  path.join(ttsDir, 'lexicon-us-en.txt'),
                  path.join(ttsDir, 'lexicon-gb-en.txt'),
                ].join(','),
              },
              numThreads,
              provider: 'cpu',
              debug: 0,
            },
            maxNumSentences: 1,
            silenceScale: 0.2,
          });
        } catch (error) {
          throw new SpeechProviderError(
            `The bundled text-to-speech model could not be loaded: ${errorMessage(error)}`,
            'text-to-speech',
          );
        }
      })().catch((error: unknown) => {
        ttsPromise = null;
        throw error;
      });
    }
    return ttsPromise;
  }

  return {
    async warmup() {
      await Promise.all([getRecognizer(), getTts()]);
    },

    async transcribeWav(audio) {
      if (audio.byteLength === 0) {
        throw new SpeechProviderError(
          'Speech-to-text request has no audio data.',
          'speech-to-text',
        );
      }
      let decoded: ReturnType<typeof decodeWavPcm16>;
      try {
        decoded = decodeWavPcm16(audio);
      } catch (error) {
        throw new SpeechProviderError(errorMessage(error), 'speech-to-text');
      }
      const recognizer = await getRecognizer();
      const stream = recognizer.createStream();
      stream.acceptWaveform({
        samples: decoded.samples,
        sampleRate: decoded.sampleRate,
      });
      const result = await recognizer.decodeAsync(stream);
      return typeof result.text === 'string' ? result.text.trim() : '';
    },

    async synthesize(text, synthesisOptions) {
      const trimmed = normalizeLocalSpeechText(text);
      if (!trimmed) {
        throw new SpeechProviderError(
          'Text-to-speech request has no text.',
          'text-to-speech',
        );
      }
      const sid = localSpeechVoiceSpeakerId(synthesisOptions.voiceId);
      if (sid < 0) {
        throw new SpeechProviderError(
          `Unknown local voice preset "${synthesisOptions.voiceId}".`,
          'text-to-speech',
        );
      }
      const tts = await getTts();
      const generated = await tts.generateAsync({
        text: trimmed,
        sid,
        speed: synthesisOptions.speed ?? 1,
        // Electron rejects N-API external ArrayBuffers. The addon otherwise
        // defaults to an external buffer for TTS output, which makes its
        // settlement reject with a generic "TTS settlement failed" error.
        enableExternalBuffer: false,
      });
      if (!generated.samples || generated.samples.length === 0) {
        throw new SpeechProviderError(
          'The local text-to-speech model returned no audio.',
          'text-to-speech',
        );
      }
      return {
        audio: encodeWavPcm16(
          generated.samples,
          generated.sampleRate || 24_000,
        ),
        mimeType: 'audio/wav',
      };
    },

    dispose() {
      recognizerPromise = null;
      ttsPromise = null;
      sherpa = null;
    },
  };
}
