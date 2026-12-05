import { z } from 'zod';

const itemIdSchema = z.string().min(1).max(32);

export const todoToolInputSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('add'),
    title: z.string().trim().min(1).max(200),
  }),
  z.object({
    action: z.literal('list'),
  }),
  z.object({
    action: z.literal('complete'),
    item_id: itemIdSchema,
  }),
  z.object({
    action: z.literal('remove'),
    item_id: itemIdSchema,
  }),
]);

export const todoToolOutputSchema = z.object({
  items: z
    .array(
      z.object({
        id: itemIdSchema,
        title: z.string().min(1).max(200),
        completed: z.boolean(),
      }),
    )
    .max(50),
});
