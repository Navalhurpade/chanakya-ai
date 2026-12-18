import {
  extensionForAudioMimeType,
  mapMicrophoneError,
  selectRecordingMimeType,
  VoiceInputError,
  type AudioRecording,
  type MediaRecorderFactory,
  type MediaRecorderLike,
} from './audio-recorder';
import { audioLevelFromRms, calculateRms } from './audio-level';
import { createEnergyVad, type EnergyVadOptions } from './vad';

export type ContinuousListenerCallbacks = {
  onUtterance: (recording: AudioRecording) => void;
  onLevel: (level: number) => void;
  onError: (error: VoiceInputError) => void;
};

export type ContinuousListener = {
  start(): Promise<void>;
  pause(): void;
  resume(): void;
  stop(): Promise<void>;
};

export type ContinuousListenerDeps = {
  requestMicrophone?: (
    constraints: MediaStreamConstraints,
  ) => Promise<MediaStream>;
  MediaRecorder?: MediaRecorderFactory;
  now?: () => number;
  intervalMs?: number;
  vadOptions?: EnergyVadOptions;
  createAudioContext?: () => AudioContext;
};

const MICROPHONE_CONSTRAINTS: MediaStreamConstraints = {
  audio: {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
  },
  video: false,
};

const TIMESLICE_MS = 100;
const PRE_ROLL_CHUNKS = 4;
const MAX_RECORDING_BYTES = 25 * 1024 * 1024;

function defaultRequestMicrophone(
  constraints: MediaStreamConstraints,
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

function defaultNow(): number {
  return typeof performance !== 'undefined' && performance.now
    ? performance.now()
    : Date.now();
}

export function createContinuousListener(
  callbacks: ContinuousListenerCallbacks,
  deps: ContinuousListenerDeps = {},
): ContinuousListener {
  const requestMicrophone = deps.requestMicrophone ?? defaultRequestMicrophone;
  const now = deps.now ?? defaultNow;
  const intervalMs = deps.intervalMs ?? 50;
  const vad = createEnergyVad(deps.vadOptions);

  let stream: MediaStream | null = null;
  let audioContext: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let samples: Float32Array<ArrayBuffer> | null = null;
  let interval: ReturnType<typeof setInterval> | null = null;
  let recorder: MediaRecorderLike | null = null;
  let recorderMimeType = 'audio/webm';
  // MediaRecorder only writes the container header (for example the WebM EBML
  // header and tracks) in its first dataavailable chunk. Deferring utterances
  // with a short pre-roll must not discard that chunk, or the assembled clip is
  // malformed and transcription providers reject it.
  let initialChunk: Blob | null = null;
  let preRollChunks: Blob[] = [];
  let utteranceChunks: Blob[] = [];
  let capturing = false;
  let listening = false;
  let started = false;
  let stopped = false;
  let finalizing = false;
  let utteranceStartedAt = 0;
  let lastLevelEmission = 0;

  function setTracksEnabled(enabled: boolean) {
    if (!stream) return;
    try {
      for (const track of stream.getAudioTracks()) {
        track.enabled = enabled;
      }
    } catch {
      // Ignore track toggling errors.
    }
  }

  function clearTimer() {
    if (interval !== null) {
      clearInterval(interval);
      interval = null;
    }
  }

  function detachRecorder() {
    if (!recorder) return;
    const active = recorder;
    recorder = null;
    try {
      active.removeEventListener('dataavailable', onData);
      active.removeEventListener('error', onRecorderError);
    } catch {
      // Ignore cleanup errors.
    }
    try {
      if (active.state !== 'inactive') active.stop();
    } catch {
      // Recorder may already be stopped.
    }
  }

  function onData(event: unknown) {
    const data = (event as { data?: Blob }).data;
    if (!data || data.size === 0) return;
    if (!initialChunk) initialChunk = data;
    if (capturing) {
      utteranceChunks.push(data);
    } else {
      preRollChunks.push(data);
      if (preRollChunks.length > PRE_ROLL_CHUNKS) preRollChunks.shift();
    }
  }

  function onRecorderError() {
    if (stopped) return;
    listening = false;
    clearTimer();
    setTracksEnabled(false);
    callbacks.onError(
      new VoiceInputError(
        'The microphone recording failed. Check your audio input and try again.',
        'recording-failed',
      ),
    );
  }

  function startCapture() {
    const MediaRecorderCtor = deps.MediaRecorder ?? defaultMediaRecorder();
    if (!MediaRecorderCtor || !stream) {
      throw new VoiceInputError(
        'Audio recording is not supported in this environment.',
        'unsupported',
      );
    }
    const selectedMimeType = selectRecordingMimeType(MediaRecorderCtor);
    let activeRecorder: MediaRecorderLike;
    try {
      activeRecorder = selectedMimeType
        ? new MediaRecorderCtor(stream, { mimeType: selectedMimeType })
        : new MediaRecorderCtor(stream);
    } catch {
      throw new VoiceInputError(
        'Audio recording is not supported for this microphone.',
        'unsupported',
      );
    }
    recorder = activeRecorder;
    recorderMimeType =
      activeRecorder.mimeType || selectedMimeType || 'audio/webm';
    initialChunk = null;
    preRollChunks = [];
    utteranceChunks = [];
    capturing = false;
    finalizing = false;
    activeRecorder.addEventListener('dataavailable', onData);
    activeRecorder.addEventListener('error', onRecorderError);
    try {
      activeRecorder.start(TIMESLICE_MS);
    } catch {
      detachRecorder();
      throw new VoiceInputError(
        'The microphone could not start recording. Check that it is connected and not in use.',
        'recording-failed',
      );
    }
  }

  function resetCaptureState() {
    capturing = false;
    initialChunk = null;
    preRollChunks = [];
    utteranceChunks = [];
    finalizing = false;
  }

  function muteAndStopTimer() {
    listening = false;
    clearTimer();
    setTracksEnabled(false);
    vad.reset();
  }

  function discardActiveCapture() {
    if (!recorder) return;
    detachRecorder();
    resetCaptureState();
  }

  async function finalizeUtterance() {
    if (finalizing) return;
    finalizing = true;
    clearTimer();
    setTracksEnabled(false);
    const activeRecorder = recorder;
    const durationMs = Math.max(0, now() - utteranceStartedAt);
    const fallbackMimeType = recorderMimeType;
    // Keep routing the final MediaRecorder dataavailable event into the
    // utterance chunks while stop() flushes the container.
    capturing = true;

    if (activeRecorder) {
      await new Promise<void>((resolve) => {
        let done = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const finish = () => {
          if (done) return;
          done = true;
          if (timer !== null) clearTimeout(timer);
          activeRecorder.removeEventListener('stop', onStop);
          resolve();
        };
        const onStop = () => finish();
        activeRecorder.addEventListener('stop', onStop);
        timer = setTimeout(finish, 1_000);
        try {
          if (activeRecorder.state !== 'inactive') activeRecorder.stop();
          else finish();
        } catch {
          finish();
        }
      });
      try {
        activeRecorder.removeEventListener('dataavailable', onData);
        activeRecorder.removeEventListener('error', onRecorderError);
      } catch {
        // Ignore cleanup errors.
      }
      if (recorder === activeRecorder) recorder = null;
    }

    const headerChunk = initialChunk;
    const finalChunks =
      headerChunk && utteranceChunks[0] !== headerChunk
        ? [headerChunk, ...utteranceChunks]
        : [...utteranceChunks];
    const finalMimeType =
      finalChunks.find((chunk) => chunk.type)?.type ||
      fallbackMimeType ||
      'audio/webm';
    resetCaptureState();
    vad.reset();

    if (stopped) return;

    if (finalChunks.length === 0) {
      callbacks.onError(
        new VoiceInputError(
          'No audio was captured. Try speaking again.',
          'empty-recording',
        ),
      );
      return;
    }

    try {
      const blob = new Blob(finalChunks, { type: finalMimeType });
      if (blob.size > MAX_RECORDING_BYTES) {
        callbacks.onError(
          new VoiceInputError(
            'The recording is too large. Keep utterances under 25 MB.',
            'recording-failed',
          ),
        );
        return;
      }
      const buffer = await blob.arrayBuffer();
      const audio = new Uint8Array(buffer);
      if (audio.byteLength === 0) {
        callbacks.onError(
          new VoiceInputError(
            'No audio was captured. Try speaking again.',
            'empty-recording',
          ),
        );
        return;
      }
      if (stopped) return;
      callbacks.onUtterance({
        audio,
        mimeType: finalMimeType.split(';')[0].trim() || 'audio/webm',
        fileName: `voice-utterance.${extensionForAudioMimeType(finalMimeType)}`,
        durationMs,
      });
    } catch {
      if (!stopped) {
        callbacks.onError(
          new VoiceInputError(
            'The recorded audio could not be processed. Try speaking again.',
            'recording-failed',
          ),
        );
      }
    }
  }

  function tick() {
    if (stopped || !listening || !analyser || !samples) return;
    analyser.getFloatTimeDomainData(samples);
    const rms = calculateRms(samples);
    const timestamp = now();
    if (timestamp - lastLevelEmission >= 90) {
      lastLevelEmission = timestamp;
      callbacks.onLevel(audioLevelFromRms(rms));
    }

    const result = vad.process(samples, timestamp);
    if (result === 'speech-start') {
      capturing = true;
      utteranceChunks = [...preRollChunks];
      preRollChunks = [];
      utteranceStartedAt = timestamp;
    } else if (result === 'speech-discarded') {
      capturing = false;
      utteranceChunks = [];
      preRollChunks = [];
    } else if (result === 'speech-end') {
      capturing = false;
      void finalizeUtterance();
    }
  }

  return {
    async start() {
      if (started) return;
      stopped = false;
      let localStream: MediaStream;
      try {
        localStream = await requestMicrophone(MICROPHONE_CONSTRAINTS);
      } catch (error) {
        throw mapMicrophoneError(error);
      }
      if (stopped) {
        for (const track of localStream.getTracks()) track.stop();
        return;
      }
      stream = localStream;

      try {
        const contextFactory =
          deps.createAudioContext ??
          (() => {
            const scope = globalThis as {
              AudioContext?: typeof AudioContext;
              webkitAudioContext?: typeof AudioContext;
            };
            const Ctor = scope.AudioContext ?? scope.webkitAudioContext;
            if (!Ctor) {
              throw new VoiceInputError(
                'Audio analysis is not supported in this environment.',
                'unsupported',
              );
            }
            return new Ctor();
          });
        audioContext = contextFactory();
        await audioContext.resume?.().catch(() => {});
        source = audioContext.createMediaStreamSource(localStream);
        analyser = audioContext.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.5;
        source.connect(analyser);
        samples = new Float32Array(analyser.fftSize);
        startCapture();
        started = true;
        listening = true;
        interval = setInterval(tick, intervalMs);
      } catch (error) {
        if (error instanceof VoiceInputError) {
          await this.stop();
          throw error;
        }
        await this.stop();
        throw new VoiceInputError(
          'Continuous conversation could not start audio capture.',
          'recording-failed',
        );
      }
    },

    pause() {
      if (!started || stopped) return;
      muteAndStopTimer();
      discardActiveCapture();
    },

    resume() {
      if (!started || stopped) return;
      if (listening) return;
      try {
        setTracksEnabled(true);
        vad.reset();
        startCapture();
        listening = true;
        lastLevelEmission = 0;
        interval = setInterval(tick, intervalMs);
      } catch (error) {
        listening = false;
        setTracksEnabled(false);
        clearTimer();
        callbacks.onError(
          error instanceof VoiceInputError
            ? error
            : new VoiceInputError(
                'The microphone could not resume listening.',
                'recording-failed',
              ),
        );
      }
    },

    async stop() {
      stopped = true;
      listening = false;
      clearTimer();
      discardActiveCapture();
      setTracksEnabled(false);
      if (stream) {
        try {
          for (const track of stream.getTracks()) track.stop();
        } catch {
          // Ignore track cleanup errors.
        }
        stream = null;
      }
      try {
        source?.disconnect();
        analyser?.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      source = null;
      analyser = null;
      samples = null;
      const activeContext = audioContext;
      audioContext = null;
      if (activeContext) {
        try {
          await activeContext.close();
        } catch {
          // Ignore AudioContext close errors.
        }
      }
      started = false;
      callbacks.onLevel(0);
    },
  };
}
