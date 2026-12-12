import { randomUUID } from 'node:crypto';
import type {
  GoogleAuthState,
  GoogleWorkspaceServiceId,
  GoogleWorkspaceStatus,
  WorkspaceServiceStatus,
} from '../shared/google-auth-contracts';
import type { McpClientManager } from './mcp-client-manager';
import type { GoogleAuthService } from './google-auth-service';
import { GOOGLE_WORKSPACE_SERVICES } from './google-oauth-config';
import type { McpServerRecord } from '../shared/mcp-contracts';

const GOOGLE_SERVICE_IDS: readonly GoogleWorkspaceServiceId[] = [
  'gmail',
  'drive',
  'calendar',
];

type ServiceRuntime = {
  serverId: string;
};

/**
 * Presents Gmail, Drive, and Calendar as one Google Workspace integration while
 * keeping three independent remote MCP connections underneath. The internal
 * servers are intentionally hidden from the generic MCP marketplace and are
 * never written into the user's MCP server configuration.
 */
export class GoogleWorkspacePlugin {
  private readonly runtimes = new Map<
    GoogleWorkspaceServiceId,
    ServiceRuntime
  >();
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribeAuth: () => void;
  private disposed = false;

  constructor(
    private readonly mcpClientManager: McpClientManager,
    private readonly authService: GoogleAuthService,
  ) {
    this.unsubscribeAuth = this.authService.subscribe(() => {
      void this.reconcileAuthorization();
      this.notify();
    });
  }

  async initialize(): Promise<void> {
    for (const definition of GOOGLE_WORKSPACE_SERVICES) {
      await this.ensureRuntime(definition.id);
    }
    // Restore authorized services in the background so a remote service cannot
    // delay window creation or app startup. Each service fails independently.
    void Promise.allSettled(
      GOOGLE_SERVICE_IDS.filter(
        (service) =>
          this.authService.getWorkspaceAuthorization(service).authorized,
      ).map(async (service) => {
        try {
          await this.connectMcpService(service);
        } catch (error) {
          console.error(
            `Failed to restore the Google ${service} Workspace MCP service:`,
            error,
          );
          throw error;
        }
      }),
    ).then((results) => {
      for (const result of results) {
        if (result.status === 'rejected') {
          console.error('Google Workspace MCP restore failed:', result.reason);
        }
      }
      this.notify();
    });
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getAuthState(): GoogleAuthState {
    return {
      signedIn: this.authService.isSignedIn(),
      profile: this.authService.getProfile(),
      workspace: this.getStatus(),
    };
  }

  getStatus(): GoogleWorkspaceStatus {
    const details = Object.fromEntries(
      GOOGLE_SERVICE_IDS.map((service) => {
        const authorization =
          this.authService.getWorkspaceAuthorization(service);
        const runtime = this.runtimes.get(service);
        const record = runtime
          ? this.mcpClientManager.getServerRecord(runtime.serverId)
          : undefined;
        const status = mapStatus(authorization.authorized, record);
        return [
          service,
          {
            status,
            authorized: authorization.authorized,
            ...(record?.error ? { error: record.error.slice(0, 2_000) } : {}),
            ...(authorization.grantedScopes.length
              ? {
                  grantedScopes: authorization.grantedScopes
                    .map((scope) => scope.slice(0, 512))
                    .slice(0, 64),
                }
              : {}),
          },
        ] as const;
      }),
    ) as GoogleWorkspaceStatus['details'];

    return {
      isConnected: GOOGLE_SERVICE_IDS.every(
        (service) => details?.[service].status === 'connected',
      ),
      services: {
        gmail: details?.gmail.status ?? 'disconnected',
        drive: details?.drive.status ?? 'disconnected',
        calendar: details?.calendar.status ?? 'disconnected',
      },
      details,
    };
  }

  async connectWorkspace(): Promise<GoogleWorkspaceStatus> {
    await this.authService.connectWorkspaceServices(GOOGLE_SERVICE_IDS);
    const results = await Promise.allSettled(
      GOOGLE_SERVICE_IDS.map((service) => this.connectMcpService(service)),
    );
    const failures = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    this.notify();
    if (failures.length === GOOGLE_SERVICE_IDS.length) {
      throw failures[0].reason;
    }
    return this.getStatus();
  }

  async connectService(
    service: GoogleWorkspaceServiceId,
  ): Promise<GoogleWorkspaceStatus> {
    if (!this.authService.getWorkspaceAuthorization(service).authorized) {
      await this.authService.connectWorkspaceService(service);
    }
    await this.connectMcpService(service);
    this.notify();
    return this.getStatus();
  }

  async reconnectService(
    service: GoogleWorkspaceServiceId,
  ): Promise<GoogleWorkspaceStatus> {
    await this.disconnectMcpService(service);
    return this.connectService(service);
  }

  async disconnectService(
    service: GoogleWorkspaceServiceId,
  ): Promise<GoogleWorkspaceStatus> {
    await this.disconnectMcpService(service);
    await this.authService.disconnectWorkspaceService(service);
    this.notify();
    return this.getStatus();
  }

  async disconnectWorkspace(): Promise<GoogleWorkspaceStatus> {
    await this.disconnectAll();
    await this.authService.disconnectWorkspaceServices(GOOGLE_SERVICE_IDS);
    return this.getStatus();
  }

  async signOut(): Promise<void> {
    await this.disconnectAll();
    await this.authService.signOut();
    this.notify();
  }

  async disconnectAll(): Promise<void> {
    await Promise.allSettled(
      GOOGLE_SERVICE_IDS.map((service) => this.disconnectMcpService(service)),
    );
    this.notify();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeAuth();
    this.listeners.clear();
  }

  private async ensureRuntime(
    service: GoogleWorkspaceServiceId,
  ): Promise<ServiceRuntime> {
    const existing = this.runtimes.get(service);
    if (existing) return existing;
    const definition = GOOGLE_WORKSPACE_SERVICES.find(
      (candidate) => candidate.id === service,
    );
    if (!definition)
      throw new Error(`Unknown Google Workspace service: ${service}`);
    const serverId = randomUUID();
    await this.mcpClientManager.addInternalServer(
      {
        name: `Google ${definition.name}`,
        transportType: 'streamable-http',
        // The /mcp/v1 endpoint requires form elicitation for write tools. Until
        // Chanakya's elicitation UI is available, connect to the documented
        // self-service endpoint so the integration remains fully functional
        // for the tools Google exposes without elicitation.
        url: definition.selfModeEndpoint,
        namePrefix: definition.toolPrefix,
        enabled: true,
        metadata: {
          source: 'google-workspace',
          googleService: service,
          title: `Google ${definition.name}`,
          publisher: 'Google',
          description: `Official Google ${definition.name} remote MCP server.`,
        },
      },
      serverId,
    );
    const runtime = { serverId };
    this.runtimes.set(service, runtime);
    return runtime;
  }

  private async connectMcpService(
    service: GoogleWorkspaceServiceId,
  ): Promise<void> {
    const runtime = await this.ensureRuntime(service);
    await this.mcpClientManager.connectServer(runtime.serverId);
    this.notify();
  }

  private async disconnectMcpService(
    service: GoogleWorkspaceServiceId,
  ): Promise<void> {
    const runtime = this.runtimes.get(service);
    if (!runtime) return;
    // Keep the internal server registration so reconnecting reuses the same
    // entry instead of accumulating stale registrations.
    await this.mcpClientManager.disconnectServer(runtime.serverId);
    this.notify();
  }

  private async reconcileAuthorization(): Promise<void> {
    for (const service of GOOGLE_SERVICE_IDS) {
      if (this.authService.getWorkspaceAuthorization(service).authorized) {
        continue;
      }
      const runtime = this.runtimes.get(service);
      if (!runtime) continue;
      const record = this.mcpClientManager.getServerRecord(runtime.serverId);
      if (record?.status === 'connected' || record?.status === 'connecting') {
        await this.disconnectMcpService(service).catch(() => undefined);
      }
    }
  }

  private notify(): void {
    if (this.disposed) return;
    for (const listener of this.listeners) listener();
  }
}

function mapStatus(
  authorized: boolean,
  record: McpServerRecord | undefined,
): WorkspaceServiceStatus {
  if (!authorized) return 'disconnected';
  if (!record) return 'disconnected';
  switch (record.status) {
    case 'connected':
      return 'connected';
    case 'connecting':
      return 'connecting';
    case 'error':
      return 'error';
    default:
      return 'disconnected';
  }
}
