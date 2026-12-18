import type { ProviderKind } from '../../shared/provider-contracts';
import {
  SpeechCapabilityUnavailableError,
  SpeechProviderError,
  assertSpeechCapabilityReady,
  speechCapabilityLabel,
  type SpeechAdapterOptions,
  type SpeechRequestConfig,
  type SpeechToTextAdapter,
  type SpeechToTextRequest,
  type SpeechToTextResult,
  type TextToSpeechAdapter,
  type TextToSpeechRequest,
  type TextToSpeechResult,
} from './speech-adapter';

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 50_000_000;

// A neutral, measured default for OpenAI-compatible speech endpoints. Provider
// parameter overrides (voice, speed, pitch, etc.) always take precedence, so a
// provider can use its own voice identifiers without any special casing here.
const DEFAULT_TTS_PARAMETERS = {
  voice: 'alloy',
  speed: 0.95,
} as const;

export type SpeechFetch = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export type SpeechAdapterConfig = SpeechRequestConfig & {
  kind: ProviderKind;
};

const OPENAI_COMPATIBLE_BASE_URLS: Partial<Record<ProviderKind, string>> = {
  openai: 'https://api.openai.com/v1',
  groq: 'https://api.groq.com/openai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
};

const SPEECH_ENDPOINT_PATHS = {
  'speech-to-text': '/audio/transcriptions',
  'text-to-speech': '/audio/speech',
} as const;

export function speechBaseUrl(
  kind: ProviderKind,
  baseUrl?: string,
): string | undefined {
  const candidate =
    kind === 'custom'
      ? baseUrl
      : (baseUrl ?? OPENAI_COMPATIBLE_BASE_URLS[kind]);
  const trimmed = candidate?.trim().replace(/\/+$/, '');
  return trimmed || undefined;
}

export function resolveSpeechEndpoint(
  capability: 'speech-to-text' | 'text-to-speech',
  source: {
    kind: ProviderKind;
    baseUrl?: string;
    endpoint?: string;
    providerName?: string;
  },
): string {
  const override = source.endpoint?.trim();
  if (override) return override;

  const baseUrl = speechBaseUrl(source.kind, source.baseUrl);
  if (!baseUrl) {
    const providerName = source.providerName ?? 'This provider';
    throw new SpeechCapabilityUnavailableError(
      capability,
      `${providerName} does not define an OpenAI-compatible base URL for ${speechCapabilityLabel(capability).toLowerCase()}. Set an audio endpoint override in the provider settings.`,
    );
  }
  return `${baseUrl}${SPEECH_ENDPOINT_PATHS[capability]}`;
}

function requestSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function buildHeaders(
  config: SpeechAdapterConfig,
  contentType?: string,
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(config.customHeaders ?? {})) {
    if (!contentType && name.toLowerCase() === 'content-type') continue;
    headers[name] = value;
  }
  if (config.apiKey?.trim()) {
    headers.authorization = `Bearer ${config.apiKey.trim()}`;
  }
  headers.accept = contentType
    ? 'audio/*, application/json'
    : 'application/json';
  if (contentType) headers['content-type'] = contentType;
  return headers;
}

async function readErrorDetail(
  response: Response,
): Promise<string | undefined> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    return undefined;
  }
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith('<')) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === 'string') return parsed.slice(0, 500);
    if (typeof parsed === 'object' && parsed !== null) {
      const record = parsed as Record<string, unknown>;
      const nested =
        typeof record.error === 'object' && record.error !== null
          ? (record.error as Record<string, unknown>).message
          : undefined;
      const message =
        nested ??
        record.message ??
        (typeof record.error === 'string' ? record.error : undefined) ??
        (typeof record.detail === 'string' ? record.detail : undefined);
      if (typeof message === 'string' && message.trim()) {
        return message.trim().slice(0, 500);
      }
    }
  } catch {
    // Plain-text error body.
  }
  return trimmed.slice(0, 300);
}

async function providerHttpError(
  response: Response,
  capability: 'speech-to-text' | 'text-to-speech',
  config: SpeechAdapterConfig,
  endpoint: string,
): Promise<SpeechProviderError> {
  const label = speechCapabilityLabel(capability).toLowerCase();
  const detail = await readErrorDetail(response);
  const status = response.status;
  const suffix = detail ? `: ${detail}` : '.';

  if (status === 401 || status === 403) {
    return new SpeechProviderError(
      `The provider rejected the API key while connecting to ${label} (HTTP ${status}).`,
      capability,
      status,
    );
  }
  if (status === 404) {
    return new SpeechProviderError(
      `The ${label} endpoint was not found at ${endpoint} (HTTP 404). This provider may not support ${label}.`,
      capability,
      status,
    );
  }
  if (status === 429) {
    return new SpeechProviderError(
      `The provider rate-limited the ${label} request (HTTP 429). Try again shortly.`,
      capability,
      status,
    );
  }
  if (status === 502 || status === 503 || status === 504) {
    return new SpeechProviderError(
      `The ${label} service returned HTTP ${status} for model "${config.model}". The model may not be supported by this endpoint or the upstream speech service may be unavailable${suffix}`,
      capability,
      status,
    );
  }
  if (status === 400 || status === 422) {
    return new SpeechProviderError(
      `The provider rejected the ${label} request (HTTP ${status})${suffix}`,
      capability,
      status,
    );
  }
  return new SpeechProviderError(
    `The provider returned HTTP ${status} while connecting to ${label}${suffix}`,
    capability,
    status,
  );
}

function validateParameters(
  parameters: Record<string, string | number | boolean>,
  capability: 'speech-to-text' | 'text-to-speech',
) {
  if (Object.keys(parameters).length > 32) {
    throw new SpeechProviderError(
      `${speechCapabilityLabel(capability)} request has too many parameters.`,
      capability,
    );
  }
}

function isAbortLikeError(
  error: unknown,
): error is { name: string; message?: string } {
  if (typeof error !== 'object' || error === null || !('name' in error)) {
    return false;
  }
  const name = String((error as { name: unknown }).name);
  return name === 'AbortError' || name === 'TimeoutError';
}

function mapRequestError(
  error: unknown,
  capability: 'speech-to-text' | 'text-to-speech',
  providerName: string,
): SpeechProviderError {
  if (error instanceof SpeechProviderError) return error;
  if (isAbortLikeError(error)) {
    if (error.name === 'AbortError') {
      return new SpeechProviderError(
        `The ${speechCapabilityLabel(capability).toLowerCase()} request was cancelled.`,
        capability,
      );
    }
    return new SpeechProviderError(
      `Timed out while connecting to ${speechCapabilityLabel(capability).toLowerCase()} for ${providerName}.`,
      capability,
    );
  }
  return new SpeechProviderError(
    `Unable to reach ${providerName} for ${speechCapabilityLabel(capability).toLowerCase()}. Check the endpoint and your connection.`,
    capability,
  );
}

function bytesStartWith(bytes: Uint8Array, signature: number[], offset = 0) {
  if (bytes.length < offset + signature.length) return false;
  return signature.every(
    (value, index) => bytes[offset + index] === value,
  );
}

function asciiBytes(value: string): number[] {
  return Array.from(value, (character) => character.charCodeAt(0));
}

// Content-type headers are not always reliable on OpenAI-compatible speech
// relays, so octet-stream or missing types are verified against common audio
// container signatures before the bytes are passed to playback.
export function sniffAudioMimeType(bytes: Uint8Array): string | undefined {
  if (bytes.length === 0) return undefined;
  if (
    bytesStartWith(bytes, asciiBytes('RIFF')) &&
    bytesStartWith(bytes, asciiBytes('WAVE'), 8)
  ) {
    return 'audio/wav';
  }
  if (bytesStartWith(bytes, asciiBytes('ID3'))) return 'audio/mpeg';
  if (bytes.length >= 2 && bytes[0] === 0xff) {
    const second = bytes[1];
    if (
      (second & 0xe0) === 0xe0 &&
      second !== 0xff &&
      (second & 0x06) !== 0
    ) {
      return 'audio/mpeg';
    }
  }
  if (bytesStartWith(bytes, asciiBytes('OggS'))) return 'audio/ogg';
  if (bytesStartWith(bytes, asciiBytes('fLaC'))) return 'audio/flac';
  if (bytesStartWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return 'audio/webm';
  if (
    bytesStartWith(bytes, asciiBytes('ftyp'), 4) ||
    bytesStartWith(bytes, asciiBytes('styp'), 4)
  ) {
    return 'audio/mp4';
  }
  if (bytesStartWith(bytes, asciiBytes('FORM'))) return 'audio/aiff';
  if (bytesStartWith(bytes, asciiBytes('caff'))) return 'audio/x-caf';
  return undefined;
}

function looksLikeTextPayload(bytes: Uint8Array): boolean {
  const preview = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.slice(0, 512))
    .trimStart();
  if (!preview) return false;
  const first = preview[0];
  if (first !== '{' && first !== '[' && first !== '<') return false;
  // Binary audio containers do not begin with JSON/XML/HTML markers. Only flag
  // payloads whose preview is overwhelmingly printable text.
  let printable = 0;
  const limit = Math.min(preview.length, 256);
  for (let index = 0; index < limit; index += 1) {
    const code = preview.charCodeAt(index);
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 126)) {
      printable += 1;
    }
  }
  return limit > 0 && printable / limit > 0.9;
}

function bodyPreview(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.slice(0, 4_096))
    .trim()
    .slice(0, 300);
}

function encodedParameters(
  parameters: Record<string, string | number | boolean>,
): Record<string, string | number | boolean> {
  return { ...parameters };
}

export function createOpenAiCompatibleSpeechToTextAdapter(
  config: SpeechAdapterConfig,
  options: SpeechAdapterOptions & { fetchFn?: SpeechFetch } = {},
): SpeechToTextAdapter {
  const capability = 'speech-to-text' as const;
  assertSpeechCapabilityReady(config, capability);
  const endpoint = resolveSpeechEndpoint(capability, config);
  const fetchFn = options.fetchFn ?? (fetch as SpeechFetch);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    capability,
    async transcribe(
      request: SpeechToTextRequest,
    ): Promise<SpeechToTextResult> {
      if (request.audio.byteLength === 0) {
        throw new SpeechProviderError(
          'Speech-to-text request has no audio data.',
          capability,
        );
      }
      validateParameters(config.parameters, capability);

      const form = new FormData();
      const parameters = encodedParameters(config.parameters);
      delete parameters.model;
      delete parameters.file;
      form.set('model', config.model.trim());
      for (const [name, value] of Object.entries(parameters)) {
        if (name === 'model' || name === 'file') continue;
        form.set(name, String(value));
      }
      const audio = new Uint8Array(request.audio);
      form.set(
        'file',
        new Blob([audio], { type: request.mimeType ?? 'audio/wav' }),
        request.fileName ?? 'audio.wav',
      );

      let response: Response;
      try {
        response = await fetchFn(endpoint, {
          method: 'POST',
          headers: buildHeaders(config),
          body: form,
          signal: requestSignal(timeoutMs, request.signal),
        });
      } catch (error) {
        throw mapRequestError(error, capability, config.providerName);
      }

      if (!response.ok) {
        throw await providerHttpError(response, capability, config, endpoint);
      }

      let body: string;
      try {
        body = await response.text();
      } catch (error) {
        throw mapRequestError(error, capability, config.providerName);
      }
      if (body.length > 2_000_000) {
        throw new SpeechProviderError(
          'The provider returned an oversized transcription response.',
          capability,
        );
      }

      const responseContentType =
        response.headers.get('content-type')?.split(';')[0]?.trim() ?? '';
      if (
        responseContentType.includes('html') ||
        /^\s*</.test(body.slice(0, 64))
      ) {
        throw new SpeechProviderError(
          `The speech-to-text endpoint did not return a transcription (received ${responseContentType || 'HTML'} from ${endpoint}).`,
          capability,
        );
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        const plainText = body.trim();
        if (plainText) return { text: plainText };
        throw new SpeechProviderError(
          'The provider returned an empty transcription response.',
          capability,
        );
      }

      if (typeof parsed === 'string') return { text: parsed };
      if (typeof parsed === 'object' && parsed !== null) {
        const record = parsed as Record<string, unknown>;
        if (typeof record.text === 'string') return { text: record.text };
      }
      throw new SpeechProviderError(
        'The provider returned an invalid transcription response without a text field.',
        capability,
      );
    },
  };
}

export function createOpenAiCompatibleTextToSpeechAdapter(
  config: SpeechAdapterConfig,
  options: SpeechAdapterOptions & { fetchFn?: SpeechFetch } = {},
): TextToSpeechAdapter {
  const capability = 'text-to-speech' as const;
  assertSpeechCapabilityReady(config, capability);
  const endpoint = resolveSpeechEndpoint(capability, config);
  const fetchFn = options.fetchFn ?? (fetch as SpeechFetch);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    capability,
    async synthesize(
      request: TextToSpeechRequest,
    ): Promise<TextToSpeechResult> {
      if (!request.text.trim()) {
        throw new SpeechProviderError(
          'Text-to-speech request has no text.',
          capability,
        );
      }
      validateParameters(config.parameters, capability);

      const parameters = {
        ...DEFAULT_TTS_PARAMETERS,
        ...encodedParameters(config.parameters),
      };
      const body = JSON.stringify({
        ...parameters,
        model: config.model.trim(),
        input: request.text,
      });

      let response: Response;
      try {
        response = await fetchFn(endpoint, {
          method: 'POST',
          headers: buildHeaders(config, 'application/json'),
          body,
          signal: requestSignal(timeoutMs, request.signal),
        });
      } catch (error) {
        throw mapRequestError(error, capability, config.providerName);
      }

      if (!response.ok) {
        throw await providerHttpError(response, capability, config, endpoint);
      }

      const declaredLength = Number(
        response.headers.get('content-length')?.trim() ?? '',
      );
      if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
        throw new SpeechProviderError(
          'The provider returned an oversized audio response.',
          capability,
          response.status,
        );
      }

      let bytes: Uint8Array;
      try {
        const buffer = await response.arrayBuffer();
        if (buffer.byteLength > MAX_RESPONSE_BYTES) {
          throw new SpeechProviderError(
            'The provider returned an oversized audio response.',
            capability,
          );
        }
        bytes = new Uint8Array(buffer);
      } catch (error) {
        throw mapRequestError(error, capability, config.providerName);
      }
      if (bytes.byteLength === 0) {
        throw new SpeechProviderError(
          'The provider returned an empty audio response.',
          capability,
        );
      }

      const rawContentType =
        response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ??
        '';
      if (looksLikeTextPayload(bytes)) {
        const preview = bodyPreview(bytes);
        throw new SpeechProviderError(
          `The text-to-speech endpoint did not return audio (received ${rawContentType || 'a text payload'})${preview ? `: ${preview}` : '.'}`,
          capability,
          response.status,
        );
      }

      const sniffed = sniffAudioMimeType(bytes);
      let mimeType: string;
      if (rawContentType.startsWith('audio/')) {
        mimeType = rawContentType;
      } else if (
        rawContentType === 'application/octet-stream' ||
        rawContentType === ''
      ) {
        if (!sniffed) {
          throw new SpeechProviderError(
            `The text-to-speech endpoint returned data that is not a recognized audio format${rawContentType ? ` (${rawContentType})` : ''}.`,
            capability,
            response.status,
          );
        }
        mimeType = sniffed;
      } else {
        const preview = bodyPreview(bytes);
        throw new SpeechProviderError(
          `The text-to-speech endpoint did not return audio (received ${rawContentType})${preview ? `: ${preview}` : '.'}`,
          capability,
          response.status,
        );
      }
      return { audio: bytes, mimeType };
    },
  };
}
