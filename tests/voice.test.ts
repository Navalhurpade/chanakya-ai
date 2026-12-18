import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  base64ToBytes,
  bytesToBase64,
  voiceSynthesizeInputSchema,
  voiceTranscribeInputSchema,
} from '../src/shared/voice-contracts';
import { sendMessageInputSchema } from '../src/shared/chat-contracts';
import { storedProviderSchema } from '../src/shared/provider-contracts';
import { createAgentService } from '../src/ai/agent-service';
import { createVoiceService } from '../src/main/voice/voice-service';
import type {
  SpeechToTextAdapter,
  TextToSpeechAdapter,
} from '../src/main/speech/speech-adapter';
import {
  createAudioRecorder,
  VoiceInputError,
  type AudioRecorderOptions,
  type AudioRecording,
  type MediaRecorderFactory,
  type MediaRecorderLike,
} from '../src/voice/audio-recorder';
import {
  createEnergyVad,
  createSilenceSamples,
  createToneSamples,
} from '../src/voice/vad';
import {
  createSpeechChunker,
  speechTextFromMarkdown,
  splitSpeechChunks,
} from '../src/voice/speech-text';
import {
  createSpeechPlaybackQueue,
  type SpeechAudio,
} from '../src/voice/speech-playback-queue';
import {
  createVoiceController,
  type VoiceController,
  type VoiceState,
} from '../src/voice/voice-controller';
import {
  createContinuousListener,
  type ContinuousListener,
  type ContinuousListenerCallbacks,
} from '../src/voice/continuous-listener';

const provider = storedProviderSchema.parse({
  id: '11111111-1111-4111-8111-111111111111',
  kind: 'custom',
  name: 'Voice backend',
  model: 'chat-model',
  baseUrl: 'https://speech.example/v1',
  apiKey: 'secret',
  enabled: true,
  allowPrivateNetwork: false,
  customHeaders: {},
});

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function tick(ms = 0) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 1_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for condition.');
    }
    await tick(2);
  }
}

function uniqueConsecutive(states: VoiceState[]): VoiceState[] {
  return states.filter(
    (state, index) => index === 0 || state !== states[index - 1],
  );
}

function recording(overrides: Partial<AudioRecording> = {}): AudioRecording {
  return {
    audio: new Uint8Array([5, 6, 7]),
    mimeType: 'audio/webm',
    fileName: 'voice.webm',
    durationMs: 400,
    ...overrides,
  };
}

test('voice contracts validate base64 audio and synthesize text boundaries', () => {
  const original = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
  const encoded = bytesToBase64(original);
  assert.deepEqual([...base64ToBytes(encoded)], [...original]);

  const requestId = '22222222-2222-4222-8222-222222222222';
  const providerId = '11111111-1111-4111-8111-111111111111';
  const parsed = voiceTranscribeInputSchema.parse({
    requestId,
    providerId,
    audioBase64: encoded,
    mimeType: 'audio/webm',
  });
  assert.equal(parsed.requestId, requestId);

  assert.throws(() =>
    voiceTranscribeInputSchema.parse({
      requestId,
      providerId,
      audioBase64: 'not base64!',
    }),
  );
  assert.throws(() =>
    voiceTranscribeInputSchema.parse({
      requestId: 'not-a-uuid',
      providerId,
      audioBase64: encoded,
    }),
  );
  assert.equal(
    voiceSynthesizeInputSchema.parse({
      requestId,
      providerId,
      text: '  Hello there  ',
    }).text,
    'Hello there',
  );
  assert.throws(() =>
    voiceSynthesizeInputSchema.parse({
      requestId,
      providerId,
      text: 'x'.repeat(4_001),
    }),
  );
});

test('speech text strips Markdown, code blocks, links, and URLs before speaking', () => {
  const markdown = [
    '# Welcome back',
    '',
    '**Hello** there. Check [the documentation](https://example.com/docs) or https://example.com/raw.',
    '',
    '```ts',
    'const secret = "do not speak";',
    '```',
    '',
    'Use `npm test` now!',
    '',
    '| Column | Value |',
    '| --- | --- |',
    '| Alpha | Beta |',
  ].join('\n');
  const speech = speechTextFromMarkdown(markdown);
  assert.match(speech, /Welcome back/);
  assert.match(speech, /Hello there/);
  assert.match(speech, /the documentation/);
  assert.match(speech, /Use npm test now!/);
  assert.doesNotMatch(speech, /https?:\/\//);
  assert.doesNotMatch(speech, /const secret/);
  assert.doesNotMatch(speech, /[`*#|]/);
  assert.doesNotMatch(speech, /do not speak/);
});

test('streaming speech chunker splits at sentences, waits for enough text, and flushes safely', () => {
  const chunker = createSpeechChunker({
    minChars: 60,
    maxChars: 120,
    firstChunkMinChars: 60,
  });
  const first = chunker.push('Short opening sentence. ');
  assert.deepEqual(first, []);
  const second = chunker.push(
    'This next sentence supplies enough words to reach the minimum chunk size. ',
  );
  assert.equal(second.length, 1);
  assert.match(second[0], /Short opening sentence\. This next sentence/);

  const longText =
    'This is a deliberately long sentence that should be broken only at a natural boundary when it exceeds the configured maximum chunk length for speech playback, and then the following sentence finishes the thought.';
  const chunks = splitSpeechChunks(longText, { minChars: 40, maxChars: 90 });
  assert.ok(chunks.length >= 2);
  assert.equal(chunks.join(' '), longText);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 90, `chunk too long: ${chunk.length}`);
    assert.ok(chunk.trim().length > 0);
  }
  for (const chunk of chunks.slice(0, -1)) {
    assert.ok(chunk.length >= 40);
  }

  const fenced = createSpeechChunker({ minChars: 20, maxChars: 100 });
  const codeChunks = [
    ...fenced.push('Before the code.\n```js\nconst hidden = 1;\n'),
    ...fenced.push('```\nAfter the code sentence. '),
    ...fenced.flush(),
  ];
  const joinedCode = codeChunks.join(' ');
  assert.match(joinedCode, /Before the code\./);
  assert.match(joinedCode, /After the code sentence\./);
  assert.doesNotMatch(joinedCode, /const hidden/);
});

test('streaming speech chunker emits the first sentence promptly, then batches later sentences', () => {
  const chunker = createSpeechChunker();
  assert.deepEqual(chunker.push('Quick update on the task. '), [
    'Quick update on the task.',
  ]);

  assert.deepEqual(chunker.push('Now I am checking the relevant files. '), []);
  const batched = chunker.push(
    'This sentence pushes the running narration over the minimum chunk size. ',
  );
  assert.equal(batched.length, 1);
  assert.match(
    batched[0],
    /^Now I am checking the relevant files\. This sentence/,
  );

  const longFirstSentence =
    'Alright, let me take a look at the voice pipeline first, then I will trace how streaming speech chunks are queued and played back for each response.';
  const promptFirst = createSpeechChunker({
    minChars: 20,
    maxChars: 200,
    firstChunkMaxChars: 90,
  });
  const promptChunks = promptFirst.push(`${longFirstSentence} `);
  assert.ok(promptChunks.length >= 1);
  assert.match(promptChunks[0], /first,$/);
  assert.equal(
    [...promptChunks, ...promptFirst.flush()].join(' '),
    longFirstSentence,
  );
});

test('energy VAD endpoints speech, ignores short noise, and discards too-short blips', () => {
  const vad = createEnergyVad({
    threshold: 0.02,
    speechStartMs: 100,
    speechEndMs: 300,
    minSpeechMs: 150,
    adaptNoiseFloor: false,
  });
  const tone = createToneSamples(0.2);
  const silence = createSilenceSamples();
  assert.equal(vad.process(tone, 0), 'silence');
  assert.equal(vad.process(tone, 50), 'silence');
  assert.equal(vad.process(tone, 100), 'speech-start');
  assert.equal(vad.process(tone, 150), 'speech');
  assert.equal(vad.getState(), 'speech');
  assert.equal(vad.process(silence, 200), 'speech');
  assert.equal(vad.process(silence, 300), 'speech');
  assert.equal(vad.process(silence, 400), 'speech');
  assert.equal(vad.process(silence, 450), 'speech-end');
  assert.equal(vad.getState(), 'silence');

  assert.equal(vad.process(tone, 500), 'silence');
  assert.equal(vad.process(silence, 550), 'silence');

  assert.equal(vad.process(tone, 600), 'silence');
  assert.equal(vad.process(tone, 650), 'silence');
  assert.equal(vad.process(tone, 700), 'speech-start');
  assert.equal(vad.process(silence, 1_000), 'speech-discarded');
});

type FakeRecorderBehavior = {
  startError?: Error;
  stopError?: Error;
  constructorError?: Error;
  emitErrorOnStop?: boolean;
  noData?: boolean;
  chunks?: Blob[];
};

class FakeTrack {
  enabled = true;
  stopped = false;
  stop() {
    this.stopped = true;
  }
}

class FakeStream {
  tracks = [new FakeTrack()];
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks;
  }
}

function createFakeMediaRecorderClass(
  behavior: FakeRecorderBehavior = {},
): MediaRecorderFactory {
  return class FakeMediaRecorder implements MediaRecorderLike {
    static isTypeSupported(mimeType: string) {
      return mimeType === 'audio/webm;codecs=opus';
    }
    mimeType: string;
    state = 'inactive';
    private listeners = new Map<string, Set<(event: unknown) => void>>();

    constructor(
      private readonly stream: FakeStream,
      options?: { mimeType?: string },
    ) {
      if (behavior.constructorError) throw behavior.constructorError;
      this.mimeType = options?.mimeType ?? 'audio/webm';
    }

    addEventListener(type: string, listener: (event: unknown) => void) {
      const set = this.listeners.get(type) ?? new Set();
      set.add(listener);
      this.listeners.set(type, set);
    }

    removeEventListener(type: string, listener: (event: unknown) => void) {
      this.listeners.get(type)?.delete(listener);
    }

    private dispatch(type: string, event: unknown) {
      const listeners = this.listeners.get(type);
      if (!listeners) return;
      for (const listener of listeners) {
        listener(event);
      }
    }

    start() {
      if (behavior.startError) throw behavior.startError;
      this.state = 'recording';
    }

    stop() {
      if (behavior.stopError) throw behavior.stopError;
      if (this.state === 'inactive') return;
      this.state = 'inactive';
      if (behavior.emitErrorOnStop) {
        this.dispatch('error', { error: new Error('recording failed') });
        return;
      }
      const chunks =
        behavior.chunks ??
        (behavior.noData
          ? []
          : [
              new Blob([new Uint8Array([1, 2, 3, 4])], {
                type: this.mimeType,
              }),
            ]);
      for (const chunk of chunks) {
        this.dispatch('dataavailable', { data: chunk });
      }
      this.dispatch('stop', {});
    }
  } as unknown as MediaRecorderFactory;
}

function createRecorderHarness(
  behavior: FakeRecorderBehavior = {},
  options: { now?: () => number; permissionError?: Error } = {},
) {
  const stream = new FakeStream();
  let capturedConstraints: MediaStreamConstraints | undefined;
  let levelCallback: ((level: number) => void) | undefined;
  const levels: number[] = [];
  let meterStopped = false;
  const recorder = createAudioRecorder(
    {
      onLevel: (level) => levels.push(level),
    },
    {
      requestMicrophone: async (constraints) => {
        capturedConstraints = constraints;
        if (options.permissionError) throw options.permissionError;
        return stream as unknown as MediaStream;
      },
      MediaRecorder: createFakeMediaRecorderClass(behavior),
      now: options.now,
      attachLevelMeter: (_stream, onLevel) => {
        levelCallback = onLevel;
        return {
          stop() {
            meterStopped = true;
          },
        };
      },
    },
  );
  return {
    recorder,
    stream,
    levels,
    get constraints() {
      return capturedConstraints;
    },
    get meterStopped() {
      return meterStopped;
    },
    emitLevel(level: number) {
      levelCallback?.(level);
    },
  };
}

test('audio recorder captures a clip, reports duration, and releases tracks and listeners', async () => {
  let time = 100;
  const harness = createRecorderHarness({}, { now: () => time });
  await harness.recorder.start();
  const audioConstraints = harness.constraints?.audio;
  assert.ok(audioConstraints && typeof audioConstraints === 'object');
  assert.equal(
    (audioConstraints as MediaTrackConstraints).echoCancellation,
    true,
  );
  assert.equal(harness.stream.tracks[0].stopped, false);
  assert.equal(harness.meterStopped, false);

  time = 450;
  const clip = await harness.recorder.stop();
  assert.deepEqual([...clip.audio], [1, 2, 3, 4]);
  assert.equal(clip.mimeType, 'audio/webm');
  assert.equal(clip.fileName, 'voice-recording.webm');
  assert.equal(clip.durationMs, 350);
  assert.equal(harness.stream.tracks[0].stopped, true);
  assert.equal(harness.meterStopped, true);
  await assert.rejects(
    harness.recorder.stop(),
    (error: unknown) =>
      error instanceof VoiceInputError && error.code === 'not-recording',
  );
});

test('audio recorder maps permission errors, unsupported environments, empty and short clips', async () => {
  const denied = new Error('Permission denied');
  denied.name = 'NotAllowedError';
  const permissionHarness = createRecorderHarness(
    {},
    { permissionError: denied },
  );
  await assert.rejects(
    permissionHarness.recorder.start(),
    (error: unknown) =>
      error instanceof VoiceInputError &&
      error.code === 'permission-denied' &&
      /permission was denied/i.test(error.message),
  );
  assert.equal(permissionHarness.stream.tracks[0].stopped, false);

  const missing = new Error('No device');
  missing.name = 'NotFoundError';
  const missingHarness = createRecorderHarness(
    {},
    { permissionError: missing },
  );
  await assert.rejects(
    missingHarness.recorder.start(),
    (error: unknown) =>
      error instanceof VoiceInputError && error.code === 'no-microphone',
  );

  const unsupported = createAudioRecorder(
    {},
    {
      requestMicrophone: async () => new FakeStream() as unknown as MediaStream,
      MediaRecorder: undefined,
    },
  );
  await assert.rejects(
    unsupported.start(),
    (error: unknown) =>
      error instanceof VoiceInputError && error.code === 'unsupported',
  );

  const constructorFailure = createRecorderHarness({
    constructorError: new Error('no recorder'),
  });
  await assert.rejects(constructorFailure.recorder.start(), /not supported/i);
  assert.equal(constructorFailure.stream.tracks[0].stopped, true);
  assert.equal(constructorFailure.meterStopped, true);

  let emptyTime = 100;
  const emptyHarness = createRecorderHarness(
    { noData: true },
    { now: () => emptyTime },
  );
  await emptyHarness.recorder.start();
  emptyTime = 400;
  await assert.rejects(
    emptyHarness.recorder.stop(),
    (error: unknown) =>
      error instanceof VoiceInputError && error.code === 'empty-recording',
  );
  assert.equal(emptyHarness.stream.tracks[0].stopped, true);

  let shortTime = 100;
  const shortHarness = createRecorderHarness({}, { now: () => shortTime });
  await shortHarness.recorder.start();
  shortTime = 120;
  await assert.rejects(
    shortHarness.recorder.stop(),
    (error: unknown) =>
      error instanceof VoiceInputError && error.code === 'too-short',
  );

  const errorHarness = createRecorderHarness({ emitErrorOnStop: true });
  await errorHarness.recorder.start();
  await assert.rejects(
    errorHarness.recorder.stop(),
    (error: unknown) =>
      error instanceof VoiceInputError && error.code === 'recording-failed',
  );
  assert.equal(errorHarness.stream.tracks[0].stopped, true);
});

test('audio recorder cancel stops tracks and discards an in-flight recording', async () => {
  let time = 100;
  const harness = createRecorderHarness({}, { now: () => time });
  await harness.recorder.start();
  harness.emitLevel(0.5);
  assert.deepEqual(harness.levels, [0.5]);
  harness.recorder.cancel();
  assert.equal(harness.stream.tracks[0].stopped, true);
  assert.equal(harness.meterStopped, true);
  await assert.rejects(
    harness.recorder.stop(),
    (error: unknown) =>
      error instanceof VoiceInputError && error.code === 'not-recording',
  );
});

test('voice service routes adapters, cancels in-flight requests, and reports unavailable capabilities', async () => {
  let transcribeSignal: AbortSignal | undefined;
  let synthesizeRequest: { text: string; signal?: AbortSignal } | undefined;
  const service = createVoiceService({
    loadTranscriber: async (providerId) => {
      assert.equal(providerId, provider.id);
      return {
        capability: 'speech-to-text',
        transcribe: async (request) => {
          transcribeSignal = request.signal;
          await new Promise<void>((_resolve, reject) => {
            const abort = () => {
              const error = new Error('aborted');
              error.name = 'AbortError';
              reject(error);
            };
            if (request.signal?.aborted) abort();
            else
              request.signal?.addEventListener('abort', abort, { once: true });
          });
          return { text: 'never' };
        },
      } satisfies SpeechToTextAdapter;
    },
    loadSynthesizer: async () =>
      ({
        capability: 'text-to-speech',
        synthesize: async (request) => {
          synthesizeRequest = { text: request.text, signal: request.signal };
          return { audio: new Uint8Array([9, 8, 7]), mimeType: 'audio/wav' };
        },
      }) satisfies TextToSpeechAdapter,
  });

  const requestId = crypto.randomUUID();
  const pending = service.transcribe({
    requestId,
    providerId: provider.id,
    audio: new Uint8Array([1, 2, 3]),
    mimeType: 'audio/webm',
  });
  await waitFor(() => Boolean(transcribeSignal));
  await assert.rejects(
    service.transcribe({
      requestId,
      providerId: provider.id,
      audio: new Uint8Array([1]),
    }),
    /already running/i,
  );
  assert.equal(service.cancel(requestId), true);
  assert.equal(transcribeSignal?.aborted, true);
  await assert.rejects(pending, /aborted/i);
  assert.equal(service.cancel(requestId), false);

  const synthesized = await service.synthesize({
    requestId: crypto.randomUUID(),
    providerId: provider.id,
    text: 'Hello',
  });
  assert.deepEqual([...synthesized.audio], [9, 8, 7]);
  assert.equal(synthesized.mimeType, 'audio/wav');
  assert.equal(synthesizeRequest?.text, 'Hello');
  assert.equal(synthesizeRequest?.signal?.aborted, false);

  let resolveLoader!: (adapter: SpeechToTextAdapter) => void;
  const loader = new Promise<SpeechToTextAdapter>((resolve) => {
    resolveLoader = resolve;
  });
  let adapterCalled = false;
  const delayedService = createVoiceService({
    loadTranscriber: () => loader,
    loadSynthesizer: async () =>
      ({
        capability: 'text-to-speech',
        synthesize: async () => ({
          audio: new Uint8Array([1]),
          mimeType: 'audio/mpeg',
        }),
      }) satisfies TextToSpeechAdapter,
  });
  const delayedId = crypto.randomUUID();
  const delayedPending = delayedService.transcribe({
    requestId: delayedId,
    providerId: provider.id,
    audio: new Uint8Array([1]),
  });
  assert.equal(delayedService.cancel(delayedId), true);
  resolveLoader({
    capability: 'speech-to-text',
    transcribe: async () => {
      adapterCalled = true;
      return { text: 'too late' };
    },
  });
  await assert.rejects(delayedPending, /was cancelled/i);
  assert.equal(adapterCalled, false);

  const unavailable = createVoiceService({
    loadTranscriber: async () => {
      throw new Error('Speech-to-text is not enabled for Voice backend.');
    },
    loadSynthesizer: async () => {
      throw new Error('Text-to-speech is not enabled for Voice backend.');
    },
  });
  await assert.rejects(
    unavailable.transcribe({
      requestId: crypto.randomUUID(),
      providerId: provider.id,
      audio: new Uint8Array([1]),
    }),
    /not enabled/i,
  );
  await assert.rejects(
    unavailable.synthesize({
      requestId: crypto.randomUUID(),
      providerId: provider.id,
      text: 'Hello',
    }),
    /not enabled/i,
  );
});

test('speech playback queue plays synthesized chunks in order with one-chunk prefetch and cancellation', async () => {
  const synthCalls: Array<{
    requestId: string;
    providerId: string;
    text: string;
  }> = [];
  const synthDeferreds: Array<ReturnType<typeof deferred<SpeechAudio>>> = [];
  const playCalls: Array<{
    bytes: number[];
    signal: AbortSignal;
    requestId: string;
  }> = [];
  const playDeferreds: Array<ReturnType<typeof deferred<void>>> = [];
  const cancelledSynthesis: string[] = [];
  let idleCount = 0;
  let errorCount = 0;
  let requestCounter = 0;

  const queue = createSpeechPlaybackQueue({
    generateRequestId: () =>
      `33333333-3333-4333-8333-${String(++requestCounter).padStart(12, '0')}`,
    synthesize: (job) => {
      synthCalls.push({ ...job });
      const pending = deferred<SpeechAudio>();
      synthDeferreds.push(pending);
      return pending.promise;
    },
    cancelSynthesis: (requestId) => cancelledSynthesis.push(requestId),
    playAudio: async (audio, context) => {
      playCalls.push({
        bytes: [...audio.audio],
        signal: context.signal,
        requestId: context.requestId,
      });
      const pending = deferred<void>();
      playDeferreds.push(pending);
      context.signal.addEventListener('abort', () => pending.resolve());
      await pending.promise;
    },
    onIdle: () => {
      idleCount += 1;
    },
    onError: () => {
      errorCount += 1;
    },
  });

  queue.enqueue('First sentence.', provider.id);
  queue.enqueue('Second sentence.', provider.id);
  queue.enqueue('Third sentence.', provider.id);
  assert.equal(synthCalls.length, 1);
  assert.equal(synthCalls[0].text, 'First sentence.');
  assert.equal(queue.isIdle(), false);

  synthDeferreds[0].resolve({
    audio: new Uint8Array([1]),
    mimeType: 'audio/mpeg',
  });
  await tick();
  assert.equal(playCalls.length, 1);
  assert.deepEqual(playCalls[0].bytes, [1]);
  assert.equal(synthCalls.length, 2);
  assert.equal(synthCalls[1].text, 'Second sentence.');

  playDeferreds[0].resolve();
  await tick();
  assert.equal(playCalls.length, 1);

  synthDeferreds[1].resolve({
    audio: new Uint8Array([2]),
    mimeType: 'audio/mpeg',
  });
  await tick();
  assert.equal(playCalls.length, 2);
  assert.deepEqual(playCalls[1].bytes, [2]);
  assert.equal(synthCalls.length, 3);
  assert.equal(synthCalls[2].text, 'Third sentence.');

  playDeferreds[1].resolve();
  await tick();
  synthDeferreds[2].resolve({
    audio: new Uint8Array([3]),
    mimeType: 'audio/mpeg',
  });
  await tick();
  assert.equal(playCalls.length, 3);
  assert.deepEqual(playCalls[2].bytes, [3]);
  playDeferreds[2].resolve();
  await tick();
  assert.equal(idleCount, 1);
  assert.equal(errorCount, 0);
  assert.equal(queue.isIdle(), true);
  assert.equal(queue.getState(), 'idle');

  // Cancellation aborts active audio and prefetched synthesis, ignores stale
  // results, and leaves the queue reusable.
  queue.enqueue('Cancelled one.', provider.id);
  queue.enqueue('Cancelled two.', provider.id);
  await tick();
  synthDeferreds[3].resolve({
    audio: new Uint8Array([4]),
    mimeType: 'audio/mpeg',
  });
  await tick();
  assert.equal(playCalls.length, 4);
  assert.equal(synthCalls.length, 5);
  queue.cancelAll();
  assert.equal(playCalls[3].signal.aborted, true);
  assert.ok(cancelledSynthesis.includes(synthCalls[4].requestId));
  assert.equal(queue.isIdle(), true);
  assert.equal(queue.getState(), 'idle');

  playDeferreds[3].resolve();
  synthDeferreds[4].reject(new Error('aborted'));
  await tick();
  assert.equal(playCalls.length, 4);
  assert.equal(errorCount, 0);

  queue.enqueue('Fresh start.', provider.id);
  await tick();
  assert.equal(synthCalls.length, 6);
  synthDeferreds[5].resolve({
    audio: new Uint8Array([5]),
    mimeType: 'audio/mpeg',
  });
  await tick();
  assert.equal(playCalls.length, 5);
  assert.deepEqual(playCalls[4].bytes, [5]);
  playDeferreds[4].resolve();
  await tick();
  assert.equal(queue.isIdle(), true);
  assert.equal(idleCount, 2);
});

test('speech playback queue reports synthesis errors and clears pending jobs', async () => {
  let synthCalls = 0;
  let error: Error | undefined;
  let played = 0;
  const queue = createSpeechPlaybackQueue({
    synthesize: async () => {
      synthCalls += 1;
      throw new Error(
        'The provider rate-limited the text-to-speech request (HTTP 429).',
      );
    },
    playAudio: async () => {
      played += 1;
    },
    onError: (queueError) => {
      error = queueError;
    },
  });
  queue.enqueue('First.', provider.id);
  queue.enqueue('Second.', provider.id);
  await tick();
  assert.equal(synthCalls, 1);
  assert.equal(played, 0);
  assert.match(error?.message ?? '', /rate-limited/i);
  assert.equal(queue.isIdle(), true);
});

type FakeControllerRecorderBehavior = {
  startError?: Error;
  stopError?: Error;
};

class FakeAudioRecorder {
  started = false;
  canceled = false;
  disposed = false;
  stopCalls = 0;
  private readonly behavior: FakeControllerRecorderBehavior;
  private readonly result: AudioRecording;

  constructor(
    behavior: FakeControllerRecorderBehavior = {},
    result: AudioRecording = recording(),
  ) {
    this.behavior = behavior;
    this.result = result;
  }

  async start() {
    this.started = true;
    if (this.behavior.startError) throw this.behavior.startError;
  }

  async stop() {
    this.stopCalls += 1;
    if (this.behavior.stopError) throw this.behavior.stopError;
    return this.result;
  }

  cancel() {
    this.canceled = true;
  }

  dispose() {
    this.disposed = true;
  }
}

function createRecorderFactory(
  behaviorForIndex?: (index: number) => FakeControllerRecorderBehavior,
) {
  const created: FakeAudioRecorder[] = [];
  const factory = (_options: AudioRecorderOptions) => {
    const recorder = new FakeAudioRecorder(behaviorForIndex?.(created.length));
    created.push(recorder);
    return recorder;
  };
  return { factory, created };
}

function createListenerFactory(behavior: { startError?: Error } = {}) {
  const instances: Array<{
    callbacks: ContinuousListenerCallbacks;
    listener: ContinuousListener;
    started: number;
    paused: number;
    resumed: number;
    stopped: number;
  }> = [];
  let latestCallbacks: ContinuousListenerCallbacks | undefined;
  const factory = (callbacks: ContinuousListenerCallbacks) => {
    latestCallbacks = callbacks;
    const instance = {
      callbacks,
      started: 0,
      paused: 0,
      resumed: 0,
      stopped: 0,
      listener: undefined as unknown as ContinuousListener,
    };
    instance.listener = {
      async start() {
        instance.started += 1;
        if (behavior.startError) throw behavior.startError;
      },
      pause() {
        instance.paused += 1;
      },
      resume() {
        instance.resumed += 1;
      },
      async stop() {
        instance.stopped += 1;
      },
    };
    instances.push(instance);
    return instance.listener;
  };
  return {
    factory,
    instances,
    get callbacks() {
      return latestCallbacks!;
    },
  };
}

const noopQueueDeps = {
  synthesize: async (): Promise<SpeechAudio> => ({
    audio: new Uint8Array([1]),
    mimeType: 'audio/mpeg',
  }),
  playAudio: async () => {},
};

test('push-to-talk records, transcribes once, and delivers text to the composer', async () => {
  const recorderFactory = createRecorderFactory();
  const transcriptions: AudioRecording[] = [];
  const requestIds: string[] = [];
  const delivered: string[] = [];
  const controller = createVoiceController({
    ...noopQueueDeps,
    createRecorder: recorderFactory.factory,
    transcribe: async (clip, { requestId }) => {
      transcriptions.push(clip);
      requestIds.push(requestId);
      return { text: '  Hello there  ' };
    },
    getSpeechInputError: () => null,
    onPushToTalkTranscript: (text) => delivered.push(text),
    submitContinuousTranscript: async () => {},
    cancelGeneration: async () => {},
  });
  const states: VoiceState[] = [];
  controller.subscribe((snapshot) => states.push(snapshot.state));

  await controller.startPushToTalk();
  assert.equal(controller.getSnapshot().state, 'recording');
  assert.equal(recorderFactory.created.length, 1);
  assert.equal(recorderFactory.created[0].started, true);

  await controller.startPushToTalk();
  assert.equal(recorderFactory.created.length, 1);

  await controller.stopPushToTalk();
  assert.equal(transcriptions.length, 1);
  assert.deepEqual([...transcriptions[0].audio], [5, 6, 7]);
  assert.ok(requestIds[0].length > 0);
  assert.deepEqual(delivered, ['Hello there']);
  assert.equal(controller.getSnapshot().state, 'idle');
  assert.equal(controller.getSnapshot().transcript, 'Hello there');
  assert.deepEqual(uniqueConsecutive(states), [
    'recording',
    'transcribing',
    'idle',
  ]);

  await controller.stopPushToTalk();
  assert.equal(transcriptions.length, 1);
  controller.dispose();
});

test('push-to-talk surfaces permission errors and allows retry without duplicate submissions', async () => {
  const permissionError = new VoiceInputError(
    'Microphone permission was denied. Allow microphone access and try again.',
    'permission-denied',
  );
  const recorderFactory = createRecorderFactory((index) =>
    index === 0 ? { startError: permissionError } : {},
  );
  const delivered: string[] = [];
  const controller = createVoiceController({
    ...noopQueueDeps,
    createRecorder: recorderFactory.factory,
    transcribe: async () => ({ text: 'Recovered' }),
    getSpeechInputError: () => null,
    onPushToTalkTranscript: (text) => delivered.push(text),
    submitContinuousTranscript: async () => {},
    cancelGeneration: async () => {},
  });

  await controller.startPushToTalk();
  assert.equal(controller.getSnapshot().state, 'error');
  assert.match(controller.getSnapshot().error ?? '', /permission was denied/i);
  assert.equal(recorderFactory.created.length, 1);

  await controller.startPushToTalk();
  assert.equal(controller.getSnapshot().state, 'recording');
  assert.equal(controller.getSnapshot().error, null);
  assert.equal(recorderFactory.created.length, 2);
  await controller.stopPushToTalk();
  assert.deepEqual(delivered, ['Recovered']);
  controller.dispose();
});

test('unavailable speech capabilities reject push-to-talk and continuous start before capture', async () => {
  let recorderCreates = 0;
  let listenerCreates = 0;
  const controller = createVoiceController({
    ...noopQueueDeps,
    getSpeechInputError: () =>
      'Speech-to-text is not enabled for Voice backend. Configure it in provider settings.',
    createRecorder: () => {
      recorderCreates += 1;
      return new FakeAudioRecorder();
    },
    createListener: () => {
      listenerCreates += 1;
      return createListenerFactory().factory({} as ContinuousListenerCallbacks);
    },
    transcribe: async () => ({ text: 'unused' }),
    onPushToTalkTranscript: () => {},
    submitContinuousTranscript: async () => {},
    cancelGeneration: async () => {},
  });

  await controller.startPushToTalk();
  assert.equal(controller.getSnapshot().state, 'error');
  assert.match(controller.getSnapshot().error ?? '', /not enabled/i);
  assert.equal(recorderCreates, 0);

  await controller.startContinuous();
  assert.equal(controller.getSnapshot().state, 'error');
  assert.equal(controller.getSnapshot().continuous, false);
  assert.equal(listenerCreates, 0);
  controller.dispose();
});

test('push-to-talk reports empty and failed transcriptions as errors', async () => {
  const recorderFactory = createRecorderFactory();
  let transcribeResult: (() => Promise<{ text: string }>) | undefined;
  let delivered = 0;
  const controller = createVoiceController({
    ...noopQueueDeps,
    createRecorder: recorderFactory.factory,
    transcribe: () => {
      assert.ok(transcribeResult);
      return transcribeResult();
    },
    getSpeechInputError: () => null,
    onPushToTalkTranscript: () => {
      delivered += 1;
    },
    submitContinuousTranscript: async () => {},
    cancelGeneration: async () => {},
  });

  transcribeResult = async () => ({ text: '   ' });
  await controller.startPushToTalk();
  await controller.stopPushToTalk();
  assert.equal(controller.getSnapshot().state, 'error');
  assert.match(
    controller.getSnapshot().error ?? '',
    /No speech was recognized/i,
  );

  transcribeResult = async () => {
    throw new Error(
      'The provider rate-limited the speech-to-text request (HTTP 429).',
    );
  };
  await controller.startPushToTalk();
  await controller.stopPushToTalk();
  assert.equal(controller.getSnapshot().state, 'error');
  assert.match(controller.getSnapshot().error ?? '', /rate-limited/i);
  assert.equal(delivered, 0);
  controller.dispose();
});

test('interrupt cancels active push-to-talk recording and pending transcription', async () => {
  const recorderFactory = createRecorderFactory();
  const pending = deferred<{ text: string }>();
  let cancelledTranscription = '';
  let delivered = 0;
  let cancelGenerationCalls = 0;
  const controller = createVoiceController({
    ...noopQueueDeps,
    createRecorder: recorderFactory.factory,
    transcribe: () => pending.promise,
    cancelTranscription: (requestId) => {
      cancelledTranscription = requestId;
    },
    getSpeechInputError: () => null,
    onPushToTalkTranscript: () => {
      delivered += 1;
    },
    submitContinuousTranscript: async () => {},
    cancelGeneration: async () => {
      cancelGenerationCalls += 1;
    },
  });

  await controller.startPushToTalk();
  await controller.interrupt();
  assert.equal(recorderFactory.created[0].canceled, true);
  assert.equal(controller.getSnapshot().state, 'idle');
  assert.equal(cancelGenerationCalls, 1);

  await controller.startPushToTalk();
  const stopPromise = controller.stopPushToTalk();
  assert.equal(controller.getSnapshot().state, 'transcribing');
  await tick();
  await controller.interrupt();
  const requestId = cancelledTranscription;
  assert.ok(requestId.length > 0);
  pending.resolve({ text: 'late result' });
  await stopPromise;
  await tick();
  assert.equal(cancelledTranscription, requestId);
  assert.equal(delivered, 0);
  assert.equal(controller.getSnapshot().state, 'idle');
  controller.dispose();
});

test('continuous conversation transitions Listening to Transcribing to Thinking to Speaking to Listening', async () => {
  const listenerFactory = createListenerFactory();
  const received: string[] = [];
  const synthTexts: string[] = [];
  const playCalls: Array<{ signal: AbortSignal }> = [];
  const playDeferreds: Array<ReturnType<typeof deferred<void>>> = [];
  let controller!: VoiceController;
  controller = createVoiceController({
    createRecorder: createRecorderFactory().factory,
    createListener: listenerFactory.factory,
    transcribe: async () => ({ text: 'What is the plan?' }),
    getSpeechInputError: () => null,
    onPushToTalkTranscript: () => {},
    submitContinuousTranscript: async (text) => {
      received.push(text);
      controller.prepareAssistantResponse({
        providerId: provider.id,
        speak: true,
      });
    },
    cancelGeneration: async () => {},
    synthesize: async ({ text }) => {
      synthTexts.push(text);
      return { audio: new Uint8Array([text.length]), mimeType: 'audio/mpeg' };
    },
    playAudio: async (_audio, { signal }) => {
      playCalls.push({ signal });
      const pending = deferred<void>();
      playDeferreds.push(pending);
      signal.addEventListener('abort', () => pending.resolve());
      await pending.promise;
    },
  });
  const states: VoiceState[] = [];
  controller.subscribe((snapshot) => states.push(snapshot.state));

  await controller.startContinuous();
  const instance = listenerFactory.instances[0];
  assert.equal(controller.getSnapshot().state, 'listening');
  assert.equal(controller.getSnapshot().continuous, true);
  assert.equal(instance.started, 1);

  instance.callbacks.onLevel(0.65);
  assert.equal(controller.getSnapshot().audioLevel, 0.65);

  instance.callbacks.onUtterance(recording());
  instance.callbacks.onUtterance(recording());
  await tick();
  assert.deepEqual(received, ['What is the plan?']);
  assert.equal(controller.getSnapshot().state, 'thinking');
  assert.equal(instance.paused, 1);

  controller.appendAssistantDelta('Here is the short answer. ');
  controller.appendAssistantDelta(
    'This second sentence is long enough to trigger a spoken synthesis request.',
  );
  controller.finishAssistantResponse('completed');
  await waitFor(() => controller.getSnapshot().state === 'speaking');
  assert.equal(playCalls.length, 1);
  assert.deepEqual(synthTexts, [
    'Here is the short answer.',
    'This second sentence is long enough to trigger a spoken synthesis request.',
  ]);

  playDeferreds[0].resolve();
  await waitFor(() => playCalls.length === 2);
  playDeferreds[1].resolve();
  await waitFor(() => controller.getSnapshot().state === 'listening');
  assert.equal(instance.resumed, 1);
  assert.equal(controller.getSnapshot().continuous, true);
  assert.deepEqual(uniqueConsecutive(states), [
    'listening',
    'transcribing',
    'thinking',
    'speaking',
    'listening',
  ]);

  await controller.stopSession();
  assert.equal(controller.getSnapshot().state, 'idle');
  assert.equal(controller.getSnapshot().continuous, false);
  assert.equal(instance.stopped, 1);
  controller.dispose();
});

test('continuous conversation resumes listening after empty transcriptions and releases capture on error', async () => {
  const listenerFactory = createListenerFactory();
  let transcribeCalls = 0;
  let submitted = 0;
  const controller = createVoiceController({
    ...noopQueueDeps,
    createRecorder: createRecorderFactory().factory,
    createListener: listenerFactory.factory,
    transcribe: async () => {
      transcribeCalls += 1;
      return { text: '   ' };
    },
    getSpeechInputError: () => null,
    onPushToTalkTranscript: () => {},
    submitContinuousTranscript: async () => {
      submitted += 1;
    },
    cancelGeneration: async () => {},
  });
  await controller.startContinuous();
  const instance = listenerFactory.instances[0];
  instance.callbacks.onUtterance(recording());
  await waitFor(() => controller.getSnapshot().state === 'listening');
  assert.equal(transcribeCalls, 1);
  assert.equal(submitted, 0);
  assert.equal(instance.resumed, 1);

  instance.callbacks.onError(
    new VoiceInputError(
      'The microphone is busy or unavailable.',
      'microphone-busy',
    ),
  );
  assert.equal(controller.getSnapshot().state, 'error');
  assert.equal(controller.getSnapshot().continuous, false);
  await waitFor(() => instance.stopped === 1);
  controller.dispose();
});

test('interruption stops TTS playback and cancels the active AI generation before resuming listening', async () => {
  const listenerFactory = createListenerFactory();
  const runId = crypto.randomUUID();
  const assistantMessageId = crypto.randomUUID();
  let generateSignal: AbortSignal | undefined;
  let generateStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    generateStarted = resolve;
  });
  let cancelled!: () => void;
  const generationCancelled = new Promise<void>((resolve) => {
    cancelled = resolve;
  });
  const agentEvents: string[] = [];
  let controller!: VoiceController;
  const plays: Array<{ signal: AbortSignal }> = [];

  const agent = createAgentService(
    async () => provider,
    { execute: async () => ({ output: {} }) } as never,
    async (_messages, _provider, options) => {
      generateSignal = options.signal;
      options.onTextDelta(
        'This is a long spoken response that is definitely longer than eighty characters so it is synthesized promptly. ',
      );
      generateStarted();
      await new Promise<void>((_resolve, reject) => {
        const abort = () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        };
        if (options.signal.aborted) abort();
        else options.signal.addEventListener('abort', abort, { once: true });
      });
      return 'done';
    },
  );
  agent.subscribe((event) => {
    agentEvents.push(event.type);
    if (event.type === 'text-delta') {
      controller.appendAssistantDelta(event.delta);
    } else if (event.type === 'message-completed') {
      controller.finishAssistantResponse('completed');
    } else if (event.type === 'error') {
      controller.finishAssistantResponse('error');
    } else if (event.type === 'generation-cancelled') {
      controller.finishAssistantResponse('cancelled');
      cancelled();
    }
  });

  controller = createVoiceController({
    createRecorder: createRecorderFactory().factory,
    createListener: listenerFactory.factory,
    transcribe: async () => ({ text: 'Run the task' }),
    getSpeechInputError: () => null,
    onPushToTalkTranscript: () => {},
    submitContinuousTranscript: async (text) => {
      controller.prepareAssistantResponse({
        providerId: provider.id,
        speak: true,
      });
      await agent.sendMessage(
        sendMessageInputSchema.parse({
          mode: 'agent',
          runId,
          conversationId: 'voice-interrupt',
          assistantMessageId,
          providerId: provider.id,
          internetEnabled: false,
          toolPermissionMode: 'ask',
          messages: [{ role: 'user', content: text }],
        }),
      );
    },
    cancelGeneration: async () => {
      agent.cancelRun(runId);
    },
    synthesize: async () => ({
      audio: new Uint8Array([1]),
      mimeType: 'audio/mpeg',
    }),
    playAudio: async (_audio, { signal }) => {
      plays.push({ signal });
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    },
  });

  await controller.startContinuous();
  const instance = listenerFactory.instances[0];
  instance.callbacks.onUtterance(recording());
  await started;
  await waitFor(() => controller.getSnapshot().state === 'speaking');
  assert.equal(generateSignal?.aborted, false);
  assert.equal(plays.length, 1);

  await controller.interrupt();
  assert.equal(generateSignal?.aborted, true);
  assert.equal(plays[0].signal.aborted, true);
  assert.equal(controller.getSnapshot().state, 'listening');
  assert.equal(controller.getSnapshot().continuous, true);
  assert.equal(instance.resumed, 1);
  await generationCancelled;
  await tick();
  assert.ok(agentEvents.includes('text-delta'));
  assert.ok(agentEvents.includes('generation-cancelled'));
  assert.equal(controller.getSnapshot().state, 'listening');
  assert.equal(instance.resumed, 1);

  await controller.stopSession();
  assert.equal(controller.getSnapshot().state, 'idle');
  assert.equal(instance.stopped, 1);
  controller.dispose();
});

test('voice transcripts submitted through the existing agent pipeline preserve Ask and Agent modes', async () => {
  for (const mode of ['ask', 'agent'] as const) {
    const observedModes: string[] = [];
    const deltas: string[] = [];
    const eventTypes: string[] = [];
    const agent = createAgentService(
      async () => provider,
      { execute: async () => ({ output: {} }) } as never,
      async (_messages, _provider, options) => {
        observedModes.push(options.mode);
        options.onTextDelta(`Voice reply in ${options.mode} mode. `);
        return 'done';
      },
    );
    agent.subscribe((event) => {
      eventTypes.push(event.type);
      if (event.type === 'text-delta') deltas.push(event.delta);
    });
    const completed = new Promise<void>((resolve) => {
      agent.subscribe((event) => {
        if (event.type === 'message-completed') resolve();
      });
    });
    await agent.sendMessage(
      sendMessageInputSchema.parse({
        mode,
        runId: crypto.randomUUID(),
        conversationId: `voice-mode-${mode}`,
        assistantMessageId: crypto.randomUUID(),
        providerId: provider.id,
        internetEnabled: false,
        toolPermissionMode: 'ask',
        messages: [{ role: 'user', content: 'Spoken transcript question' }],
      }),
    );
    await completed;
    assert.deepEqual(observedModes, [mode]);
    assert.deepEqual(deltas, [`Voice reply in ${mode} mode. `]);
    assert.ok(eventTypes.includes('message-started'));
    assert.ok(eventTypes.includes('message-completed'));
  }
});

test('flushAssistantSpeech speaks narration while the response is still streaming', async () => {
  const synthTexts: string[] = [];
  const plays: number[] = [];
  const playGate = deferred<void>();
  const controller = createVoiceController({
    createRecorder: createRecorderFactory().factory,
    transcribe: async () => ({ text: 'unused' }),
    getSpeechInputError: () => null,
    onPushToTalkTranscript: () => {},
    submitContinuousTranscript: async () => {},
    cancelGeneration: async () => {},
    synthesize: async ({ text }) => {
      synthTexts.push(text);
      return { audio: new Uint8Array([1]), mimeType: 'audio/wav' };
    },
    playAudio: async () => {
      plays.push(1);
      await playGate.promise;
    },
  });

  controller.prepareAssistantResponse({ providerId: provider.id, speak: true });
  // A sentence at the end of a streamed delta is not safe to split until more
  // text or a flush arrives.
  controller.appendAssistantDelta('Let me check the voice pipeline first.');
  await tick();
  assert.deepEqual(synthTexts, []);

  controller.flushAssistantSpeech();
  await waitFor(() => controller.getSnapshot().state === 'speaking');
  assert.deepEqual(synthTexts, ['Let me check the voice pipeline first.']);
  assert.equal(plays.length, 1);

  controller.flushAssistantSpeech();
  await tick();
  assert.equal(synthTexts.length, 1);

  controller.finishAssistantResponse('completed');
  playGate.resolve();
  await waitFor(() => controller.getSnapshot().state === 'idle');
  controller.dispose();
});

test('synthesis failures surface an error state without blocking text completion', async () => {
  const controller = createVoiceController({
    createRecorder: createRecorderFactory().factory,
    transcribe: async () => ({ text: 'unused' }),
    getSpeechInputError: () => null,
    onPushToTalkTranscript: () => {},
    submitContinuousTranscript: async () => {},
    cancelGeneration: async () => {},
    synthesize: async () => {
      throw new Error(
        'The provider rate-limited the text-to-speech request (HTTP 429).',
      );
    },
    playAudio: async () => {},
  });
  controller.prepareAssistantResponse({ providerId: provider.id, speak: true });
  controller.appendAssistantDelta(
    'A response long enough to trigger synthesis once it completes and reaches the minimum chunk size requirement. ',
  );
  controller.finishAssistantResponse('completed');
  await waitFor(() => controller.getSnapshot().state === 'error');
  assert.match(
    controller.getSnapshot().error ?? '',
    /rate-limited|text-to-speech/i,
  );
  controller.dismissError();
  assert.equal(controller.getSnapshot().state, 'idle');
  controller.dispose();
});

test('dispose cleans up active recordings, listeners, and pending transcriptions', async () => {
  const recorderFactory = createRecorderFactory();
  const recordingController = createVoiceController({
    ...noopQueueDeps,
    createRecorder: recorderFactory.factory,
    transcribe: async () => ({ text: 'unused' }),
    getSpeechInputError: () => null,
    onPushToTalkTranscript: () => {},
    submitContinuousTranscript: async () => {},
    cancelGeneration: async () => {},
  });
  await recordingController.startPushToTalk();
  recordingController.dispose();
  assert.equal(recorderFactory.created[0].disposed, true);

  const listenerFactory = createListenerFactory();
  const pending = deferred<{ text: string }>();
  let cancelledRequestId = '';
  let delivered = 0;
  const continuousController = createVoiceController({
    createRecorder: recorderFactory.factory,
    createListener: listenerFactory.factory,
    transcribe: () => pending.promise,
    cancelTranscription: (requestId) => {
      cancelledRequestId = requestId;
    },
    getSpeechInputError: () => null,
    onPushToTalkTranscript: () => {},
    submitContinuousTranscript: async () => {
      delivered += 1;
    },
    cancelGeneration: async () => {},
    synthesize: async () => ({
      audio: new Uint8Array([1]),
      mimeType: 'audio/mpeg',
    }),
    playAudio: async () => {},
  });
  await continuousController.startContinuous();
  listenerFactory.callbacks.onUtterance(recording());
  await waitFor(
    () => continuousController.getSnapshot().state === 'transcribing',
  );
  continuousController.dispose();
  assert.ok(cancelledRequestId.length > 0);
  await tick();
  assert.equal(listenerFactory.instances[0].stopped, 1);
  pending.resolve({ text: 'late' });
  await tick();
  assert.equal(delivered, 0);
});

test('continuous listener keeps the full MediaRecorder stream when pre-roll is trimmed', async () => {
  const stream = new FakeStream();
  const recorders: FakeChunkMediaRecorder[] = [];

  class FakeChunkMediaRecorder implements MediaRecorderLike {
    static isTypeSupported(mimeType: string) {
      return mimeType === 'audio/webm;codecs=opus';
    }
    mimeType: string;
    state = 'inactive';
    private listeners = new Map<string, Set<(event: unknown) => void>>();

    constructor(_stream: unknown, options?: { mimeType?: string }) {
      this.mimeType = options?.mimeType ?? 'audio/webm';
      recorders.push(this);
    }

    addEventListener(type: string, listener: (event: unknown) => void) {
      const set = this.listeners.get(type) ?? new Set();
      set.add(listener);
      this.listeners.set(type, set);
    }

    removeEventListener(type: string, listener: (event: unknown) => void) {
      this.listeners.get(type)?.delete(listener);
    }

    private dispatch(type: string, event: unknown) {
      for (const listener of this.listeners.get(type) ?? []) {
        listener(event);
      }
    }

    start() {
      this.state = 'recording';
    }

    stop() {
      if (this.state === 'inactive') return;
      this.state = 'inactive';
      this.dispatch('stop', {});
    }

    emit(bytes: number[]) {
      this.dispatch('dataavailable', {
        data: new Blob([new Uint8Array(bytes)], {
          type: 'audio/webm;codecs=opus',
        }),
      });
    }
  }

  const toneSamples = createToneSamples(0.2);
  const silenceSamples = createSilenceSamples();
  let currentSamples = silenceSamples;
  let time = 0;
  let toneTicks = 0;
  let resolveToneSeen!: () => void;
  const toneSeen = new Promise<void>((resolve) => {
    resolveToneSeen = resolve;
  });
  const audioContext = {
    resume: async () => {},
    close: async () => {},
    createMediaStreamSource: () => ({
      connect() {},
      disconnect() {},
    }),
    createAnalyser: () => ({
      fftSize: 512,
      smoothingTimeConstant: 0.5,
      getFloatTimeDomainData(target: Float32Array) {
        target.set(currentSamples);
        if (currentSamples === toneSamples) {
          toneTicks += 1;
          if (toneTicks >= 3) resolveToneSeen();
        }
      },
      disconnect() {},
    }),
  };
  const utterance = deferred<AudioRecording>();
  const listener = createContinuousListener(
    {
      onUtterance: (recording) => utterance.resolve(recording),
      onLevel: () => {},
      onError: (error) => utterance.reject(error),
    },
    {
      requestMicrophone: async () => stream as unknown as MediaStream,
      MediaRecorder: FakeChunkMediaRecorder as unknown as MediaRecorderFactory,
      now: () => (time += 10),
      intervalMs: 1,
      vadOptions: {
        threshold: 0.02,
        speechStartMs: 0,
        speechEndMs: 20,
        minSpeechMs: 0,
        adaptNoiseFloor: false,
      },
      createAudioContext: () => audioContext as unknown as AudioContext,
    },
  );

  try {
    await listener.start();
    const recorder = recorders[0];
    assert.ok(recorder);
    const header = [0x1a, 0x45, 0xdf, 0xa3, 0xaa];
    recorder.emit(header);
    // Emit enough pre-roll chunks to evict the header from the pre-roll window.
    for (const value of [1, 2, 3, 4, 5]) recorder.emit([value]);

    currentSamples = toneSamples;
    await toneSeen;
    recorder.emit([6]);
    currentSamples = silenceSamples;

    const recording = await utterance.promise;
    // The full MediaRecorder stream is preserved so the container remains
    // decodable; leading silence is trimmed later using trim metadata.
    assert.deepEqual([...recording.audio.slice(0, header.length)], header);
    assert.deepEqual(
      [...recording.audio.slice(header.length)],
      [1, 2, 3, 4, 5, 6],
    );
  } finally {
    await listener.stop();
  }
});

test('stopping push-to-talk while the microphone is still starting cancels cleanly', async () => {
  let resolveStart!: () => void;
  const startGate = new Promise<void>((resolve) => {
    resolveStart = resolve;
  });
  const recorder = {
    canceled: false,
    disposed: false,
    async start() {
      await startGate;
    },
    async stop(): Promise<AudioRecording> {
      throw new Error('stop should not be called before startup completes');
    },
    cancel() {
      recorder.canceled = true;
    },
    dispose() {
      recorder.disposed = true;
    },
  };
  const controller = createVoiceController({
    ...noopQueueDeps,
    createRecorder: () => recorder,
    transcribe: async () => ({ text: 'unused' }),
    getSpeechInputError: () => null,
    onPushToTalkTranscript: () => {},
    submitContinuousTranscript: async () => {},
    cancelGeneration: async () => {},
  });
  const startPromise = controller.startPushToTalk();
  assert.equal(controller.getSnapshot().state, 'recording');
  await controller.stopPushToTalk();
  assert.equal(recorder.canceled, true);
  assert.equal(controller.getSnapshot().state, 'idle');
  resolveStart();
  await startPromise;
  assert.equal(controller.getSnapshot().state, 'idle');
  controller.dispose();
});
