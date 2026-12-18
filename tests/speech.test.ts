import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  audioCapabilitySchema,
  providerSchema,
  saveProviderInputSchema,
  storedProviderSchema,
} from '../src/shared/provider-contracts';
import {
  createOpenAiCompatibleSpeechToTextAdapter,
  createOpenAiCompatibleTextToSpeechAdapter,
  resolveSpeechEndpoint,
  speechBaseUrl,
  type SpeechFetch,
} from '../src/main/speech/openai-compatible-speech-adapter';
import {
  createProviderSpeechAdapter,
  createSpeechAdapterConfig,
  createSpeechTestWav,
  testSpeechConnection,
} from '../src/main/speech/provider-speech-adapter';
import {
  SpeechCapabilityUnavailableError,
  type SpeechAdapterOptions,
} from '../src/main/speech/speech-adapter';

const baseProvider = {
  id: '11111111-1111-4111-8111-111111111111',
  kind: 'custom' as const,
  name: 'Voice backend',
  model: 'chat-model',
  baseUrl: 'https://speech.example/v1',
  enabled: true,
  allowPrivateNetwork: false,
  hasApiKey: true,
  hasCustomHeaders: false,
  models: [],
};

test('parses legacy stored providers with speech capabilities disabled by default', () => {
  const stored = storedProviderSchema.parse({
    ...baseProvider,
    apiKey: 'secret',
    customHeaders: {},
  });
  assert.deepEqual(stored.capabilities, {
    chat: true,
    speechToText: { enabled: false, model: '', parameters: {} },
    textToSpeech: { enabled: false, model: '', parameters: {} },
  });
  assert.equal(stored.model, 'chat-model');
  assert.equal(stored.baseUrl, 'https://speech.example/v1');
});

test('parses public providers and independent audio capability configuration', () => {
  const provider = providerSchema.parse({
    ...baseProvider,
    capabilities: {
      speechToText: {
        enabled: true,
        model: 'whisper-1',
        parameters: { language: 'en' },
      },
      textToSpeech: {
        enabled: true,
        model: 'neural-tts',
        endpoint: 'https://audio.example/v1/speech',
        parameters: { response_format: 'wav', speed: 1 },
      },
    },
  });
  assert.equal(provider.capabilities.chat, true);
  assert.deepEqual(provider.capabilities.speechToText, {
    enabled: true,
    model: 'whisper-1',
    parameters: { language: 'en' },
  });
  assert.deepEqual(provider.capabilities.textToSpeech, {
    enabled: true,
    model: 'neural-tts',
    endpoint: 'https://audio.example/v1/speech',
    parameters: { response_format: 'wav', speed: 1 },
  });
});

test('requires a model only for enabled audio capabilities', () => {
  assert.doesNotThrow(() =>
    audioCapabilitySchema.parse({ enabled: false, model: '' }),
  );
  assert.throws(
    () => audioCapabilitySchema.parse({ enabled: true, model: '' }),
    /model identifier is required/i,
  );
  assert.throws(
    () =>
      saveProviderInputSchema.parse({
        ...baseProvider,
        capabilities: {
          chat: true,
          speechToText: { enabled: true, model: '' },
          textToSpeech: { enabled: false, model: '' },
        },
      }),
    /model identifier is required/i,
  );
});

test('resolves speech endpoints from the provider base URL and allows per-capability overrides', () => {
  assert.equal(
    resolveSpeechEndpoint('speech-to-text', {
      kind: 'custom',
      baseUrl: 'https://speech.example/v1/',
    }),
    'https://speech.example/v1/audio/transcriptions',
  );
  assert.equal(
    resolveSpeechEndpoint('text-to-speech', {
      kind: 'custom',
      baseUrl: 'https://speech.example/v1',
    }),
    'https://speech.example/v1/audio/speech',
  );
  assert.equal(
    resolveSpeechEndpoint('text-to-speech', {
      kind: 'custom',
      baseUrl: 'https://speech.example/v1',
      endpoint: 'https://audio.example/custom/tts',
    }),
    'https://audio.example/custom/tts',
  );
  assert.equal(speechBaseUrl('openai'), 'https://api.openai.com/v1');
  assert.throws(
    () => resolveSpeechEndpoint('speech-to-text', { kind: 'google' }),
    (error: unknown) =>
      error instanceof SpeechCapabilityUnavailableError &&
      /endpoint override/i.test(error.message),
  );
});

test('rejects speech use when a capability is disabled or has no model', () => {
  const config = createSpeechAdapterConfig(
    {
      kind: 'custom',
      name: 'Voice backend',
      baseUrl: 'https://speech.example/v1',
      apiKey: 'secret',
      capabilities: {
        chat: true,
        speechToText: { enabled: false, model: '', parameters: {} },
        textToSpeech: { enabled: false, model: '', parameters: {} },
      },
    },
    'speech-to-text',
  );

  assert.equal(config.providerName, 'Voice backend');
  assert.throws(
    () =>
      createProviderSpeechAdapter(
        {
          kind: 'custom',
          name: 'Voice backend',
          baseUrl: 'https://speech.example/v1',
          apiKey: 'secret',
          capabilities: {
            chat: true,
            speechToText: { enabled: false, model: '', parameters: {} },
            textToSpeech: { enabled: false, model: '', parameters: {} },
          },
        },
        'speech-to-text',
      ),
    (error: unknown) =>
      error instanceof SpeechCapabilityUnavailableError &&
      /not enabled/i.test(error.message) &&
      /chat completions will not be used/i.test(error.message),
  );

  assert.throws(
    () =>
      createOpenAiCompatibleSpeechToTextAdapter({
        ...config,
        enabled: true,
        model: '',
      }),
    /no model identifier/i,
  );
});

test('sends multipart transcription requests with provider credentials and parameters', async () => {
  let requestedUrl = '';
  let requestedHeaders: Record<string, string> = {};
  let requestedForm: FormData | undefined;
  const fetchFn: SpeechFetch = async (url, init) => {
    requestedUrl = url;
    requestedHeaders = (init?.headers ?? {}) as Record<string, string>;
    requestedForm = init?.body as FormData;
    return new Response(JSON.stringify({ text: 'hello world' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const adapter = createOpenAiCompatibleSpeechToTextAdapter(
    {
      providerName: 'Voice backend',
      kind: 'custom',
      baseUrl: 'https://speech.example/v1',
      apiKey: 'secret-key',
      customHeaders: { 'x-extra': 'value', 'content-type': 'wrong' },
      enabled: true,
      model: 'whisper-1',
      parameters: {
        model: 'ignored-model',
        file: 'ignored-file',
        language: 'en',
        temperature: 0,
      },
    },
    { fetchFn },
  );

  const audio = createSpeechTestWav({ durationMs: 50 });
  const result = await adapter.transcribe({
    audio,
    fileName: 'clip.wav',
    mimeType: 'audio/wav',
  });

  assert.deepEqual(result, { text: 'hello world' });
  assert.equal(requestedUrl, 'https://speech.example/v1/audio/transcriptions');
  assert.equal(requestedHeaders.authorization, 'Bearer secret-key');
  assert.equal(requestedHeaders['x-extra'], 'value');
  assert.equal(requestedHeaders['content-type'], undefined);
  assert.ok(requestedForm);
  assert.equal(requestedForm.get('model'), 'whisper-1');
  assert.equal(requestedForm.get('language'), 'en');
  assert.equal(requestedForm.get('temperature'), '0');
  assert.equal(requestedForm.get('file') instanceof Blob, true);
});

test('sends JSON speech synthesis requests and returns audio bytes', async () => {
  let requestedUrl = '';
  let requestedBody: Record<string, unknown> = {};
  const fetchFn: SpeechFetch = async (url, init) => {
    requestedUrl = url;
    requestedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { 'content-type': 'audio/wav' },
    });
  };

  const adapter = createOpenAiCompatibleTextToSpeechAdapter(
    {
      providerName: 'Voice backend',
      kind: 'custom',
      baseUrl: 'https://speech.example/v1/ignored',
      endpoint: 'https://audio.example/custom/speech',
      apiKey: 'secret-key',
      customHeaders: { 'x-extra': 'value' },
      enabled: true,
      model: 'neural-tts',
      parameters: { voice: 'alloy', response_format: 'wav', model: 'wrong' },
    },
    { fetchFn },
  );

  const result = await adapter.synthesize({ text: 'Hello there' });

  assert.deepEqual([...result.audio], [1, 2, 3]);
  assert.equal(result.mimeType, 'audio/wav');
  assert.equal(requestedUrl, 'https://audio.example/custom/speech');
  assert.equal(requestedBody.model, 'neural-tts');
  assert.equal(requestedBody.input, 'Hello there');
  assert.equal(requestedBody.voice, 'alloy');
  assert.equal(requestedBody.response_format, 'wav');
});

test('explains unavailable speech endpoints clearly without falling back to chat', async () => {
  const fetchFn: SpeechFetch = async () =>
    new Response('<!DOCTYPE html><html>Bad gateway</html>', {
      status: 502,
      headers: { 'content-type': 'text/html; charset=UTF-8' },
    });
  const result = await testSpeechConnection(
    {
      capability: 'text-to-speech',
      providerName: 'Voice backend',
      kind: 'custom',
      baseUrl: 'https://speech.example/v1',
      apiKey: 'secret-key',
      customHeaders: {},
      enabled: true,
      model: 'neural-tts',
      parameters: {},
    },
    { fetchFn },
  );
  assert.equal(result.ok, false);
  assert.match(result.message, /HTTP 502/);
  assert.match(result.message, /neural-tts/);
  assert.match(result.message, /unavailable|not be supported/i);
});

test('connection tests run separately for each audio capability', async () => {
  let calls = 0;
  const fetchFn: SpeechFetch = async (url) => {
    calls += 1;
    if (url.endsWith('/audio/transcriptions')) {
      return new Response(JSON.stringify({ text: '' }), { status: 200 });
    }
    return new Response(new Uint8Array([1, 2]), {
      status: 200,
      headers: { 'content-type': 'audio/wav' },
    });
  };
  const options: SpeechAdapterOptions & { fetchFn: SpeechFetch } = { fetchFn };

  const disabled = await testSpeechConnection(
    {
      capability: 'speech-to-text',
      providerName: 'Voice backend',
      kind: 'custom',
      baseUrl: 'https://speech.example/v1',
      apiKey: 'secret-key',
      enabled: false,
      model: '',
      parameters: {},
    },
    options,
  );
  assert.equal(disabled.ok, false);
  assert.match(disabled.message, /not enabled/i);
  assert.equal(calls, 0);

  const stt = await testSpeechConnection(
    {
      capability: 'speech-to-text',
      providerName: 'Voice backend',
      kind: 'custom',
      baseUrl: 'https://speech.example/v1',
      apiKey: 'secret-key',
      enabled: true,
      model: 'whisper-1',
      parameters: {},
    },
    options,
  );
  assert.equal(stt.ok, true);
  assert.match(stt.message, /Speech-to-text connection succeeded/);
  assert.equal(calls, 1);

  const tts = await testSpeechConnection(
    {
      capability: 'text-to-speech',
      providerName: 'Voice backend',
      kind: 'custom',
      baseUrl: 'https://speech.example/v1',
      apiKey: 'secret-key',
      enabled: true,
      model: 'neural-tts',
      parameters: {},
    },
    options,
  );
  assert.equal(tts.ok, true);
  assert.match(tts.message, /Text-to-speech connection succeeded/);
  assert.equal(calls, 2);
});
