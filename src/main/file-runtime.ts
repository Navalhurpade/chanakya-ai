import * as fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type {
  ToolExecutionContext,
  ToolExecutionResult,
  ToolInvocation,
} from '../shared/tools-contracts';
import {
  editFileToolInputSchema,
  editFileToolOutputSchema,
  listFilesToolInputSchema,
  listFilesToolOutputSchema,
  readFileToolInputSchema,
  readFileToolOutputSchema,
  writeFileToolInputSchema,
  writeFileToolOutputSchema,
} from '../ai/tools/file.tool';

const DEFAULT_READ_LINE_COUNT = 200;
const MAX_READ_LINE_LENGTH = 10_000;
const MAX_EDIT_FILE_BYTES = 10_000_000;
const MAX_WRITE_FILE_BYTES = 32_000;
const CONFIG_FILE_EXTENSIONS = new Set([
  '.conf',
  '.ini',
  '.json',
  '.jsonc',
  '.properties',
  '.toml',
  '.xml',
  '.yaml',
  '.yml',
]);

export async function executeFileTool(
  invocation: ToolInvocation,
  context: ToolExecutionContext,
): Promise<ToolExecutionResult> {
  switch (invocation.name) {
    case 'list_files':
      return listFiles(invocation, context);
    case 'read_file':
      return readFile(invocation, context);
    case 'edit_file':
      return editFile(invocation, context);
    case 'write_file':
      return writeFile(invocation, context);
    default:
      throw new Error(`Unexpected file tool name: ${invocation.name}`);
  }
}

async function listFiles(
  invocation: ToolInvocation,
  context: ToolExecutionContext,
): Promise<ToolExecutionResult> {
  const input = listFilesToolInputSchema.parse(invocation.input);
  const absolutePath = path.resolve(input.path);
  const rootStat = await fs.promises.stat(absolutePath);
  if (!rootStat.isDirectory()) {
    throw new Error('list_files can only inspect a directory.');
  }
  if (context.signal.aborted) throw new Error('File listing was cancelled.');

  const entries: Array<{
    path: string;
    type: 'file' | 'directory' | 'symlink' | 'other';
  }> = [];
  let truncated = false;

  async function visit(directory: string, depth: number): Promise<void> {
    const children = await fs.promises.readdir(directory, {
      withFileTypes: true,
    });
    children.sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    );

    for (const child of children) {
      if (context.signal.aborted)
        throw new Error('File listing was cancelled.');
      if (entries.length >= input.max_entries) {
        truncated = true;
        return;
      }

      const childPath = path.join(directory, child.name);
      const type = child.isSymbolicLink()
        ? 'symlink'
        : child.isDirectory()
          ? 'directory'
          : child.isFile()
            ? 'file'
            : 'other';
      entries.push({ path: childPath, type });

      if (type === 'directory' && depth < input.max_depth) {
        await visit(childPath, depth + 1);
        if (truncated) return;
      }
    }
  }

  await visit(absolutePath, 1);
  return {
    output: listFilesToolOutputSchema.parse({
      path: absolutePath,
      entries,
      truncated,
    }),
  };
}

async function readFile(
  invocation: ToolInvocation,
  context: ToolExecutionContext,
): Promise<ToolExecutionResult> {
  const input = readFileToolInputSchema.parse(invocation.input);
  const absolutePath = path.resolve(input.path);
  const startLine = input.start_line ?? 1;
  const endLine = input.end_line ?? startLine + DEFAULT_READ_LINE_COUNT - 1;
  if (endLine - startLine >= 500) {
    throw new Error('A read_file request may return at most 500 lines.');
  }

  const fileStream = fs.createReadStream(absolutePath, { encoding: 'utf8' });
  const lines = createInterface({ input: fileStream, crlfDelay: Infinity });
  const selected: string[] = [];
  let lineNumber = 0;
  let outputLength = 0;
  let truncated = false;

  try {
    for await (const line of lines) {
      if (context.signal.aborted) throw new Error('File read was cancelled.');
      lineNumber += 1;
      if (lineNumber < startLine) continue;
      if (lineNumber > endLine) break;

      const boundedLine =
        line.length > MAX_READ_LINE_LENGTH
          ? `${line.slice(0, MAX_READ_LINE_LENGTH)} [truncated]`
          : line;
      const numberedLine = `${lineNumber}: ${boundedLine}`;
      if (outputLength + numberedLine.length + 1 > 1_000_000) {
        truncated = true;
        break;
      }
      if (boundedLine.length !== line.length) truncated = true;
      selected.push(numberedLine);
      outputLength += numberedLine.length + 1;
    }
  } finally {
    lines.close();
    fileStream.destroy();
  }

  return {
    output: readFileToolOutputSchema.parse({
      path: absolutePath,
      content: selected.join('\n'),
      truncated,
    }),
  };
}

async function editFile(
  invocation: ToolInvocation,
  context: ToolExecutionContext,
): Promise<ToolExecutionResult> {
  const input = editFileToolInputSchema.parse(invocation.input);
  const absolutePath = path.resolve(input.path);
  const stat = await fs.promises.stat(absolutePath);
  if (!stat.isFile())
    throw new Error('edit_file can only modify a regular file.');
  if (stat.size > MAX_EDIT_FILE_BYTES) {
    throw new Error(
      `edit_file cannot modify files larger than ${MAX_EDIT_FILE_BYTES} bytes.`,
    );
  }
  if (context.signal.aborted) throw new Error('File edit was cancelled.');

  const content = await fs.promises.readFile(absolutePath, 'utf8');
  const firstIndex = content.indexOf(input.old_string);
  if (firstIndex < 0) throw new Error('old_string was not found in the file.');
  if (
    content.indexOf(input.old_string, firstIndex + input.old_string.length) >= 0
  ) {
    throw new Error(
      'old_string must match exactly one occurrence in the file.',
    );
  }
  if (context.signal.aborted) throw new Error('File edit was cancelled.');

  const updated = `${content.slice(0, firstIndex)}${input.new_string}${content.slice(firstIndex + input.old_string.length)}`;
  await fs.promises.writeFile(absolutePath, updated, 'utf8');
  return {
    output: editFileToolOutputSchema.parse({
      path: absolutePath,
      replacements: 1,
    }),
  };
}

async function writeFile(
  invocation: ToolInvocation,
  context: ToolExecutionContext,
): Promise<ToolExecutionResult> {
  const input = writeFileToolInputSchema.parse(invocation.input);
  const absolutePath = path.resolve(input.path);
  const contentBytes = Buffer.byteLength(input.content, 'utf8');
  if (contentBytes > MAX_WRITE_FILE_BYTES) {
    throw new Error(
      `write_file content cannot exceed ${MAX_WRITE_FILE_BYTES} bytes.`,
    );
  }
  if (context.signal.aborted) throw new Error('File write was cancelled.');

  let writeFlag: 'wx' | 'w' = 'wx';
  try {
    const stat = await fs.promises.stat(absolutePath);
    if (!stat.isFile())
      throw new Error('write_file can only overwrite a regular file.');
    const fileName = path.basename(absolutePath).toLowerCase();
    const extension = path.extname(fileName);
    if (
      fileName !== '.env' &&
      !fileName.startsWith('.env.') &&
      !CONFIG_FILE_EXTENSIONS.has(extension) &&
      !fileName.includes('.config.') &&
      !fileName.endsWith('.config')
    ) {
      throw new Error(
        'write_file can only overwrite configuration files; use edit_file for other files.',
      );
    }
    if (stat.size > MAX_WRITE_FILE_BYTES) {
      throw new Error(
        `write_file can only overwrite files up to ${MAX_WRITE_FILE_BYTES} bytes.`,
      );
    }
    writeFlag = 'w';
  } catch (error) {
    if (!isFileNotFound(error)) throw error;
  }

  if (context.signal.aborted) throw new Error('File write was cancelled.');
  await fs.promises.writeFile(absolutePath, input.content, {
    encoding: 'utf8',
    flag: writeFlag,
  });
  return {
    output: writeFileToolOutputSchema.parse({
      path: absolutePath,
      bytesWritten: contentBytes,
    }),
  };
}

function isFileNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
