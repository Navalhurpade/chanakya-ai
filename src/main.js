import './main/load-env';
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import started from 'electron-squirrel-startup';
import { createAgentService } from './ai/agent-service';
import { registerAttachmentIpc } from './main/attachment-ipc';
import { registerChatIpc } from './main/chat-ipc';
import { registerMemoryIpc } from './main/memory-ipc';
import { registerMcpIpc } from './main/mcp-ipc';
import { McpClientManager } from './main/mcp-client-manager';
import { McpMarketplaceInstaller } from './main/mcp-installer';
import { McpServerLookupService } from './main/mcp-lookup';
import { McpRegistryClient } from './main/mcp-registry';
import { McpStore } from './main/mcp-store';
import { MemoryStore } from './main/memory-store';
import { registerSkillsIpc } from './main/skills-ipc';
import { SkillStore } from './main/skill-store';
import { loadProviderForChat, loadSpeechAdapterForProvider, registerProviderIpc } from './main/provider-ipc';
import {
  createLocalSpeechToTextAdapter,
  createLocalTextToSpeechAdapter,
} from './main/speech/local-speech-adapter';
import { createLocalSpeechEngine } from './main/speech/local-speech-engine';
import { createVoiceService } from './main/voice/voice-service';
import { registerVoiceIpc } from './main/voice/voice-ipc';
import { createVoiceSettingsStore } from './main/voice/voice-settings-store';
import { GoogleAuthService } from './main/google-auth-service';
import { registerGoogleAuthIpc } from './main/google-auth-ipc';
import { GmailSender } from './main/gmail-sender';
import { DriveAttachmentStore } from './main/drive-attachment-store';
import { approveOnceElicitation } from './main/google-workspace-transport';
import { registerEmailIpc } from './main/email-ipc';
import { GoogleWorkspacePlugin } from './main/google-workspace-plugin';
import { loadSearchProviderForTool, registerSearchProviderIpc } from './main/search-provider-ipc';
import { DesktopTerminalRuntime } from './main/terminal-runtime';
import { registerTerminalIpc } from './main/terminal-ipc';
import { createDesktopToolRuntime } from './main/tool-runtime';
import { windowChannels } from './shared/window-contracts';

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
if (started) {
  app.quit();
}

// Logs main-process network requests to the terminal (provider, search, MCP,
// Google, and tool fetch calls) since renderer DevTools cannot see them.
const originalFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, init) => {
  const startedAt = Date.now();
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  try {
    const response = await originalFetch(input, init);
    console.log(`[network] ${method} ${url} -> ${response.status} (${Date.now() - startedAt}ms)`);
    return response;
  } catch (error) {
    console.error(
      `[network] ${method} ${url} -> failed (${Date.now() - startedAt}ms):`,
      error instanceof Error ? error.message : error,
    );
    throw error;
  }
};

const EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);

// Opens web links in the user's default browser and ignores anything else
// (file:, javascript:, custom app schemes) so a hostile response cannot hand
// the OS an arbitrary URI.
const openExternalLink = (rawUrl) => {
  try {
    const url = new URL(rawUrl);
    if (!EXTERNAL_PROTOCOLS.has(url.protocol)) return;
    void shell.openExternal(url.toString()).catch(() => {});
  } catch {
    // Not a valid absolute URL, nothing to open.
  }
};

const createWindow = () => {
  const indexPath = path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`);
  const mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 720,
    minHeight: 580,
    title: 'Chanakya',
    backgroundColor: '#0b0e0d',
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const publishMaximizeState = () => {
    mainWindow.webContents.send(windowChannels.maximizeChanged, mainWindow.isMaximized());
  };
  mainWindow.on('maximize', publishMaximizeState);
  mainWindow.on('unmaximize', publishMaximizeState);
  // Removing the application menu also removes its built-in accelerators,
  // including the DevTools toggle. Handle the shortcut ourselves so
  // Ctrl+Shift+I (and F12) keeps working.
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = input.key.toLowerCase();
    const wantsDevTools =
      key === 'f12' || (input.control && input.shift && key === 'i') || (input.meta && input.alt && key === 'i');
    if (!wantsDevTools) return;
    event.preventDefault();
    if (mainWindow.webContents.isDevToolsOpened()) {
      mainWindow.webContents.closeDevTools();
    } else {
      mainWindow.webContents.openDevTools({ mode: 'detach' });
    }
  });
  // Links in chat responses are plain anchors. Without this the app's own
  // navigation guards silently swallow them, so a click on an https link looks
  // live but does nothing. External links belong in the user's browser instead.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalLink(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, destination) => {
    const allowed = MAIN_WINDOW_VITE_DEV_SERVER_URL
      ? new URL(destination).origin === new URL(MAIN_WINDOW_VITE_DEV_SERVER_URL).origin
      : destination === pathToFileURL(indexPath).href;
    if (allowed) return;
    event.preventDefault();
    openExternalLink(destination);
  });

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(indexPath);
  }
};

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  const isTrustedRendererSender = (senderId) => {
    const window = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.id === senderId);
    if (!window) return false;
    const currentUrl = window.webContents.getURL();
    if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
      try {
        return new URL(currentUrl).origin === new URL(MAIN_WINDOW_VITE_DEV_SERVER_URL).origin;
      } catch {
        return false;
      }
    }
    return currentUrl === pathToFileURL(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`)).href;
  };
  const getTrustedWindow = (event) => {
    if (!isTrustedRendererSender(event.sender.id)) {
      throw new Error('Untrusted renderer requested a window action.');
    }
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) {
      throw new Error('The requesting window is no longer available.');
    }
    return window;
  };
  ipcMain.handle(windowChannels.minimize, (event) => {
    getTrustedWindow(event).minimize();
  });
  ipcMain.handle(windowChannels.toggleMaximize, (event) => {
    const window = getTrustedWindow(event);
    if (window.isMaximized()) window.unmaximize();
    else window.maximize();
    return window.isMaximized();
  });
  ipcMain.handle(windowChannels.isMaximized, (event) => getTrustedWindow(event).isMaximized());
  ipcMain.handle(windowChannels.close, (event) => {
    getTrustedWindow(event).close();
  });
  let memoryStore;
  try {
    memoryStore = new MemoryStore(path.join(app.getPath('userData'), 'memories.sqlite'));
  } catch (error) {
    dialog.showErrorBox('Memory database could not be opened', error instanceof Error ? error.message : String(error));
    app.quit();
    return;
  }

  const googleAuthService = new GoogleAuthService({
    userDataDir: app.getPath('userData'),
  });
  await googleAuthService.initialize();

  const terminalRuntime = new DesktopTerminalRuntime();
  const mcpStore = new McpStore(app.getPath('userData'));
  const mcpClientManager = new McpClientManager(undefined, undefined, mcpStore, {
    getAccessToken: (service) => googleAuthService.getWorkspaceAccessToken(service),
    refreshAccessToken: (service) => googleAuthService.refreshWorkspaceAccessToken(service),
    requestElicitation: async (request) => approveOnceElicitation(request),
  });
  await mcpClientManager.initialize();

  const googleWorkspacePlugin = new GoogleWorkspacePlugin(mcpClientManager, googleAuthService);
  await googleWorkspacePlugin.initialize();
  const mcpRegistry = new McpRegistryClient();
  const mcpLookup = new McpServerLookupService(mcpRegistry, mcpClientManager);
  const mcpInstaller = new McpMarketplaceInstaller(app.getPath('userData'), mcpRegistry, mcpClientManager);

  // Automatically connect enabled servers at application startup. This runs in
  // the background so it does not block window creation. Opening Settings only
  // lists servers and does not start any server process.
  void (async () => {
    for (const server of mcpClientManager.listServers().filter((record) => record.enabled)) {
      await mcpClientManager.connectServer(server.id).catch((error) => {
        console.error(`Failed to auto-connect MCP server "${server.name}":`, error);
      });
    }
  })();

  const skillStore = new SkillStore(
    app.isPackaged ? path.join(process.resourcesPath, 'skills') : path.join(app.getAppPath(), 'skills'),
    app.getPath('userData'),
  );
  const driveAttachmentStore = new DriveAttachmentStore(path.join(app.getPath('temp'), 'chanakya-email-attachments'));
  const gmailSender = new GmailSender({
    getAccessToken: () => googleAuthService.getWorkspaceAccessToken('gmail'),
    onUnauthorized: () => googleAuthService.refreshWorkspaceAccessToken('gmail'),
    loadDriveAttachment: (id) => driveAttachmentStore.load(id),
  });
  const agent = createAgentService(
    loadProviderForChat,
    createDesktopToolRuntime(
      terminalRuntime,
      loadSearchProviderForTool,
      memoryStore,
      skillStore,
      mcpClientManager,
      mcpLookup,
      mcpInstaller,
      (activity) => {
        agent.publishToolGroupActivity(activity);
      },
      gmailSender,
      driveAttachmentStore,
    ),
  );
  registerProviderIpc(isTrustedRendererSender);
  const voiceSettingsStore = createVoiceSettingsStore(
    path.join(app.getPath('userData'), 'voice-settings.json'),
  );
  await voiceSettingsStore.load();
  const localSpeechEngine = createLocalSpeechEngine({
    modelsDir: app.isPackaged
      ? path.join(process.resourcesPath, 'speech')
      : path.join(app.getAppPath(), 'resources', 'speech'),
  });
  if (voiceSettingsStore.get().enabled) {
    // Warm the bundled models in the background so the first spoken turn does
    // not pay the model load cost.
    void localSpeechEngine.warmup().catch((error) => {
      console.error('Local speech warmup failed:', error);
    });
  }
  const voiceService = createVoiceService({
    loadTranscriber: async (providerId) => {
      if (voiceSettingsStore.get().enabled) {
        return createLocalSpeechToTextAdapter(localSpeechEngine);
      }
      return loadSpeechAdapterForProvider(providerId, 'speech-to-text');
    },
    loadSynthesizer: async (providerId) => {
      const settings = voiceSettingsStore.get();
      if (settings.enabled) {
        return createLocalTextToSpeechAdapter(localSpeechEngine, {
          voiceId: settings.voice,
          speed: 1,
        });
      }
      return loadSpeechAdapterForProvider(providerId, 'text-to-speech');
    },
  });
  registerVoiceIpc(voiceService, isTrustedRendererSender, voiceSettingsStore);
  registerGoogleAuthIpc(googleAuthService, googleWorkspacePlugin, isTrustedRendererSender);
  registerSearchProviderIpc(isTrustedRendererSender);
  registerMemoryIpc(memoryStore, isTrustedRendererSender);
  registerSkillsIpc(skillStore, isTrustedRendererSender);
  registerMcpIpc(mcpClientManager, isTrustedRendererSender, {
    registry: mcpRegistry,
    installer: mcpInstaller,
  });
  registerAttachmentIpc(isTrustedRendererSender);
  registerChatIpc(agent, isTrustedRendererSender);
  registerEmailIpc(gmailSender, isTrustedRendererSender);
  registerTerminalIpc(terminalRuntime, isTrustedRendererSender);
  let shuttingDown = false;
  app.on('before-quit', (event) => {
    if (shuttingDown) return;
    event.preventDefault();
    shuttingDown = true;
    voiceService.cancelAll();
    localSpeechEngine.dispose();
    googleWorkspacePlugin.dispose();
    googleAuthService.dispose();
    void mcpClientManager.dispose().then(
      () => {
        memoryStore.close();
        app.quit();
      },
      (error) => {
        console.error('Failed to cleanly stop MCP servers:', error);
        memoryStore.close();
        app.quit();
      },
    );
  });
  createWindow();

  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and import them here.
