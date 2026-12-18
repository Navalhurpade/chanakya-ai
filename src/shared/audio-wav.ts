export type DecodedWav = {
  samples: Float32Array;
  sampleRate: number;
};

const WAV_HEADER_BYTES = 44;
const MAX_SAMPLE_RATE = 192_000;

function writeAscii(view: DataView, offset: number, value: string) {
  for (let index = 0; index < value.length; index += 1) {
    view.setUint8(offset + index, value.charCodeAt(index));
  }
}

function readAscii(view: DataView, offset: number, length: number): string {
  let value = '';
  for (let index = 0; index < length; index += 1) {
    value += String.fromCharCode(view.getUint8(offset + index));
  }
  return value;
}

// Encodes mono float samples in [-1, 1] as a 16-bit PCM WAV file.
export function encodeWavPcm16(
  samples: Float32Array,
  sampleRate: number,
): Uint8Array {
  if (
    !Number.isFinite(sampleRate) ||
    sampleRate <= 0 ||
    sampleRate > MAX_SAMPLE_RATE
  ) {
    throw new Error('Invalid sample rate for WAV encoding.');
  }
  const channelCount = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const dataBytes = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(WAV_HEADER_BYTES + dataBytes);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, Math.round(sampleRate), true);
  view.setUint32(
    28,
    Math.round(sampleRate) * channelCount * bytesPerSample,
    true,
  );
  view.setUint16(32, channelCount * bytesPerSample, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);

  for (let index = 0; index < samples.length; index += 1) {
    const sample = Number.isFinite(samples[index]) ? samples[index] : 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    const pcm =
      clamped < 0 ? Math.round(clamped * 32_768) : Math.round(clamped * 32_767);
    view.setInt16(WAV_HEADER_BYTES + index * bytesPerSample, pcm, true);
  }
  return new Uint8Array(buffer);
}

// Decodes uncompressed 16-bit PCM or 32-bit float WAV audio into mono float
// samples. Multi-channel inputs are averaged down to mono.
export function decodeWavPcm16(bytes: Uint8Array): DecodedWav {
  if (bytes.byteLength < WAV_HEADER_BYTES) {
    throw new Error(
      'Unsupported audio: local speech expects a PCM WAV recording.',
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (readAscii(view, 0, 4) !== 'RIFF' || readAscii(view, 8, 4) !== 'WAVE') {
    throw new Error(
      'Unsupported audio: local speech expects a PCM WAV recording.',
    );
  }

  let audioFormat = 0;
  let channelCount = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readAscii(view, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const chunkStart = offset + 8;
    if (chunkStart + chunkSize > bytes.byteLength) {
      // Tolerate a truncated final data chunk but reject broken headers.
      if (chunkId !== 'data') {
        throw new Error('Malformed WAV recording: invalid chunk size.');
      }
    }
    if (chunkId === 'fmt ') {
      if (chunkSize < 16 || chunkStart + 16 > bytes.byteLength) {
        throw new Error('Malformed WAV recording: invalid format chunk.');
      }
      audioFormat = view.getUint16(chunkStart, true);
      channelCount = view.getUint16(chunkStart + 2, true);
      sampleRate = view.getUint32(chunkStart + 4, true);
      bitsPerSample = view.getUint16(chunkStart + 14, true);
    } else if (chunkId === 'data') {
      dataOffset = chunkStart;
      dataSize = Math.min(chunkSize, bytes.byteLength - chunkStart);
      break;
    }
    offset = chunkStart + chunkSize + (chunkSize % 2);
  }

  const supported =
    (audioFormat === 1 && bitsPerSample === 16) ||
    (audioFormat === 3 && bitsPerSample === 32);
  if (!supported) {
    throw new Error(
      'Unsupported WAV encoding: local speech expects 16-bit PCM or 32-bit float audio.',
    );
  }
  if (
    channelCount < 1 ||
    channelCount > 8 ||
    sampleRate < 1 ||
    sampleRate > MAX_SAMPLE_RATE ||
    dataOffset < 0 ||
    dataSize <= 0
  ) {
    throw new Error('Malformed WAV recording: missing audio data.');
  }

  const bytesPerSample = bitsPerSample / 8;
  const frameBytes = channelCount * bytesPerSample;
  const frameCount = Math.floor(dataSize / frameBytes);
  if (frameCount <= 0) {
    throw new Error('Malformed WAV recording: missing audio data.');
  }
  const samples = new Float32Array(frameCount);
  for (let frame = 0; frame < frameCount; frame += 1) {
    let mixed = 0;
    for (let channel = 0; channel < channelCount; channel += 1) {
      const sampleOffset =
        dataOffset + frame * frameBytes + channel * bytesPerSample;
      if (audioFormat === 1) {
        mixed += view.getInt16(sampleOffset, true) / 32_768;
      } else {
        mixed += view.getFloat32(sampleOffset, true);
      }
    }
    samples[frame] = mixed / channelCount;
  }
  return { samples, sampleRate };
}
