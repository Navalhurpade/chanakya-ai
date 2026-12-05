import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  skillIdSchema,
  skillListResultSchema,
  skillRecordSchema,
  type SkillRecord,
} from '../shared/skill-contracts';
import type { AvailableSkill, LoadedSkill } from '../shared/tools-contracts';
import { SkillValidationError, validateSkillPackage } from './skill-validator';

const manifestVersion = 1;
const manifestSchema = z
  .object({
    version: z.literal(manifestVersion),
    skills: z.array(skillRecordSchema).max(500),
  })
  .superRefine(({ skills }, context) => {
    const ids = new Set<string>();
    for (const skill of skills) {
      if (skill.installationPath !== skill.id) {
        context.addIssue({
          code: 'custom',
          message: 'A skill installation path must match its ID.',
        });
      }
      if (ids.has(skill.id)) {
        context.addIssue({
          code: 'custom',
          message: 'Skill IDs in the manifest must be unique.',
        });
      }
      ids.add(skill.id);
    }
  });

type Manifest = z.infer<typeof manifestSchema>;

const emptyManifest = (): Manifest => ({
  version: manifestVersion,
  skills: [],
});

function isMissingFile(error: unknown) {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ENOENT'
  );
}

function safeChildPath(root: string, relativePath: string) {
  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, relativePath);
  const relative = path.relative(resolvedRoot, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('The skill path is outside the approved skills directory.');
  }
  return target;
}

function timestampForDirectory(stat: { birthtime: Date; mtime: Date }) {
  const timestamp = stat.birthtime.getTime() > 0 ? stat.birthtime : stat.mtime;
  return timestamp.toISOString();
}

export class SkillStore {
  readonly userSkillsDirectory: string;
  readonly manifestPath: string;
  private readonly builtinSkillsDirectory: string;
  private operationQueue: Promise<void> = Promise.resolve();

  constructor(builtinSkillsDirectory: string, userDataDirectory: string) {
    this.builtinSkillsDirectory = path.resolve(builtinSkillsDirectory);
    this.userSkillsDirectory = path.resolve(userDataDirectory, 'skills');
    this.manifestPath = path.resolve(userDataDirectory, 'skills-manifest.json');
  }

  async list(): Promise<SkillRecord[]> {
    return this.withLock(async () => this.listUnlocked());
  }

  async listEnabledSkills(): Promise<AvailableSkill[]> {
    return (await this.list())
      .filter((skill) => skill.enabled && skill.validationStatus === 'valid')
      .map(({ id, name, description }) => ({ id, name, description }));
  }

  async loadEnabledSkill(id: string): Promise<LoadedSkill> {
    const skillId = skillIdSchema.parse(id);
    return this.withLock(async () => {
      const skill = (await this.listUnlocked()).find(
        (item) => item.id === skillId,
      );
      if (!skill) throw new Error(`Skill "${skillId}" was not found.`);
      if (!skill.enabled || skill.validationStatus !== 'valid') {
        throw new Error(`Skill "${skillId}" is not enabled and valid.`);
      }

      const skillsDirectory =
        skill.source === 'builtin'
          ? this.builtinSkillsDirectory
          : this.userSkillsDirectory;
      const packageDirectory = safeChildPath(
        skillsDirectory,
        skill.installationPath,
      );
      await validateSkillPackage(packageDirectory, skill.id);
      const instructions = await fs.readFile(
        path.join(packageDirectory, 'SKILL.md'),
        'utf8',
      );
      const scriptsDirectory = path.join(packageDirectory, 'scripts');
      const scripts = await this.listScripts(
        scriptsDirectory,
        packageDirectory,
      );

      return {
        id: skill.id,
        name: skill.name,
        description: skill.description,
        instructions: instructions.slice(0, 40_000),
        scripts: scripts.slice(0, 100),
      };
    });
  }

  async installPackage(sourceDirectory: string): Promise<SkillRecord> {
    return this.withLock(async () => {
      const packageMetadata = await validateSkillPackage(sourceDirectory);
      const currentSkills = await this.listUnlocked();
      if (currentSkills.some((skill) => skill.id === packageMetadata.id)) {
        throw new Error(
          `A skill with ID "${packageMetadata.id}" is already installed.`,
        );
      }

      await fs.mkdir(this.userSkillsDirectory, { recursive: true });
      const target = safeChildPath(
        this.userSkillsDirectory,
        packageMetadata.id,
      );
      try {
        await fs.lstat(target);
        throw new Error(
          `A file or directory already exists for skill "${packageMetadata.id}".`,
        );
      } catch (error) {
        if (!isMissingFile(error)) throw error;
      }

      const stagingDirectory = safeChildPath(
        this.userSkillsDirectory,
        `.staging-${randomUUID()}`,
      );
      let installed = false;
      try {
        await fs.cp(sourceDirectory, stagingDirectory, {
          recursive: true,
          errorOnExist: true,
          force: false,
          dereference: false,
        });
        const copiedMetadata = await validateSkillPackage(
          stagingDirectory,
          packageMetadata.id,
        );
        await fs.rename(stagingDirectory, target);
        installed = true;

        const record = skillRecordSchema.parse({
          ...copiedMetadata,
          source: 'user',
          installationPath: packageMetadata.id,
          enabled: true,
          installedAt: new Date().toISOString(),
          validationStatus: 'valid',
        });
        const manifest = await this.readManifest();
        await this.writeManifest({
          version: manifestVersion,
          skills: [
            ...manifest.skills.filter(
              (skill) => skill.source !== 'user' || skill.id !== record.id,
            ),
            record,
          ],
        });
        return record;
      } catch (error) {
        await fs.rm(stagingDirectory, { recursive: true, force: true });
        if (installed) {
          await fs.rm(target, { recursive: true, force: true });
        }
        throw error;
      }
    });
  }

  async setEnabled(id: string, enabled: boolean): Promise<SkillRecord> {
    const skillId = skillIdSchema.parse(id);
    return this.withLock(async () => {
      const skills = await this.listUnlocked();
      const existing = skills.find((skill) => skill.id === skillId);
      if (!existing) throw new Error(`Skill "${skillId}" was not found.`);
      if (existing.validationStatus !== 'valid') {
        throw new Error(
          `Skill "${skillId}" is not valid and cannot be enabled.`,
        );
      }

      const updated = skillRecordSchema.parse({ ...existing, enabled });
      const manifest = await this.readManifest();
      await this.writeManifest({
        version: manifestVersion,
        skills: manifest.skills.map((skill) =>
          skill.id === skillId ? updated : skill,
        ),
      });
      return updated;
    });
  }

  async uninstall(id: string): Promise<void> {
    const skillId = skillIdSchema.parse(id);
    await this.withLock(async () => {
      const skills = await this.listUnlocked();
      const existing = skills.find((skill) => skill.id === skillId);
      if (!existing) throw new Error(`Skill "${skillId}" was not found.`);
      if (existing.source === 'builtin') {
        throw new Error('Built-in skills cannot be uninstalled.');
      }

      const installedPath = safeChildPath(
        this.userSkillsDirectory,
        existing.installationPath,
      );
      const removedPath = safeChildPath(
        this.userSkillsDirectory,
        `.removing-${randomUUID()}`,
      );
      let moved = false;
      try {
        await fs.rename(installedPath, removedPath);
        moved = true;
      } catch (error) {
        if (!isMissingFile(error)) throw error;
      }

      try {
        const manifest = await this.readManifest();
        await this.writeManifest({
          version: manifestVersion,
          skills: manifest.skills.filter((skill) => skill.id !== skillId),
        });
      } catch (error) {
        if (moved) await fs.rename(removedPath, installedPath);
        throw error;
      }

      if (moved) await fs.rm(removedPath, { recursive: true, force: true });
    });
  }

  private async withLock<T>(operation: () => Promise<T>): Promise<T> {
    const previousOperation = this.operationQueue;
    let release: () => void = () => undefined;
    this.operationQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previousOperation;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private async listScripts(
    directory: string,
    packageDirectory: string,
  ): Promise<string[]> {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (isMissingFile(error)) return [];
      throw error;
    }

    const scripts: string[] = [];
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const entryPath = safeChildPath(
        packageDirectory,
        path.relative(packageDirectory, path.join(directory, entry.name)),
      );
      if (entry.isDirectory()) {
        scripts.push(...(await this.listScripts(entryPath, packageDirectory)));
      } else if (entry.isFile()) {
        scripts.push(entryPath);
      }
    }
    return scripts;
  }

  private async listUnlocked(): Promise<SkillRecord[]> {
    const manifest = await this.readManifest();
    const existing = new Map(manifest.skills.map((skill) => [skill.id, skill]));
    const builtinSkills = await this.discoverDirectory(
      this.builtinSkillsDirectory,
      'builtin',
      existing,
    );
    const discoveredUserSkills = await this.discoverDirectory(
      this.userSkillsDirectory,
      'user',
      existing,
    );
    const discoveredUserIds = new Set(
      discoveredUserSkills.map((skill) => skill.id),
    );
    const missingUserSkills = await Promise.all(
      manifest.skills
        .filter(
          (skill) =>
            skill.source === 'user' && !discoveredUserIds.has(skill.id),
        )
        .map((skill) => this.refreshRecord(skill)),
    );
    const userSkills = [...discoveredUserSkills, ...missingUserSkills];

    const builtInIds = new Set(builtinSkills.map((skill) => skill.id));
    const uniqueUserSkills = userSkills.filter(
      (skill) => !builtInIds.has(skill.id),
    );
    const skills = skillListResultSchema.parse(
      [...builtinSkills, ...uniqueUserSkills].sort((a, b) =>
        a.id.localeCompare(b.id),
      ),
    );
    await this.writeManifest({
      version: manifestVersion,
      skills,
    });
    return skills;
  }

  private async discoverDirectory(
    directory: string,
    source: SkillRecord['source'],
    existing: Map<string, SkillRecord>,
  ): Promise<SkillRecord[]> {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (isMissingFile(error)) return [];
      throw error;
    }

    const skills: SkillRecord[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const idResult = skillIdSchema.safeParse(entry.name);
      if (!idResult.success) continue;

      const packagePath = safeChildPath(directory, entry.name);
      const previous = existing.get(idResult.data);
      const installedAt =
        previous?.installedAt ??
        timestampForDirectory(await fs.stat(packagePath));
      try {
        const metadata = await validateSkillPackage(packagePath, idResult.data);
        skills.push(
          skillRecordSchema.parse({
            ...metadata,
            source,
            installationPath: idResult.data,
            enabled: previous?.enabled ?? true,
            installedAt,
            validationStatus: 'valid',
          }),
        );
      } catch (error) {
        if (!(error instanceof SkillValidationError)) throw error;
        skills.push(
          skillRecordSchema.parse({
            id: idResult.data,
            name: previous?.name ?? idResult.data,
            description: previous?.description ?? '',
            version: previous?.version ?? '1.0.0',
            source,
            installationPath: idResult.data,
            enabled: previous?.enabled ?? false,
            installedAt,
            validationStatus: 'invalid',
          }),
        );
      }
    }
    return skills;
  }

  private async refreshRecord(record: SkillRecord): Promise<SkillRecord> {
    const packagePath = safeChildPath(
      this.userSkillsDirectory,
      record.installationPath,
    );
    try {
      const metadata = await validateSkillPackage(packagePath, record.id);
      return skillRecordSchema.parse({
        ...record,
        ...metadata,
        validationStatus: 'valid',
      });
    } catch (error) {
      if (isMissingFile(error)) {
        return skillRecordSchema.parse({
          ...record,
          validationStatus: 'missing',
          enabled: false,
        });
      }
      if (error instanceof SkillValidationError) {
        return skillRecordSchema.parse({
          ...record,
          validationStatus: 'invalid',
          enabled: false,
        });
      }
      throw error;
    }
  }

  private async readManifest(): Promise<Manifest> {
    let serialized: string;
    try {
      serialized = await fs.readFile(this.manifestPath, 'utf8');
    } catch (error) {
      if (isMissingFile(error)) return emptyManifest();
      throw error;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(serialized);
    } catch (error) {
      if (error instanceof SyntaxError) return emptyManifest();
      throw error;
    }
    const parsed = manifestSchema.safeParse(raw);
    return parsed.success ? parsed.data : emptyManifest();
  }

  private async writeManifest(manifest: Manifest): Promise<void> {
    const serialized = JSON.stringify(manifestSchema.parse(manifest), null, 2);
    const temporaryPath = `${this.manifestPath}.${randomUUID()}.tmp`;
    await fs.mkdir(path.dirname(this.manifestPath), { recursive: true });
    try {
      await fs.writeFile(temporaryPath, serialized, {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600,
      });
      await fs.rename(temporaryPath, this.manifestPath);
    } catch (error) {
      await fs.rm(temporaryPath, { force: true });
      throw error;
    }
  }
}
