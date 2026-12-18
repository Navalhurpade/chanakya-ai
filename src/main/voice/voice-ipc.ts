import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import {
  base64ToBytes,
  bytesToBase64,
  voiceCancelInputSchema,
  voiceCancelResultSchema,
  voiceChannels,
  localSpeechSettingsSchema,
  voiceSynthesizeInputSchema,
  voiceSynthesizeResultSchema,
  voiceTranscribeInputSchema,
  voiceTranscribeResultSchema,
} from '../../shared/voice-contracts';
import { assertTrustedSender } from '../provider-ipc';
import type { VoiceService } from './voice-service';
import type { VoiceSettingsStore } from './voice-settings-store';

export function registerVoiceIpc(
  service: VoiceService,
  isTrustedSender: (senderId: number) => boolean,
  settingsStore: VoiceSettingsStore,
) {
  const requestOwners = new Map<string, number>();

  function assertTrustedVoiceSender(
    event: IpcMainInvokeEvent,
    isTrusted: (senderId: number) => boolean,
  ) {
    assertTrustedSender(event, isTrusted);
  }

  function claimRequest(requestId: string, senderId: number) {
    if (requestOwners.has(requestId)) {
      throw new Error('This voice request is already running.');
    }
    requestOwners.set(requestId, senderId);
  }

  function releaseRequest(requestId: string, senderId: number) {
    if (requestOwners.get(requestId) === senderId) {
      requestOwners.delete(requestId);
    }
  }

  ipcMain.handle(voiceChannels.transcribe, async (event, rawInput: unknown) => {
    assertTrustedVoiceSender(event, isTrustedSender);
    const input = voiceTranscribeInputSchema.parse(rawInput);
    claimRequest(input.requestId, event.sender.id);
    const onDestroyed = () => {
      service.cancel(input.requestId);
      releaseRequest(input.requestId, event.sender.id);
    };
    event.sender.once('destroyed', onDestroyed);
    try {
      const result = await service.transcribe({
        requestId: input.requestId,
        providerId: input.providerId,
        audio: base64ToBytes(input.audioBase64),
        ...(input.mimeType ? { mimeType: input.mimeType } : {}),
        ...(input.fileName ? { fileName: input.fileName } : {}),
      });
      return voiceTranscribeResultSchema.parse(result);
    } finally {
      event.sender.removeListener('destroyed', onDestroyed);
      releaseRequest(input.requestId, event.sender.id);
    }
  });

  ipcMain.handle(voiceChannels.synthesize, async (event, rawInput: unknown) => {
    assertTrustedVoiceSender(event, isTrustedSender);
    const input = voiceSynthesizeInputSchema.parse(rawInput);
    claimRequest(input.requestId, event.sender.id);
    const onDestroyed = () => {
      service.cancel(input.requestId);
      releaseRequest(input.requestId, event.sender.id);
    };
    event.sender.once('destroyed', onDestroyed);
    try {
      const result = await service.synthesize({
        requestId: input.requestId,
        providerId: input.providerId,
        text: input.text,
      });
      return voiceSynthesizeResultSchema.parse({
        audioBase64: bytesToBase64(result.audio),
        mimeType: result.mimeType,
      });
    } finally {
      event.sender.removeListener('destroyed', onDestroyed);
      releaseRequest(input.requestId, event.sender.id);
    }
  });

  ipcMain.handle(voiceChannels.cancel, async (event, rawInput: unknown) => {
    assertTrustedVoiceSender(event, isTrustedSender);
    const input = voiceCancelInputSchema.parse(rawInput);
    if (requestOwners.get(input.requestId) !== event.sender.id) {
      return voiceCancelResultSchema.parse({ cancelled: false });
    }
    return voiceCancelResultSchema.parse({
      cancelled: service.cancel(input.requestId),
    });
  });

  ipcMain.handle(voiceChannels.getLocalSettings, async (event) => {
    assertTrustedVoiceSender(event, isTrustedSender);
    return localSpeechSettingsSchema.parse(await settingsStore.load());
  });

  ipcMain.handle(
    voiceChannels.saveLocalSettings,
    async (event, rawInput: unknown) => {
      assertTrustedVoiceSender(event, isTrustedSender);
      const input = localSpeechSettingsSchema.parse(rawInput);
      return localSpeechSettingsSchema.parse(await settingsStore.save(input));
    },
  );
}
