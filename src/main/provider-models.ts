import type { ProviderKind, ProviderModel } from '../shared/provider-contracts';

const MODEL_LIST_TIMEOUT_MS = 8_000;
const MAX_MODEL_LIST_BYTES = 2_000_000;
const MAX_MODELS = 1_000;
const NON_CHAT_MODEL_PATTERN = /embedding|moderation/i;

export type ModelSourceProvider = {
  kind: ProviderKind;
  name: string;
  baseUrl?: string;
  apiKey: string;
  customHeaders: Record<string, string>;
};

type FetchLike = (
  input: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<Response>;

export class ProviderModelsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderModelsError';
  }
}

export function providerModelsUrl(provider: ModelSourceProvider): string {
  switch (provider.kind) {
    case 'google':
      return 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000';
    case 'anthropic':
      return 'https://api.anthropic.com/v1/models?limit=1000';
    case 'groq':
      return 'https://api.groq.com/openai/v1/models';
    case 'openrouter':
      return 'https://openrouter.ai/api/v1/models';
    case 'openai':
      return 'https://api.openai.com/v1/models';
    case 'custom':
      if (!provider.baseUrl) {
        throw new ProviderModelsError(
          'The custom provider has no API base URL.',
        );
      }
      return `${provider.baseUrl}/models`;
  }
}

function authHeaders(provider: ModelSourceProvider): Record<string, string> {
  if (!provider.apiKey) return {};
  if (provider.kind === 'google') {
    return { 'x-goog-api-key': provider.apiKey };
  }
  if (provider.kind === 'anthropic') {
    return {
      'x-api-key': provider.apiKey,
      'anthropic-version': '2023-06-01',
    };
  }
  return { authorization: `Bearer ${provider.apiKey}` };
}

function readString(
  record: Record<string, unknown>,
  keys: string[],
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed) return trimmed;
    }
  }
  return undefined;
}

function readPositiveInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const rounded = Math.floor(value);
  if (rounded <= 0 || rounded > 100_000_000) return undefined;
  return rounded;
}

function readContextWindow(
  record: Record<string, unknown>,
): number | undefined {
  const candidates = [
    record.context_window,
    record.context_length,
    record.contextWindow,
    record.inputTokenLimit,
    record.max_context_length,
    record.maxContextLength,
    record.max_tokens,
  ];
  for (const candidate of candidates) {
    const value = readPositiveInteger(candidate);
    if (value) return value;
  }
  const topProvider = record.top_provider;
  if (typeof topProvider === 'object' && topProvider !== null) {
    const value = readPositiveInteger(
      (topProvider as Record<string, unknown>).context_length,
    );
    if (value) return value;
  }
  return undefined;
}

function modelListFromPayload(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (typeof payload !== 'object' || payload === null) return [];
  const record = payload as Record<string, unknown>;
  for (const key of ['data', 'models']) {
    const value = record[key];
    if (Array.isArray(value)) return value;
  }
  return [];
}

function normalizeModel(
  raw: unknown,
  kind: ProviderKind,
): ProviderModel | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const record = raw as Record<string, unknown>;
  if (record.available === false) return undefined;

  let id = readString(record, ['id', 'model', 'name']);
  if (!id && typeof record.name === 'string') id = record.name;
  if (!id) return undefined;
  if (kind === 'google' && id.startsWith('models/')) {
    id = id.slice('models/'.length);
  }
  if (!id || id.length > 200) return undefined;

  const displayName = readString(record, [
    'display_name',
    'displayName',
    'title',
  ]);
  const genericName = readString(record, ['name']);
  const name =
    displayName ??
    (genericName && genericName !== id && genericName !== `models/${id}`
      ? genericName
      : undefined);

  const supported = record.supportedGenerationMethods;
  if (Array.isArray(supported) && !supported.includes('generateContent')) {
    return undefined;
  }
  if (NON_CHAT_MODEL_PATTERN.test(id)) return undefined;

  const contextWindow = readContextWindow(record);
  return {
    id,
    ...(name && name.length <= 200 ? { name } : {}),
    ...(contextWindow ? { contextWindow } : {}),
  };
}

export function normalizeModelList(
  payload: unknown,
  kind: ProviderKind,
): ProviderModel[] {
  const models: ProviderModel[] = [];
  const seen = new Set<string>();
  for (const raw of modelListFromPayload(payload)) {
    const model = normalizeModel(raw, kind);
    if (!model || seen.has(model.id)) continue;
    seen.add(model.id);
    models.push(model);
    if (models.length >= MAX_MODELS) break;
  }
  return models;
}

export async function fetchProviderModels(
  provider: ModelSourceProvider,
  fetchFn: FetchLike = fetch,
): Promise<ProviderModel[]> {
  const url = providerModelsUrl(provider);
  let response: Response;
  try {
    response = await fetchFn(url, {
      headers: {
        accept: 'application/json',
        ...authHeaders(provider),
        ...provider.customHeaders,
      },
      signal: AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS),
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === 'TimeoutError' || error.name === 'AbortError')
    ) {
      throw new ProviderModelsError(
        'Timed out while loading models from the provider.',
      );
    }
    throw new ProviderModelsError(
      'Unable to reach the provider to load models. Check the endpoint and your connection.',
    );
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new ProviderModelsError(
        `The provider rejected the API key while loading models (HTTP ${response.status}).`,
      );
    }
    if (response.status === 404) {
      throw new ProviderModelsError(
        'The provider does not expose a model list at this endpoint (HTTP 404).',
      );
    }
    if (response.status === 429) {
      throw new ProviderModelsError(
        'The provider rate-limited the model list request (HTTP 429). Try again shortly.',
      );
    }
    throw new ProviderModelsError(
      `The provider returned HTTP ${response.status} while loading models.`,
    );
  }

  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new ProviderModelsError(
      'The provider returned an unreadable model list.',
    );
  }
  if (Buffer.byteLength(text) > MAX_MODEL_LIST_BYTES) {
    throw new ProviderModelsError(
      'The provider returned an oversized model list.',
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new ProviderModelsError(
      'The provider returned an invalid model list.',
    );
  }

  const models = normalizeModelList(payload, provider.kind);
  if (models.length === 0) {
    throw new ProviderModelsError(
      'The provider returned no usable models from its model list.',
    );
  }
  return models;
}
