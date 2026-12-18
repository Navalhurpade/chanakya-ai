import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  audioCapabilitySchema,
  providerSchema,
  saveProviderInputSchema,
  storedProviderSchema,
} from '../src/shared/provider-contracts';
import {
  decodeWavPcm16,
  encodeWavPcm16,
} from '../src/shared/audio-wav';
import {
  LOCAL_SPEECH_VOICE_PRESETS,
  defaultLocalSpeechSettings,
  localSpeechSettingsSchema,
  localSpeechVoiceSpeakerId,
} from '../src/shared/voice-contracts';
import {
  createLocalSpeechToTextAdapter,
  createLocalTextToSpeechAdapter,
} from '../src/main/speech/local-speech-adapter';
import {
  createLocalSpeechEngine,
  normalizeLocalSpeechText,
  type SherpaModule,
} from '../src/main/speech/local-speech-engine';
import { createVoiceSettingsStore } from '../src/main/voice/voice-settings-store';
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
  SpeechProviderError,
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

test('validates synthesized audio content types and binary payloads', async () => {
  const wav = createSpeechTestWav({ durationMs: 30 });
  let response = new Response(wav, {
    status: 200,
    headers: { 'content-type': 'application/octet-stream' },
  });
  const fetchFn: SpeechFetch = async () => response;
  const adapter = createOpenAiCompatibleTextToSpeechAdapter(
    {
      providerName: 'Voice backend',
      kind: 'custom',
      baseUrl: 'https://speech.example/v1',
      apiKey: 'secret',
      enabled: true,
      model: 'auto',
      parameters: {},
    },
    { fetchFn },
  );

  const octet = await adapter.synthesize({ text: 'Hello' });
  assert.equal(octet.mimeType, 'audio/wav');
  assert.deepEqual([...octet.audio], [...wav]);

  response = new Response(JSON.stringify({ error: 'not audio' }), {
    status: 200,
    headers: { 'content-type': 'audio/mpeg' },
  });
  await assert.rejects(
    adapter.synthesize({ text: 'Hello' }),
    /did not return audio/i,
  );

  response = new Response('plain text failure', {
    status: 200,
    headers: { 'content-type': 'text/plain' },
  });
  await assert.rejects(
    adapter.synthesize({ text: 'Hello' }),
    /did not return audio/i,
  );

  response = new Response(new Uint8Array([1, 2, 3, 4]), {
    status: 200,
    headers: { 'content-type': 'application/octet-stream' },
  });
  await assert.rejects(
    adapter.synthesize({ text: 'Hello' }),
    /not a recognized audio format/i,
  );

  response = new Response(new Uint8Array(0), {
    status: 200,
    headers: { 'content-type': 'audio/wav' },
  });
  await assert.rejects(
    adapter.synthesize({ text: 'Hello' }),
    /empty audio response/i,
  );
});

test('rejects HTML transcription responses and reports network failures and cancellation', async () => {
  const adapter = createOpenAiCompatibleSpeechToTextAdapter(
    {
      providerName: 'Voice backend',
      kind: 'custom',
      baseUrl: 'https://speech.example/v1',
      apiKey: 'secret',
      enabled: true,
      model: 'auto',
      parameters: {},
    },
    {
      fetchFn: async () =>
        new Response('<!DOCTYPE html><html>not an API</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    },
  );
  await assert.rejects(
    adapter.transcribe({
      audio: createSpeechTestWav({ durationMs: 20 }),
      mimeType: 'audio/wav',
    }),
    /did not return a transcription/i,
  );

  const networkAdapter = createOpenAiCompatibleSpeechToTextAdapter(
    {
      providerName: 'Voice backend',
      kind: 'custom',
      baseUrl: 'https://speech.example/v1',
      apiKey: 'secret',
      enabled: true,
      model: 'auto',
      parameters: {},
    },
    {
      fetchFn: async () => {
        throw new TypeError('fetch failed');
      },
    },
  );
  await assert.rejects(
    networkAdapter.transcribe({
      audio: createSpeechTestWav({ durationMs: 20 }),
    }),
    /Unable to reach Voice backend/i,
  );

  const controller = new AbortController();
  const abortableAdapter = createOpenAiCompatibleTextToSpeechAdapter(
    {
      providerName: 'Voice backend',
      kind: 'custom',
      baseUrl: 'https://speech.example/v1',
      apiKey: 'secret',
      enabled: true,
      model: 'auto',
      parameters: {},
    },
    {
      fetchFn: async (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          const abort = () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          };
          if (init?.signal?.aborted) abort();
          else init?.signal?.addEventListener('abort', abort, { once: true });
        }),
    },
  );
  const pending = abortableAdapter.synthesize({
    text: 'Cancel me',
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(pending, /was cancelled/i);

  const timeoutAdapter = createOpenAiCompatibleSpeechToTextAdapter(
    {
      providerName: 'Voice backend',
      kind: 'custom',
      baseUrl: 'https://speech.example/v1',
      apiKey: 'secret',
      enabled: true,
      model: 'auto',
      parameters: {},
    },
    {
      timeoutMs: 15,
      fetchFn: async (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          const abort = () => {
            const error = new Error('timed out');
            error.name = 'TimeoutError';
            reject(error);
          };
          if (init?.signal?.aborted) abort();
          else init?.signal?.addEventListener('abort', abort, { once: true });
        }),
    },
  );
  await assert.rejects(
    timeoutAdapter.transcribe({
      audio: createSpeechTestWav({ durationMs: 20 }),
    }),
    /Timed out/i,
  );
});

test('uses neutral default TTS voice parameters with provider overrides', async () => {
  const requests: Array<Record<string, unknown>> = [];
  const fetchFn: SpeechFetch = async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { 'content-type': 'audio/mpeg' },
    });
  };
  const defaultsAdapter = createOpenAiCompatibleTextToSpeechAdapter(
    {
      providerName: 'Voice backend',
      kind: 'custom',
      baseUrl: 'https://speech.example/v1',
      apiKey: 'secret',
      enabled: true,
      model: 'auto',
      parameters: {},
    },
    { fetchFn },
  );
  await defaultsAdapter.synthesize({ text: 'Hello' });
  assert.equal(requests[0].voice, 'alloy');
  assert.equal(requests[0].speed, 0.95);

  const overriddenAdapter = createOpenAiCompatibleTextToSpeechAdapter(
    {
      providerName: 'Voice backend',
      kind: 'custom',
      baseUrl: 'https://speech.example/v1',
      apiKey: 'secret',
      enabled: true,
      model: 'neural-tts',
      parameters: { voice: 'calm-neutral', speed: 0.9, pitch: -2 },
    },
    { fetchFn },
  );
  await overriddenAdapter.synthesize({ text: 'Hello' });
  assert.equal(requests[1].voice, 'calm-neutral');
  assert.equal(requests[1].speed, 0.9);
  assert.equal(requests[1].pitch, -2);
});

test('local speech presets default to am_michael and map to the bundled speaker table', () => {
  assert.equal(LOCAL_SPEECH_VOICE_PRESETS.length, 54);
  assert.equal(defaultLocalSpeechSettings().voice, 'am_michael');
  assert.equal(defaultLocalSpeechSettings().enabled, true);
  assert.equal(localSpeechVoiceSpeakerId('am_michael'), 16);
  assert.equal(LOCAL_SPEECH_VOICE_PRESETS[16].id, 'am_michael');
  assert.equal(localSpeechVoiceSpeakerId('af_heart'), 3);
  assert.deepEqual(
    localSpeechSettingsSchema.parse({ enabled: false, voice: 'bf_emma' }),
    { enabled: false, voice: 'bf_emma' },
  );
  assert.throws(() =>
    localSpeechSettingsSchema.parse({ enabled: true, voice: 'unknown_voice' }),
  );
});

test('local voice settings store persists presets and falls back to defaults', async () => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'chanakya-voice-settings-'),
  );
  try {
    const file = path.join(directory, 'voice-settings.json');
    const store = createVoiceSettingsStore(file);
    assert.deepEqual(await store.load(), {
      enabled: true,
      voice: 'am_michael',
    });

    await store.save({ enabled: true, voice: 'af_heart' });
    const reloaded = createVoiceSettingsStore(file);
    assert.deepEqual(await reloaded.load(), {
      enabled: true,
      voice: 'af_heart',
    });
    await assert.rejects(() =>
      store.save({ enabled: true, voice: 'not-a-voice' as never }),
    );

    await fs.writeFile(file, '{broken json', 'utf8');
    const corrupted = createVoiceSettingsStore(file);
    assert.deepEqual(await corrupted.load(), {
      enabled: true,
      voice: 'am_michael',
    });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('encodes and decodes 16-bit PCM WAV audio', () => {
  const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
  const wav = encodeWavPcm16(samples, 16_000);
  assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...wav.slice(8, 12)), 'WAVE');
  const decoded = decodeWavPcm16(wav);
  assert.equal(decoded.sampleRate, 16_000);
  assert.equal(decoded.samples.length, samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    assert.ok(Math.abs(decoded.samples[index] - samples[index]) < 0.0001);
  }
  assert.throws(
    () => decodeWavPcm16(new Uint8Array([1, 2, 3, 4, 5])),
    /Unsupported audio/,
  );
});

test('local speech adapters forward audio and voice settings and map failures', async () => {
  const wav = encodeWavPcm16(new Float32Array([0, 0.25]), 16_000);
  let transcribed = 0;
  const transcribeAdapter = createLocalSpeechToTextAdapter({
    async transcribeWav(audio) {
      transcribed += 1;
      assert.deepEqual(audio, wav);
      return '  hello local  ';
    },
  });
  assert.equal(transcribeAdapter.capability, 'speech-to-text');
  assert.deepEqual(await transcribeAdapter.transcribe({ audio: wav }), {
    text: '  hello local  ',
  });
  assert.equal(transcribed, 1);
  await assert.rejects(
    () => transcribeAdapter.transcribe({ audio: new Uint8Array() }),
    (error: unknown) =>
      error instanceof SpeechProviderError &&
      /no audio data/i.test(error.message),
  );
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    () => transcribeAdapter.transcribe({ audio: wav, signal: aborted.signal }),
    /cancelled/i,
  );
  const failingAdapter = createLocalSpeechToTextAdapter({
    async transcribeWav() {
      throw new Error('model exploded');
    },
  });
  await assert.rejects(
    () => failingAdapter.transcribe({ audio: wav }),
    (error: unknown) =>
      error instanceof SpeechProviderError &&
      /model exploded/.test(error.message),
  );

  const synthCalls: Array<{
    text: string;
    options: { voiceId: string; speed?: number };
  }> = [];
  const speechAdapter = createLocalTextToSpeechAdapter(
    {
      async synthesize(text, options) {
        synthCalls.push({ text, options });
        return { audio: wav, mimeType: 'audio/wav' };
      },
    },
    { voiceId: 'bf_emma', speed: 0.95 },
  );
  assert.equal(speechAdapter.capability, 'text-to-speech');
  const synthesized = await speechAdapter.synthesize({ text: 'Hello there' });
  assert.equal(synthesized.mimeType, 'audio/wav');
  assert.deepEqual(synthCalls[0], {
    text: 'Hello there',
    options: { voiceId: 'bf_emma', speed: 0.95 },
  });
  await assert.rejects(
    () => speechAdapter.synthesize({ text: '   ' }),
    /no text/i,
  );
});

test('local speech engine wires bundled Moonshine and Kokoro models through sherpa', async () => {
  const sttConfigs: unknown[] = [];
  const ttsConfigs: unknown[] = [];
  const generateRequests: Array<{
    text: string;
    sid: number;
    speed: number;
  }> = [];
  const waveforms: Array<{ samples: Float32Array; sampleRate: number }> = [];
  const fakeSherpa: SherpaModule = {
    OfflineRecognizer: {
      async createAsync(config) {
        sttConfigs.push(config);
        return {
          createStream() {
            return {
              acceptWaveform(waveform) {
                waveforms.push(waveform);
              },
            };
          },
          async decodeAsync() {
            return { text: ' local transcript ' };
          },
        };
      },
    },
    OfflineTts: {
      async createAsync(config) {
        ttsConfigs.push(config);
        return {
          async generateAsync(request) {
            generateRequests.push(request);
            return {
              samples: new Float32Array([0, 0.5, -0.5]),
              sampleRate: 24_000,
            };
          },
        };
      },
    },
  };
  const engine = createLocalSpeechEngine({
    modelsDir: '/bundled/speech',
    numThreads: 2,
    loadSherpa: () => fakeSherpa,
  });

  const input = encodeWavPcm16(new Float32Array([0, 0.25, -0.25]), 8_000);
  assert.equal(await engine.transcribeWav(input), 'local transcript');
  assert.equal(await engine.transcribeWav(input), 'local transcript');
  assert.equal(sttConfigs.length, 1);
  assert.equal(waveforms.length, 2);
  assert.deepEqual(
    {
      encoder: (
        sttConfigs[0] as {
          modelConfig: { moonshine: { encoder: string; mergedDecoder: string } };
        }
      ).modelConfig.moonshine.encoder,
      tokens: (sttConfigs[0] as { modelConfig: { tokens: string } }).modelConfig
        .tokens,
    },
    {
      encoder: path.join('/bundled/speech/stt/encoder_model.ort'),
      tokens: path.join('/bundled/speech/stt/tokens.txt'),
    },
  );
  assert.equal(waveforms[0].sampleRate, 8_000);
  assert.equal(waveforms[0].samples.length, 3);

  const result = await engine.synthesize('Hello local', {
    voiceId: 'am_michael',
  });
  assert.equal(result.mimeType, 'audio/wav');
  assert.equal(ttsConfigs.length, 1);
  assert.deepEqual(generateRequests[0], {
    text: 'Hello local',
    sid: 16,
    speed: 1,
    enableExternalBuffer: false,
  });
  const decoded = decodeWavPcm16(result.audio);
  assert.equal(decoded.sampleRate, 24_000);
  assert.deepEqual([...decoded.samples].map((value) => Math.round(value * 2) / 2), [
    0, 0.5, -0.5,
  ]);
  await engine.warmup();
  assert.equal(sttConfigs.length, 1);
  assert.equal(ttsConfigs.length, 1);
});

test('normalizes typographic punctuation and contractions missing from the bundled lexicon', () => {
  assert.equal(
    normalizeLocalSpeechText('  What\u2019s the plan \u2014 that\u2019ll work  '),
    'What is the plan, that will work',
  );
  assert.equal(normalizeLocalSpeechText("That's fine."), 'That is fine.');
  assert.equal(normalizeLocalSpeechText('That will work.'), 'That will work.');
});
