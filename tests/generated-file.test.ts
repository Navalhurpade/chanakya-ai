import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generatedFileInputSchema } from '../src/shared/generated-file-contracts';

test('accepts a safe downloadable text file and defaults its MIME type', () => {
  const file = generatedFileInputSchema.parse({
    filename: 'notes.md',
    content: '# Notes\n',
  });

  assert.equal(file.filename, 'notes.md');
  assert.equal(file.content, '# Notes\n');
  assert.equal(file.contentType, 'text/plain');
});

test('rejects unsafe names, binary control characters, and oversized content', () => {
  const base = { filename: 'notes.txt', content: 'hello' };

  assert.equal(
    generatedFileInputSchema.safeParse({
      ...base,
      filename: '..\\outside.txt',
    }).success,
    false,
  );
  assert.equal(
    generatedFileInputSchema.safeParse({ ...base, content: 'bad\u0000text' })
      .success,
    false,
  );
  assert.equal(
    generatedFileInputSchema.safeParse({
      ...base,
      content: 'x'.repeat(16_001),
    }).success,
    false,
  );
});
