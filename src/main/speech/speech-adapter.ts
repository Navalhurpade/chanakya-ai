import type {
  SpeechCapabilityKey,
  SpeechRequestParameters,
} from '../../shared/provider-contracts';

export type SpeechToTextRequest = {
  audio: Uint8Array;
  fileName?: string;
  mimeType?: string;
  signal?: AbortSignal;
};

export type SpeechToTextResult = {
  text: string;
};

export type TextToSpeechRequest = {
  text: string;
  signal?: AbortSignal;
};

export type TextToSpeechResult = {
  audio: Uint8Array;
  mimeType: string;
};

export interface SpeechToTextAdapter {
  readonly capability: 'speech-to-text';
  transcribe(request: SpeechToTextRequest): Promise<SpeechToTextResult>;
}

export interface TextToSpeechAdapter {
  readonly capability: 'text-to-speech';
  synthesize(request: TextToSpeechRequest): Promise<TextToSpeechResult>;
}

export type SpeechAdapterOptions = {
  timeoutMs?: number;
};

export type SpeechRequestConfig = {
  providerName: string;
  baseUrl?: string;
  apiKey?: string;
  customHeaders?: Record<string, string>;
  enabled: boolean;
  model: string;
  endpoint?: string;
  parameters: SpeechRequestParameters;
};

export class SpeechProviderError extends Error {
  constructor(
    message: string,
    readonly capability: SpeechCapabilityKey,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'SpeechProviderError';
  }
}

export class SpeechCapabilityUnavailableError extends SpeechProviderError {
  constructor(capability: SpeechCapabilityKey, message: string) {
    super(message, capability);
    this.name = 'SpeechCapabilityUnavailableError';
  }
}

export function speechCapabilityLabel(capability: SpeechCapabilityKey): string {
  return capability === 'speech-to-text' ? 'Speech-to-text' : 'Text-to-speech';
}

export function assertSpeechCapabilityReady(
  config: SpeechRequestConfig,
  capability: SpeechCapabilityKey,
) {
  const label = speechCapabilityLabel(capability);
  if (!config.enabled) {
    throw new SpeechCapabilityUnavailableError(
      capability,
      `${label} is not enabled for ${config.providerName}. Enable this capability in the provider settings; chat completions will not be used for speech.`,
    );
  }
  if (!config.model.trim()) {
    throw new SpeechCapabilityUnavailableError(
      capability,
      `${label} is enabled for ${config.providerName}, but no model identifier is configured. Add one in the provider settings.`,
    );
  }
}
