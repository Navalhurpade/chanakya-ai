import { z } from 'zod';

export const voiceChannels = {
  transcribe: 'voice:transcribe',
  synthesize: 'voice:synthesize',
  cancel: 'voice:cancel',
} as const;

export const MAX_VOICE_AUDIO_BASE64_CHARS = 60_000_000;
export const MAX_VOICE_SPEECH_TEXT_CHARS = 4_000;
export const MAX_VOICE_TRANSCRIPTION_CHARS = 200_000;

const base64Schema = z
  .string()
  .min(1)
  .max(MAX_VOICE_AUDIO_BASE64_CHARS)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Audio data must be valid base64.');

const requestIdSchema = z.string().uuid();

export const voiceTranscribeInputSchema = z.object({
  requestId: requestIdSchema,
  providerId: z.string().uuid(),
  audioBase64: base64Schema,
  mimeType: z.string().trim().min(1).max(128).optional(),
  fileName: z.string().trim().min(1).max(160).optional(),
});

export const voiceTranscribeResultSchema = z.object({
  text: z.string().max(MAX_VOICE_TRANSCRIPTION_CHARS),
});

export const voiceSynthesizeInputSchema = z.object({
  requestId: requestIdSchema,
  providerId: z.string().uuid(),
  text: z.string().trim().min(1).max(MAX_VOICE_SPEECH_TEXT_CHARS),
});

export const voiceSynthesizeResultSchema = z.object({
  audioBase64: base64Schema,
  mimeType: z.string().trim().min(1).max(128),
});

export const voiceCancelInputSchema = z.object({
  requestId: requestIdSchema,
});

export const voiceCancelResultSchema = z.object({
  cancelled: z.boolean(),
});

export type VoiceTranscribeInput = z.infer<typeof voiceTranscribeInputSchema>;
export type VoiceTranscribeResult = z.infer<typeof voiceTranscribeResultSchema>;
export type VoiceSynthesizeInput = z.infer<typeof voiceSynthesizeInputSchema>;
export type VoiceSynthesizeResult = z.infer<typeof voiceSynthesizeResultSchema>;
export type VoiceCancelInput = z.infer<typeof voiceCancelInputSchema>;
export type VoiceCancelResult = z.infer<typeof voiceCancelResultSchema>;

// Context-bridge safe encoding for binary audio. Chunking avoids exceeding the
// argument limit of String.fromCharCode for larger recordings.
export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
