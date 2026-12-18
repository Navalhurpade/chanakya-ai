export type AudioLevelMeter = {
  stop(): void;
};

export function calculateRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const value = samples[index];
    sum += value * value;
  }
  return Math.sqrt(sum / samples.length);
}

export function audioLevelFromRms(rms: number): number {
  if (!Number.isFinite(rms) || rms <= 0) return 0;
  // Speech RMS is typically 0.03-0.25. Scale it into a visible 0-1 range
  // without letting loud peaks saturate every bar.
  return Math.min(1, Math.max(0, Math.sqrt(rms) * 1.4));
}

export function attachAudioLevelMeter(
  stream: MediaStream,
  onLevel: (level: number) => void,
): AudioLevelMeter {
  const scope = globalThis as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
    requestAnimationFrame?: typeof requestAnimationFrame;
    cancelAnimationFrame?: typeof cancelAnimationFrame;
  };
  const AudioContextCtor = scope.AudioContext ?? scope.webkitAudioContext;
  if (
    !AudioContextCtor ||
    typeof scope.requestAnimationFrame !== 'function' ||
    typeof scope.cancelAnimationFrame !== 'function'
  ) {
    return { stop() {} };
  }

  let context: AudioContext;
  try {
    context = new AudioContextCtor();
  } catch {
    return { stop() {} };
  }

  let stopped = false;
  let frame = 0;
  let source: MediaStreamAudioSourceNode | undefined;
  let analyser: AnalyserNode | undefined;

  try {
    source = context.createMediaStreamSource(stream);
    analyser = context.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.65;
    source.connect(analyser);
    void context.resume?.().catch(() => {});

    const samples = new Float32Array(analyser.fftSize);
    let lastEmission = 0;
    const tick = (timestamp?: number) => {
      if (stopped || !analyser) return;
      const now = typeof timestamp === 'number' ? timestamp : Date.now();
      if (now - lastEmission >= 60) {
        lastEmission = now;
        analyser.getFloatTimeDomainData(samples);
        onLevel(audioLevelFromRms(calculateRms(samples)));
      }
      frame = scope.requestAnimationFrame!(tick);
    };
    frame = scope.requestAnimationFrame(tick);
  } catch {
    stopped = true;
    try {
      source?.disconnect();
      analyser?.disconnect();
      void context.close().catch(() => {});
    } catch {
      // Ignore cleanup errors.
    }
    return { stop() {} };
  }

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      scope.cancelAnimationFrame?.(frame);
      try {
        source?.disconnect();
        analyser?.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      void context.close().catch(() => {});
    },
  };
}
