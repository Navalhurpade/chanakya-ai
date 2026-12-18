import { calculateRms } from './audio-level';

export type VadResult =
  | 'silence'
  | 'speech-start'
  | 'speech'
  | 'speech-end'
  | 'speech-discarded';

export type EnergyVadOptions = {
  threshold?: number;
  speechStartMs?: number;
  speechEndMs?: number;
  minSpeechMs?: number;
  adaptNoiseFloor?: boolean;
};

export type EnergyVad = {
  process(samples: Float32Array, timestampMs: number): VadResult;
  reset(): void;
  getState(): 'silence' | 'speech';
  getThreshold(): number;
};

const DEFAULT_THRESHOLD = 0.02;
const DEFAULT_SPEECH_START_MS = 100;
const DEFAULT_SPEECH_END_MS = 1_000;
const DEFAULT_MIN_SPEECH_MS = 160;

export function createEnergyVad(options: EnergyVadOptions = {}): EnergyVad {
  const baseThreshold = options.threshold ?? DEFAULT_THRESHOLD;
  const speechStartMs = options.speechStartMs ?? DEFAULT_SPEECH_START_MS;
  const speechEndMs = options.speechEndMs ?? DEFAULT_SPEECH_END_MS;
  const minSpeechMs = options.minSpeechMs ?? DEFAULT_MIN_SPEECH_MS;
  const adaptNoiseFloor = options.adaptNoiseFloor ?? true;

  let active = false;
  let candidateStart: number | null = null;
  let speechStartedAt = 0;
  let lastSpeechAt = 0;
  let noiseFloor = 0;
  let hasNoiseSample = false;

  function effectiveThreshold() {
    if (!adaptNoiseFloor || !hasNoiseSample) return baseThreshold;
    // Keep the configured floor as a minimum while adapting upward to steady
    // room noise so a quiet fan or hum does not trigger the microphone.
    return Math.max(baseThreshold, noiseFloor * 3.2);
  }

  function reset() {
    active = false;
    candidateStart = null;
    speechStartedAt = 0;
    lastSpeechAt = 0;
  }

  return {
    process(samples, timestampMs) {
      const rms = calculateRms(samples);
      const threshold = effectiveThreshold();

      if (!active) {
        if (rms >= threshold) {
          if (candidateStart === null) candidateStart = timestampMs;
          if (timestampMs - candidateStart >= speechStartMs) {
            active = true;
            speechStartedAt = candidateStart;
            lastSpeechAt = timestampMs;
            candidateStart = null;
            return 'speech-start';
          }
          return 'silence';
        }
        candidateStart = null;
        if (adaptNoiseFloor) {
          if (!hasNoiseSample) {
            noiseFloor = rms;
            hasNoiseSample = true;
          } else {
            noiseFloor = noiseFloor * 0.95 + rms * 0.05;
          }
        }
        return 'silence';
      }

      if (rms >= threshold * 0.8) {
        lastSpeechAt = timestampMs;
      }

      const speechDurationMs = lastSpeechAt - speechStartedAt;
      if (timestampMs - lastSpeechAt >= speechEndMs) {
        const wasActive = active;
        reset();
        if (wasActive && speechDurationMs >= minSpeechMs) {
          return 'speech-end';
        }
        return 'speech-discarded';
      }
      return 'speech';
    },

    reset,
    getState() {
      return active ? 'speech' : 'silence';
    },
    getThreshold() {
      return effectiveThreshold();
    },
  };
}

export function createSilenceSamples(length = 512): Float32Array {
  return new Float32Array(length);
}

export function createToneSamples(amplitude = 0.2, length = 512): Float32Array {
  const samples = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    samples[index] = Math.sin((index / length) * Math.PI * 2 * 4) * amplitude;
  }
  return samples;
}
