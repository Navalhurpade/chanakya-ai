import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { skillIdSchema, type SkillRecord } from '../shared/skill-contracts';

const skillVersionSchema = /^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/;

export class SkillValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SkillValidationError';
  }
}

export type ValidatedSkillPackage = Pick<
  SkillRecord,
  'id' | 'name' | 'description' | 'version'
>;

function parseMetadata(frontmatter: string) {
  const fields = new Map<string, string>();
  const lines = frontmatter.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const match = /^([A-Za-z][A-Za-z0-9_-]*):(?:[ \t]*(.*))?$/.exec(
      lines[index],
    );
    if (!match) continue;

    const [, key, rawValue = ''] = match;
    if (fields.has(key)) {
      throw new SkillValidationError(`SKILL.md has duplicate "${key}" fields.`);
    }

    if (key === 'description' && /^(?:[>|])[-+]?$/.test(rawValue.trim())) {
      const content = [];
      while (
        index + 1 < lines.length &&
        (/^[ \t]+\S/.test(lines[index + 1]) || !lines[index + 1].trim())
      ) {
        index += 1;
        if (lines[index].trim()) content.push(lines[index].trim());
      }
      fields.set(key, content.join(' '));
      continue;
    }

    fields.set(key, parseScalar(rawValue.trim(), key));
  }

  return fields;
}

function parseScalar(value: string, key: string) {
  if (!value) return '';
  if (value.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === 'string') return parsed;
    } catch {
      throw new SkillValidationError(`SKILL.md has invalid "${key}" metadata.`);
    }
    throw new SkillValidationError(`SKILL.md has invalid "${key}" metadata.`);
  }
  if (value.startsWith("'")) {
    if (!value.endsWith("'") || value.length < 2) {
      throw new SkillValidationError(`SKILL.md has invalid "${key}" metadata.`);
    }
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

async function assertNoSymlinks(directory: string): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    const stat = await lstat(entryPath);
    if (stat.isSymbolicLink()) {
      throw new SkillValidationError('Skill packages cannot contain symlinks.');
    }
    if (stat.isDirectory()) {
      await assertNoSymlinks(entryPath);
    } else if (!stat.isFile()) {
      throw new SkillValidationError(
        'Skill packages may contain only regular files and directories.',
      );
    }
  }
}

export async function validateSkillPackage(
  directory: string,
  expectedId?: string,
): Promise<ValidatedSkillPackage> {
  const packageStat = await lstat(directory);
  if (!packageStat.isDirectory() || packageStat.isSymbolicLink()) {
    throw new SkillValidationError('A skill package must be a directory.');
  }

  await assertNoSymlinks(directory);
  const skillFile = path.join(directory, 'SKILL.md');
  let skillFileStat;
  try {
    skillFileStat = await lstat(skillFile);
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      throw new SkillValidationError('A skill package must contain SKILL.md.');
    }
    throw error;
  }
  if (!skillFileStat.isFile() || skillFileStat.isSymbolicLink()) {
    throw new SkillValidationError('SKILL.md must be a regular file.');
  }

  for (const optionalDirectory of ['scripts', 'references', 'assets']) {
    const optionalPath = path.join(directory, optionalDirectory);
    try {
      const stat = await lstat(optionalPath);
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw new SkillValidationError(
          `"${optionalDirectory}" must be a directory when present.`,
        );
      }
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        continue;
      }
      throw error;
    }
  }

  const content = await readFile(skillFile, 'utf8');
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (!frontmatter) {
    throw new SkillValidationError(
      'SKILL.md must begin with YAML frontmatter.',
    );
  }

  const fields = parseMetadata(frontmatter[1]);
  const name = fields.get('name')?.trim() ?? '';
  const description = fields.get('description')?.trim() ?? '';
  const version = fields.get('version')?.trim() || '1.0.0';
  const idResult = skillIdSchema.safeParse(name);
  if (!idResult.success) {
    throw new SkillValidationError(
      'SKILL.md name must be a lowercase skill ID using letters, numbers, and hyphens.',
    );
  }
  if (expectedId !== undefined && idResult.data !== expectedId) {
    throw new SkillValidationError(
      'The SKILL.md name must match the skill package directory.',
    );
  }
  if (!description || description.length > 1_024) {
    throw new SkillValidationError(
      'SKILL.md description must contain 1 to 1024 characters.',
    );
  }
  if (!skillVersionSchema.test(version)) {
    throw new SkillValidationError('SKILL.md version metadata is invalid.');
  }

  return { id: idResult.data, name, description, version };
}
