import { z } from 'zod';
import {
  memoryDeleteInputSchema,
  memoryListResultSchema,
  memoryRecordSchema,
  memorySaveInputSchema,
  memorySaveResultSchema,
  memorySearchInputSchema,
  memoryUpdateInputSchema,
} from '../../shared/memory-contracts';

export const memorySearchToolInputSchema = memorySearchInputSchema;
export const memorySearchToolOutputSchema = memoryListResultSchema.max(5);
export const memorySaveToolInputSchema = memorySaveInputSchema;
export const memorySaveToolOutputSchema = memorySaveResultSchema;
export const memoryUpdateToolInputSchema = memoryUpdateInputSchema;
export const memoryUpdateToolOutputSchema = memoryRecordSchema;
export const memoryDeleteToolInputSchema = memoryDeleteInputSchema;
export const memoryDeleteToolOutputSchema = z.object({
  deleted: z.literal(true),
});
