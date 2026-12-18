import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { z } from 'zod';
import {
  ipcChannels,
  listProviderModelsInputSchema,
  providerIdInputSchema,
  providerModelsResultSchema,
  providerSettingsSchema,
  saveProviderInputSchema,
  selectProviderInputSchema,
  setProviderEnabledInputSchema,
  speechConnectionTestResultSchema,
  testSpeechCapabilityInputSchema,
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
  setToolPermissionModeInputSchema,
  toolApprovalDecisionSchema,
  userQuestionAnswerInputSchema,
} from './shared/chat-contracts';
import type { DesktopApi } from './shared/desktop-api';
import {
  localSpeechSettingsSchema,
  voiceCancelInputSchema,
  voiceCancelResultSchema,
  voiceChannels,
  voiceSynthesizeInputSchema,
  voiceSynthesizeResultSchema,
  voiceTranscribeInputSchema,
  voiceTranscribeResultSchema,
} from './shared/voice-contracts';
import {
  emailChannels,
  sendEmailInputSchema,
  sendEmailResultSchema,
} from './shared/email-contracts';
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
import {
  googleAuthChannels,
  googleAuthStateSchema,
  googleProfileSchema,
  googleWorkspaceServiceInputSchema,
  googleWorkspaceStatusSchema,
} from './shared/google-auth-contracts';
import { windowChannels } from './shared/window-contracts';
import {
  addMcpServerInputSchema,
  browseMcpMarketplaceInputSchema,
  browseMcpMarketplaceResultSchema,
  getMcpMarketplaceServerInputSchema,
  getMcpPromptInputSchema,
  installMcpMarketplaceServerInputSchema,
  installMcpMarketplaceServerResultSchema,
  listMcpPromptsInputSchema,
  listMcpResourcesInputSchema,
  mcpChannels,
  mcpGetPromptResultSchema,
  mcpMarketplaceServerSchema,
  mcpPromptSchema,
  mcpResourceContentsSchema,
  mcpResourceSchema,
  mcpServerIdInputSchema,
  mcpServerListResultSchema,
  openExternalUrlInputSchema,
  readMcpResourceInputSchema,
  setMcpServerEnabledInputSchema,
  setMcpToolEnabledInputSchema,
  updateMcpServerInputSchema,
} from './shared/mcp-contracts';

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
    setToolPermissionMode: async (input) =>
      Boolean(
        await ipcRenderer.invoke(
          chatChannels.setToolPermissionMode,
          setToolPermissionModeInputSchema.parse(input),
        ),
      ),
    subscribe: (listener) => {
      const handler = (_event: IpcRendererEvent, rawEvent: unknown) =>
        listener(agentEventSchema.parse(rawEvent));
      ipcRenderer.on(chatChannels.event, handler);
      return () => ipcRenderer.removeListener(chatChannels.event, handler);
    },
  },
  voice: {
    transcribe: async (input) =>
      voiceTranscribeResultSchema.parse(
        await ipcRenderer.invoke(
          voiceChannels.transcribe,
          voiceTranscribeInputSchema.parse(input),
        ),
      ),
    synthesize: async (input) =>
      voiceSynthesizeResultSchema.parse(
        await ipcRenderer.invoke(
          voiceChannels.synthesize,
          voiceSynthesizeInputSchema.parse(input),
        ),
      ),
    cancel: async (requestId) => {
      const result = voiceCancelResultSchema.parse(
        await ipcRenderer.invoke(
          voiceChannels.cancel,
          voiceCancelInputSchema.parse({ requestId }),
        ),
      );
      return result.cancelled;
    },
    getLocalSettings: async () =>
      localSpeechSettingsSchema.parse(
        await ipcRenderer.invoke(voiceChannels.getLocalSettings),
      ),
    saveLocalSettings: async (input) =>
      localSpeechSettingsSchema.parse(
        await ipcRenderer.invoke(
          voiceChannels.saveLocalSettings,
          localSpeechSettingsSchema.parse(input),
        ),
      ),
  },
  email: {
    sendDraft: async (input) =>
      sendEmailResultSchema.parse(
        await ipcRenderer.invoke(
          emailChannels.sendDraft,
          sendEmailInputSchema.parse(input),
        ),
      ),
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
    listModels: async (input) =>
      providerModelsResultSchema.parse(
        await ipcRenderer.invoke(
          ipcChannels.listModels,
          listProviderModelsInputSchema.parse(input),
        ),
      ),
    testSpeechCapability: async (input) =>
      speechConnectionTestResultSchema.parse(
        await ipcRenderer.invoke(
          ipcChannels.testSpeechCapability,
          testSpeechCapabilityInputSchema.parse(input),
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
  googleAuth: {
    signIn: async () =>
      googleProfileSchema.parse(
        await ipcRenderer.invoke(googleAuthChannels.signIn),
      ),
    signOut: async () => {
      await ipcRenderer.invoke(googleAuthChannels.signOut);
    },
    getProfile: async () => {
      const res = await ipcRenderer.invoke(googleAuthChannels.getProfile);
      return res ? googleProfileSchema.parse(res) : null;
    },
    getState: async () =>
      googleAuthStateSchema.parse(
        await ipcRenderer.invoke(googleAuthChannels.getState),
      ),
    connectService: async (service) =>
      googleWorkspaceStatusSchema.parse(
        await ipcRenderer.invoke(
          googleAuthChannels.connectService,
          googleWorkspaceServiceInputSchema.parse({ service }),
        ),
      ),
    disconnectService: async (service) =>
      googleWorkspaceStatusSchema.parse(
        await ipcRenderer.invoke(
          googleAuthChannels.disconnectService,
          googleWorkspaceServiceInputSchema.parse({ service }),
        ),
      ),
    reconnectService: async (service) =>
      googleWorkspaceStatusSchema.parse(
        await ipcRenderer.invoke(
          googleAuthChannels.reconnectService,
          googleWorkspaceServiceInputSchema.parse({ service }),
        ),
      ),
    connectWorkspace: async () =>
      googleWorkspaceStatusSchema.parse(
        await ipcRenderer.invoke(googleAuthChannels.connectWorkspace),
      ),
    disconnectWorkspace: async () =>
      googleWorkspaceStatusSchema.parse(
        await ipcRenderer.invoke(googleAuthChannels.disconnectWorkspace),
      ),
    getWorkspaceStatus: async () =>
      googleWorkspaceStatusSchema.parse(
        await ipcRenderer.invoke(googleAuthChannels.getWorkspaceStatus),
      ),
    subscribe: (listener) => {
      const handler = (_event: IpcRendererEvent, rawState: unknown) =>
        listener(googleAuthStateSchema.parse(rawState));
      ipcRenderer.on(googleAuthChannels.stateChanged, handler);
      return () =>
        ipcRenderer.removeListener(googleAuthChannels.stateChanged, handler);
    },
  },
  mcp: {
    listServers: async () =>
      mcpServerListResultSchema.parse(
        await ipcRenderer.invoke(mcpChannels.listServers),
      ),
    addServer: async (input) =>
      mcpServerListResultSchema.parse(
        await ipcRenderer.invoke(
          mcpChannels.addServer,
          addMcpServerInputSchema.parse(input),
        ),
      ),
    updateServer: async (input) =>
      mcpServerListResultSchema.parse(
        await ipcRenderer.invoke(
          mcpChannels.updateServer,
          updateMcpServerInputSchema.parse(input),
        ),
      ),
    removeServer: async (id) =>
      mcpServerListResultSchema.parse(
        await ipcRenderer.invoke(
          mcpChannels.removeServer,
          mcpServerIdInputSchema.parse({ id }),
        ),
      ),
    setServerEnabled: async (id, enabled) =>
      mcpServerListResultSchema.parse(
        await ipcRenderer.invoke(
          mcpChannels.setServerEnabled,
          setMcpServerEnabledInputSchema.parse({ id, enabled }),
        ),
      ),
    connectServer: async (id) =>
      mcpServerListResultSchema.parse(
        await ipcRenderer.invoke(
          mcpChannels.connectServer,
          mcpServerIdInputSchema.parse({ id }),
        ),
      ),
    disconnectServer: async (id) =>
      mcpServerListResultSchema.parse(
        await ipcRenderer.invoke(
          mcpChannels.disconnectServer,
          mcpServerIdInputSchema.parse({ id }),
        ),
      ),
    restartServer: async (id) =>
      mcpServerListResultSchema.parse(
        await ipcRenderer.invoke(
          mcpChannels.restartServer,
          mcpServerIdInputSchema.parse({ id }),
        ),
      ),
    setToolEnabled: async (serverId, toolName, enabled) =>
      mcpServerListResultSchema.parse(
        await ipcRenderer.invoke(
          mcpChannels.setToolEnabled,
          setMcpToolEnabledInputSchema.parse({ serverId, toolName, enabled }),
        ),
      ),
    listResources: async (serverId) =>
      z
        .array(mcpResourceSchema)
        .parse(
          await ipcRenderer.invoke(
            mcpChannels.listResources,
            listMcpResourcesInputSchema.parse({ serverId }),
          ),
        ),
    readResource: async (serverId, uri) =>
      mcpResourceContentsSchema.parse(
        await ipcRenderer.invoke(
          mcpChannels.readResource,
          readMcpResourceInputSchema.parse({ serverId, uri }),
        ),
      ),
    listPrompts: async (serverId) =>
      z
        .array(mcpPromptSchema)
        .parse(
          await ipcRenderer.invoke(
            mcpChannels.listPrompts,
            listMcpPromptsInputSchema.parse({ serverId }),
          ),
        ),
    getPrompt: async (serverId, name, promptArgs) =>
      mcpGetPromptResultSchema.parse(
        await ipcRenderer.invoke(
          mcpChannels.getPrompt,
          getMcpPromptInputSchema.parse({
            serverId,
            name,
            arguments: promptArgs,
          }),
        ),
      ),
    browseMarketplace: async (input) =>
      browseMcpMarketplaceResultSchema.parse(
        await ipcRenderer.invoke(
          mcpChannels.browseMarketplace,
          browseMcpMarketplaceInputSchema.parse(input ?? {}),
        ),
      ),
    getMarketplaceServer: async (input) =>
      mcpMarketplaceServerSchema.parse(
        await ipcRenderer.invoke(
          mcpChannels.getMarketplaceServer,
          getMcpMarketplaceServerInputSchema.parse(input),
        ),
      ),
    installMarketplaceServer: async (input) =>
      installMcpMarketplaceServerResultSchema.parse(
        await ipcRenderer.invoke(
          mcpChannels.installMarketplaceServer,
          installMcpMarketplaceServerInputSchema.parse(input),
        ),
      ),
    openExternalUrl: async (url) =>
      Boolean(
        await ipcRenderer.invoke(
          mcpChannels.openExternalUrl,
          openExternalUrlInputSchema.parse({ url }),
        ),
      ),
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
