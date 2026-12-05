import { BrowserWindow, dialog, ipcMain } from 'electron';
import {
  setSkillEnabledInputSchema,
  skillChannels,
  skillInstallInputSchema,
  skillInstallResultSchema,
  skillListInputSchema,
  skillListResultSchema,
  skillUninstallInputSchema,
  skillUninstallResultSchema,
} from '../shared/skill-contracts';
import { assertTrustedSender } from './provider-ipc';
import type { SkillStore } from './skill-store';

export function registerSkillsIpc(
  skillStore: SkillStore,
  isTrustedSender: (senderId: number) => boolean,
) {
  ipcMain.handle(skillChannels.list, async (event, rawInput: unknown) => {
    assertTrustedSender(event, isTrustedSender);
    skillListInputSchema.parse(rawInput);
    return skillListResultSchema.parse(await skillStore.list());
  });

  ipcMain.handle(skillChannels.install, async (event, rawInput: unknown) => {
    assertTrustedSender(event, isTrustedSender);
    skillInstallInputSchema.parse(rawInput);
    const parent = BrowserWindow.fromWebContents(event.sender);
    if (!parent) {
      throw new Error('The skill installer requires an app window.');
    }

    const selection = await dialog.showOpenDialog(parent, {
      title: 'Install a skill package',
      properties: ['openDirectory'],
    });
    if (selection.canceled) return skillInstallResultSchema.parse(null);
    if (selection.filePaths.length !== 1) {
      throw new Error('Select exactly one skill package directory.');
    }
    return skillInstallResultSchema.parse(
      await skillStore.installPackage(selection.filePaths[0]),
    );
  });

  ipcMain.handle(skillChannels.setEnabled, async (event, rawInput: unknown) => {
    assertTrustedSender(event, isTrustedSender);
    const input = setSkillEnabledInputSchema.parse(rawInput);
    return await skillStore.setEnabled(input.id, input.enabled);
  });

  ipcMain.handle(skillChannels.uninstall, async (event, rawInput: unknown) => {
    assertTrustedSender(event, isTrustedSender);
    const { id } = skillUninstallInputSchema.parse(rawInput);
    await skillStore.uninstall(id);
    return skillUninstallResultSchema.parse({ uninstalled: true });
  });
}
