import type { GoogleWorkspaceServiceId } from '../shared/google-auth-contracts';

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const GOOGLE_USERINFO_URL =
  'https://www.googleapis.com/oauth2/v3/userinfo';
export const GOOGLE_LOOPBACK_PATH = '/oauth2callback';
export const GOOGLE_OAUTH_TIMEOUT_MS = 5 * 60_000;

export const GOOGLE_BASIC_SCOPES = [
  'openid',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/userinfo.email',
] as const;

export type GoogleWorkspaceServiceDefinition = {
  id: GoogleWorkspaceServiceId;
  name: string;
  endpoint: string;
  selfModeEndpoint: string;
  toolPrefix: string;
  scopes: readonly string[];
};

export const GOOGLE_WORKSPACE_SERVICES: readonly GoogleWorkspaceServiceDefinition[] =
  [
    {
      id: 'gmail',
      name: 'Gmail',
      endpoint: 'https://gmailmcp.googleapis.com/mcp/v1',
      selfModeEndpoint: 'https://gmailmcp.googleapis.com/mcp/v1self',
      toolPrefix: 'gmail',
      scopes: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.compose',
        'https://www.googleapis.com/auth/gmail.modify',
        'https://www.googleapis.com/auth/gmail.settings.basic',
      ],
    },
    {
      id: 'drive',
      name: 'Google Drive',
      endpoint: 'https://drivemcp.googleapis.com/mcp/v1',
      selfModeEndpoint: 'https://drivemcp.googleapis.com/mcp/v1self',
      toolPrefix: 'drive',
      scopes: [
        'https://www.googleapis.com/auth/drive.readonly',
        'https://www.googleapis.com/auth/drive.file',
      ],
    },
    {
      id: 'calendar',
      name: 'Google Calendar',
      endpoint: 'https://calendarmcp.googleapis.com/mcp/v1',
      selfModeEndpoint: 'https://calendarmcp.googleapis.com/mcp/v1self',
      toolPrefix: 'calendar',
      scopes: [
        'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
        'https://www.googleapis.com/auth/calendar.events.freebusy',
        'https://www.googleapis.com/auth/calendar.events.readonly',
        'https://www.googleapis.com/auth/calendar.events',
      ],
    },
  ];

export type GoogleOAuthConfig = {
  clientId: string;
  clientSecret?: string;
};

export class GoogleOAuthConfigurationError extends Error {
  constructor() {
    super(
      'Google Sign-In is not configured in this build. The application owner must provide a Google OAuth client ID.',
    );
    this.name = 'GoogleOAuthConfigurationError';
  }
}

/**
 * Google OAuth configuration is owned by the application developer. Renderer
 * code never receives these values. Installed desktop clients should use PKCE;
 * a client secret is optional and, when present, remains in the main process.
 */
export function loadGoogleOAuthConfig(
  environment: NodeJS.ProcessEnv = process.env,
): GoogleOAuthConfig {
  const clientId = environment.GOOGLE_CLIENT_ID?.trim();
  if (!clientId) throw new GoogleOAuthConfigurationError();
  const clientSecret = environment.GOOGLE_CLIENT_SECRET?.trim();
  return {
    clientId,
    ...(clientSecret ? { clientSecret } : {}),
  };
}

export function getGoogleServiceDefinition(
  service: GoogleWorkspaceServiceId,
): GoogleWorkspaceServiceDefinition {
  const definition = GOOGLE_WORKSPACE_SERVICES.find(
    (candidate) => candidate.id === service,
  );
  if (!definition) throw new Error(`Unknown Google service: ${service}`);
  return definition;
}
