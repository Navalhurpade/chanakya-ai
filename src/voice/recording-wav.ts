import { encodeWavPcm16 } from '../shared/audio-wav';
import type { AudioRecording } from './audio-recorder';

const SPEECH_WAV_SAMPLE_RATE = 16_000;

type AudioContextFactory = new () => AudioContext;
type OfflineAudioContextFactory = new (
  channels: number,
  length: number,
  sampleRate: number,
) => OfflineAudioContext;

// The bundled local speech models consume 16 kHz mono PCM. MediaRecorder
// produces a compressed container (webm/ogg/mp4), so decode it with the
// renderer's Web Audio implementation and re-encode a small PCM WAV before it
// is sent to the main process.
export async function convertRecordingToSpeechWav(
  recording: AudioRecording,
): Promise<AudioRecording> {
  if (recording.audio.byteLength === 0) {
    throw new Error('No audio was captured. Try speaking again.');
  }
  const scope = globalThis as typeof globalThis & {
    webkitAudioContext?: AudioContextFactory;
    webkitOfflineAudioContext?: OfflineAudioContextFactory;
  };
  const AudioContextCtor = scope.AudioContext ?? scope.webkitAudioContext;
  const OfflineAudioContextCtor =
    scope.OfflineAudioContext ?? scope.webkitOfflineAudioContext;
  if (!AudioContextCtor || !OfflineAudioContextCtor) {
    throw new Error('Audio conversion is not supported in this environment.');
  }

  const decodeContext = new AudioContextCtor();
  try {
    let decoded: AudioBuffer;
    try {
      const copy = recording.audio.slice().buffer as ArrayBuffer;
      decoded = await decodeContext.decodeAudioData(copy);
    } catch {
      throw new Error(
        'The recorded audio could not be decoded. Try speaking again.',
      );
    }
    const targetLength = Math.max(
      1,
      Math.round(decoded.duration * SPEECH_WAV_SAMPLE_RATE),
    );
    const offlineContext = new OfflineAudioContextCtor(
      1,
      targetLength,
      SPEECH_WAV_SAMPLE_RATE,
    );
    const source = offlineContext.createBufferSource();
    source.buffer = decoded;
    source.connect(offlineContext.destination);
    source.start();
    const rendered = await offlineContext.startRendering();
    const renderedSamples = rendered.getChannelData(0);
    const trimStartSamples = Math.max(
      0,
      Math.round(((recording.trimStartMs ?? 0) / 1_000) * SPEECH_WAV_SAMPLE_RATE),
    );
    const startSample = Math.min(
      trimStartSamples,
      Math.max(0, renderedSamples.length - 1),
    );
    const samples =
      startSample > 0 ? renderedSamples.subarray(startSample) : renderedSamples;
    const wav = encodeWavPcm16(samples, SPEECH_WAV_SAMPLE_RATE);
    return {
      audio: wav,
      mimeType: 'audio/wav',
      fileName: 'voice-utterance.wav',
      durationMs: recording.durationMs,
    };
  } finally {
    try {
      await decodeContext.close();
    } catch {
      // Context may already be closed.
    }
  }
}
