import { z } from 'zod';

export const environmentToolInputSchema = z.object({});

export const environmentToolOutputSchema = z.object({
  operatingSystem: z.string().min(1).max(256),
  platform: z.string().min(1).max(64),
  architecture: z.string().min(1).max(64),
  shell: z.string().min(1).max(4096),
  workingDirectory: z.string().min(1).max(4096),
});
