import { z } from 'zod';

export const terminalToolInputSchema = z.object({
  sessionId: z.string().min(1).max(128).optional(),
  command: z.string().min(1).max(100_000),
  workingDirectory: z.string().min(1).max(4096).optional(),
});

export const terminalToolOutputSchema = z.object({
  sessionId: z.string().min(1).max(128),
  shell: z.string().min(1).max(4096),
  workingDirectory: z.string().min(1).max(4096),
  exitCode: z.number().int().nullable().optional(),
  stdout: z.string().max(1_000_000).optional(),
  stderr: z.string().max(1_000_000).optional(),
  cancelled: z.boolean().optional(),
  denied: z.boolean().optional(),
});

export type TerminalToolInput = z.infer<typeof terminalToolInputSchema>;
export type TerminalToolOutput = z.infer<typeof terminalToolOutputSchema>;
