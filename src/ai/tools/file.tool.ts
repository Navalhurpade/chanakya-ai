import { z } from 'zod';

const filePathSchema = z.string().min(1).max(4096);

export const readFileToolInputSchema = z
  .object({
    path: filePathSchema,
    start_line: z.number().int().min(1).optional(),
    end_line: z.number().int().min(1).optional(),
  })
  .superRefine(({ start_line, end_line }, context) => {
    if (
      start_line !== undefined &&
      end_line !== undefined &&
      end_line < start_line
    ) {
      context.addIssue({
        code: 'custom',
        message: 'end_line must be greater than or equal to start_line.',
        path: ['end_line'],
      });
    }
    if (
      start_line !== undefined &&
      end_line !== undefined &&
      end_line - start_line >= 500
    ) {
      context.addIssue({
        code: 'custom',
        message: 'A read_file request may return at most 500 lines.',
        path: ['end_line'],
      });
    }
  });

export const readFileToolOutputSchema = z.object({
  path: filePathSchema,
  content: z.string().max(1_000_000),
  truncated: z.boolean(),
});

export const editFileToolInputSchema = z.object({
  path: filePathSchema,
  old_string: z.string().min(1).max(1_000_000),
  new_string: z.string().max(1_000_000),
});

export const editFileToolOutputSchema = z.object({
  path: filePathSchema,
  replacements: z.literal(1),
});

export const writeFileToolInputSchema = z.object({
  path: filePathSchema,
  content: z.string().max(32_000),
});

export const writeFileToolOutputSchema = z.object({
  path: filePathSchema,
  bytesWritten: z.number().int().nonnegative(),
});
