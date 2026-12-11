#!/usr/bin/env node
// Copies the installable App from build/<name>-<version>.tgz (made by `npm run package`) into the repo root,
// so Cribl can install the App straight from this git repository.
//
// The installer reads package.json, README.md, static/index.html (+ assets), and default/*.yml from the
// repository root. static/ and default/ are generated: edit src/ and config/, never these folders.
// Usage:
//   npm run package        # bumps the version and builds the .tgz
//   npm run sync:package   # refreshes static/ and default/ from that .tgz
//   git add -A && git commit -m "Release x.y.z"
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const GENERATED_DIRS = ['static', 'default'];
const REQUIRED_FILES = ['static/index.html', 'default/policies.yml'];

const root = resolve(import.meta.dirname, '..');
const { name, version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const tgz = join(root, 'build', `${name}-${version}.tgz`);

if (!existsSync(tgz)) {
  console.error(`sync:package: ${tgz} not found. Run \`npm run package\` first.`);
  process.exit(1);
}

const unpacked = mkdtempSync(join(tmpdir(), 'cribl-app-package-'));
try {
  execFileSync('tar', ['-xzf', tgz, '-C', unpacked]);
  const missing = REQUIRED_FILES.filter((file) => !existsSync(join(unpacked, file)));
  if (missing.length > 0) {
    console.error(`sync:package: the package is missing ${missing.join(', ')}.`);
    process.exit(1);
  }
  for (const dir of GENERATED_DIRS) {
    rmSync(join(root, dir), { recursive: true, force: true });
    cpSync(join(unpacked, dir), join(root, dir), { recursive: true });
  }
  console.log(`Synced static/ and default/ from ${name}-${version}.tgz. Commit them together with the version bump.`);
} finally {
  rmSync(unpacked, { recursive: true, force: true });
}
