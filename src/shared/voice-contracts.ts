import { z } from 'zod';

export const voiceChannels = {
  transcribe: 'voice:transcribe',
  synthesize: 'voice:synthesize',
  cancel: 'voice:cancel',
  getLocalSettings: 'voice:get-local-settings',
  saveLocalSettings: 'voice:save-local-settings',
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

// Bundled Kokoro-82M v1.0 voice presets. Speaker IDs match the order stored in
// the bundled model's voices.bin and model metadata.
export const LOCAL_SPEECH_VOICE_PRESETS = [
  { id: 'af_alloy', name: 'Alloy', accent: 'American English', gender: 'female' },
  { id: 'af_aoede', name: 'Aoede', accent: 'American English', gender: 'female' },
  { id: 'af_bella', name: 'Bella', accent: 'American English', gender: 'female' },
  { id: 'af_heart', name: 'Heart', accent: 'American English', gender: 'female' },
  { id: 'af_jessica', name: 'Jessica', accent: 'American English', gender: 'female' },
  { id: 'af_kore', name: 'Kore', accent: 'American English', gender: 'female' },
  { id: 'af_nicole', name: 'Nicole', accent: 'American English', gender: 'female' },
  { id: 'af_nova', name: 'Nova', accent: 'American English', gender: 'female' },
  { id: 'af_river', name: 'River', accent: 'American English', gender: 'female' },
  { id: 'af_sarah', name: 'Sarah', accent: 'American English', gender: 'female' },
  { id: 'af_sky', name: 'Sky', accent: 'American English', gender: 'female' },
  { id: 'am_adam', name: 'Adam', accent: 'American English', gender: 'male' },
  { id: 'am_echo', name: 'Echo', accent: 'American English', gender: 'male' },
  { id: 'am_eric', name: 'Eric', accent: 'American English', gender: 'male' },
  { id: 'am_fenrir', name: 'Fenrir', accent: 'American English', gender: 'male' },
  { id: 'am_liam', name: 'Liam', accent: 'American English', gender: 'male' },
  { id: 'am_michael', name: 'Michael', accent: 'American English', gender: 'male' },
  { id: 'am_onyx', name: 'Onyx', accent: 'American English', gender: 'male' },
  { id: 'am_puck', name: 'Puck', accent: 'American English', gender: 'male' },
  { id: 'am_santa', name: 'Santa', accent: 'American English', gender: 'male' },
  { id: 'bf_alice', name: 'Alice', accent: 'British English', gender: 'female' },
  { id: 'bf_emma', name: 'Emma', accent: 'British English', gender: 'female' },
  { id: 'bf_isabella', name: 'Isabella', accent: 'British English', gender: 'female' },
  { id: 'bf_lily', name: 'Lily', accent: 'British English', gender: 'female' },
  { id: 'bm_daniel', name: 'Daniel', accent: 'British English', gender: 'male' },
  { id: 'bm_fable', name: 'Fable', accent: 'British English', gender: 'male' },
  { id: 'bm_george', name: 'George', accent: 'British English', gender: 'male' },
  { id: 'bm_lewis', name: 'Lewis', accent: 'British English', gender: 'male' },
  { id: 'ef_dora', name: 'Dora', accent: 'Spanish', gender: 'female' },
  { id: 'em_alex', name: 'Alex', accent: 'Spanish', gender: 'male' },
  { id: 'ff_siwis', name: 'Siwis', accent: 'French', gender: 'female' },
  { id: 'hf_alpha', name: 'Alpha', accent: 'Hindi', gender: 'female' },
  { id: 'hf_beta', name: 'Beta', accent: 'Hindi', gender: 'female' },
  { id: 'hm_omega', name: 'Omega', accent: 'Hindi', gender: 'male' },
  { id: 'hm_psi', name: 'Psi', accent: 'Hindi', gender: 'male' },
  { id: 'if_sara', name: 'Sara', accent: 'Italian', gender: 'female' },
  { id: 'im_nicola', name: 'Nicola', accent: 'Italian', gender: 'male' },
  { id: 'jf_alpha', name: 'Alpha', accent: 'Japanese', gender: 'female' },
  { id: 'jf_gongitsune', name: 'Gongitsune', accent: 'Japanese', gender: 'female' },
  { id: 'jf_nezumi', name: 'Nezumi', accent: 'Japanese', gender: 'female' },
  { id: 'jf_tebukuro', name: 'Tebukuro', accent: 'Japanese', gender: 'female' },
  { id: 'jm_kumo', name: 'Kumo', accent: 'Japanese', gender: 'male' },
  { id: 'pf_dora', name: 'Dora', accent: 'Portuguese', gender: 'female' },
  { id: 'pm_alex', name: 'Alex', accent: 'Portuguese', gender: 'male' },
  { id: 'pm_santa', name: 'Santa', accent: 'Portuguese', gender: 'male' },
  { id: 'zf_xiaobei', name: 'Xiaobei', accent: 'Chinese', gender: 'female' },
  { id: 'zf_xiaoni', name: 'Xiaoni', accent: 'Chinese', gender: 'female' },
  { id: 'zf_xiaoxiao', name: 'Xiaoxiao', accent: 'Chinese', gender: 'female' },
  { id: 'zf_xiaoyi', name: 'Xiaoyi', accent: 'Chinese', gender: 'female' },
  { id: 'zm_yunjian', name: 'Yunjian', accent: 'Chinese', gender: 'male' },
  { id: 'zm_yunxi', name: 'Yunxi', accent: 'Chinese', gender: 'male' },
  { id: 'zm_yunxia', name: 'Yunxia', accent: 'Chinese', gender: 'male' },
  { id: 'zm_yunyang', name: 'Yunyang', accent: 'Chinese', gender: 'male' },
  { id: 'em_santa', name: 'Santa', accent: 'Spanish', gender: 'male' },
] as const;

export type LocalSpeechVoiceId = (typeof LOCAL_SPEECH_VOICE_PRESETS)[number]['id'];
export type LocalSpeechVoicePreset =
  (typeof LOCAL_SPEECH_VOICE_PRESETS)[number];
export type LocalSpeechVoiceGender = LocalSpeechVoicePreset['gender'];

export const LOCAL_SPEECH_DEFAULT_VOICE: LocalSpeechVoiceId = 'am_michael';

export const localSpeechVoiceIdSchema = z.enum(
  LOCAL_SPEECH_VOICE_PRESETS.map((preset) => preset.id) as [
    LocalSpeechVoiceId,
    ...LocalSpeechVoiceId[],
  ],
);

export const localSpeechSettingsSchema = z.object({
  enabled: z.boolean(),
  voice: localSpeechVoiceIdSchema,
});

export type LocalSpeechSettings = z.infer<typeof localSpeechSettingsSchema>;

export function defaultLocalSpeechSettings(): LocalSpeechSettings {
  return { enabled: true, voice: LOCAL_SPEECH_DEFAULT_VOICE };
}

export function findLocalSpeechVoice(
  id: string,
): LocalSpeechVoicePreset | undefined {
  return LOCAL_SPEECH_VOICE_PRESETS.find((preset) => preset.id === id);
}

export function localSpeechVoiceSpeakerId(
  id: LocalSpeechVoiceId,
): number {
  return LOCAL_SPEECH_VOICE_PRESETS.findIndex((preset) => preset.id === id);
}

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
