import { z } from 'zod';

export const agentModeSuggestionToolInputSchema = z.object({
  message: z.string().trim().min(1).max(1_000),
});

export const agentModeSuggestionToolOutputSchema = z.object({
  decision: z.enum(['continue-in-agent', 'stay-in-ask']),
});
