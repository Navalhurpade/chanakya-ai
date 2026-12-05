import { z } from 'zod';
import { skillIdSchema } from '../../shared/skill-contracts';

export const useSkillToolInputSchema = z.object({
  skill_id: skillIdSchema,
});

export const useSkillToolOutputSchema = z.object({
  id: skillIdSchema,
  name: z.string().min(1).max(64),
  description: z.string().max(1_024),
  instructions: z.string().max(40_000),
  scripts: z.array(z.string().max(4_096)).max(100),
});
