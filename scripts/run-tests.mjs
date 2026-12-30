#!/usr/bin/env node
/**
 * Lance les tests automatisés (dossier tests/**\/*.test.ts) avec node:test, sans
 * nouvelle dépendance : chaque fichier est compilé par esbuild dans un cache local
 * (node_modules/.cache/jarvis-agent-tests) puis exécuté par `node --test`.
 */
import { build } from 'esbuild';
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testsDir = path.join(root, 'tests');
const cacheDir = path.join(root, 'node_modules', '.cache', 'jarvis-agent-tests');

function listTests(dir) {
  if (!fs.existsSync(dir)) return [];
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...listTests(full));
    else if (entry.isFile() && /\.test\.(ts|mjs|js)$/.test(entry.name)) found.push(full);
  }
  return found.sort();
}

const tests = listTests(testsDir);
if (!tests.length) {
  console.error('[tests] Aucun fichier de test trouvé dans tests/.');
  process.exit(1);
}

fs.rmSync(cacheDir, { recursive: true, force: true });
fs.mkdirSync(cacheDir, { recursive: true });

const filterArg = process.argv[2];
const selected = filterArg ? tests.filter((file) => file.toLowerCase().includes(filterArg.toLowerCase())) : tests;
const outputs = [];
for (const file of selected) {
  const rel = path.relative(testsDir, file).replace(/[\\/]/g, '__').replace(/\.(ts|mjs|js)$/, '.cjs');
  const outfile = path.join(cacheDir, rel);
  await build({
    absWorkingDir: root,
    entryPoints: [file],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile,
    packages: 'external',
    logLevel: 'warning',
  });
  outputs.push(outfile);
}

const result = spawnSync(process.execPath, ['--test', ...outputs], { cwd: root, stdio: 'inherit' });
process.exit(result.status === null ? 1 : result.status);
