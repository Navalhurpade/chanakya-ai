import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  ipcChannels,
  providerIdInputSchema,
  providerSettingsSchema,
  saveProviderInputSchema,
  selectProviderInputSchema,
  setProviderEnabledInputSchema,
} from './shared/provider-contracts';
import {
  saveSearchProviderInputSchema,
  searchProviderChannels,
  searchProviderSettingsSchema,
} from './shared/search-provider-contracts';
import {
  acceptedChatRunSchema,
  agentEventSchema,
  cancelRunInputSchema,
  cancelledChatRunSchema,
  chatChannels,
  sendMessageInputSchema,
  toolApprovalDecisionSchema,
  userQuestionAnswerInputSchema,
} from './shared/chat-contracts';
import type { DesktopApi } from './shared/desktop-api';
import {
  attachmentChannels,
  pickAttachmentsResultSchema,
} from './shared/attachment-contracts';
import {
  terminalApprovalDecisionSchema,
  terminalApprovalRequestSchema,
  terminalChannels,
  terminalCloseInputSchema,
  terminalCloseResultSchema,
  terminalCommandInputSchema,
  terminalCommandResultSchema,
  terminalOutputSchema,
  terminalSessionInputSchema,
  terminalSessionResultSchema,
} from './shared/terminal-contracts';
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
} from './shared/memory-contracts';
import {
  setSkillEnabledInputSchema,
  skillChannels,
  skillInstallInputSchema,
  skillInstallResultSchema,
  skillListInputSchema,
  skillListResultSchema,
  skillRecordSchema,
  skillUninstallInputSchema,
  skillUninstallResultSchema,
} from './shared/skill-contracts';
import { windowChannels } from './shared/window-contracts';

const api: DesktopApi = {
  windowControls: {
    minimize: async () => {
      await ipcRenderer.invoke(windowChannels.minimize);
    },
    toggleMaximize: async () =>
      Boolean(await ipcRenderer.invoke(windowChannels.toggleMaximize)),
    isMaximized: async () =>
      Boolean(await ipcRenderer.invoke(windowChannels.isMaximized)),
    close: async () => {
      await ipcRenderer.invoke(windowChannels.close);
    },
    onMaximizeChange: (listener) => {
      const handler = (_event: IpcRendererEvent, isMaximized: unknown) => {
        if (typeof isMaximized !== 'boolean') {
          throw new Error('Invalid window maximized state received.');
        }
        listener(isMaximized);
      };
      ipcRenderer.on(windowChannels.maximizeChanged, handler);
      return () =>
        ipcRenderer.removeListener(windowChannels.maximizeChanged, handler);
    },
  },
  chat: {
    sendMessage: async (input) => {
      acceptedChatRunSchema.parse(
        await ipcRenderer.invoke(
          chatChannels.sendMessage,
          sendMessageInputSchema.parse(input),
        ),
      );
    },
    cancelRun: async (runId) => {
      const result = cancelledChatRunSchema.parse(
        await ipcRenderer.invoke(
          chatChannels.cancelRun,
          cancelRunInputSchema.parse({ runId }),
        ),
      );
      return result.cancelled;
    },
    decideToolApproval: async (input) =>
      Boolean(
        await ipcRenderer.invoke(
          chatChannels.decideToolApproval,
          toolApprovalDecisionSchema.parse(input),
        ),
      ),
    answerUserQuestions: async (input) =>
      Boolean(
        await ipcRenderer.invoke(
          chatChannels.answerUserQuestions,
          userQuestionAnswerInputSchema.parse(input),
        ),
      ),
    subscribe: (listener) => {
      const handler = (_event: IpcRendererEvent, rawEvent: unknown) =>
        listener(agentEventSchema.parse(rawEvent));
      ipcRenderer.on(chatChannels.event, handler);
      return () => ipcRenderer.removeListener(chatChannels.event, handler);
    },
  },
  providers: {
    list: async () =>
      providerSettingsSchema.parse(
        await ipcRenderer.invoke(ipcChannels.listProviders),
      ),
    save: async (input) =>
      providerSettingsSchema.parse(
        await ipcRenderer.invoke(
          ipcChannels.saveProvider,
          saveProviderInputSchema.parse(input),
        ),
      ),
    delete: async (providerId) =>
      providerSettingsSchema.parse(
        await ipcRenderer.invoke(
          ipcChannels.deleteProvider,
          providerIdInputSchema.parse({ providerId }),
        ),
      ),
    setEnabled: async (providerId, enabled) =>
      providerSettingsSchema.parse(
        await ipcRenderer.invoke(
          ipcChannels.setProviderEnabled,
          setProviderEnabledInputSchema.parse({ providerId, enabled }),
        ),
      ),
    select: async (providerId) =>
      providerSettingsSchema.parse(
        await ipcRenderer.invoke(
          ipcChannels.selectProvider,
          selectProviderInputSchema.parse({ providerId }),
        ),
      ),
  },
  searchProvider: {
    get: async () =>
      searchProviderSettingsSchema.parse(
        await ipcRenderer.invoke(searchProviderChannels.get),
      ),
    save: async (input) =>
      searchProviderSettingsSchema.parse(
        await ipcRenderer.invoke(
          searchProviderChannels.save,
          saveSearchProviderInputSchema.parse(input),
        ),
      ),
  },
  memory: {
    list: async (input) =>
      memoryListResultSchema.parse(
        await ipcRenderer.invoke(
          memoryChannels.list,
          memoryListInputSchema.parse(input),
        ),
      ),
    save: async (input) =>
      memorySaveResultSchema.parse(
        await ipcRenderer.invoke(
          memoryChannels.save,
          memorySaveInputSchema.parse(input),
        ),
      ),
    update: async (input) =>
      memoryRecordSchema.parse(
        await ipcRenderer.invoke(
          memoryChannels.update,
          memoryUpdateInputSchema.parse(input),
        ),
      ),
    delete: async (id) =>
      memoryDeleteResultSchema.parse(
        await ipcRenderer.invoke(
          memoryChannels.delete,
          memoryDeleteInputSchema.parse({ id }),
        ),
      ).deleted,
    clearAll: async () =>
      memoryClearResultSchema.parse(
        await ipcRenderer.invoke(
          memoryChannels.clear,
          memoryClearInputSchema.parse({ confirmed: true }),
        ),
      ).deletedCount,
  },
  skills: {
    list: async () =>
      skillListResultSchema.parse(
        await ipcRenderer.invoke(
          skillChannels.list,
          skillListInputSchema.parse({}),
        ),
      ),
    install: async () =>
      skillInstallResultSchema.parse(
        await ipcRenderer.invoke(
          skillChannels.install,
          skillInstallInputSchema.parse({}),
        ),
      ),
    setEnabled: async (id, enabled) =>
      skillRecordSchema.parse(
        await ipcRenderer.invoke(
          skillChannels.setEnabled,
          setSkillEnabledInputSchema.parse({ id, enabled }),
        ),
      ),
    uninstall: async (id) => {
      skillUninstallResultSchema.parse(
        await ipcRenderer.invoke(
          skillChannels.uninstall,
          skillUninstallInputSchema.parse({ id }),
        ),
      );
    },
  },
  attachments: {
    pickFiles: async () =>
      pickAttachmentsResultSchema.parse(
        await ipcRenderer.invoke(attachmentChannels.pickFiles),
      ),
  },
  terminal: {
    startSession: async (input) =>
      terminalSessionResultSchema.parse(
        await ipcRenderer.invoke(
          terminalChannels.startSession,
          terminalSessionInputSchema.parse(input),
        ),
      ),
    executeCommand: async (input) =>
      terminalCommandResultSchema.parse(
        await ipcRenderer.invoke(
          terminalChannels.executeCommand,
          terminalCommandInputSchema.parse(input),
        ),
      ),
    cancelCommand: async (sessionId) =>
      Boolean(
        await ipcRenderer.invoke(terminalChannels.cancelCommand, {
          sessionId,
        }),
      ),
    closeSession: async (sessionId, runId) =>
      terminalCloseResultSchema.parse(
        await ipcRenderer.invoke(
          terminalChannels.closeSession,
          terminalCloseInputSchema.parse({ sessionId, runId }),
        ),
      ).closed,
    decideApproval: async (input) =>
      Boolean(
        await ipcRenderer.invoke(
          terminalChannels.approve,
          terminalApprovalDecisionSchema.parse(input),
        ),
      ),
    subscribeApproval: (listener) => {
      const handler = (_event: IpcRendererEvent, rawRequest: unknown) =>
        listener(terminalApprovalRequestSchema.parse(rawRequest));
      ipcRenderer.on(terminalChannels.approvalRequest, handler);
      return () =>
        ipcRenderer.removeListener(terminalChannels.approvalRequest, handler);
    },
    subscribeOutput: (listener) => {
      const handler = (_event: IpcRendererEvent, rawEvent: unknown) =>
        listener(terminalOutputSchema.parse(rawEvent));
      ipcRenderer.on(terminalChannels.output, handler);
      return () => ipcRenderer.removeListener(terminalChannels.output, handler);
    },
  },
};

contextBridge.exposeInMainWorld('chanakya', api);
