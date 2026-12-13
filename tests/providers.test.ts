import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ProviderModelsError,
  fetchProviderModels,
  normalizeModelList,
  providerModelsUrl,
} from '../src/main/provider-models';

test('normalizes an OpenAI-compatible model list with names and context windows', () => {
  const models = normalizeModelList(
    {
      object: 'list',
      data: [
        {
          id: 'glm-5.3-flash',
          object: 'model',
          created: 0,
          owned_by: 'freellmapi',
          name: 'GLM 5.3 Flash',
          context_window: 800_000,
          context_length: 800_000,
          available: true,
          unavailable_reason: null,
          execution_status: 'ready',
        },
        { id: 'retired-model', available: false },
        { id: 'glm-5.3-flash', name: 'Duplicate entry' },
        { id: 'text-embedding-3-small', context_window: 8_191 },
      ],
    },
    'custom',
  );

  assert.deepEqual(models, [
    { id: 'glm-5.3-flash', name: 'GLM 5.3 Flash', contextWindow: 800_000 },
  ]);
});

test('normalizes Google models and ignores non-chat generation methods', () => {
  const models = normalizeModelList(
    {
      models: [
        {
          name: 'models/gemini-2.5-flash',
          displayName: 'Gemini 2.5 Flash',
          inputTokenLimit: 1_048_576,
          supportedGenerationMethods: ['generateContent'],
        },
        {
          name: 'models/text-embedding-004',
          displayName: 'Text Embedding',
          supportedGenerationMethods: ['embedContent'],
        },
      ],
    },
    'google',
  );

  assert.deepEqual(models, [
    {
      id: 'gemini-2.5-flash',
      name: 'Gemini 2.5 Flash',
      contextWindow: 1_048_576,
    },
  ]);
});

test('normalizes Anthropic model lists', () => {
  const models = normalizeModelList(
    {
      data: [
        {
          id: 'claude-3-7-sonnet-latest',
          display_name: 'Claude 3.7 Sonnet',
          type: 'model',
        },
      ],
    },
    'anthropic',
  );

  assert.deepEqual(models, [
    { id: 'claude-3-7-sonnet-latest', name: 'Claude 3.7 Sonnet' },
  ]);
});

test('builds the documented model list URL for each provider kind', () => {
  const base = {
    name: 'provider',
    apiKey: 'key',
    customHeaders: {},
  };
  assert.equal(
    providerModelsUrl({
      ...base,
      kind: 'custom',
      baseUrl: 'https://api.example.com/v1',
    }),
    'https://api.example.com/v1/models',
  );
  assert.equal(
    providerModelsUrl({ ...base, kind: 'openai' }),
    'https://api.openai.com/v1/models',
  );
  assert.equal(
    providerModelsUrl({ ...base, kind: 'google' }),
    'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',
  );
});

test('fetches models with bearer auth and merges custom headers', async () => {
  let requestedUrl = '';
  let requestedHeaders: Record<string, string> = {};
  const fetchFn = async (
    url: string,
    init?: { headers?: Record<string, string> },
  ) => {
    requestedUrl = url;
    requestedHeaders = init?.headers ?? {};
    return new Response(
      JSON.stringify({
        data: [{ id: 'model-a', name: 'Model A', context_window: 128_000 }],
      }),
      { status: 200 },
    );
  };

  const models = await fetchProviderModels(
    {
      kind: 'custom',
      name: 'Custom',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'secret-key',
      customHeaders: { 'x-extra': 'value' },
    },
    fetchFn,
  );

  assert.equal(requestedUrl, 'https://api.example.com/v1/models');
  assert.equal(requestedHeaders.authorization, 'Bearer secret-key');
  assert.equal(requestedHeaders['x-extra'], 'value');
  assert.deepEqual(models, [
    { id: 'model-a', name: 'Model A', contextWindow: 128_000 },
  ]);
});

test('reports rejected keys and empty model lists clearly', async () => {
  await assert.rejects(
    fetchProviderModels(
      {
        kind: 'openai',
        name: 'OpenAI',
        apiKey: 'bad-key',
        customHeaders: {},
      },
      async () => new Response('unauthorized', { status: 401 }),
    ),
    (error: unknown) =>
      error instanceof ProviderModelsError &&
      error.message.includes('rejected the API key'),
  );

  await assert.rejects(
    fetchProviderModels(
      {
        kind: 'openai',
        name: 'OpenAI',
        apiKey: 'key',
        customHeaders: {},
      },
      async () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
    ),
    (error: unknown) =>
      error instanceof ProviderModelsError &&
      error.message.includes('no usable models'),
  );
});
