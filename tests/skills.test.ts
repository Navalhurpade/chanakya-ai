import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { SkillStore } from '../src/main/skill-store';
import { validateSkillPackage } from '../src/main/skill-validator';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function createFixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'chanakya-skills-'));
  temporaryDirectories.push(root);
  const userData = path.join(root, 'user-data');
  const builtins = path.join(root, 'resources', 'skills');
  const packages = path.join(root, 'packages');
  await Promise.all([
    mkdir(userData, { recursive: true }),
    mkdir(builtins, { recursive: true }),
    mkdir(packages, { recursive: true }),
  ]);
  return {
    root,
    userData,
    builtins,
    packages,
    store: new SkillStore(builtins, userData),
  };
}

async function createPackage(
  directory: string,
  id: string,
  options: { description?: string; version?: string; skillBody?: string } = {},
) {
  await mkdir(directory, { recursive: true });
  const description = options.description ?? 'A test skill package.';
  const version = options.version ? `version: ${options.version}\n` : '';
  const body =
    options.skillBody ??
    `---\nname: ${id}\ndescription: ${description}\n${version}---\n\n# ${id}\n`;
  await writeFile(path.join(directory, 'SKILL.md'), body, 'utf8');
}

test('validates SKILL.md metadata and rejects malformed packages', async () => {
  const { packages } = await createFixture();
  const validDirectory = path.join(packages, 'writer');
  await createPackage(validDirectory, 'writer', {
    description: 'Writes clear documentation.',
    version: '2.1.0',
  });
  const validated = await validateSkillPackage(validDirectory);
  assert.deepEqual(validated, {
    id: 'writer',
    name: 'writer',
    description: 'Writes clear documentation.',
    version: '2.1.0',
  });

  const missingSkillFile = path.join(packages, 'missing-skill');
  await mkdir(missingSkillFile);
  await assert.rejects(
    validateSkillPackage(missingSkillFile),
    /must contain SKILL\.md/,
  );

  const invalidMetadata = path.join(packages, 'invalid-metadata');
  await createPackage(invalidMetadata, 'invalid-metadata', {
    skillBody: '---\nname: ../outside\ndescription: Invalid name.\n---\n',
  });
  await assert.rejects(
    validateSkillPackage(invalidMetadata),
    /lowercase skill ID/,
  );
});

test('installs package contents intact and persists enabled state across restarts', async () => {
  const { userData, packages, builtins, store } = await createFixture();
  const source = path.join(packages, 'source-folder');
  await createPackage(source, 'documentation');
  await mkdir(path.join(source, 'scripts'));
  await mkdir(path.join(source, 'references'));
  await mkdir(path.join(source, 'assets'));
  await writeFile(path.join(source, 'scripts', 'helper.txt'), 'not executed');
  await writeFile(path.join(source, 'references', 'guide.md'), '# Guide');
  await writeFile(path.join(source, 'assets', 'data.txt'), 'asset');

  const installed = await store.installPackage(source);
  assert.equal(installed.id, 'documentation');
  assert.equal(installed.source, 'user');
  assert.equal(installed.enabled, true);
  assert.equal(installed.installationPath, 'documentation');
  assert.equal(
    await readFile(
      path.join(userData, 'skills', 'documentation', 'scripts', 'helper.txt'),
      'utf8',
    ),
    'not executed',
  );

  await store.setEnabled('documentation', false);
  const restartedStore = new SkillStore(builtins, userData);
  const discovered = await restartedStore.list();
  assert.equal(discovered.length, 1);
  assert.equal(discovered[0].enabled, false);
  assert.equal(discovered[0].validationStatus, 'valid');
  assert.equal(
    JSON.parse(
      await readFile(path.join(userData, 'skills-manifest.json'), 'utf8'),
    ).version,
    1,
  );
});

test('discovers and toggles built-ins without permitting uninstall', async () => {
  const { builtins, store } = await createFixture();
  await createPackage(
    path.join(builtins, 'built-in-helper'),
    'built-in-helper',
  );

  const [builtin] = await store.list();
  assert.equal(builtin.source, 'builtin');
  assert.equal(builtin.enabled, true);
  assert.equal(builtin.installationPath, 'built-in-helper');
  assert.equal(
    (await store.setEnabled('built-in-helper', false)).enabled,
    false,
  );
  await assert.rejects(
    store.uninstall('built-in-helper'),
    /Built-in skills cannot be uninstalled/,
  );
  assert.equal(
    await readFile(
      path.join(builtins, 'built-in-helper', 'SKILL.md'),
      'utf8',
    ).then((contents) => contents.includes('name: built-in-helper')),
    true,
  );
});

test('exposes enabled skills and their scripts to the agent only when loaded', async () => {
  const { userData, packages, store } = await createFixture();
  const source = path.join(packages, 'writer');
  await createPackage(source, 'writer', {
    description: 'Creates documents.',
  });
  await mkdir(path.join(source, 'scripts'));
  await writeFile(path.join(source, 'scripts', 'build-doc.py'), 'print("ok")');
  await store.installPackage(source);

  assert.deepEqual(await store.listEnabledSkills(), [
    {
      id: 'writer',
      name: 'writer',
      description: 'Creates documents.',
    },
  ]);
  const loaded = await store.loadEnabledSkill('writer');
  assert.match(loaded.instructions, /# writer/);
  assert.deepEqual(loaded.scripts, [
    path.join(userData, 'skills', 'writer', 'scripts', 'build-doc.py'),
  ]);

  await store.setEnabled('writer', false);
  assert.deepEqual(await store.listEnabledSkills(), []);
  await assert.rejects(
    store.loadEnabledSkill('writer'),
    /not enabled and valid/,
  );
});

test('rejects duplicate IDs, invalid packages, and traversal IDs', async () => {
  const { packages, store } = await createFixture();
  const first = path.join(packages, 'first');
  const duplicate = path.join(packages, 'second');
  const invalid = path.join(packages, 'invalid');
  await createPackage(first, 'same-id');
  await createPackage(duplicate, 'same-id');
  await mkdir(invalid);

  await store.installPackage(first);
  await assert.rejects(store.installPackage(duplicate), /already installed/);
  await assert.rejects(store.installPackage(invalid), /must contain SKILL\.md/);
  await assert.rejects(store.setEnabled('../outside', true));
  await assert.rejects(store.uninstall('..'));
  assert.equal((await store.list()).length, 1);
});

test('recovers user packages from malformed and outdated manifests', async () => {
  const { userData, packages, builtins, store } = await createFixture();
  const source = path.join(packages, 'recoverable');
  await createPackage(source, 'recoverable');
  await store.installPackage(source);

  const manifestPath = path.join(userData, 'skills-manifest.json');
  for (const contents of [
    '{broken json',
    JSON.stringify({ version: 99, skills: [] }),
  ]) {
    await writeFile(manifestPath, contents, 'utf8');
    const recovered = await new SkillStore(builtins, userData).list();
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].id, 'recoverable');
    assert.equal(recovered[0].validationStatus, 'valid');
    assert.equal(JSON.parse(await readFile(manifestPath, 'utf8')).version, 1);
  }
});

test('discovers valid package directories absent from the manifest', async () => {
  const { userData, builtins, store } = await createFixture();
  const orphanedPackage = path.join(userData, 'skills', 'recovered-skill');
  await createPackage(orphanedPackage, 'recovered-skill');

  const discovered = await store.list();
  assert.equal(discovered.length, 1);
  assert.equal(discovered[0].id, 'recovered-skill');
  assert.equal(discovered[0].source, 'user');
  assert.equal((await new SkillStore(builtins, userData).list()).length, 1);
});

test('uninstalls user packages and reports missing package files', async () => {
  const { userData, packages, builtins, store } = await createFixture();
  const source = path.join(packages, 'removable');
  await createPackage(source, 'removable');
  await store.installPackage(source);

  await rm(path.join(userData, 'skills', 'removable', 'SKILL.md'));
  const [missing] = await store.list();
  assert.equal(missing.validationStatus, 'invalid');
  await store.uninstall('removable');
  assert.deepEqual(await new SkillStore(builtins, userData).list(), []);
});
