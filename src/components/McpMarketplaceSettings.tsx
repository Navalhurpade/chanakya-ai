import {
  AlertCircle,
  ArrowUpRight,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  ExternalLink,
  Globe,
  Loader2,
  Package,
  Plug,
  Power,
  RefreshCw,
  RotateCw,
  Search,
  Server,
  ShieldAlert,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import {
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type {
  McpMarketplaceFilter,
  McpMarketplacePackage,
  McpMarketplaceServer,
  McpServerRecord,
} from '../shared/mcp-contracts';

type McpViewMode = 'discover' | 'installed';

type FilterOption = {
  id: McpMarketplaceFilter;
  label: string;
};

const FILTER_OPTIONS: FilterOption[] = [
  { id: 'all', label: 'All servers' },
  { id: 'stdio', label: 'STDIO ready' },
  { id: 'npm', label: 'npm' },
  { id: 'pypi', label: 'PyPI' },
  { id: 'oci', label: 'OCI' },
  { id: 'remote', label: 'Remote only' },
];

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function getSelectedPackage(
  server: McpMarketplaceServer,
  packageIndex?: number,
): McpMarketplacePackage | undefined {
  if (packageIndex !== undefined) {
    return server.packages.find((pkg) => pkg.index === packageIndex);
  }
  if (server.recommendedPackageIndex !== null) {
    return server.packages.find(
      (pkg) => pkg.index === server.recommendedPackageIndex,
    );
  }
  return server.packages[0];
}

function getEcosystemBadge(server: McpMarketplaceServer): string {
  const recommended = getSelectedPackage(server);
  if (recommended && recommended.supported) {
    return recommended.registryType.toUpperCase();
  }
  if (server.packages.length > 0) {
    return server.packages[0].registryType.toUpperCase();
  }
  if (server.remotes.length > 0) {
    return 'Remote';
  }
  return 'Registry';
}

function getServerStatusLabel(status: McpServerRecord['status']): string {
  switch (status) {
    case 'connected':
      return 'Connected';
    case 'connecting':
      return 'Connecting';
    case 'disconnected':
      return 'Disconnected';
    case 'disabled':
      return 'Disabled';
    case 'error':
      return 'Error';
  }
}

function renderMarketplaceIcon(server: McpMarketplaceServer) {
  const pkg = getSelectedPackage(server);
  if (server.iconUrl) {
    return (
      <ServerIconWithFallback
        src={server.iconUrl}
        alt={server.displayName}
        registryType={pkg?.registryType}
        isRemote={!server.installable && server.remotes.length > 0}
      />
    );
  }
  if (!server.installable && server.remotes.length > 0) {
    return <Globe size={16} />;
  }
  switch (pkg?.registryType) {
    case 'npm':
      return <Package size={16} />;
    case 'pypi':
      return <Terminal size={16} />;
    case 'oci':
      return <Box size={16} />;
    default:
      return <Plug size={16} />;
  }
}

function ServerIconWithFallback({
  src,
  alt,
  registryType,
  isRemote,
}: {
  src: string;
  alt: string;
  registryType?: string;
  isRemote: boolean;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    if (isRemote) return <Globe size={16} />;
    if (registryType === 'npm') return <Package size={16} />;
    if (registryType === 'pypi') return <Terminal size={16} />;
    if (registryType === 'oci') return <Box size={16} />;
    return <Plug size={16} />;
  }
  return (
    <img
      src={src}
      alt={alt}
      className="mcp-market-icon-img"
      onError={() => setFailed(true)}
    />
  );
}

export function McpMarketplaceSettingsPanel() {
  const [viewMode, setViewMode] = useState<McpViewMode>('discover');
  const [installedServers, setInstalledServers] = useState<McpServerRecord[]>(
    [],
  );
  const [installedLoading, setInstalledLoading] = useState(true);
  const [installedError, setInstalledError] = useState('');
  const [busyServerId, setBusyServerId] = useState('');
  const [busyToolKey, setBusyToolKey] = useState('');
  const [expandedToolsServerId, setExpandedToolsServerId] = useState<
    string | null
  >(null);

  const [queryInput, setQueryInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<McpMarketplaceFilter>('all');
  const [marketplaceServers, setMarketplaceServers] = useState<
    McpMarketplaceServer[]
  >([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);
  const [hasMore, setHasMore] = useState(false);
  const [marketplaceLoading, setMarketplaceLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [marketplaceError, setMarketplaceError] = useState<{
    code?: 'network' | 'unavailable' | 'invalid';
    message: string;
  } | null>(null);

  const [detailTarget, setDetailTarget] = useState<{
    marketplace?: McpMarketplaceServer;
    installed?: McpServerRecord;
  } | null>(null);
  const [installTarget, setInstallTarget] =
    useState<McpMarketplaceServer | null>(null);
  const [bannerNotice, setBannerNotice] = useState<{
    tone: 'success' | 'warning';
    message: string;
  } | null>(null);

  const loadInstalledServers = useCallback(async () => {
    setInstalledError('');
    try {
      const list = await window.chanakya.mcp.listServers();
      setInstalledServers(list);
    } catch (error) {
      setInstalledError(getErrorMessage(error));
    } finally {
      setInstalledLoading(false);
    }
  }, []);

  const loadMarketplace = useCallback(
    async (options: {
      query: string;
      filter: McpMarketplaceFilter;
      cursor?: string;
      append?: boolean;
    }) => {
      if (options.append) {
        setLoadingMore(true);
      } else {
        setMarketplaceLoading(true);
      }
      setMarketplaceError(null);
      try {
        const result = await window.chanakya.mcp.browseMarketplace({
          query: options.query,
          filter: options.filter,
          cursor: options.cursor,
          limit: 24,
        });
        if (result.errorCode && result.errorMessage) {
          setMarketplaceError({
            code: result.errorCode,
            message: result.errorMessage,
          });
          if (!options.append) {
            setMarketplaceServers([]);
            setNextCursor(undefined);
            setHasMore(false);
          }
          return;
        }
        setMarketplaceServers((current) =>
          options.append ? [...current, ...result.servers] : result.servers,
        );
        setNextCursor(result.nextCursor);
        setHasMore(result.hasMore);
      } catch (error) {
        setMarketplaceError({
          code: 'network',
          message: getErrorMessage(error),
        });
      } finally {
        setMarketplaceLoading(false);
        setLoadingMore(false);
      }
    },
    [],
  );

  useEffect(() => {
    void loadInstalledServers();
  }, [loadInstalledServers]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setActiveQuery(queryInput);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [queryInput]);

  useEffect(() => {
    void loadMarketplace({
      query: activeQuery,
      filter: activeFilter,
      append: false,
    });
  }, [activeQuery, activeFilter, loadMarketplace]);

  const installedByRegistryName = useMemo(() => {
    const map = new Map<string, McpServerRecord>();
    for (const server of installedServers) {
      const registryName = server.metadata?.registryName;
      if (registryName) {
        map.set(registryName, server);
      }
    }
    return map;
  }, [installedServers]);

  const filteredInstalledServers = useMemo(() => {
    const q = queryInput.trim().toLowerCase();
    if (!q) return installedServers;
    return installedServers.filter((server) => {
      const haystack = [
        server.name,
        server.metadata?.title ?? '',
        server.metadata?.registryName ?? '',
        server.metadata?.publisher ?? '',
        server.metadata?.description ?? '',
        server.metadata?.packageIdentifier ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [installedServers, queryInput]);

  // Keep detail modal synced with latest installed record after actions.
  useEffect(() => {
    if (!detailTarget?.installed) return;
    const updated = installedServers.find(
      (item) => item.id === detailTarget.installed?.id,
    );
    if (!updated) {
      setDetailTarget(null);
      return;
    }
    if (updated !== detailTarget.installed) {
      setDetailTarget((prev) =>
        prev ? { ...prev, installed: updated } : null,
      );
    }
  }, [installedServers, detailTarget]);

  async function handleOpenInstallModal(server: McpMarketplaceServer) {
    setBannerNotice(null);
    try {
      const latest = await window.chanakya.mcp.getMarketplaceServer({
        serverName: server.name,
        version: 'latest',
      });
      setInstallTarget(latest);
    } catch {
      setInstallTarget(server);
    }
  }

  async function handleOpenDetails(
    marketplace?: McpMarketplaceServer,
    installed?: McpServerRecord,
  ) {
    const matchedInstalled =
      installed ??
      (marketplace ? installedByRegistryName.get(marketplace.name) : undefined);
    setDetailTarget({
      marketplace,
      installed: matchedInstalled,
    });
    if (marketplace) {
      try {
        const latest = await window.chanakya.mcp.getMarketplaceServer({
          serverName: marketplace.name,
          version: 'latest',
        });
        setDetailTarget((current) =>
          current?.marketplace?.name === marketplace.name
            ? { ...current, marketplace: latest }
            : current,
        );
      } catch {
        // keep listing metadata if live refresh fails
      }
    }
  }

  async function runServerAction(
    serverId: string,
    action: () => Promise<McpServerRecord[]>,
  ) {
    setBusyServerId(serverId);
    setInstalledError('');
    setBannerNotice(null);
    try {
      const updated = await action();
      setInstalledServers(updated);
    } catch (error) {
      setInstalledError(getErrorMessage(error));
    } finally {
      setBusyServerId('');
    }
  }

  async function handleToggleServerEnabled(server: McpServerRecord) {
    const nextEnabled = !server.enabled;
    await runServerAction(server.id, async () => {
      const afterToggle = await window.chanakya.mcp.setServerEnabled(
        server.id,
        nextEnabled,
      );
      if (!nextEnabled) return afterToggle;
      try {
        return await window.chanakya.mcp.connectServer(server.id);
      } catch (connectError) {
        setInstalledError(getErrorMessage(connectError));
        return await window.chanakya.mcp.listServers();
      }
    });
  }

  async function handleUninstallServer(server: McpServerRecord) {
    if (
      !window.confirm(
        `Uninstall "${server.name}"? This disconnects the server, removes its discovered tools from Agent mode, and deletes its saved configuration.`,
      )
    ) {
      return;
    }
    await runServerAction(server.id, () =>
      window.chanakya.mcp.removeServer(server.id),
    );
  }

  async function handleToggleTool(
    serverId: string,
    toolName: string,
    enabled: boolean,
  ) {
    const key = `${serverId}:${toolName}`;
    setBusyToolKey(key);
    setInstalledError('');
    try {
      const updated = await window.chanakya.mcp.setToolEnabled(
        serverId,
        toolName,
        enabled,
      );
      setInstalledServers(updated);
    } catch (error) {
      setInstalledError(getErrorMessage(error));
    } finally {
      setBusyToolKey('');
    }
  }

  async function openProjectLink(url: string) {
    try {
      await window.chanakya.mcp.openExternalUrl(url);
    } catch (error) {
      setInstalledError(getErrorMessage(error));
    }
  }

  return (
    <section className="settings-section mcp-settings">
      <div className="mcp-toolbar">
        <label className="mcp-search-box">
          <Search size={14} />
          <input
            type="search"
            value={queryInput}
            onChange={(event) => setQueryInput(event.target.value)}
            placeholder={
              viewMode === 'discover'
                ? 'Search MCP servers by name or description…'
                : 'Filter installed servers…'
            }
            aria-label="Search MCP servers"
          />
          {queryInput && (
            <button
              type="button"
              className="mcp-search-clear"
              onClick={() => setQueryInput('')}
              aria-label="Clear search"
            >
              <X size={13} />
            </button>
          )}
        </label>

        <div className="mcp-view-tabs" role="tablist" aria-label="MCP views">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'discover'}
            className={`mcp-view-tab${viewMode === 'discover' ? ' active' : ''}`}
            onClick={() => setViewMode('discover')}
          >
            Discover
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'installed'}
            className={`mcp-view-tab${viewMode === 'installed' ? ' active' : ''}`}
            onClick={() => setViewMode('installed')}
          >
            Installed <span>{installedServers.length}</span>
          </button>
        </div>
      </div>

      {viewMode === 'discover' && (
        <div className="mcp-filter-bar">
          <div
            className="mcp-filter-pills"
            role="group"
            aria-label="Filter servers"
          >
            {FILTER_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                className={`mcp-filter-pill${activeFilter === option.id ? ' active' : ''}`}
                onClick={() => setActiveFilter(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className="mcp-filter-meta">
            <span>{marketplaceServers.length} SERVERS</span>
            <button
              type="button"
              className="mcp-refresh-inline"
              onClick={() =>
                void loadMarketplace({
                  query: activeQuery,
                  filter: activeFilter,
                  append: false,
                })
              }
              disabled={marketplaceLoading}
              title="Refresh official Registry"
            >
              <RefreshCw
                size={12}
                className={marketplaceLoading ? 'mcp-spin' : undefined}
              />
              Refresh
            </button>
          </div>
        </div>
      )}

      {viewMode === 'installed' && (
        <div className="mcp-filter-bar">
          <div className="mcp-installed-note">
            <ShieldAlert size={13} />
            <span>
              MCP tools are exposed in Agent mode only and follow your selected
              tool permission policy.
            </span>
          </div>
          <div className="mcp-filter-meta">
            <span>{filteredInstalledServers.length} INSTALLED</span>
            <button
              type="button"
              className="mcp-refresh-inline"
              onClick={() => void loadInstalledServers()}
              disabled={installedLoading}
            >
              <RefreshCw
                size={12}
                className={installedLoading ? 'mcp-spin' : undefined}
              />
              Refresh
            </button>
          </div>
        </div>
      )}

      {bannerNotice && (
        <div className={`mcp-banner ${bannerNotice.tone}`} role="status">
          <span>{bannerNotice.message}</span>
          <button
            type="button"
            onClick={() => setBannerNotice(null)}
            aria-label="Dismiss notice"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {installedError && <div className="settings-error">{installedError}</div>}

      {viewMode === 'discover' ? (
        <div className="mcp-discover-content">
          {marketplaceLoading ? (
            <div className="mcp-state-card">
              <Loader2 size={20} className="mcp-spin" />
              <strong>Loading official MCP Registry…</strong>
              <span>
                Fetching latest MCP server listings from
                registry.modelcontextprotocol.io
              </span>
            </div>
          ) : marketplaceError ? (
            <div className="mcp-state-card error">
              <AlertCircle size={20} />
              <strong>
                {marketplaceError.code === 'network'
                  ? 'Unable to reach the official MCP Registry'
                  : 'Official MCP Registry is unavailable'}
              </strong>
              <span>{marketplaceError.message}</span>
              <button
                type="button"
                className="provider-connect"
                onClick={() =>
                  void loadMarketplace({
                    query: activeQuery,
                    filter: activeFilter,
                    append: false,
                  })
                }
              >
                <RefreshCw size={13} /> Try again
              </button>
            </div>
          ) : marketplaceServers.length === 0 ? (
            <div className="mcp-state-card">
              <Server size={20} />
              <strong>No matching MCP servers</strong>
              <span>
                Try a different search term or clear the active package filter.
              </span>
              {(activeQuery || activeFilter !== 'all') && (
                <button
                  type="button"
                  className="provider-action"
                  onClick={() => {
                    setQueryInput('');
                    setActiveFilter('all');
                  }}
                >
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="mcp-market-grid">
                {marketplaceServers.map((server) => {
                  const installed = installedByRegistryName.get(server.name);
                  const ecosystem = getEcosystemBadge(server);
                  const pkg = getSelectedPackage(server);
                  return (
                    <article className="mcp-market-card" key={server.name}>
                      <div className="mcp-market-card-top">
                        <span className="mcp-market-icon">
                          {renderMarketplaceIcon(server)}
                        </span>
                        <span
                          className={`mcp-market-badge${server.installable ? ' stdio' : ' remote'}`}
                        >
                          {server.installable
                            ? `STDIO · ${ecosystem}`
                            : ecosystem}
                        </span>
                      </div>

                      <div className="mcp-market-card-body">
                        <h3 title={server.displayName}>{server.displayName}</h3>
                        <div className="mcp-market-submeta">
                          <span>v{server.version}</span>
                          <span>·</span>
                          <span title={server.publisher}>
                            {server.publisher}
                          </span>
                        </div>
                        <p>{server.description}</p>
                      </div>

                      <div className="mcp-market-card-footer">
                        <span
                          className="mcp-market-source"
                          title={pkg?.identifier ?? server.name}
                        >
                          {pkg ? pkg.registryType.toUpperCase() : 'REMOTE'}
                        </span>
                        <div className="mcp-market-actions">
                          {installed ? (
                            <button
                              type="button"
                              className={`mcp-status-pill ${installed.status}`}
                              onClick={() => setViewMode('installed')}
                              title="Manage in Installed servers"
                            >
                              {getServerStatusLabel(installed.status)}
                            </button>
                          ) : server.installable ? (
                            <button
                              type="button"
                              className="mcp-install-button"
                              onClick={() =>
                                void handleOpenInstallModal(server)
                              }
                            >
                              Install
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="mcp-status-pill unsupported"
                              onClick={() => void handleOpenDetails(server)}
                              title={server.unsupportedReason}
                            >
                              Unsupported
                            </button>
                          )}
                          <button
                            type="button"
                            className="mcp-detail-button"
                            aria-label={`View details for ${server.displayName}`}
                            title="View server details"
                            onClick={() =>
                              void handleOpenDetails(server, installed)
                            }
                          >
                            <ArrowUpRight size={14} />
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>

              {hasMore && nextCursor && (
                <div className="mcp-pagination">
                  <button
                    type="button"
                    className="provider-action mcp-load-more"
                    disabled={loadingMore}
                    onClick={() =>
                      void loadMarketplace({
                        query: activeQuery,
                        filter: activeFilter,
                        cursor: nextCursor,
                        append: true,
                      })
                    }
                  >
                    {loadingMore ? (
                      <>
                        <Loader2 size={13} className="mcp-spin" /> Loading more…
                      </>
                    ) : (
                      'Load more servers'
                    )}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="mcp-installed-content">
          {installedLoading ? (
            <div className="mcp-state-card">
              <Loader2 size={20} className="mcp-spin" />
              <strong>Loading installed MCP servers…</strong>
            </div>
          ) : filteredInstalledServers.length === 0 ? (
            <div className="mcp-state-card">
              <Plug size={20} />
              <strong>
                {installedServers.length === 0
                  ? 'No MCP servers installed'
                  : 'No installed servers match your filter'}
              </strong>
              <span>
                {installedServers.length === 0
                  ? 'Browse the Discover tab to install STDIO MCP servers from the official Registry.'
                  : 'Clear the search filter to see all installed servers.'}
              </span>
              {installedServers.length === 0 && (
                <button
                  type="button"
                  className="provider-connect"
                  onClick={() => setViewMode('discover')}
                >
                  Browse marketplace
                </button>
              )}
            </div>
          ) : (
            <div className="mcp-installed-list">
              {filteredInstalledServers.map((server) => {
                const isBusy = busyServerId === server.id;
                const toolsExpanded = expandedToolsServerId === server.id;
                const activeToolsCount = server.tools.filter(
                  (tool) => tool.enabled,
                ).length;

                return (
                  <article className="mcp-installed-card" key={server.id}>
                    <div className="mcp-installed-main">
                      <span className="mcp-market-icon">
                        {server.metadata?.iconUrl ? (
                          <ServerIconWithFallback
                            src={server.metadata.iconUrl}
                            alt={server.name}
                            registryType={server.metadata.registryType}
                            isRemote={false}
                          />
                        ) : (
                          <Cpu size={16} />
                        )}
                      </span>

                      <div className="mcp-installed-copy">
                        <div className="mcp-installed-title-row">
                          <strong>{server.name}</strong>
                          <span className={`mcp-status-dot ${server.status}`}>
                            {getServerStatusLabel(server.status)}
                          </span>
                          {server.metadata?.version && (
                            <span className="mcp-meta-tag">
                              v{server.metadata.version}
                            </span>
                          )}
                          {server.metadata?.registryType && (
                            <span className="mcp-meta-tag">
                              {server.metadata.registryType.toUpperCase()}
                            </span>
                          )}
                        </div>
                        <p>
                          {server.metadata?.description ||
                            server.metadata?.packageIdentifier ||
                            server.command}
                        </p>
                        {server.error && (
                          <div className="mcp-server-error">
                            <AlertCircle size={12} />
                            <span>{server.error}</span>
                          </div>
                        )}
                      </div>

                      <div className="mcp-installed-controls">
                        <button
                          type="button"
                          className={`settings-switch${server.enabled ? ' enabled' : ''}`}
                          role="switch"
                          aria-checked={server.enabled}
                          aria-label={`${server.enabled ? 'Disable' : 'Enable'} ${server.name}`}
                          disabled={isBusy}
                          onClick={() => void handleToggleServerEnabled(server)}
                        >
                          <span />
                        </button>

                        {server.enabled &&
                          (server.status === 'connected' ? (
                            <button
                              type="button"
                              className="provider-action"
                              disabled={isBusy}
                              onClick={() =>
                                void runServerAction(server.id, () =>
                                  window.chanakya.mcp.disconnectServer(
                                    server.id,
                                  ),
                                )
                              }
                            >
                              <Power size={12} /> Disconnect
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="provider-action"
                              disabled={
                                isBusy || server.status === 'connecting'
                              }
                              onClick={() =>
                                void runServerAction(server.id, () =>
                                  window.chanakya.mcp.connectServer(server.id),
                                )
                              }
                            >
                              <Plug size={12} />{' '}
                              {server.status === 'connecting'
                                ? 'Connecting…'
                                : 'Connect'}
                            </button>
                          ))}

                        {server.enabled && (
                          <button
                            type="button"
                            className="provider-action"
                            disabled={isBusy}
                            title="Restart server"
                            onClick={() =>
                              void runServerAction(server.id, () =>
                                window.chanakya.mcp.restartServer(server.id),
                              )
                            }
                          >
                            <RotateCw size={12} /> Restart
                          </button>
                        )}

                        <button
                          type="button"
                          className="mcp-detail-button"
                          aria-label={`Details for ${server.name}`}
                          title="Server details & tools"
                          onClick={() =>
                            void handleOpenDetails(undefined, server)
                          }
                        >
                          <ArrowUpRight size={14} />
                        </button>

                        <button
                          type="button"
                          className="icon-button skill-remove"
                          aria-label={`Uninstall ${server.name}`}
                          title="Uninstall server"
                          disabled={isBusy}
                          onClick={() => void handleUninstallServer(server)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>

                    <div className="mcp-installed-tools-bar">
                      <button
                        type="button"
                        className="mcp-tools-toggle"
                        onClick={() =>
                          setExpandedToolsServerId(
                            toolsExpanded ? null : server.id,
                          )
                        }
                      >
                        {toolsExpanded ? (
                          <ChevronDown size={13} />
                        ) : (
                          <ChevronRight size={13} />
                        )}
                        <Wrench size={12} />
                        <span>
                          Discovered tools ({activeToolsCount}/
                          {server.tools.length} enabled)
                        </span>
                      </button>
                      {server.metadata?.repositoryUrl && (
                        <button
                          type="button"
                          className="mcp-link-inline"
                          onClick={() =>
                            void openProjectLink(
                              server.metadata!.repositoryUrl!,
                            )
                          }
                        >
                          Repository <ExternalLink size={11} />
                        </button>
                      )}
                    </div>

                    {toolsExpanded && (
                      <div className="mcp-tools-drawer">
                        {server.tools.length === 0 ? (
                          <div className="mcp-tools-empty">
                            {server.status === 'connected'
                              ? 'This server did not expose any tools.'
                              : 'Connect the server to discover its available tools.'}
                          </div>
                        ) : (
                          server.tools.map((tool) => {
                            const key = `${server.id}:${tool.name}`;
                            return (
                              <div className="mcp-tool-row" key={tool.id}>
                                <div className="mcp-tool-copy">
                                  <strong>{tool.name}</strong>
                                  <span>
                                    {tool.description ||
                                      'No description provided.'}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  className={`settings-switch${tool.enabled ? ' enabled' : ''}`}
                                  role="switch"
                                  aria-checked={tool.enabled}
                                  aria-label={`${tool.enabled ? 'Disable' : 'Enable'} tool ${tool.name}`}
                                  disabled={busyToolKey === key}
                                  onClick={() =>
                                    void handleToggleTool(
                                      server.id,
                                      tool.name,
                                      !tool.enabled,
                                    )
                                  }
                                >
                                  <span />
                                </button>
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {installTarget && (
        <McpInstallModal
          server={installTarget}
          onClose={() => setInstallTarget(null)}
          onOpenExternal={(url) => void openProjectLink(url)}
          onInstalled={(result) => {
            setInstalledServers(result.servers);
            setInstallTarget(null);
            if (result.connected) {
              setBannerNotice({
                tone: 'success',
                message: `Installed and connected "${installTarget.displayName}". Discovered tools are now available in Agent mode.`,
              });
            } else {
              setBannerNotice({
                tone: 'warning',
                message: `Installed "${installTarget.displayName}", but connection failed: ${result.connectionError ?? 'Check configuration in Installed.'}`,
              });
            }
          }}
        />
      )}

      {detailTarget && (
        <McpDetailsModal
          marketplace={detailTarget.marketplace}
          installed={detailTarget.installed}
          busyServerId={busyServerId}
          busyToolKey={busyToolKey}
          onClose={() => setDetailTarget(null)}
          onOpenExternal={(url) => void openProjectLink(url)}
          onInstallClick={(server) => {
            setDetailTarget(null);
            void handleOpenInstallModal(server);
          }}
          onToggleEnabled={(server) => void handleToggleServerEnabled(server)}
          onConnect={(id) =>
            void runServerAction(id, () =>
              window.chanakya.mcp.connectServer(id),
            )
          }
          onDisconnect={(id) =>
            void runServerAction(id, () =>
              window.chanakya.mcp.disconnectServer(id),
            )
          }
          onRestart={(id) =>
            void runServerAction(id, () =>
              window.chanakya.mcp.restartServer(id),
            )
          }
          onUninstall={(server) => void handleUninstallServer(server)}
          onToggleTool={(serverId, toolName, enabled) =>
            void handleToggleTool(serverId, toolName, enabled)
          }
        />
      )}
    </section>
  );
}

function McpInstallModal({
  server,
  onClose,
  onOpenExternal,
  onInstalled,
}: {
  server: McpMarketplaceServer;
  onClose: () => void;
  onOpenExternal: (url: string) => void;
  onInstalled: (result: {
    serverId: string;
    servers: McpServerRecord[];
    connected: boolean;
    connectionError?: string;
  }) => void;
}) {
  const supportedPackages = useMemo(
    () => server.packages.filter((pkg) => pkg.supported),
    [server.packages],
  );
  const [selectedPackageIndex, setSelectedPackageIndex] = useState<number>(
    server.recommendedPackageIndex ?? supportedPackages[0]?.index ?? 0,
  );
  const selectedPackage = useMemo(
    () => getSelectedPackage(server, selectedPackageIndex),
    [server, selectedPackageIndex],
  );

  const [values, setValues] = useState<Record<string, string>>(() => {
    const defaults: Record<string, string> = {};
    for (const field of selectedPackage?.inputFields ?? []) {
      if (field.defaultValue !== undefined) {
        defaults[field.key] = field.defaultValue;
      } else if (field.format === 'boolean') {
        defaults[field.key] = 'false';
      }
    }
    return defaults;
  });
  const [acknowledged, setAcknowledged] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const defaults: Record<string, string> = {};
    for (const field of selectedPackage?.inputFields ?? []) {
      if (field.defaultValue !== undefined) {
        defaults[field.key] = field.defaultValue;
      } else if (field.format === 'boolean') {
        defaults[field.key] = 'false';
      }
    }
    setValues(defaults);
  }, [selectedPackage]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!selectedPackage || !selectedPackage.supported) {
      setError('No supported STDIO package is selected.');
      return;
    }
    if (!acknowledged) {
      setError(
        'Please acknowledge the third-party software notice before installing.',
      );
      return;
    }

    const envValues: Record<string, string> = {};
    const argValues: Record<string, string> = {};
    for (const field of selectedPackage.inputFields) {
      const val = (values[field.key] ?? '').trim();
      if (field.isRequired && !val) {
        setError(`"${field.label}" is required.`);
        return;
      }
      if (!val) continue;
      if (field.targetKind === 'env') {
        envValues[field.name] = val;
      } else {
        argValues[field.key] = val;
      }
    }

    setInstalling(true);
    setError('');
    try {
      const result = await window.chanakya.mcp.installMarketplaceServer({
        serverName: server.name,
        version: server.version || 'latest',
        packageIndex: selectedPackage.index,
        envValues,
        argValues,
        acknowledgedThirdPartyRisk: acknowledged,
      });
      onInstalled(result);
    } catch (installError) {
      setError(getErrorMessage(installError));
    } finally {
      setInstalling(false);
    }
  }

  return (
    <div
      className="mcp-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mcp-install-title"
    >
      <form className="mcp-modal" onSubmit={handleSubmit}>
        <header className="mcp-modal-header">
          <div>
            <span className="mcp-modal-kicker">INSTALL MCP SERVER</span>
            <h2 id="mcp-install-title">{server.displayName}</h2>
            <p>
              {server.name} · v{server.version} · {server.publisher}
            </p>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            disabled={installing}
            aria-label="Close install dialog"
          >
            <X size={16} />
          </button>
        </header>

        <div className="mcp-modal-body">
          {supportedPackages.length > 1 && (
            <label className="settings-field">
              <span>Package format</span>
              <select
                value={selectedPackageIndex}
                onChange={(event) =>
                  setSelectedPackageIndex(Number(event.target.value))
                }
                disabled={installing}
              >
                {supportedPackages.map((pkg) => (
                  <option key={pkg.index} value={pkg.index}>
                    {pkg.registryType.toUpperCase()} — {pkg.identifier}
                    {pkg.version ? `@${pkg.version}` : ''}
                  </option>
                ))}
              </select>
            </label>
          )}

          {selectedPackage && (
            <div className="mcp-package-summary">
              <div>
                <span>Package</span>
                <code>
                  {selectedPackage.registryType}: {selectedPackage.identifier}
                  {selectedPackage.version ? `@${selectedPackage.version}` : ''}
                </code>
              </div>
              <div>
                <span>Transport</span>
                <code>{selectedPackage.transportType}</code>
              </div>
            </div>
          )}

          {(server.repositoryUrl || server.websiteUrl) && (
            <div className="mcp-modal-links">
              {server.repositoryUrl && (
                <button
                  type="button"
                  className="provider-action"
                  onClick={() => onOpenExternal(server.repositoryUrl!)}
                >
                  Source repository <ExternalLink size={12} />
                </button>
              )}
              {server.websiteUrl && (
                <button
                  type="button"
                  className="provider-action"
                  onClick={() => onOpenExternal(server.websiteUrl!)}
                >
                  Documentation <ExternalLink size={12} />
                </button>
              )}
            </div>
          )}

          {selectedPackage && selectedPackage.inputFields.length > 0 && (
            <div className="mcp-config-fields">
              <h3>Configuration & credentials</h3>
              <p>
                Environment variables and credentials are encrypted with your
                device&apos;s secure storage and never returned to the UI.
              </p>
              {selectedPackage.inputFields.map((field) => (
                <label className="settings-field" key={field.key}>
                  <span>
                    {field.label}
                    {field.isRequired ? ' *' : ' (optional)'}
                    {field.isSecret ? ' · secret' : ''}
                  </span>
                  {field.choices?.length ? (
                    <select
                      value={values[field.key] ?? ''}
                      onChange={(event) =>
                        setValues((prev) => ({
                          ...prev,
                          [field.key]: event.target.value,
                        }))
                      }
                      disabled={installing}
                    >
                      {!field.isRequired && <option value="">Select…</option>}
                      {field.choices.map((choice) => (
                        <option key={choice} value={choice}>
                          {choice}
                        </option>
                      ))}
                    </select>
                  ) : field.format === 'boolean' ? (
                    <select
                      value={values[field.key] ?? 'false'}
                      onChange={(event) =>
                        setValues((prev) => ({
                          ...prev,
                          [field.key]: event.target.value,
                        }))
                      }
                      disabled={installing}
                    >
                      <option value="false">false</option>
                      <option value="true">true</option>
                    </select>
                  ) : (
                    <input
                      type={field.isSecret ? 'password' : 'text'}
                      value={values[field.key] ?? ''}
                      onChange={(event) =>
                        setValues((prev) => ({
                          ...prev,
                          [field.key]: event.target.value,
                        }))
                      }
                      placeholder={
                        field.placeholder ||
                        field.defaultValue ||
                        (field.format === 'filepath'
                          ? 'Enter absolute file or folder path'
                          : '')
                      }
                      disabled={installing}
                    />
                  )}
                  {field.description && (
                    <small className="mcp-field-help">
                      {field.description}
                    </small>
                  )}
                </label>
              ))}
            </div>
          )}

          <label className="mcp-risk-disclosure">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(event) => setAcknowledged(event.target.checked)}
              disabled={installing}
            />
            <div>
              <strong>Third-party software notice</strong>
              <span>
                Installing this server downloads and runs third-party code on
                this device over local STDIO. Only install servers you trust.
                Discovered tools remain Agent-only and subject to your tool
                permission controls.
              </span>
            </div>
          </label>

          {error && <div className="settings-error">{error}</div>}
        </div>

        <footer className="mcp-modal-footer">
          <button
            type="button"
            className="provider-action"
            onClick={onClose}
            disabled={installing}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="provider-connect"
            disabled={installing || !acknowledged}
          >
            {installing ? (
              <>
                <Loader2 size={13} className="mcp-spin" /> Installing &
                connecting…
              </>
            ) : (
              <>
                <Check size={13} /> Install & connect
              </>
            )}
          </button>
        </footer>
      </form>
    </div>
  );
}

function McpDetailsModal({
  marketplace,
  installed,
  busyServerId,
  busyToolKey,
  onClose,
  onOpenExternal,
  onInstallClick,
  onToggleEnabled,
  onConnect,
  onDisconnect,
  onRestart,
  onUninstall,
  onToggleTool,
}: {
  marketplace?: McpMarketplaceServer;
  installed?: McpServerRecord;
  busyServerId: string;
  busyToolKey: string;
  onClose: () => void;
  onOpenExternal: (url: string) => void;
  onInstallClick: (server: McpMarketplaceServer) => void;
  onToggleEnabled: (server: McpServerRecord) => void;
  onConnect: (id: string) => void;
  onDisconnect: (id: string) => void;
  onRestart: (id: string) => void;
  onUninstall: (server: McpServerRecord) => void;
  onToggleTool: (serverId: string, toolName: string, enabled: boolean) => void;
}) {
  const title =
    marketplace?.displayName ||
    installed?.metadata?.title ||
    installed?.name ||
    'MCP Server';
  const description =
    marketplace?.description ||
    installed?.metadata?.description ||
    'No description provided.';
  const repositoryUrl =
    marketplace?.repositoryUrl || installed?.metadata?.repositoryUrl;
  const websiteUrl = marketplace?.websiteUrl || installed?.metadata?.websiteUrl;
  const isBusy = installed ? busyServerId === installed.id : false;

  return (
    <div
      className="mcp-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mcp-details-title"
    >
      <div className="mcp-modal mcp-details-modal">
        <header className="mcp-modal-header">
          <div>
            <span className="mcp-modal-kicker">
              {installed ? 'INSTALLED MCP SERVER' : 'MCP REGISTRY DETAILS'}
            </span>
            <h2 id="mcp-details-title">{title}</h2>
            <p>
              {marketplace?.name ||
                installed?.metadata?.registryName ||
                'Local STDIO'}
              {' · '}v
              {marketplace?.version || installed?.metadata?.version || '1.0.0'}
              {(marketplace?.publisher || installed?.metadata?.publisher) &&
                ` · ${marketplace?.publisher || installed?.metadata?.publisher}`}
            </p>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="Close details"
          >
            <X size={16} />
          </button>
        </header>

        <div className="mcp-modal-body">
          <p className="mcp-details-description">{description}</p>

          {(repositoryUrl || websiteUrl) && (
            <div className="mcp-modal-links">
              {repositoryUrl && (
                <button
                  type="button"
                  className="provider-action"
                  onClick={() => onOpenExternal(repositoryUrl)}
                >
                  Source repository <ExternalLink size={12} />
                </button>
              )}
              {websiteUrl && (
                <button
                  type="button"
                  className="provider-action"
                  onClick={() => onOpenExternal(websiteUrl)}
                >
                  Documentation <ExternalLink size={12} />
                </button>
              )}
            </div>
          )}

          {marketplace && !marketplace.installable && !installed && (
            <div className="mcp-unsupported-callout">
              <AlertCircle size={15} />
              <div>
                <strong>Not installable via STDIO</strong>
                <span>
                  {marketplace.unsupportedReason ||
                    'This listing does not expose a supported local STDIO package.'}
                </span>
              </div>
            </div>
          )}

          {marketplace && marketplace.packages.length > 0 && (
            <div className="mcp-detail-section">
              <h3>Available packages</h3>
              <div className="mcp-package-list">
                {marketplace.packages.map((pkg) => (
                  <div className="mcp-package-item" key={pkg.index}>
                    <div>
                      <strong>
                        {pkg.registryType.toUpperCase()} · {pkg.identifier}
                        {pkg.version ? `@${pkg.version}` : ''}
                      </strong>
                      <span>
                        Transport: {pkg.transportType}
                        {pkg.unsupportedReason
                          ? ` — ${pkg.unsupportedReason}`
                          : ''}
                      </span>
                    </div>
                    <span
                      className={`mcp-market-badge${pkg.supported ? ' stdio' : ' remote'}`}
                    >
                      {pkg.supported ? 'STDIO Supported' : 'Unsupported'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {marketplace && marketplace.remotes.length > 0 && (
            <div className="mcp-detail-section">
              <h3>Remote endpoints (not supported)</h3>
              <div className="mcp-package-list">
                {marketplace.remotes.map((remote, idx) => (
                  <div
                    className="mcp-package-item"
                    key={`${remote.type}-${idx}`}
                  >
                    <div>
                      <strong>{remote.type}</strong>
                      <span>{remote.url || 'Remote URL'}</span>
                    </div>
                    <span className="mcp-market-badge remote">
                      HTTP / Remote
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {installed && (
            <>
              <div className="mcp-detail-section">
                <h3>Connection & runtime</h3>
                <div className="mcp-package-summary">
                  <div>
                    <span>Status</span>
                    <code>{getServerStatusLabel(installed.status)}</code>
                  </div>
                  <div>
                    <span>Executable</span>
                    <code>{installed.command}</code>
                  </div>
                  <div>
                    <span>Environment</span>
                    <code>
                      {installed.hasEnvironment
                        ? 'Encrypted variables saved'
                        : 'None'}
                    </code>
                  </div>
                </div>
                {installed.error && (
                  <div className="settings-error">{installed.error}</div>
                )}
                <div className="mcp-detail-actions">
                  <button
                    type="button"
                    className="provider-action"
                    disabled={isBusy}
                    onClick={() => onToggleEnabled(installed)}
                  >
                    {installed.enabled ? 'Disable server' : 'Enable server'}
                  </button>
                  {installed.enabled &&
                    (installed.status === 'connected' ? (
                      <button
                        type="button"
                        className="provider-action"
                        disabled={isBusy}
                        onClick={() => onDisconnect(installed.id)}
                      >
                        Disconnect
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="provider-action"
                        disabled={isBusy || installed.status === 'connecting'}
                        onClick={() => onConnect(installed.id)}
                      >
                        Connect
                      </button>
                    ))}
                  {installed.enabled && (
                    <button
                      type="button"
                      className="provider-action"
                      disabled={isBusy}
                      onClick={() => onRestart(installed.id)}
                    >
                      Restart
                    </button>
                  )}
                  <button
                    type="button"
                    className="provider-action danger"
                    disabled={isBusy}
                    onClick={() => onUninstall(installed)}
                  >
                    Uninstall
                  </button>
                </div>
              </div>

              <div className="mcp-detail-section">
                <h3>Discovered tools ({installed.tools.length})</h3>
                {installed.tools.length === 0 ? (
                  <div className="mcp-tools-empty">
                    {installed.status === 'connected'
                      ? 'This server did not expose any tools.'
                      : 'Connect this server to discover and manage its tools.'}
                  </div>
                ) : (
                  <div className="mcp-tools-drawer modal">
                    {installed.tools.map((tool) => {
                      const key = `${installed.id}:${tool.name}`;
                      return (
                        <div className="mcp-tool-row" key={tool.id}>
                          <div className="mcp-tool-copy">
                            <strong>{tool.name}</strong>
                            <span>
                              {tool.description || 'No description provided.'}
                            </span>
                          </div>
                          <button
                            type="button"
                            className={`settings-switch${tool.enabled ? ' enabled' : ''}`}
                            role="switch"
                            aria-checked={tool.enabled}
                            aria-label={`${tool.enabled ? 'Disable' : 'Enable'} tool ${tool.name}`}
                            disabled={busyToolKey === key}
                            onClick={() =>
                              onToggleTool(
                                installed.id,
                                tool.name,
                                !tool.enabled,
                              )
                            }
                          >
                            <span />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <footer className="mcp-modal-footer">
          <button type="button" className="provider-action" onClick={onClose}>
            Close
          </button>
          {!installed && marketplace?.installable && (
            <button
              type="button"
              className="provider-connect"
              onClick={() => onInstallClick(marketplace)}
            >
              Install
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
