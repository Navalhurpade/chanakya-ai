import { z } from 'zod';

const filePathSchema = z.string().min(1).max(4096);

export const listFilesToolInputSchema = z.object({
  path: filePathSchema.describe(
    'Directory to inspect; relative paths use the application working directory.',
  ),
  max_depth: z
    .number()
    .int()
    .min(1)
    .max(5)
    .default(2)
    .describe('Maximum directory depth to include.'),
  max_entries: z
    .number()
    .int()
    .min(1)
    .max(500)
    .default(200)
    .describe('Maximum number of entries to return.'),
});

export const listFilesToolOutputSchema = z.object({
  path: filePathSchema,
  entries: z.array(
    z.object({
      path: filePathSchema,
      type: z.enum(['file', 'directory', 'symlink', 'other']),
    }),
  ),
  truncated: z.boolean(),
});

export const readFileToolInputSchema = z
  .object({
    path: filePathSchema.describe(
      'File path; relative paths use the application working directory.',
    ),
    start_line: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe('First line to return, starting at 1.'),
    end_line: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe('Last line to return, inclusive; at most 500 lines.'),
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
  path: filePathSchema.describe(
    'Existing file path; relative paths use the application working directory.',
  ),
  old_string: z
    .string()
    .min(1)
    .max(1_000_000)
    .describe('Exact text to replace; it must occur exactly once.'),
  new_string: z.string().max(1_000_000).describe('Exact replacement text.'),
});

export const editFileToolOutputSchema = z.object({
  path: filePathSchema,
  replacements: z.literal(1),
});

export const writeFileToolInputSchema = z.object({
  path: filePathSchema.describe(
    'New file path or existing configuration file path.',
  ),
  content: z
    .string()
    .max(32_000)
    .describe('Complete file contents; limited to 32 KB.'),
});

export const writeFileToolOutputSchema = z.object({
  path: filePathSchema,
  bytesWritten: z.number().int().nonnegative(),
});
