import type {
  AudioCapabilityConfig,
  ProviderCapabilities,
  ProviderKind,
  SpeechCapabilityKey,
  SpeechConnectionTestResult,
} from '../../shared/provider-contracts';
import {
  createOpenAiCompatibleSpeechToTextAdapter,
  createOpenAiCompatibleTextToSpeechAdapter,
  type SpeechAdapterConfig,
  type SpeechFetch,
} from './openai-compatible-speech-adapter';
import {
  speechCapabilityLabel,
  type SpeechAdapterOptions,
  type SpeechToTextAdapter,
  type TextToSpeechAdapter,
} from './speech-adapter';

export type SpeechProviderSource = {
  kind: ProviderKind;
  name: string;
  baseUrl?: string;
  apiKey?: string;
  customHeaders?: Record<string, string>;
  capabilities: ProviderCapabilities;
};

export type SpeechConnectionTestConfig = SpeechAdapterConfig & {
  capability: SpeechCapabilityKey;
};

export function getProviderAudioCapability(
  provider: Pick<SpeechProviderSource, 'capabilities'>,
  capability: SpeechCapabilityKey,
): AudioCapabilityConfig {
  return capability === 'speech-to-text'
    ? provider.capabilities.speechToText
    : provider.capabilities.textToSpeech;
}

export function createSpeechAdapterConfig(
  provider: SpeechProviderSource,
  capability: SpeechCapabilityKey,
): SpeechConnectionTestConfig {
  const audio = getProviderAudioCapability(provider, capability);
  return {
    capability,
    providerName: provider.name,
    kind: provider.kind,
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey ?? '',
    customHeaders: provider.customHeaders ?? {},
    enabled: audio.enabled,
    model: audio.model,
    endpoint: audio.endpoint,
    parameters: audio.parameters,
  };
}

export function createProviderSpeechAdapter(
  provider: SpeechProviderSource,
  capability: 'speech-to-text',
  options?: SpeechAdapterOptions & { fetchFn?: SpeechFetch },
): SpeechToTextAdapter;
export function createProviderSpeechAdapter(
  provider: SpeechProviderSource,
  capability: 'text-to-speech',
  options?: SpeechAdapterOptions & { fetchFn?: SpeechFetch },
): TextToSpeechAdapter;
export function createProviderSpeechAdapter(
  provider: SpeechProviderSource,
  capability: SpeechCapabilityKey,
  options?: SpeechAdapterOptions & { fetchFn?: SpeechFetch },
): SpeechToTextAdapter | TextToSpeechAdapter;
export function createProviderSpeechAdapter(
  provider: SpeechProviderSource,
  capability: SpeechCapabilityKey,
  options?: SpeechAdapterOptions & { fetchFn?: SpeechFetch },
): SpeechToTextAdapter | TextToSpeechAdapter {
  const config = createSpeechAdapterConfig(provider, capability);
  return capability === 'speech-to-text'
    ? createOpenAiCompatibleSpeechToTextAdapter(config, options)
    : createOpenAiCompatibleTextToSpeechAdapter(config, options);
}

export function createSpeechTestWav(options?: {
  durationMs?: number;
  sampleRate?: number;
}): Uint8Array {
  const durationMs = options?.durationMs ?? 250;
  const sampleRate = options?.sampleRate ?? 8_000;
  const sampleCount = Math.max(
    1,
    Math.round((sampleRate * durationMs) / 1_000),
  );
  const dataBytes = sampleCount * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);
  return new Uint8Array(buffer);
}

export async function testSpeechConnection(
  config: SpeechConnectionTestConfig,
  options: SpeechAdapterOptions & { fetchFn?: SpeechFetch } = {},
): Promise<SpeechConnectionTestResult> {
  const { capability } = config;
  const label = speechCapabilityLabel(capability);
  if (!config.enabled) {
    return {
      capability,
      ok: false,
      message: `${label} is not enabled for ${config.providerName}. Enable it in the provider settings; chat completions will not be used for speech.`,
    };
  }
  if (!config.model.trim()) {
    return {
      capability,
      ok: false,
      message: `${label} is enabled for ${config.providerName}, but no model identifier is configured.`,
    };
  }

  try {
    if (capability === 'speech-to-text') {
      const adapter = createOpenAiCompatibleSpeechToTextAdapter(
        config,
        options,
      );
      await adapter.transcribe({
        audio: createSpeechTestWav(),
        fileName: 'connection-test.wav',
        mimeType: 'audio/wav',
      });
      return {
        capability,
        ok: true,
        message: `Speech-to-text connection succeeded with model "${config.model}".`,
      };
    }

    const adapter = createOpenAiCompatibleTextToSpeechAdapter(config, options);
    const result = await adapter.synthesize({ text: 'Connection test.' });
    return {
      capability,
      ok: true,
      message: `Text-to-speech connection succeeded with model "${config.model}" (${result.audio.byteLength} bytes of ${result.mimeType}).`,
    };
  } catch (error) {
    return {
      capability,
      ok: false,
      message:
        error instanceof Error
          ? error.message
          : `${label} connection test failed unexpectedly.`,
    };
  }
}
