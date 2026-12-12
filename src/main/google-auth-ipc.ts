import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import type { GoogleAuthService } from './google-auth-service';
import type { GoogleWorkspacePlugin } from './google-workspace-plugin';
import {
  googleAuthChannels,
  googleAuthStateSchema,
  googleWorkspaceServiceInputSchema,
} from '../shared/google-auth-contracts';

export function registerGoogleAuthIpc(
  authService: GoogleAuthService,
  workspacePlugin: GoogleWorkspacePlugin,
  isTrustedSender: (senderId: number) => boolean,
) {
  function assertTrustedSender(event: IpcMainInvokeEvent) {
    if (
      event.senderFrame !== event.sender.mainFrame ||
      !isTrustedSender(event.sender.id)
    ) {
      throw new Error('This window is not allowed to access Google Auth.');
    }
  }

  function publishState() {
    const state = googleAuthStateSchema.parse(workspacePlugin.getAuthState());
    for (const window of BrowserWindow.getAllWindows()) {
      if (
        window.isDestroyed() ||
        window.webContents.isDestroyed() ||
        !isTrustedSender(window.webContents.id)
      ) {
        continue;
      }
      window.webContents.send(googleAuthChannels.stateChanged, state);
    }
  }

  workspacePlugin.subscribe(publishState);

  ipcMain.handle(googleAuthChannels.signIn, async (event) => {
    assertTrustedSender(event);
    const profile = await authService.signIn();
    publishState();
    return profile;
  });

  ipcMain.handle(googleAuthChannels.signOut, async (event) => {
    assertTrustedSender(event);
    await workspacePlugin.signOut();
    publishState();
  });

  ipcMain.handle(googleAuthChannels.getProfile, async (event) => {
    assertTrustedSender(event);
    return authService.getProfile();
  });

  ipcMain.handle(googleAuthChannels.getState, async (event) => {
    assertTrustedSender(event);
    return googleAuthStateSchema.parse(workspacePlugin.getAuthState());
  });

  ipcMain.handle(googleAuthChannels.connectWorkspace, async (event) => {
    assertTrustedSender(event);
    const status = await workspacePlugin.connectWorkspace();
    publishState();
    return status;
  });

  ipcMain.handle(googleAuthChannels.disconnectWorkspace, async (event) => {
    assertTrustedSender(event);
    const status = await workspacePlugin.disconnectWorkspace();
    publishState();
    return status;
  });

  ipcMain.handle(googleAuthChannels.connectService, async (event, rawInput) => {
    assertTrustedSender(event);
    const { service } = googleWorkspaceServiceInputSchema.parse(rawInput);
    const status = await workspacePlugin.connectService(service);
    publishState();
    return status;
  });

  ipcMain.handle(
    googleAuthChannels.disconnectService,
    async (event, rawInput) => {
      assertTrustedSender(event);
      const { service } = googleWorkspaceServiceInputSchema.parse(rawInput);
      const status = await workspacePlugin.disconnectService(service);
      publishState();
      return status;
    },
  );

  ipcMain.handle(
    googleAuthChannels.reconnectService,
    async (event, rawInput) => {
      assertTrustedSender(event);
      const { service } = googleWorkspaceServiceInputSchema.parse(rawInput);
      const status = await workspacePlugin.reconnectService(service);
      publishState();
      return status;
    },
  );

  ipcMain.handle(googleAuthChannels.getWorkspaceStatus, async (event) => {
    assertTrustedSender(event);
    return workspacePlugin.getStatus();
  });
}
