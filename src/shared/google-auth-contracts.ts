import { z } from 'zod';

export const googleAuthChannels = {
  signIn: 'google-auth:sign-in',
  signOut: 'google-auth:sign-out',
  getProfile: 'google-auth:get-profile',
  getState: 'google-auth:get-state',
  connectService: 'google-auth:connect-service',
  disconnectService: 'google-auth:disconnect-service',
  reconnectService: 'google-auth:reconnect-service',
  connectWorkspace: 'google-auth:connect-workspace',
  disconnectWorkspace: 'google-auth:disconnect-workspace',
  getWorkspaceStatus: 'google-auth:get-workspace-status',
  stateChanged: 'google-auth:state-changed',
} as const;

export const googleWorkspaceServiceIdSchema = z.enum([
  'gmail',
  'drive',
  'calendar',
]);

export type GoogleWorkspaceServiceId = z.infer<
  typeof googleWorkspaceServiceIdSchema
>;

export const googleProfileSchema = z.object({
  id: z.string(),
  email: z.string().email(),
  name: z.string(),
  picture: z.string().url().optional(),
});

export type GoogleProfile = z.infer<typeof googleProfileSchema>;

export const workspaceServiceStatusSchema = z.enum([
  'disconnected',
  'authorizing',
  'connecting',
  'connected',
  'error',
]);

export type WorkspaceServiceStatus = z.infer<
  typeof workspaceServiceStatusSchema
>;

export const googleWorkspaceServiceStateSchema = z.object({
  status: workspaceServiceStatusSchema,
  authorized: z.boolean(),
  error: z.string().max(2_000).optional(),
  grantedScopes: z.array(z.string().max(512)).max(64).optional(),
});

export type GoogleWorkspaceServiceState = z.infer<
  typeof googleWorkspaceServiceStateSchema
>;

export const googleWorkspaceStatusSchema = z.object({
  isConnected: z.boolean(),
  services: z.object({
    gmail: workspaceServiceStatusSchema,
    drive: workspaceServiceStatusSchema,
    calendar: workspaceServiceStatusSchema,
  }),
  details: z
    .object({
      gmail: googleWorkspaceServiceStateSchema,
      drive: googleWorkspaceServiceStateSchema,
      calendar: googleWorkspaceServiceStateSchema,
    })
    .optional(),
});

export type GoogleWorkspaceStatus = z.infer<typeof googleWorkspaceStatusSchema>;

export const googleAuthStateSchema = z.object({
  signedIn: z.boolean(),
  profile: googleProfileSchema.nullable(),
  workspace: googleWorkspaceStatusSchema,
});

export type GoogleAuthState = z.infer<typeof googleAuthStateSchema>;

export const googleWorkspaceServiceInputSchema = z.object({
  service: googleWorkspaceServiceIdSchema,
});

export type GoogleWorkspaceServiceInput = z.input<
  typeof googleWorkspaceServiceInputSchema
>;
