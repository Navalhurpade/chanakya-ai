import { attachAudioLevelMeter, type AudioLevelMeter } from './audio-level';

export type VoiceInputErrorCode =
  | 'permission-denied'
  | 'no-microphone'
  | 'microphone-busy'
  | 'unsupported'
  | 'empty-recording'
  | 'too-short'
  | 'recording-failed'
  | 'not-recording'
  | 'cancelled';

export class VoiceInputError extends Error {
  constructor(
    message: string,
    readonly code: VoiceInputErrorCode,
  ) {
    super(message);
    this.name = 'VoiceInputError';
  }
}

export type AudioRecording = {
  audio: Uint8Array;
  mimeType: string;
  fileName: string;
  durationMs: number;
  // Leading silence to drop after decoding, relative to the start of `audio`.
  trimStartMs?: number;
};

export type MicrophoneConstraints = MediaStreamConstraints;

export type MediaRecorderLike = {
  mimeType?: string;
  state?: string;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
  start(timeslice?: number): void;
  stop(): void;
};

export type MediaRecorderFactory = {
  new (stream: MediaStream, options?: { mimeType?: string }): MediaRecorderLike;
  isTypeSupported?(mimeType: string): boolean;
};

export type AudioRecorderDeps = {
  requestMicrophone?: (
    constraints: MicrophoneConstraints,
  ) => Promise<MediaStream>;
  MediaRecorder?: MediaRecorderFactory;
  now?: () => number;
  attachLevelMeter?: (
    stream: MediaStream,
    onLevel: (level: number) => void,
  ) => AudioLevelMeter;
  preferredMimeTypes?: readonly string[];
};

export type AudioRecorderOptions = {
  onLevel?: (level: number) => void;
};

export type AudioRecorder = {
  start(): Promise<void>;
  stop(): Promise<AudioRecording>;
  cancel(): void;
  dispose(): void;
};

export const PREFERRED_RECORDING_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
] as const;

const MIN_RECORDING_MS = 100;
const MAX_RECORDING_BYTES = 25 * 1024 * 1024;
const MICROPHONE_CONSTRAINTS: MediaStreamConstraints = {
  audio: {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
  },
  video: false,
};

type RecorderState = 'idle' | 'requesting' | 'recording' | 'stopping';

function defaultRequestMicrophone(
  constraints: MicrophoneConstraints,
): Promise<MediaStream> {
  const mediaDevices = globalThis.navigator?.mediaDevices;
  if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
    return Promise.reject(
      new VoiceInputError(
        'Microphone access is not supported in this environment.',
        'unsupported',
      ),
    );
  }
  return mediaDevices.getUserMedia(constraints);
}

function defaultMediaRecorder(): MediaRecorderFactory | undefined {
  return (globalThis as { MediaRecorder?: MediaRecorderFactory }).MediaRecorder;
}

export function mapMicrophoneError(error: unknown): VoiceInputError {
  if (error instanceof VoiceInputError) return error;
  const name =
    typeof error === 'object' && error !== null && 'name' in error
      ? String((error as { name: unknown }).name)
      : '';
  const message =
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof (error as { message: unknown }).message === 'string'
      ? (error as { message: string }).message
      : '';

  if (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    name === 'SecurityError' ||
    /permission|denied|not allowed/i.test(message)
  ) {
    return new VoiceInputError(
      'Microphone permission was denied. Allow microphone access for Chanakya in your system settings and try again.',
      'permission-denied',
    );
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return new VoiceInputError(
      'No microphone was found. Connect a microphone and try again.',
      'no-microphone',
    );
  }
  if (
    name === 'NotReadableError' ||
    name === 'TrackStartError' ||
    /could not start|device in use|busy/i.test(message)
  ) {
    return new VoiceInputError(
      'The microphone is busy or unavailable. Close other apps using it and try again.',
      'microphone-busy',
    );
  }
  if (
    name === 'OverconstrainedError' ||
    name === 'ConstraintNotSatisfiedError'
  ) {
    return new VoiceInputError(
      'A compatible microphone could not be opened. Check your audio input device and try again.',
      'no-microphone',
    );
  }
  return new VoiceInputError(
    'The microphone could not be opened. Check your audio input device and try again.',
    'recording-failed',
  );
}

export function selectRecordingMimeType(
  MediaRecorderCtor: MediaRecorderFactory | undefined,
  preferred: readonly string[] = PREFERRED_RECORDING_MIME_TYPES,
): string | undefined {
  if (
    !MediaRecorderCtor ||
    typeof MediaRecorderCtor.isTypeSupported !== 'function'
  ) {
    return undefined;
  }
  for (const mimeType of preferred) {
    try {
      if (MediaRecorderCtor.isTypeSupported(mimeType)) return mimeType;
    } catch {
      // Try the next candidate.
    }
  }
  return undefined;
}

export function extensionForAudioMimeType(mimeType: string): string {
  const normalized = mimeType.toLowerCase();
  if (normalized.includes('webm')) return 'webm';
  if (normalized.includes('ogg')) return 'ogg';
  if (normalized.includes('mp4') || normalized.includes('m4a')) return 'm4a';
  if (normalized.includes('wav')) return 'wav';
  if (normalized.includes('mpeg') || normalized.includes('mp3')) return 'mp3';
  return 'webm';
}

export function createAudioRecorder(
  options: AudioRecorderOptions = {},
  deps: AudioRecorderDeps = {},
): AudioRecorder {
  const requestMicrophone = deps.requestMicrophone ?? defaultRequestMicrophone;
  const now = deps.now ?? Date.now;
  const attachLevel = deps.attachLevelMeter ?? attachAudioLevelMeter;

  let state: RecorderState = 'idle';
  let stream: MediaStream | null = null;
  let recorder: MediaRecorderLike | null = null;
  let meter: AudioLevelMeter | null = null;
  let handlers: {
    data: (event: unknown) => void;
    stop: (event: unknown) => void;
    error: (event: unknown) => void;
  } | null = null;
  let chunks: Blob[] = [];
  let mimeType = 'audio/webm';
  let startedAt = 0;
  let durationMs = 0;
  let lifecycleGeneration = 0;
  let pendingStop: {
    resolve: (recording: AudioRecording) => void;
    reject: (error: Error) => void;
  } | null = null;

  function stopMeter() {
    if (!meter) return;
    const activeMeter = meter;
    meter = null;
    try {
      activeMeter.stop();
    } catch {
      // Ignore level meter cleanup errors.
    }
  }

  function stopStream(activeStream: MediaStream | null) {
    if (!activeStream) return;
    try {
      for (const track of activeStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors.
        }
      }
    } catch {
      // Ignore malformed stream cleanup errors.
    }
  }

  function detachRecorder() {
    const active = recorder;
    if (!active || !handlers) {
      recorder = null;
      handlers = null;
      return;
    }
    try {
      active.removeEventListener('dataavailable', handlers.data);
      active.removeEventListener('stop', handlers.stop);
      active.removeEventListener('error', handlers.error);
    } catch {
      // Ignore listener cleanup errors.
    }
    recorder = null;
    handlers = null;
  }

  function cleanup(idleState = true) {
    detachRecorder();
    stopMeter();
    const activeStream = stream;
    stream = null;
    stopStream(activeStream);
    chunks = [];
    pendingStop = null;
    if (idleState) state = 'idle';
  }

  async function start() {
    if (state !== 'idle') {
      throw new VoiceInputError(
        'A recording is already starting or active.',
        'recording-failed',
      );
    }

    const MediaRecorderCtor = deps.MediaRecorder ?? defaultMediaRecorder();
    if (!MediaRecorderCtor) {
      throw new VoiceInputError(
        'Audio recording is not supported in this environment.',
        'unsupported',
      );
    }

    const generation = ++lifecycleGeneration;
    state = 'requesting';
    let localStream: MediaStream;
    try {
      localStream = await requestMicrophone(MICROPHONE_CONSTRAINTS);
    } catch (error) {
      if (generation === lifecycleGeneration) state = 'idle';
      throw mapMicrophoneError(error);
    }

    if (generation !== lifecycleGeneration || state !== 'requesting') {
      stopStream(localStream);
      throw new VoiceInputError('The recording was cancelled.', 'cancelled');
    }

    stream = localStream;
    const selectedMimeType = selectRecordingMimeType(
      MediaRecorderCtor,
      deps.preferredMimeTypes,
    );

    try {
      if (options.onLevel) {
        meter = attachLevel(localStream, options.onLevel);
      }
      let activeRecorder: MediaRecorderLike;
      try {
        activeRecorder = selectedMimeType
          ? new MediaRecorderCtor(localStream, { mimeType: selectedMimeType })
          : new MediaRecorderCtor(localStream);
      } catch {
        throw new VoiceInputError(
          'Audio recording is not supported for this microphone.',
          'unsupported',
        );
      }
      recorder = activeRecorder;
      mimeType = activeRecorder.mimeType || selectedMimeType || 'audio/webm';
      chunks = [];

      const dataHandler = (event: unknown) => {
        const data = (event as { data?: Blob }).data;
        if (data && data.size > 0) chunks.push(data);
      };
      const errorHandler = () => {
        const pending = pendingStop;
        pendingStop = null;
        cleanup();
        pending?.reject(
          new VoiceInputError(
            'The recording could not be completed. Check your microphone and try again.',
            'recording-failed',
          ),
        );
      };
      const stopHandler = () => {
        const pending = pendingStop;
        if (!pending) {
          cleanup();
          return;
        }
        pendingStop = null;
        const collected = chunks;
        chunks = [];
        const finalMimeType =
          collected.find((chunk) => chunk.type)?.type ||
          mimeType ||
          'audio/webm';
        detachRecorder();
        stopMeter();
        stopStream(stream);
        stream = null;
        state = 'idle';

        const blob = new Blob(collected, { type: finalMimeType });
        void blob
          .arrayBuffer()
          .then((buffer) => {
            const bytes = new Uint8Array(buffer);
            if (bytes.byteLength === 0) {
              pending.reject(
                new VoiceInputError(
                  'No audio was recorded. Try again and speak after the microphone starts.',
                  'empty-recording',
                ),
              );
              return;
            }
            if (bytes.byteLength > MAX_RECORDING_BYTES) {
              pending.reject(
                new VoiceInputError(
                  'The recording is too large. Keep voice clips under 25 MB.',
                  'recording-failed',
                ),
              );
              return;
            }
            if (durationMs < MIN_RECORDING_MS) {
              pending.reject(
                new VoiceInputError(
                  'The recording was too short. Speak a little longer, then try again.',
                  'too-short',
                ),
              );
              return;
            }
            pending.resolve({
              audio: bytes,
              mimeType: finalMimeType.split(';')[0].trim() || 'audio/webm',
              fileName: `voice-recording.${extensionForAudioMimeType(finalMimeType)}`,
              durationMs,
            });
          })
          .catch(() => {
            pending.reject(
              new VoiceInputError(
                'The recording could not be processed. Try again.',
                'recording-failed',
              ),
            );
          });
      };

      handlers = {
        data: dataHandler,
        stop: stopHandler,
        error: errorHandler,
      };
      activeRecorder.addEventListener('dataavailable', dataHandler);
      activeRecorder.addEventListener('stop', stopHandler);
      activeRecorder.addEventListener('error', errorHandler);

      try {
        activeRecorder.start();
      } catch {
        throw new VoiceInputError(
          'The microphone could not start recording. Check that it is connected and not in use.',
          'recording-failed',
        );
      }
      startedAt = now();
      state = 'recording';
    } catch (error) {
      const failure =
        error instanceof VoiceInputError
          ? error
          : new VoiceInputError(
              'The microphone could not start recording. Check that it is connected and not in use.',
              'recording-failed',
            );
      cleanup();
      throw failure;
    }
  }

  function stop(): Promise<AudioRecording> {
    if (state !== 'recording' || !recorder) {
      return Promise.reject(
        new VoiceInputError('No recording is active.', 'not-recording'),
      );
    }
    durationMs = now() - startedAt;
    state = 'stopping';

    return new Promise<AudioRecording>((resolve, reject) => {
      pendingStop = { resolve, reject };
      try {
        recorder?.stop();
      } catch {
        const pending = pendingStop;
        pendingStop = null;
        cleanup();
        pending?.reject(
          new VoiceInputError(
            'The recording could not be completed. Try again.',
            'recording-failed',
          ),
        );
      }
    });
  }

  function cancel() {
    lifecycleGeneration += 1;
    const pending = pendingStop;
    pendingStop = null;
    if (pending) {
      pending.reject(
        new VoiceInputError('The recording was cancelled.', 'cancelled'),
      );
    }
    const activeRecorder = recorder;
    detachRecorder();
    stopMeter();
    const activeStream = stream;
    stream = null;
    if (activeRecorder) {
      try {
        activeRecorder.stop();
      } catch {
        // Recorder may not have started yet.
      }
    }
    stopStream(activeStream);
    chunks = [];
    state = 'idle';
  }

  return {
    start,
    stop,
    cancel,
    dispose: cancel,
  };
}
