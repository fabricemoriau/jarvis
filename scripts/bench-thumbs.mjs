// Mesure de la génération de vignettes à froid (suppression du cache dérivé uniquement).
// Usage : bun scripts/bench-thumbs.mjs [baseUrl] [nombre] [doublons]
import fs from 'node:fs';
import path from 'node:path';

const base = process.argv[2] || 'http://127.0.0.1:3000';
const count = Number(process.argv[3] || 12);
const duplicates = Number(process.argv[4] || 8);
const vignettes = 'C:/Users/fabri/AndroidStudioProjects/jarvis/data/photos/.vignettes';

const search = await (await fetch(base + '/api/v1/photos/search?q=madrid&limit=60')).json();
const photos = (search.photos || []).slice(0, count);
if (photos.length < count) throw new Error(`pas assez de photos (${photos.length})`);

const targets = photos.map((photo) => ({
  id: photo.id,
  thumb: path.join(vignettes, `${photo.id}-480.jpg`),
  url: base + `/api/v1/photos/${photo.id}/content?size=thumb`,
}));

for (const target of targets) {
  try {
    fs.unlinkSync(target.thumb);
  } catch {}
}

const rss = [];
const sample = setInterval(async () => {
  try {
    const body = await (await fetch(base + '/api/v1/metrics')).json();
    rss.push(body.memoryMb.rss);
  } catch {}
}, 120);

const started = performance.now();
const results = await Promise.all(
  targets.map(async (target) => {
    const t0 = performance.now();
    const response = await fetch(target.url);
    const body = await response.arrayBuffer();
    return { ms: performance.now() - t0, status: response.status, bytes: body.byteLength };
  }),
);
const total = performance.now() - started;
clearInterval(sample);

const sorted = results.map((r) => r.ms).sort((a, b) => a - b);
const p = (q) => sorted[Math.min(sorted.length - 1, Math.ceil((q / 100) * sorted.length) - 1)].toFixed(1);
const peak = rss.length ? Math.max(...rss) : 0;
console.log(
  `${count} vignettes à froid: total ${total.toFixed(0)} ms, p50 ${p(50)} ms, p95 ${p(95)} ms, ` +
    `${results.every((r) => r.status === 200 && r.bytes > 1000) ? 'toutes OK' : 'ECHEC'}, ` +
    `RSS max ${peak} Mo, échantillons=${rss.length}`,
);

// Doublons : la même vignette demandée plusieurs fois en parallèle.
const victim = targets[0];
try {
  fs.unlinkSync(victim.thumb);
} catch {}
const before = (await (await fetch(base + '/api/v1/metrics')).json()).memoryMb.rss;
const t0 = performance.now();
const duplicateResults = await Promise.all(
  Array.from({ length: duplicates }, async () => {
    const response = await fetch(victim.url);
    return (await response.arrayBuffer()).byteLength;
  }),
);
const duplicateTotal = performance.now() - t0;
const after = (await (await fetch(base + '/api/v1/metrics')).json()).memoryMb.rss;
console.log(
  `${duplicates} requêtes simultanées sur la même vignette: ${duplicateTotal.toFixed(0)} ms, ` +
    `${duplicateResults.every((bytes) => bytes > 1000) ? 'toutes OK' : 'ECHEC'}, RSS avant ${before} Mo / après ${after} Mo`,
);

const stats = await (await fetch(base + '/api/v1/metrics')).json();
if (stats.caches?.thumbnails) {
  console.log(`compteurs vignettes: ${JSON.stringify(stats.caches.thumbnails)}`);
}
