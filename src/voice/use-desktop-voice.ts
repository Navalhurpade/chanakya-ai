import { useEffect, useRef } from 'react';
import { base64ToBytes, bytesToBase64 } from '../shared/voice-contracts';
import type { AudioRecording } from './audio-recorder';
import { playAudioInBrowser } from './audio-playback';
import { convertRecordingToSpeechWav } from './recording-wav';
import {
  createVoiceController,
  type VoiceController,
} from './voice-controller';
import type { SpeechAudio } from './speech-playback-queue';

export type DesktopVoiceHandlers = {
  getSpeechInputError: () => string | null;
  transcribe: (
    recording: AudioRecording,
    context: { requestId: string },
  ) => Promise<{ text: string }>;
  cancelRequest: (requestId: string) => void;
  synthesize: (job: {
    requestId: string;
    providerId: string;
    text: string;
  }) => Promise<SpeechAudio>;
  onPushToTalkTranscript: (text: string) => void;
  submitContinuousTranscript: (text: string) => Promise<void>;
  cancelGeneration: () => Promise<void>;
};

export async function transcribeWithDesktopVoice(
  providerId: string,
  recording: AudioRecording,
  requestId: string,
): Promise<{ text: string }> {
  const speechRecording = await convertRecordingToSpeechWav(recording);
  return window.chanakya.voice.transcribe({
    requestId,
    providerId,
    audioBase64: bytesToBase64(speechRecording.audio),
    mimeType: speechRecording.mimeType,
    fileName: speechRecording.fileName,
  });
}

export async function synthesizeWithDesktopVoice(job: {
  requestId: string;
  providerId: string;
  text: string;
}): Promise<SpeechAudio> {
  const result = await window.chanakya.voice.synthesize(job);
  return {
    audio: base64ToBytes(result.audioBase64),
    mimeType: result.mimeType,
  };
}

export function cancelDesktopVoiceRequest(requestId: string) {
  void window.chanakya.voice.cancel(requestId).catch(() => {});
}

export function useDesktopVoice(
  handlers: DesktopVoiceHandlers,
): VoiceController {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const controllerRef = useRef<VoiceController | null>(null);

  if (!controllerRef.current) {
    controllerRef.current = createVoiceController({
      getSpeechInputError: () => handlersRef.current.getSpeechInputError(),
      transcribe: (recording, context) =>
        handlersRef.current.transcribe(recording, context),
      cancelTranscription: (requestId) =>
        handlersRef.current.cancelRequest(requestId),
      synthesize: (job) => handlersRef.current.synthesize(job),
      cancelSynthesis: (requestId) =>
        handlersRef.current.cancelRequest(requestId),
      playAudio: (audio, context) => playAudioInBrowser(audio, context),
      onPushToTalkTranscript: (text) =>
        handlersRef.current.onPushToTalkTranscript(text),
      submitContinuousTranscript: (text) =>
        handlersRef.current.submitContinuousTranscript(text),
      cancelGeneration: () => handlersRef.current.cancelGeneration(),
    });
  }

  useEffect(() => {
    const controller = controllerRef.current;
    return () => controller?.dispose();
  }, []);

  return controllerRef.current;
}
