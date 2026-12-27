// Mesure de latence des routes en lecture seule de JARVIS.
// Usage : bun scripts/bench-api.mjs [baseUrl] [requetes]
// Ne touche ni aux fichiers ni aux réglages : uniquement des GET sans effet de bord.

const base = process.argv[2] || 'http://127.0.0.1:3000';
const iterations = Number(process.argv[3] || 40);

const endpoints = [
  ['health', '/api/v1/health'],
  ['endpoints', '/api/v1/endpoints'],
  ['photos/albums', '/api/v1/photos/albums'],
  ['photos/search q=madrid', '/api/v1/photos/search?q=madrid&limit=60'],
  ['photos/trash', '/api/v1/photos/trash'],
  ['notes', '/api/v1/notes?limit=20'],
  ['routines', '/api/v1/routines'],
  ['agenda', '/api/v1/agenda'],
  ['documents', '/api/v1/documents'],
  ['think/stats', '/api/v1/think/stats'],
  ['openapi', '/api/v1/openapi.json'],
];

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

async function one(url) {
  const start = performance.now();
  const response = await fetch(url);
  const body = await response.arrayBuffer();
  const elapsed = performance.now() - start;
  if (!response.ok) throw new Error(`${url} -> HTTP ${response.status}`);
  return { elapsed, bytes: body.byteLength };
}

const results = [];
for (const [label, path] of endpoints) {
  const url = base + path;
  try {
    for (let i = 0; i < 3; i += 1) await one(url);
    const samples = [];
    let bytes = 0;
    for (let i = 0; i < iterations; i += 1) {
      const { elapsed, bytes: size } = await one(url);
      samples.push(elapsed);
      bytes = size;
    }
    samples.sort((a, b) => a - b);
    const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
    results.push({
      label,
      p50: percentile(samples, 50),
      p95: percentile(samples, 95),
      max: samples[samples.length - 1],
      mean,
      bytes,
    });
  } catch (error) {
    results.push({ label, error: String(error.message || error) });
  }
}

console.log(`base=${base} iterations=${iterations}`);
console.log('');
const header = ['route', 'p50 ms', 'p95 ms', 'max ms', 'moy ms', 'octets'];
console.log(header.join('\t'));
for (const row of results) {
  if (row.error) {
    console.log(`${row.label}\tERREUR\t${row.error}`);
    continue;
  }
  console.log(
    [
      row.label,
      row.p50.toFixed(1),
      row.p95.toFixed(1),
      row.max.toFixed(1),
      row.mean.toFixed(1),
      String(row.bytes),
    ].join('\t'),
  );
}

// Rafale : 20 requêtes simultanées, pour voir le débit et la tenue.
for (const [label, path] of [
  ['health', '/api/v1/health'],
  ['photos/search q=madrid', '/api/v1/photos/search?q=madrid&limit=60'],
]) {
  const start = performance.now();
  const burst = await Promise.all(Array.from({ length: 20 }, () => one(base + path)));
  const total = performance.now() - start;
  const sorted = burst.map((item) => item.elapsed).sort((a, b) => a - b);
  console.log('');
  console.log(
    `rafale 20x ${label}: total ${total.toFixed(0)} ms, p50 ${percentile(sorted, 50).toFixed(1)} ms, p95 ${percentile(sorted, 95).toFixed(1)} ms`,
  );
}
