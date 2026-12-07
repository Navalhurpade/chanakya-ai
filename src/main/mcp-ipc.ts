import { ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import { randomUUID } from 'node:crypto';
import { assertTrustedSender } from './provider-ipc';
import type { McpClientManager } from './mcp-client-manager';
import type { McpMarketplaceInstaller } from './mcp-installer';
import { sanitizeHttpsUrl, type McpRegistryClient } from './mcp-registry';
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
  mcpMarketplaceServerSchema,
  mcpServerIdInputSchema,
  mcpServerListResultSchema,
  openExternalUrlInputSchema,
  readMcpResourceInputSchema,
  setMcpServerEnabledInputSchema,
  setMcpToolEnabledInputSchema,
  updateMcpServerInputSchema,
} from '../shared/mcp-contracts';

export function registerMcpIpc(
  manager: McpClientManager,
  isTrustedSender: (senderId: number) => boolean,
  marketplace?: {
    registry: McpRegistryClient;
    installer: McpMarketplaceInstaller;
  },
) {
  const assertSender = (event: IpcMainInvokeEvent) =>
    assertTrustedSender(event, isTrustedSender);
  const listServers = () =>
    mcpServerListResultSchema.parse(manager.listServers());

  ipcMain.handle(mcpChannels.listServers, (event) => {
    assertSender(event);
    return listServers();
  });
  ipcMain.handle(mcpChannels.addServer, async (event, rawInput: unknown) => {
    assertSender(event);
    const input = addMcpServerInputSchema.parse(rawInput);
    await manager.addServer(input, randomUUID());
    return listServers();
  });
  ipcMain.handle(mcpChannels.updateServer, async (event, rawInput: unknown) => {
    assertSender(event);
    await manager.updateServer(updateMcpServerInputSchema.parse(rawInput));
    return listServers();
  });
  ipcMain.handle(mcpChannels.removeServer, async (event, rawInput: unknown) => {
    assertSender(event);
    const { id } = mcpServerIdInputSchema.parse(rawInput);
    const removedConfig = manager.getServerConfig(id);
    await manager.removeServer(id);
    await marketplace?.installer.cleanupServerDirectory(removedConfig);
    return listServers();
  });
  ipcMain.handle(
    mcpChannels.setServerEnabled,
    async (event, rawInput: unknown) => {
      assertSender(event);
      const { id, enabled } = setMcpServerEnabledInputSchema.parse(rawInput);
      await manager.setServerEnabled(id, enabled);
      return listServers();
    },
  );
  ipcMain.handle(
    mcpChannels.connectServer,
    async (event, rawInput: unknown) => {
      assertSender(event);
      const { id } = mcpServerIdInputSchema.parse(rawInput);
      await manager.connectServer(id);
      return listServers();
    },
  );
  ipcMain.handle(
    mcpChannels.disconnectServer,
    async (event, rawInput: unknown) => {
      assertSender(event);
      const { id } = mcpServerIdInputSchema.parse(rawInput);
      await manager.disconnectServer(id);
      return listServers();
    },
  );
  ipcMain.handle(
    mcpChannels.restartServer,
    async (event, rawInput: unknown) => {
      assertSender(event);
      const { id } = mcpServerIdInputSchema.parse(rawInput);
      await manager.restartServer(id);
      return listServers();
    },
  );
  ipcMain.handle(
    mcpChannels.setToolEnabled,
    async (event, rawInput: unknown) => {
      assertSender(event);
      const { serverId, toolName, enabled } =
        setMcpToolEnabledInputSchema.parse(rawInput);
      await manager.setToolEnabled(serverId, toolName, enabled);
      return listServers();
    },
  );

  ipcMain.handle(
    mcpChannels.listResources,
    async (event, rawInput: unknown) => {
      assertSender(event);
      const { serverId } = listMcpResourcesInputSchema.parse(rawInput);
      return manager.getResources(serverId);
    },
  );

  ipcMain.handle(mcpChannels.readResource, async (event, rawInput: unknown) => {
    assertSender(event);
    const input = readMcpResourceInputSchema.parse(rawInput);
    return manager.readResource(input);
  });

  ipcMain.handle(mcpChannels.listPrompts, async (event, rawInput: unknown) => {
    assertSender(event);
    const { serverId } = listMcpPromptsInputSchema.parse(rawInput);
    return manager.listPrompts(serverId);
  });

  ipcMain.handle(mcpChannels.getPrompt, async (event, rawInput: unknown) => {
    assertSender(event);
    const input = getMcpPromptInputSchema.parse(rawInput);
    return manager.getPrompt(input);
  });

  ipcMain.handle(
    mcpChannels.browseMarketplace,
    async (event, rawInput: unknown) => {
      assertSender(event);
      if (!marketplace) {
        throw new Error('MCP marketplace is unavailable.');
      }
      const input = browseMcpMarketplaceInputSchema.parse(rawInput ?? {});
      return browseMcpMarketplaceResultSchema.parse(
        await marketplace.registry.browse(input),
      );
    },
  );

  ipcMain.handle(
    mcpChannels.getMarketplaceServer,
    async (event, rawInput: unknown) => {
      assertSender(event);
      if (!marketplace) {
        throw new Error('MCP marketplace is unavailable.');
      }
      const input = getMcpMarketplaceServerInputSchema.parse(rawInput);
      return mcpMarketplaceServerSchema.parse(
        await marketplace.registry.getServer(input.serverName, input.version),
      );
    },
  );

  ipcMain.handle(
    mcpChannels.installMarketplaceServer,
    async (event, rawInput: unknown) => {
      assertSender(event);
      if (!marketplace) {
        throw new Error('MCP marketplace installer is unavailable.');
      }
      const input = installMcpMarketplaceServerInputSchema.parse(rawInput);
      return installMcpMarketplaceServerResultSchema.parse(
        await marketplace.installer.install(input),
      );
    },
  );

  ipcMain.handle(
    mcpChannels.openExternalUrl,
    async (event, rawInput: unknown) => {
      assertSender(event);
      const { url } = openExternalUrlInputSchema.parse(rawInput);
      const safeUrl = sanitizeHttpsUrl(url);
      if (!safeUrl) {
        throw new Error('Only HTTPS external links can be opened.');
      }
      await shell.openExternal(safeUrl);
      return true;
    },
  );
}
