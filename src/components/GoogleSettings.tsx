import {
  AlertCircle,
  CalendarDays,
  CheckCircle2,
  Globe,
  Loader2,
  LogOut,
  Mail,
  RefreshCw,
  ShieldCheck,
  User,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type {
  GoogleAuthState,
  GoogleWorkspaceServiceId,
  GoogleWorkspaceStatus,
} from '../shared/google-auth-contracts';

type ServiceDefinition = {
  id: GoogleWorkspaceServiceId;
  name: string;
  description: string;
  icon: typeof Mail;
};

const SERVICES: readonly ServiceDefinition[] = [
  {
    id: 'gmail',
    name: 'Gmail',
    description:
      'Search, read, and compose mail through the official Google MCP server.',
    icon: Mail,
  },
  {
    id: 'drive',
    name: 'Google Drive',
    description:
      'Find and work with Drive files through the official Google MCP server.',
    icon: Globe,
  },
  {
    id: 'calendar',
    name: 'Google Calendar',
    description:
      'Read schedules and manage events through the official Google MCP server.',
    icon: CalendarDays,
  },
];

export function GoogleSettingsPanel() {
  const [state, setState] = useState<GoogleAuthState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string>('');
  const [error, setError] = useState('');

  const loadState = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoading(true);
    try {
      setState(await window.chanakya.googleAuth.getState());
    } catch (loadError) {
      setError(getErrorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadState(true);
    return window.chanakya.googleAuth.subscribe((nextState) => {
      setState(nextState);
      setLoading(false);
    });
  }, [loadState]);

  async function runAction(
    action: string,
    operation: () => Promise<GoogleWorkspaceStatus | void>,
  ) {
    setBusy(action);
    setError('');
    try {
      const status = await operation();
      if (status) {
        setState((current) =>
          current
            ? { ...current, workspace: status }
            : {
                signedIn: true,
                profile: null,
                workspace: status,
              },
        );
      }
      await loadState();
    } catch (operationError) {
      setError(getErrorMessage(operationError));
    } finally {
      setBusy('');
    }
  }

  async function handleSignIn() {
    setBusy('sign-in');
    setError('');
    try {
      const profile = await window.chanakya.googleAuth.signIn();
      setState((current) =>
        current
          ? { ...current, signedIn: true, profile }
          : { signedIn: true, profile, workspace: emptyStatus() },
      );
      await loadState();
    } catch (signInError) {
      setError(getErrorMessage(signInError));
    } finally {
      setBusy('');
    }
  }

  if (loading) {
    return <div className="settings-loading">Loading Google account…</div>;
  }

  const profile = state?.profile ?? null;
  const workspace = state?.workspace ?? emptyStatus();
  const anyConnected = Object.values(workspace.services).some(
    (status) => status === 'connected',
  );

  return (
    <section className="settings-section google-settings">
      <div className="settings-intro">
        <div>
          <h2>Google account &amp; Workspace</h2>
          <p>
            Sign in with Google to establish your identity. Workspace tools are
            available only in Agent mode and still use Chanakya&apos;s normal
            approval and permission controls.
          </p>
        </div>
        <span className="google-security-badge">
          <ShieldCheck size={14} />
          OAuth tokens stay in the main process
        </span>
      </div>

      {error && <div className="settings-error">{error}</div>}

      {!profile ? (
        <div className="provider-empty google-sign-in-card">
          <User size={24} />
          <strong>Not signed in</strong>
          <span>Sign in with your Google account to get started.</span>
          <button
            type="button"
            className="provider-connect"
            disabled={busy === 'sign-in'}
            onClick={() => void handleSignIn()}
          >
            {busy === 'sign-in' ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <User size={14} />
            )}
            Sign in with Google
          </button>
        </div>
      ) : (
        <>
          <div className="google-account-card">
            <div className="google-profile-info">
              {profile.picture ? (
                <img
                  src={profile.picture}
                  alt=""
                  className="google-avatar"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="google-avatar-placeholder">
                  <User size={20} />
                </div>
              )}
              <div>
                <strong>{profile.name}</strong>
                <span>{profile.email}</span>
              </div>
            </div>
            <button
              type="button"
              className="provider-action"
              disabled={Boolean(busy)}
              onClick={() =>
                void runAction('sign-out', () =>
                  window.chanakya.googleAuth.signOut(),
                )
              }
            >
              {busy === 'sign-out' ? (
                <Loader2 size={14} className="spin" />
              ) : (
                <LogOut size={14} />
              )}
              Sign out
            </button>
          </div>

          <div className="google-workspace-section">
            <div className="settings-intro">
              <div>
                <h3>Google Workspace plugin</h3>
                <p>
                  Gmail, Drive, and Calendar are connected as independent remote
                  MCP services behind one Workspace integration.
                </p>
              </div>
              <div className="google-workspace-actions">
                {anyConnected && (
                  <button
                    type="button"
                    className="provider-action"
                    disabled={Boolean(busy)}
                    onClick={() =>
                      void runAction('disconnect-workspace', () =>
                        window.chanakya.googleAuth.disconnectWorkspace(),
                      )
                    }
                  >
                    Disconnect all
                  </button>
                )}
                <button
                  type="button"
                  className="provider-connect"
                  disabled={Boolean(busy)}
                  onClick={() =>
                    void runAction('connect-workspace', () =>
                      window.chanakya.googleAuth.connectWorkspace(),
                    )
                  }
                >
                  {busy === 'connect-workspace' && (
                    <Loader2 size={14} className="spin" />
                  )}
                  Connect Workspace
                </button>
              </div>
            </div>

            <div className="workspace-services-grid">
              {SERVICES.map((service) => {
                const Icon = service.icon;
                const detail = workspace.details?.[service.id];
                const status = workspace.services[service.id];
                const authorized = detail?.authorized ?? false;
                const statusBusy =
                  status === 'connecting' ||
                  busy === service.id ||
                  busy === 'connect-workspace';
                return (
                  <article
                    className={`workspace-service-card service-${status}`}
                    key={service.id}
                  >
                    <div className="workspace-service-heading">
                      <span className="workspace-service-icon">
                        <Icon size={17} />
                      </span>
                      <div>
                        <strong>{service.name}</strong>
                        <span className={`service-status ${status}`}>
                          {statusLabel(status, authorized)}
                        </span>
                      </div>
                    </div>
                    <p>{service.description}</p>
                    {detail?.error && (
                      <span className="workspace-service-error">
                        <AlertCircle size={13} />
                        {detail.error}
                      </span>
                    )}
                    <div className="workspace-service-actions">
                      {authorized ? (
                        <>
                          <button
                            type="button"
                            className="provider-action"
                            disabled={statusBusy}
                            onClick={() =>
                              void runAction(service.id, () =>
                                window.chanakya.googleAuth.reconnectService(
                                  service.id,
                                ),
                              )
                            }
                          >
                            {status === 'connecting' ? (
                              <Loader2 size={13} className="spin" />
                            ) : (
                              <RefreshCw size={13} />
                            )}
                            Reconnect
                          </button>
                          <button
                            type="button"
                            className="provider-action danger"
                            disabled={statusBusy}
                            onClick={() =>
                              void runAction(service.id, () =>
                                window.chanakya.googleAuth.disconnectService(
                                  service.id,
                                ),
                              )
                            }
                          >
                            Disconnect
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="provider-connect"
                          disabled={statusBusy}
                          onClick={() =>
                            void runAction(service.id, () =>
                              window.chanakya.googleAuth.connectService(
                                service.id,
                              ),
                            )
                          }
                        >
                          {busy === service.id && (
                            <Loader2 size={13} className="spin" />
                          )}
                          Connect
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>

            <div className="google-workspace-note">
              <CheckCircle2 size={14} />
              <span>
                Workspace tools appear in Agent mode after a service connects.
                Ask mode remains read-only and never exposes MCP tools.
              </span>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function emptyStatus(): GoogleWorkspaceStatus {
  return {
    isConnected: false,
    services: {
      gmail: 'disconnected',
      drive: 'disconnected',
      calendar: 'disconnected',
    },
  };
}

function statusLabel(status: string, authorized: boolean): string {
  if (!authorized) return 'Not authorized';
  if (status === 'connected') return 'Connected';
  if (status === 'connecting') return 'Connecting…';
  if (status === 'error') return 'Connection error';
  return 'Authorized · disconnected';
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
