import { z } from 'zod';

export const memoryChannels = {
  list: 'memory:list',
  save: 'memory:save',
  update: 'memory:update',
  delete: 'memory:delete',
  clear: 'memory:clear',
} as const;

export const memoryTypeSchema = z.enum([
  'fact',
  'preference',
  'decision-experience',
]);

const projectIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine(
    (value) =>
      !Array.from(value).some((character) => character.charCodeAt(0) < 32),
  );

export const memoryRecordSchema = z.object({
  id: z.string().uuid(),
  type: memoryTypeSchema,
  content: z.string().min(1).max(4_000),
  sourceConversationId: z.string().min(1).max(128).nullable(),
  projectId: projectIdSchema.nullable(),
  confidence: z.number().min(0).max(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const memorySearchInputSchema = z.object({
  query: z.string().trim().min(1).max(1_000),
  project_id: projectIdSchema.optional(),
});

export const memorySaveInputSchema = z.object({
  type: memoryTypeSchema,
  content: z.string().trim().min(1).max(4_000),
  projectId: projectIdSchema.nullable().optional(),
  confidence: z.number().min(0).max(1).default(0.8),
});

export const memorySaveResultSchema = z.object({
  memory: memoryRecordSchema,
  duplicate: z.boolean(),
});

export const memoryUpdateInputSchema = z
  .object({
    id: z.string().uuid(),
    type: memoryTypeSchema.optional(),
    content: z.string().trim().min(1).max(4_000).optional(),
    projectId: projectIdSchema.nullable().optional(),
    confidence: z.number().min(0).max(1).optional(),
  })
  .superRefine(({ type, content, projectId, confidence }, context) => {
    if (
      type === undefined &&
      content === undefined &&
      projectId === undefined &&
      confidence === undefined
    ) {
      context.addIssue({
        code: 'custom',
        message: 'At least one memory field must be provided for an update.',
      });
    }
  });

export const memoryDeleteInputSchema = z.object({
  id: z.string().uuid(),
});

export const memoryClearInputSchema = z.object({
  confirmed: z.literal(true),
});

export const memoryListInputSchema = z
  .object({
    query: z.string().trim().max(1_000).optional(),
    scope: z.enum(['all', 'global', 'project']).default('all'),
    projectId: projectIdSchema.optional(),
    limit: z.number().int().min(1).max(200).default(100),
  })
  .superRefine(({ scope, projectId }, context) => {
    if (scope === 'project' && !projectId) {
      context.addIssue({
        code: 'custom',
        message: 'A project ID is required for project-scoped memories.',
        path: ['projectId'],
      });
    }
  });

export const memoryListResultSchema = z.array(memoryRecordSchema).max(200);
export const memoryDeleteResultSchema = z.object({
  deleted: z.literal(true),
});
export const memoryClearResultSchema = z.object({
  deletedCount: z.number().int().nonnegative(),
});

export type MemoryType = z.infer<typeof memoryTypeSchema>;
export type MemoryRecord = z.infer<typeof memoryRecordSchema>;
export type MemorySaveInput = z.infer<typeof memorySaveInputSchema>;
export type MemorySaveResult = z.infer<typeof memorySaveResultSchema>;
export type MemoryUpdateInput = z.infer<typeof memoryUpdateInputSchema>;
export type MemoryListInput = z.infer<typeof memoryListInputSchema>;
