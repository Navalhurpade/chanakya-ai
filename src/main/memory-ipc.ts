import { ipcMain } from 'electron';
import {
  memoryChannels,
  memoryClearInputSchema,
  memoryClearResultSchema,
  memoryDeleteInputSchema,
  memoryDeleteResultSchema,
  memoryListInputSchema,
  memoryListResultSchema,
  memorySaveInputSchema,
  memorySaveResultSchema,
  memoryUpdateInputSchema,
  memoryRecordSchema,
} from '../shared/memory-contracts';
import { assertTrustedSender } from './provider-ipc';
import type { MemoryStore } from './memory-store';

export function registerMemoryIpc(
  memoryStore: MemoryStore,
  isTrustedSender: (senderId: number) => boolean,
) {
  ipcMain.handle(memoryChannels.list, async (event, rawInput: unknown) => {
    assertTrustedSender(event, isTrustedSender);
    const input = memoryListInputSchema.parse(rawInput);
    return memoryListResultSchema.parse(memoryStore.list(input));
  });

  ipcMain.handle(memoryChannels.save, async (event, rawInput: unknown) => {
    assertTrustedSender(event, isTrustedSender);
    const input = memorySaveInputSchema.parse(rawInput);
    return memorySaveResultSchema.parse(memoryStore.save(input));
  });

  ipcMain.handle(memoryChannels.update, async (event, rawInput: unknown) => {
    assertTrustedSender(event, isTrustedSender);
    const input = memoryUpdateInputSchema.parse(rawInput);
    return memoryRecordSchema.parse(memoryStore.update(input));
  });

  ipcMain.handle(memoryChannels.delete, async (event, rawInput: unknown) => {
    assertTrustedSender(event, isTrustedSender);
    const { id } = memoryDeleteInputSchema.parse(rawInput);
    memoryStore.delete(id);
    return memoryDeleteResultSchema.parse({ deleted: true });
  });

  ipcMain.handle(memoryChannels.clear, async (event, rawInput: unknown) => {
    assertTrustedSender(event, isTrustedSender);
    memoryClearInputSchema.parse(rawInput);
    return memoryClearResultSchema.parse({
      deletedCount: memoryStore.clearAll(),
    });
  });
}
