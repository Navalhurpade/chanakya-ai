import { z } from 'zod';

const generatedFileNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine(
    (filename) =>
      filename !== '.' &&
      filename !== '..' &&
      !/[\\/:*?"<>|]/.test(filename) &&
      !containsControlCharacters(filename) &&
      !/[. ]$/.test(filename) &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(filename),
    'Use a file name without path or reserved characters.',
  );

const generatedFileContentTypeSchema = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i,
    'Use a valid MIME type.',
  )
  .default('text/plain');

export const generatedFileInputSchema = z.object({
  filename: generatedFileNameSchema.describe(
    'Download name including an appropriate file extension.',
  ),
  content: z
    .string()
    .max(16_000)
    .refine(
      (value) => !containsControlCharacters(value, true),
      'File content cannot contain binary control characters.',
    )
    .describe('Complete text file contents; limited to 16,000 characters.'),
  contentType: generatedFileContentTypeSchema.describe(
    'MIME type matching the file extension.',
  ),
});

export const generatedFileOutputSchema = z.object({
  filename: generatedFileNameSchema,
  contentType: generatedFileContentTypeSchema,
  bytes: z.number().int().nonnegative(),
});

export type GeneratedFileInput = z.infer<typeof generatedFileInputSchema>;

function containsControlCharacters(
  value: string,
  allowWhitespace = false,
): boolean {
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code === undefined || (code >= 32 && code !== 127)) continue;
    if (allowWhitespace && (code === 9 || code === 10 || code === 13)) {
      continue;
    }
    return true;
  }
  return false;
}
