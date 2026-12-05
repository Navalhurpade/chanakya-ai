import { z } from 'zod';

export const skillChannels = {
  list: 'skills:list',
  install: 'skills:install',
  setEnabled: 'skills:set-enabled',
  uninstall: 'skills:uninstall',
} as const;

export const skillIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

export const skillSourceSchema = z.enum(['builtin', 'user']);
export const skillValidationStatusSchema = z.enum([
  'valid',
  'invalid',
  'missing',
]);

export const skillRecordSchema = z.object({
  id: skillIdSchema,
  name: z.string().min(1).max(64),
  description: z.string().max(1_024),
  version: z.string().min(1).max(64),
  source: skillSourceSchema,
  installationPath: skillIdSchema,
  enabled: z.boolean(),
  installedAt: z.string().datetime(),
  validationStatus: skillValidationStatusSchema,
});

export const skillListResultSchema = z.array(skillRecordSchema).max(500);
export const skillListInputSchema = z.object({}).strict();
export const skillInstallInputSchema = z.object({}).strict();
export const skillInstallResultSchema = skillRecordSchema.nullable();
export const setSkillEnabledInputSchema = z.object({
  id: skillIdSchema,
  enabled: z.boolean(),
});
export const skillUninstallInputSchema = z.object({ id: skillIdSchema });
export const skillUninstallResultSchema = z.object({
  uninstalled: z.literal(true),
});

export type SkillRecord = z.infer<typeof skillRecordSchema>;
