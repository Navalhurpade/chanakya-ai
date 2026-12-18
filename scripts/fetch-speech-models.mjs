#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const targetRoot = process.env.SPEECH_MODELS_DIR
  ? path.resolve(process.env.SPEECH_MODELS_DIR)
  : path.join(repoRoot, 'resources', 'speech');

const RELEASE_BASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';

const BUNDLES = [
  {
    label: 'Moonshine v2 Base English (int8) speech-to-text',
    targetDir: 'stt',
    archiveRoot: 'sherpa-onnx-moonshine-base-en-quantized-2026-02-27',
    archiveName: 'sherpa-onnx-moonshine-base-en-quantized-2026-02-27.tar.bz2',
    url: `${RELEASE_BASE}/asr-models/sherpa-onnx-moonshine-base-en-quantized-2026-02-27.tar.bz2`,
    files: {
      'decoder_model_merged.ort':
        'd9d7b333af34bc552580576ddcf248a1c6c839e0d3b43b09afb9376ed009899d',
      'encoder_model.ort':
        '7c66495948d0d08ec1af454cd4b5514862ae6511e94712a60e6d83eaec8dc8cf',
      'tokens.txt':
        '2870d843e14c1e187bf1913a521562a63b53933814bd7f2145120468f494a049',
      LICENSE:
        '6148d7574a6554b7379b633cfd4c4fe5840c3f548d13bc83e00b52dc6fa00abd',
    },
  },
  {
    label: 'Kokoro-82M (int8) text-to-speech',
    targetDir: 'tts',
    archiveRoot: 'kokoro-int8-multi-lang-v1_0',
    archiveName: 'kokoro-int8-multi-lang-v1_0.tar.bz2',
    url: `${RELEASE_BASE}/tts-models/kokoro-int8-multi-lang-v1_0.tar.bz2`,
    files: {
      'model.int8.onnx':
        '75635ea3b85a32d00094dcdd61a258aba87c160f7c264c304a7b3ae9d734195e',
      'voices.bin':
        '1c5a5b983d3d50d8586d437a51f3faa2da7919ce76a013c081e65671a3447c29',
      'tokens.txt':
        '6ebb6bb288f20f3ae8d004d3c2ca27697da27c037d75e81a60e2a6a663f95425',
      'lexicon-us-en.txt':
        '7daaab53a181be9885b853a8582bf1838186317e5dadacbcef9c426d6fa0da14',
      'lexicon-gb-en.txt':
        'c4cbb37316f62210dff52718a7afcaae24f50c032cc75ab47ae67b831d1049e7',
      LICENSE:
        'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30',
    },
  },
];

async function sha256File(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

async function isValidFile(filePath, expectedSha256) {
  try {
    if (!(await stat(filePath)).isFile()) return false;
    return (await sha256File(filePath)) === expectedSha256;
  } catch {
    return false;
  }
}

async function downloadArchive(url, destination) {
  const response = await fetch(url, {
    headers: { 'user-agent': 'chanakya-speech-model-fetcher' },
    redirect: 'follow',
  });
  if (!response.ok || !response.body) {
    throw new Error(
      `download failed (${response.status} ${response.statusText}): ${url}`,
    );
  }
  await pipeline(
    Readable.fromWeb(response.body),
    createWriteStream(destination),
  );
}

function extractArchive(archivePath, destination, archiveRoot, fileNames) {
  const result = spawnSync(
    'tar',
    [
      '-xjf',
      archivePath,
      '-C',
      destination,
      ...fileNames.map((fileName) => `${archiveRoot}/${fileName}`),
    ],
    { encoding: 'utf8' },
  );
  if (result.error) {
    throw new Error(`could not run tar: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `tar failed with exit code ${result.status}: ${result.stderr.trim()}`,
    );
  }
}

async function fetchBundle(bundle, workRoot) {
  const targetDir = path.join(targetRoot, bundle.targetDir);
  const missingFiles = [];
  for (const [fileName, expectedSha256] of Object.entries(bundle.files)) {
    const filePath = path.join(targetDir, fileName);
    if (!(await isValidFile(filePath, expectedSha256))) {
      missingFiles.push(fileName);
    }
  }

  if (missingFiles.length === 0) {
    console.log(`[speech-models] ${bundle.label}: already present`);
    return;
  }

  const bundleWorkDir = path.join(workRoot, bundle.targetDir);
  const archivePath = path.join(bundleWorkDir, bundle.archiveName);
  const extractDir = path.join(bundleWorkDir, 'extracted');
  await mkdir(targetDir, { recursive: true });
  await mkdir(extractDir, { recursive: true });

  console.log(
    `[speech-models] ${bundle.label}: downloading ${bundle.archiveName} (missing: ${missingFiles.join(', ')})`,
  );
  await downloadArchive(bundle.url, archivePath);

  const fileNames = Object.keys(bundle.files);
  extractArchive(archivePath, extractDir, bundle.archiveRoot, fileNames);

  for (const [fileName, expectedSha256] of Object.entries(bundle.files)) {
    const extractedPath = path.join(extractDir, bundle.archiveRoot, fileName);
    const actualSha256 = await sha256File(extractedPath);
    if (actualSha256 !== expectedSha256) {
      throw new Error(
        `checksum mismatch for ${bundle.archiveRoot}/${fileName}: expected ${expectedSha256}, got ${actualSha256}`,
      );
    }
    const destination = path.join(targetDir, fileName);
    await rm(destination, { force: true });
    await rename(extractedPath, destination);
  }

  console.log(`[speech-models] ${bundle.label}: ready`);
}

async function main() {
  console.log(
    `[speech-models] checking ${path.relative(repoRoot, targetRoot) || targetRoot}`,
  );
  await mkdir(targetRoot, { recursive: true });
  const workRoot = await mkdtemp(path.join(targetRoot, '.fetch-'));
  try {
    for (const bundle of BUNDLES) {
      await fetchBundle(bundle, workRoot);
    }
  } finally {
    await rm(workRoot, { recursive: true, force: true });
  }
  console.log('[speech-models] all models ready');
}

main().catch((error) => {
  console.error(
    `[speech-models] ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});
