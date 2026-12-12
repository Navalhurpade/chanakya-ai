import { shell } from 'electron';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { URL, URLSearchParams } from 'node:url';
import {
  googleProfileSchema,
  type GoogleProfile,
  type GoogleWorkspaceServiceId,
} from '../shared/google-auth-contracts';
import {
  GOOGLE_AUTH_URL,
  GOOGLE_BASIC_SCOPES,
  GOOGLE_LOOPBACK_PATH,
  GOOGLE_OAUTH_TIMEOUT_MS,
  GOOGLE_REVOKE_URL,
  GOOGLE_TOKEN_URL,
  GOOGLE_USERINFO_URL,
  type GoogleOAuthConfig,
  getGoogleServiceDefinition,
  loadGoogleOAuthConfig,
} from './google-oauth-config';
import {
  GoogleAuthStore,
  type GoogleAuthSession,
  type GoogleTokenSet,
} from './google-auth-store';

type GoogleAuthServiceOptions = {
  userDataDir: string;
  config?: GoogleOAuthConfig;
  store?: GoogleAuthStore;
  fetchImpl?: typeof fetch;
  openExternal?: (url: string) => Promise<void>;
  now?: () => number;
};

type OAuthFlowResult = {
  code: string;
  redirectUri: string;
  codeVerifier: string;
};

type OAuthFlowOptions = {
  scopes: readonly string[];
  prompt: string;
  expectedEmail?: string;
};

type GoogleUserInfo = {
  sub: string;
  email: string;
  name?: string;
  picture?: string;
};

export type GoogleWorkspaceAuthorizationState = {
  authorized: boolean;
  grantedScopes: string[];
};

export class GoogleWorkspaceAuthorizationError extends Error {
  constructor(
    readonly service: GoogleWorkspaceServiceId,
    message: string,
  ) {
    super(message);
    this.name = 'GoogleWorkspaceAuthorizationError';
  }
}

export class GoogleAuthService {
  private readonly store: GoogleAuthStore;
  private readonly config: GoogleOAuthConfig | null;
  private readonly fetchImpl: typeof fetch;
  private readonly openExternal: (url: string) => Promise<void>;
  private readonly now: () => number;
  private readonly listeners = new Set<() => void>();
  private session: GoogleAuthSession | null = null;
  private activeServer: http.Server | null = null;
  private activeFlow = false;
  private disposed = false;

  constructor(options: GoogleAuthServiceOptions) {
    this.store = options.store ?? new GoogleAuthStore(options.userDataDir);
    this.config = options.config ?? loadGoogleOAuthConfigSafely();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.openExternal =
      options.openExternal ?? ((url) => shell.openExternal(url));
    this.now = options.now ?? Date.now;
  }

  async initialize(): Promise<void> {
    try {
      this.session = await this.store.load();
    } catch {
      this.session = null;
    }
  }

  isSignedIn(): boolean {
    return Boolean(this.session?.profile);
  }

  getProfile(): GoogleProfile | null {
    return this.session?.profile ?? null;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getWorkspaceAuthorization(
    service: GoogleWorkspaceServiceId,
  ): GoogleWorkspaceAuthorizationState {
    const tokens = this.session?.workspace[service];
    return {
      authorized: Boolean(tokens?.accessToken),
      grantedScopes: tokens?.scopes ?? [],
    };
  }

  async signIn(): Promise<GoogleProfile> {
    this.assertConfigured();
    if (this.session?.profile) return this.session.profile;
    this.assertNoActiveFlow();
    this.activeFlow = true;
    try {
      const { code, redirectUri, codeVerifier } = await this.startOAuthFlow({
        scopes: GOOGLE_BASIC_SCOPES,
        prompt: 'consent select_account',
      });
      const tokens = await this.exchangeCodeForTokens(
        code,
        redirectUri,
        codeVerifier,
      );
      const profile = await this.fetchProfile(tokens.accessToken);
      this.session = {
        profile,
        basic: tokens,
        workspace: {},
      };
      await this.store.save(this.session);
      this.notify();
      return profile;
    } finally {
      this.activeFlow = false;
    }
  }

  async signOut(): Promise<void> {
    const session = this.session;
    this.session = null;
    if (session) {
      const tokens = [
        session.basic,
        ...Object.values(session.workspace).filter(
          (token): token is GoogleTokenSet => Boolean(token),
        ),
      ];
      await Promise.allSettled(tokens.map((token) => this.revokeToken(token)));
    }
    await this.store.clear().catch(() => undefined);
    this.notify();
  }

  async connectWorkspaceService(
    service: GoogleWorkspaceServiceId,
  ): Promise<void> {
    await this.connectWorkspaceServices([service]);
  }

  /**
   * Authorizes one or more Workspace services in a single consent flow and
   * stores a separate reusable credential entry for each service. Individual
   * service authorization remains possible, but the normal "Connect
   * Workspace" action avoids opening three browser consent screens.
   */
  async connectWorkspaceServices(
    services: readonly GoogleWorkspaceServiceId[],
  ): Promise<void> {
    this.assertConfigured();
    const profile = this.session?.profile;
    if (!profile) {
      throw new Error('Sign in with Google before connecting Workspace.');
    }
    if (services.length === 0) return;
    this.assertNoActiveFlow();
    this.activeFlow = true;
    try {
      const definitions = services.map(getGoogleServiceDefinition);
      const requestedScopes = [
        ...GOOGLE_BASIC_SCOPES,
        ...new Set(definitions.flatMap((definition) => definition.scopes)),
      ];
      const { code, redirectUri, codeVerifier } = await this.startOAuthFlow({
        scopes: requestedScopes,
        prompt: 'consent',
        expectedEmail: profile.email,
      });
      const tokens = await this.exchangeCodeForTokens(
        code,
        redirectUri,
        codeVerifier,
      );
      const authorizedProfile = await this.fetchProfile(tokens.accessToken);
      if (authorizedProfile.email !== profile.email) {
        throw new Error(
          'The selected Google account does not match the signed-in account.',
        );
      }

      for (const definition of definitions) {
        const existing = this.session?.workspace[definition.id];
        this.session!.workspace[definition.id] = {
          ...tokens,
          scopes: tokens.scopes.length ? tokens.scopes : [...requestedScopes],
          refreshToken: tokens.refreshToken ?? existing?.refreshToken,
        };
      }
      await this.store.save(this.session!);
      this.notify();
    } finally {
      this.activeFlow = false;
    }
  }

  async disconnectWorkspaceService(
    service: GoogleWorkspaceServiceId,
  ): Promise<void> {
    await this.disconnectWorkspaceServices([service]);
  }

  async disconnectWorkspaceServices(
    services: readonly GoogleWorkspaceServiceId[],
  ): Promise<void> {
    const revoked = services
      .map((service) => this.session?.workspace[service])
      .filter((tokens): tokens is GoogleTokenSet => Boolean(tokens));
    await Promise.allSettled(revoked.map((tokens) => this.revokeToken(tokens)));
    if (this.session) {
      for (const service of services) delete this.session.workspace[service];
      await this.store.save(this.session);
    }
    this.notify();
  }

  async getWorkspaceAccessToken(
    service: GoogleWorkspaceServiceId,
  ): Promise<string> {
    const tokens = this.session?.workspace[service];
    if (!tokens) {
      throw new GoogleWorkspaceAuthorizationError(
        service,
        `${getGoogleServiceDefinition(service).name} is not authorized.`,
      );
    }
    try {
      const refreshed = await this.refreshTokenSet(tokens);
      if (refreshed !== tokens) {
        if (!this.session) {
          throw new GoogleWorkspaceAuthorizationError(
            service,
            `${getGoogleServiceDefinition(service).name} is not authorized.`,
          );
        }
        this.session.workspace[service] = refreshed;
        await this.store.save(this.session);
      }
      return refreshed.accessToken;
    } catch {
      if (this.session) {
        delete this.session.workspace[service];
        await this.store.save(this.session).catch(() => undefined);
      }
      this.notify();
      throw new GoogleWorkspaceAuthorizationError(
        service,
        `${getGoogleServiceDefinition(service).name} authorization expired or was revoked. Reconnect the service.`,
      );
    }
  }

  async refreshWorkspaceAccessToken(
    service: GoogleWorkspaceServiceId,
  ): Promise<string | undefined> {
    const tokens = this.session?.workspace[service];
    if (!tokens?.refreshToken) return undefined;
    try {
      const refreshed = await this.refreshTokenSet(tokens, true);
      if (this.session) {
        this.session.workspace[service] = refreshed;
        await this.store.save(this.session);
      }
      return refreshed.accessToken;
    } catch {
      if (this.session) {
        delete this.session.workspace[service];
        await this.store.save(this.session).catch(() => undefined);
      }
      this.notify();
      return undefined;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.activeServer?.close();
    this.activeServer = null;
    this.listeners.clear();
  }

  private async startOAuthFlow(
    options: OAuthFlowOptions,
  ): Promise<OAuthFlowResult> {
    const config = this.requireConfig();
    const state = randomBytes(32).toString('hex');
    const verifier = base64Url(randomBytes(32));
    const challenge = base64Url(createHash('sha256').update(verifier).digest());

    return new Promise<OAuthFlowResult>((resolve, reject) => {
      let settled = false;
      const server = http.createServer((request, response) => {
        void (async () => {
          if (settled) return;
          if (request.method !== 'GET') {
            response.writeHead(405).end('Method not allowed.');
            return;
          }
          if (!isLoopbackAddress(request.socket.remoteAddress)) {
            response.writeHead(403).end('Forbidden.');
            return;
          }
          const requestUrl = new URL(
            request.url ?? '/',
            `http://${request.headers.host ?? '127.0.0.1'}`,
          );
          if (requestUrl.pathname !== GOOGLE_LOOPBACK_PATH) {
            response.writeHead(404).end('Not found.');
            return;
          }
          const returnedState = requestUrl.searchParams.get('state') ?? '';
          if (!safeEqual(state, returnedState)) {
            finish(
              new Error('Google Sign-In state validation failed.'),
              response,
            );
            return;
          }
          const error = requestUrl.searchParams.get('error');
          if (error) {
            const description =
              requestUrl.searchParams.get('error_description') ?? error;
            finish(
              new Error(
                /access_denied/i.test(error)
                  ? 'Google authorization was denied.'
                  : `Google authorization failed: ${description.slice(0, 300)}`,
              ),
              response,
            );
            return;
          }
          const code = requestUrl.searchParams.get('code');
          if (!code) {
            finish(
              new Error('Google returned no authorization code.'),
              response,
            );
            return;
          }
          const address = server.address();
          const port =
            address && typeof address === 'object' ? address.port : null;
          if (!port) {
            finish(
              new Error('The local OAuth callback is unavailable.'),
              response,
            );
            return;
          }
          finish(null, response, {
            code,
            redirectUri: `http://127.0.0.1:${port}${GOOGLE_LOOPBACK_PATH}`,
            codeVerifier: verifier,
          });
        })();
      });

      const finish = (
        error: Error | null,
        response?: http.ServerResponse,
        result?: OAuthFlowResult,
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (this.activeServer === server) this.activeServer = null;
        server.close();
        if (response) {
          response.writeHead(error ? 400 : 200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          response.end(
            error
              ? '<!doctype html><title>Chanakya</title><p>Google Sign-In could not be completed. You can close this window.</p>'
              : '<!doctype html><title>Chanakya</title><p>Google Sign-In completed. You can close this window.</p>',
          );
        }
        if (error) reject(error);
        else if (result) resolve(result);
        else reject(new Error('Google Sign-In failed.'));
      };

      const timeout = setTimeout(
        () => finish(new Error('Google Sign-In timed out. Please try again.')),
        GOOGLE_OAUTH_TIMEOUT_MS,
      );

      server.once('error', (error) => finish(error));
      server.listen(0, '127.0.0.1', () => {
        if (settled) return;
        const address = server.address();
        const port =
          address && typeof address === 'object' ? address.port : null;
        if (!port) {
          finish(new Error('Could not start the local OAuth callback.'));
          return;
        }
        this.activeServer = server;
        const redirectUri = `http://127.0.0.1:${port}${GOOGLE_LOOPBACK_PATH}`;
        const authUrl = new URL(GOOGLE_AUTH_URL);
        authUrl.searchParams.set('client_id', config.clientId);
        authUrl.searchParams.set('redirect_uri', redirectUri);
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set('scope', options.scopes.join(' '));
        authUrl.searchParams.set('state', state);
        authUrl.searchParams.set('access_type', 'offline');
        authUrl.searchParams.set('include_granted_scopes', 'true');
        authUrl.searchParams.set('prompt', options.prompt);
        if (options.expectedEmail) {
          authUrl.searchParams.set('login_hint', options.expectedEmail);
        }
        authUrl.searchParams.set('code_challenge', challenge);
        authUrl.searchParams.set('code_challenge_method', 'S256');
        void this.openExternal(authUrl.toString()).catch((error) => {
          finish(
            error instanceof Error
              ? error
              : new Error('Could not open the system browser.'),
          );
        });
      });
    });
  }

  private async exchangeCodeForTokens(
    code: string,
    redirectUri: string,
    codeVerifier: string,
  ): Promise<GoogleTokenSet> {
    const config = this.requireConfig();
    if (!codeVerifier || !code) {
      throw new Error('Google returned an invalid authorization response.');
    }
    const body = new URLSearchParams({
      client_id: config.clientId,
      code,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: codeVerifier,
      ...(config.clientSecret ? { client_secret: config.clientSecret } : {}),
    });
    const response = await this.fetchImpl(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!response.ok) {
      throw new Error('Google could not exchange the authorization code.');
    }
    return parseTokenResponse(await response.json(), this.now());
  }

  private async fetchProfile(accessToken: string): Promise<GoogleProfile> {
    const response = await this.fetchImpl(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) {
      throw new Error('Could not load the Google profile.');
    }
    const raw = (await response.json()) as Partial<GoogleUserInfo>;
    const email = typeof raw.email === 'string' ? raw.email.trim() : '';
    const id = typeof raw.sub === 'string' ? raw.sub : '';
    if (!id || !email) {
      throw new Error('Google returned an incomplete profile.');
    }
    return googleProfileSchema.parse({
      id,
      email,
      name:
        typeof raw.name === 'string' && raw.name.trim()
          ? raw.name.trim()
          : email,
      ...(typeof raw.picture === 'string' && raw.picture
        ? { picture: raw.picture }
        : {}),
    });
  }

  private async refreshTokenSet(
    tokens: GoogleTokenSet,
    force = false,
  ): Promise<GoogleTokenSet> {
    if (!force && tokens.expiryDate > this.now() + 60_000) return tokens;
    if (!tokens.refreshToken) {
      throw new Error('No Google refresh token is available.');
    }
    const config = this.requireConfig();
    const body = new URLSearchParams({
      client_id: config.clientId,
      refresh_token: tokens.refreshToken,
      grant_type: 'refresh_token',
      ...(config.clientSecret ? { client_secret: config.clientSecret } : {}),
    });
    const response = await this.fetchImpl(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!response.ok) throw new Error('Google token refresh failed.');
    const data = parseTokenResponse(await response.json(), this.now());
    return {
      ...tokens,
      ...data,
      refreshToken: data.refreshToken ?? tokens.refreshToken,
    };
  }

  private async revokeToken(tokens: GoogleTokenSet): Promise<void> {
    const token = tokens.refreshToken ?? tokens.accessToken;
    if (!token) return;
    try {
      await this.fetchImpl(
        `${GOOGLE_REVOKE_URL}?token=${encodeURIComponent(token)}`,
        { method: 'POST' },
      );
    } catch {
      // Revocation is best effort. Local credentials are still deleted.
    }
  }

  private requireConfig(): GoogleOAuthConfig {
    if (!this.config) {
      throw new Error(
        'Google Sign-In is not configured in this build. The application owner must provide a Google OAuth client ID.',
      );
    }
    return this.config;
  }

  private assertConfigured(): void {
    this.requireConfig();
  }

  private assertNoActiveFlow(): void {
    if (this.activeFlow) {
      throw new Error('A Google authorization flow is already in progress.');
    }
    if (this.disposed) throw new Error('Google authentication is unavailable.');
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

function parseTokenResponse(value: unknown, now: number): GoogleTokenSet {
  const record =
    value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : {};
  const accessToken = record.access_token;
  const expiresIn = record.expires_in;
  if (typeof accessToken !== 'string' || !accessToken) {
    throw new Error('Google returned an invalid token response.');
  }
  const seconds =
    typeof expiresIn === 'number' && Number.isFinite(expiresIn)
      ? expiresIn
      : 3600;
  return {
    accessToken,
    ...(typeof record.refresh_token === 'string' && record.refresh_token
      ? { refreshToken: record.refresh_token }
      : {}),
    expiryDate: now + seconds * 1000,
    scopes:
      typeof record.scope === 'string'
        ? record.scope.split(/\s+/).filter(Boolean)
        : [],
  };
}

function base64Url(value: Buffer): string {
  return value
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

function safeEqual(expected: string, actual: string): boolean {
  const expectedBuffer = Buffer.from(expected);
  const actualBuffer = Buffer.from(actual);
  return (
    expectedBuffer.length === actualBuffer.length &&
    timingSafeEqual(expectedBuffer, actualBuffer)
  );
}

function isLoopbackAddress(address: string | undefined): boolean {
  return (
    address === '127.0.0.1' ||
    address === '::1' ||
    address === '::ffff:127.0.0.1'
  );
}

function loadGoogleOAuthConfigSafely(): GoogleOAuthConfig | null {
  try {
    return loadGoogleOAuthConfig();
  } catch {
    return null;
  }
}
