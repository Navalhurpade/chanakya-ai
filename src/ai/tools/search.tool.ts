import { z } from 'zod';

export const searchToolInputSchema = z.object({
  query: z.string().trim().min(1).max(1000),
  max_results: z.number().int().min(1).max(10).default(5),
  topic: z.string().trim().min(1).max(80).default('general'),
  include_answer: z.boolean().default(true),
});

export const searchToolOutputSchema = z.object({
  query: z.string().max(1000),
  answer: z.string().max(20_000).optional(),
  results: z.array(
    z.object({
      title: z.string().max(500),
      url: z.string().max(2048),
      content: z.string().max(12_000),
      score: z.number().optional(),
    }),
  ),
  provider: z.string().max(80).optional(),
  engine: z.string().max(80).optional(),
});

const searchProviderResponseSchema = z.object({
  query: z.string().max(1000),
  answer: z.string().max(100_000).nullable().optional(),
  results: z.array(
    z.object({
      title: z.string().max(500),
      url: z.string().max(2048),
      content: z.string().max(100_000),
      score: z.number().optional(),
    }),
  ),
  provider: z.string().max(80).optional(),
  engine: z.string().max(80).optional(),
});

export const SEARCH_RESPONSE_MAX_BYTES = 1_000_000;

export async function executeSearchRequest(
  url: string,
  headers: Record<string, string>,
  input: z.infer<typeof searchToolInputSchema>,
  signal: AbortSignal,
) {
  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 30_000);
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });

  try {
    if (signal.aborted) throw new Error('Search was cancelled.');
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          ...headers,
          'content-type': 'application/json',
        },
        body: JSON.stringify(input),
        signal: controller.signal,
        redirect: 'error',
      });
    } catch (error) {
      if (signal.aborted) throw new Error('Search was cancelled.');
      if (timedOut) throw new Error('The search provider request timed out.');
      throw new Error('The search provider request failed.', { cause: error });
    }

    if (!response.ok) {
      throw new Error(`The search provider returned HTTP ${response.status}.`);
    }
    const body = await readBoundedResponse(response, controller.signal);
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch (error) {
      throw new Error('The search provider returned invalid JSON.', {
        cause: error,
      });
    }

    let result: z.infer<typeof searchProviderResponseSchema>;
    try {
      result = searchProviderResponseSchema.parse(json);
    } catch (error) {
      throw new Error('The search provider response has an invalid shape.', {
        cause: error,
      });
    }

    return searchToolOutputSchema.parse({
      query: result.query,
      ...(result.answer ? { answer: result.answer.slice(0, 20_000) } : {}),
      results: result.results.slice(0, input.max_results).map((item) => ({
        ...item,
        content: item.content.slice(0, 12_000),
      })),
      ...(result.provider ? { provider: result.provider } : {}),
      ...(result.engine ? { engine: result.engine } : {}),
    });
  } catch (error) {
    if (signal.aborted) throw new Error('Search was cancelled.');
    if (timedOut) throw new Error('The search provider request timed out.');
    throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}

async function readBoundedResponse(
  response: Response,
  signal: AbortSignal,
): Promise<string> {
  const contentLength = Number(response.headers.get('content-length'));
  if (
    Number.isFinite(contentLength) &&
    contentLength > SEARCH_RESPONSE_MAX_BYTES
  ) {
    throw new Error('The search provider response exceeds the 1 MB limit.');
  }
  if (!response.body) {
    throw new Error('The search provider returned an empty response.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytesRead = 0;
  let body = '';
  try {
    while (true) {
      if (signal.aborted) throw new Error('The search request was cancelled.');
      const { done, value } = await reader.read();
      if (done) break;
      bytesRead += value.byteLength;
      if (bytesRead > SEARCH_RESPONSE_MAX_BYTES) {
        throw new Error('The search provider response exceeds the 1 MB limit.');
      }
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
    return body;
  } finally {
    reader.releaseLock();
  }
}
