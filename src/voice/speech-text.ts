export type SpeechChunkerOptions = {
  minChars?: number;
  maxChars?: number;
  firstChunkMinChars?: number;
  firstChunkMaxChars?: number;
};

export type SpeechChunker = {
  push(delta: string): string[];
  flush(): string[];
  reset(): void;
};

const DEFAULT_MIN_CHARS = 48;
const DEFAULT_MAX_CHARS = 320;
// Streaming responses should start speaking as soon as the first sentence is
// ready. Later chunks can stay larger to keep synthesized audio flowing
// without frequent gaps.
const DEFAULT_FIRST_CHUNK_MIN_CHARS = 12;
const DEFAULT_FIRST_CHUNK_MAX_CHARS = 120;

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

// Converts Markdown-ish assistant output into natural spoken text. Code,
// links, URLs, tables, and Markdown formatting are omitted so they are not
// read aloud verbatim.
export function speechTextFromMarkdown(markdown: string): string {
  // Remove fenced code blocks (including unclosed streaming fences) before
  // line processing so their contents are never spoken.
  const withoutFences = markdown.replace(/(```+|~~~+)[\s\S]*?(?:\1|$)/g, ' ');
  const lines = withoutFences.replace(/\r\n?/g, '\n').split('\n');
  const keptLines: string[] = [];
  let inFence = false;
  let fenceMarker: '```' | '~~~' | null = null;

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1].startsWith('```') ? '```' : '~~~';
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (marker === fenceMarker) {
        inFence = false;
        fenceMarker = null;
      }
      continue;
    }
    if (inFence) continue;
    if (!line.trim()) {
      keptLines.push('');
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) continue;
    if (/^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line)) {
      continue;
    }
    keptLines.push(line);
  }

  let text = keptLines
    .map((line) =>
      line
        .replace(/^\s{0,3}#{1,6}\s+/, '')
        .replace(/\s+#+\s*$/, '')
        .replace(/^\s*>\s?/, '')
        .replace(/^\s*\[[ xX]\]\s+/, '')
        .replace(/^\s*([-*+]|\d+[.)])\s+/, '')
        .replace(/^\s*\|/, '')
        .replace(/\|\s*$/, '')
        .replace(/\|/g, ', '),
    )
    .join('\n');

  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  text = text.replace(/\[([^\]]+)\]\(([^)]*)\)/g, (_match, label: string) => {
    const labelText = label.replace(/[`*_~]/g, ' ').trim();
    if (!labelText || /^(https?:\/\/|www\.)/i.test(labelText)) return ' ';
    return ` ${labelText} `;
  });
  text = text.replace(/<(?:https?:\/\/|mailto:)[^>]+>/gi, ' ');
  text = text.replace(/<[^>]+>/g, ' ');
  text = text.replace(/https?:\/\/\S+/gi, ' ');
  text = text.replace(/\bwww\.\S+/gi, ' ');
  text = text.replace(/`([^`]*)`/g, ' $1 ');
  text = text.replace(/`/g, ' ');
  text = text.replace(/\*\*|__|~~/g, ' ');
  text = text.replace(/[*~]/g, ' ');
  text = text.replace(/_/g, ' ');
  text = decodeBasicEntities(text);
  return normalizeWhitespace(text);
}

function findLastSentenceBoundary(text: string, limit: number): number {
  let boundary = 0;
  const max = Math.min(text.length, limit);
  for (let index = 0; index < max; index += 1) {
    const character = text[index];
    if (
      character !== '.' &&
      character !== '!' &&
      character !== '?' &&
      character !== '…'
    ) {
      continue;
    }
    let end = index + 1;
    while (end < text.length && /[.!?…"'\])]/.test(text[end])) end += 1;
    const next = text[end];
    if (next === undefined || /\s/.test(next)) {
      boundary = end;
    }
  }
  return boundary;
}

function findLastClauseBoundary(text: string, limit: number): number {
  const max = Math.min(text.length, limit);
  for (let index = max - 1; index > 0; index -= 1) {
    if (!'[,;:\u2013\u2014]'.includes(text[index])) continue;
    const next = text[index + 1];
    if (next === undefined || /\s/.test(next)) return index + 1;
  }
  return 0;
}

function findLastWhitespace(text: string, limit: number): number {
  const max = Math.min(text.length, limit);
  for (let index = max - 1; index > 0; index -= 1) {
    if (/\s/.test(text[index])) return index;
  }
  return 0;
}

function createSpeechChunkerWithOptions(
  options: SpeechChunkerOptions = {},
): SpeechChunker {
  const minChars = options.minChars ?? DEFAULT_MIN_CHARS;
  const maxChars = Math.max(options.maxChars ?? DEFAULT_MAX_CHARS, minChars);
  const firstChunkMinChars = Math.min(
    options.firstChunkMinChars ?? DEFAULT_FIRST_CHUNK_MIN_CHARS,
    minChars,
  );
  const firstChunkMaxChars = Math.min(
    Math.max(
      options.firstChunkMaxChars ?? DEFAULT_FIRST_CHUNK_MAX_CHARS,
      firstChunkMinChars,
    ),
    maxChars,
  );
  let rawRemainder = '';
  let pendingSpeech = '';
  let emittedChunk = false;

  function findRawBoundary(flush: boolean): number {
    if (flush) return rawRemainder.length;
    let lastBoundary = 0;
    let lineStart = 0;
    let inFence = false;
    let fenceMarker: '```' | '~~~' | null = null;

    while (lineStart < rawRemainder.length) {
      const newlineIndex = rawRemainder.indexOf('\n', lineStart);
      const hasNewline = newlineIndex !== -1;
      const lineEnd = hasNewline ? newlineIndex : rawRemainder.length;
      const line = rawRemainder.slice(lineStart, lineEnd);
      const fenceMatch = line.match(/^\s*(```+|~~~+)/);
      if (fenceMatch) {
        const marker = fenceMatch[1].startsWith('```') ? '```' : '~~~';
        if (!inFence) {
          inFence = true;
          fenceMarker = marker;
        } else if (marker === fenceMarker) {
          inFence = false;
          fenceMarker = null;
        }
        lineStart = hasNewline ? lineEnd + 1 : rawRemainder.length;
        continue;
      }

      if (!inFence) {
        for (let index = lineStart; index < lineEnd; index += 1) {
          const character = rawRemainder[index];
          if (
            character !== '.' &&
            character !== '!' &&
            character !== '?' &&
            character !== '…'
          ) {
            continue;
          }
          let end = index + 1;
          while (end < lineEnd && /[.!?…"'\])]/.test(rawRemainder[end])) {
            end += 1;
          }
          const next = rawRemainder[end];
          if (next !== ' ' && next !== '\t' && next !== '\n') continue;
          let tokenStart = index;
          while (
            tokenStart > lineStart &&
            !/\s/.test(rawRemainder[tokenStart - 1])
          ) {
            tokenStart -= 1;
          }
          const token = rawRemainder.slice(tokenStart, end);
          if (token.includes('://') || /^\(?www\./i.test(token)) continue;
          lastBoundary = end;
        }

        if (hasNewline) {
          const trimmed = line.trim();
          if (trimmed && !trimmed.startsWith('|')) {
            lastBoundary = lineEnd + 1;
          }
        }
      }
      lineStart = hasNewline ? lineEnd + 1 : rawRemainder.length;
    }
    return lastBoundary;
  }

  function drainRaw(flush: boolean) {
    let produced = '';
    while (rawRemainder.length > 0) {
      const boundary = findRawBoundary(flush);
      if (boundary <= 0) break;
      const segment = rawRemainder.slice(0, boundary);
      rawRemainder = rawRemainder.slice(boundary);
      const speech = speechTextFromMarkdown(segment);
      if (speech) produced = `${produced} ${speech}`;
      if (flush && rawRemainder.length === 0) break;
    }
    if (flush && rawRemainder.length > 0) {
      const speech = speechTextFromMarkdown(rawRemainder);
      rawRemainder = '';
      if (speech) produced = `${produced} ${speech}`;
    }
    if (produced) {
      pendingSpeech = normalizeWhitespace(`${pendingSpeech} ${produced}`);
    }
  }

  function takeChunks(force: boolean): string[] {
    const chunks: string[] = [];
    let text = pendingSpeech;
    while (text.length > 0) {
      const isFirstChunk = !emittedChunk && chunks.length === 0;
      const threshold = isFirstChunk ? firstChunkMinChars : minChars;
      const limit = isFirstChunk ? firstChunkMaxChars : maxChars;
      if (!force && text.length < threshold) break;
      let end = Math.min(text.length, limit);
      if (end < text.length) {
        const sentenceBoundary = findLastSentenceBoundary(text, limit);
        if (sentenceBoundary >= Math.min(threshold, limit)) {
          end = sentenceBoundary;
        } else {
          const clauseBoundary = isFirstChunk
            ? findLastClauseBoundary(text, limit)
            : 0;
          if (clauseBoundary >= Math.min(threshold, limit)) {
            end = clauseBoundary;
          } else {
            const whitespace = findLastWhitespace(text, limit);
            end = whitespace > 0 ? whitespace : limit;
          }
        }
      }
      const chunk = text.slice(0, end).trim();
      text = text.slice(end).trim();
      if (chunk) {
        chunks.push(chunk);
        emittedChunk = true;
      }
      if (!force && text.length < minChars) break;
    }
    pendingSpeech = text;
    return chunks;
  }

  return {
    push(delta) {
      if (!delta) return [];
      rawRemainder += delta;
      drainRaw(false);
      return takeChunks(false);
    },
    flush() {
      drainRaw(true);
      return takeChunks(true);
    },
    reset() {
      rawRemainder = '';
      pendingSpeech = '';
      emittedChunk = false;
    },
  };
}

export function createSpeechChunker(
  options?: SpeechChunkerOptions,
): SpeechChunker {
  return createSpeechChunkerWithOptions(options);
}

export function splitSpeechChunks(
  text: string,
  options?: SpeechChunkerOptions,
): string[] {
  const chunker = createSpeechChunker(options);
  const chunks = [...chunker.push(text), ...chunker.flush()];
  return chunks;
}
