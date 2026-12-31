#!/usr/bin/env node
/**
 * Build reproductible du serveur JARVIS (server.ts → bundle CommonJS autonome).
 * Usage : node scripts/build-server.mjs [chemin-de-sortie]
 * Par défaut : dist-server/server.full.cjs
 *
 * « vite » est laissé externe : il n'est importé dynamiquement que si dist/index.html
 * est absent ; le bundle reste ainsi autonome sur le serveur Debian où vite n'est pas installé.
 */
import { build } from 'esbuild';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outfile = path.resolve(root, process.argv[2] || path.join('dist-server', 'server.full.cjs'));

fs.mkdirSync(path.dirname(outfile), { recursive: true });
const startedAt = Date.now();
await build({
  absWorkingDir: root,
  entryPoints: [path.join(root, 'server.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile,
  external: ['vite'],
  logLevel: 'warning',
  legalComments: 'none',
});
const stat = fs.statSync(outfile);
console.log(`[build-server] ${path.relative(root, outfile)} — ${stat.size} octets en ${Date.now() - startedAt} ms`);
