// Vérification réelle des optimisations : compression, cache réseau, cache d'index photo.
// Usage : bun scripts/verify-perf.mjs [baseUrl]
import http from 'node:http';
import zlib from 'node:zlib';
import dgram from 'node:dgram';

const base = process.argv[2] || 'http://127.0.0.1:3000';

function rawGet(path, headers = {}) {
  const url = new URL(base + path);
  return new Promise((resolve, reject) => {
    const request = http.request(
      { hostname: url.hostname, port: url.port, path: url.pathname + url.search, method: 'GET', headers },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          const body = Buffer.concat(chunks);
          resolve({
            status: response.statusCode,
            headers: response.headers,
            wireBytes: body.length,
            body,
          });
        });
      },
    );
    request.on('error', reject);
    request.setTimeout(15000, () => request.destroy(new Error('timeout')));
    request.end();
  });
}

async function json(path) {
  const response = await fetch(base + path);
  const body = await response.json();
  return { status: response.status, body };
}

const results = [];
const check = (label, ok, detail) => results.push({ label, ok, detail });

// 1. Métriques présentes
{
  const { status, body } = await json('/api/v1/metrics');
  check('metrics HTTP 200', status === 200, `status=${status}`);
  check('metrics expose les caches', Boolean(body.caches?.network && body.caches?.photoIndex), JSON.stringify(body.caches?.network));
}

// 2. Recherche photo inchangée
const search = await json('/api/v1/photos/search?q=madrid&limit=60');
check(
  'photos q=madrid : total = liste renvoyée',
  search.status === 200 &&
    search.body.total > 0 &&
    search.body.total === search.body.photos?.length &&
    search.body.scanned >= search.body.total,
  `total=${search.body.total} recues=${search.body.photos?.length} scanned=${search.body.scanned}`,
);

// 3. Albums
const albums = await json('/api/v1/photos/albums');
const albumCounts = albums.body.details || [];
const albumTotal = albumCounts.reduce((sum, album) => sum + album.fileCount, 0);
check(
  'albums : somme des albums = total annoncé',
  albums.status === 200 &&
    albums.body.fileCount > 0 &&
    albums.body.fileCount === albumTotal &&
    albumCounts.length >= 1,
  `fileCount=${albums.body.fileCount} details=${JSON.stringify(albumCounts)}`,
);

// 4. Vignette binaire intacte
const first = search.body.photos?.[0];
if (first) {
  const thumb = await rawGet(first.thumbUrl);
  check(
    'vignette JPEG servie',
    thumb.status === 200 && thumb.headers['content-type']?.includes('image/jpeg') && thumb.body[0] === 0xff && thumb.body[1] === 0xd8,
    `${thumb.wireBytes} octets, content-type=${thumb.headers['content-type']}`,
  );
  const full = await rawGet(first.contentUrl);
  check('photo pleine servie', full.status === 200 && full.wireBytes > 100_000, `${full.wireBytes} octets`);
}

// 5. Compression réelle : même route, avec et sans gzip
{
  const identity = await rawGet('/api/v1/photos/search?q=madrid&limit=60', { 'Accept-Encoding': 'identity' });
  const gzip = await rawGet('/api/v1/photos/search?q=madrid&limit=60', { 'Accept-Encoding': 'gzip' });
  const decoded = zlib.gunzipSync(gzip.body).toString('utf8');
  const identityJson = JSON.parse(identity.body.toString('utf8'));
  const decodedJson = JSON.parse(decoded);
  const sameJson =
    decodedJson.total === identityJson.total &&
    JSON.stringify(decodedJson.photos) === JSON.stringify(identityJson.photos);
  const ratio = ((1 - gzip.wireBytes / identity.wireBytes) * 100).toFixed(0);
  check(
    'gzip actif et contenu identique',
    gzip.headers['content-encoding'] === 'gzip' && sameJson && gzip.wireBytes < identity.wireBytes,
    `${identity.wireBytes} -> ${gzip.wireBytes} octets (-${ratio}%)`,
  );
}

// 6. Caches réellement utilisés après quelques requêtes
{
  for (let i = 0; i < 5; i += 1) {
    await json('/api/v1/health');
    await json('/api/v1/photos/search?q=madrid&limit=60');
  }
  const { body } = await json('/api/v1/metrics');
  const network = body.caches.network;
  const photo = body.caches.photoIndex;
  check('cache réseau alimenté', network.cached === true && network.ageMs !== null, `age=${network.ageMs} ms, ttl=${network.ttlMs}`);
  check(
    'cache index photo alimenté',
    photo.entries > 0 && photo.hits > 0,
    `hits=${photo.hits} scans=${photo.scans} checks=${photo.diskChecks} last=${photo.lastScanMs} ms`,
  );
  const health = body.routes.find((route) => route.route.includes('/api/v1/health'));
  const photos = body.routes.find((route) => route.route.includes('/photos/search'));
  check('latence p50 health mesurée', Boolean(health), health ? `${health.p50} ms sur ${health.count} appels` : 'absente');
  check('latence p50 photos mesurée', Boolean(photos), photos ? `${photos.p50} ms sur ${photos.count} appels` : 'absente');
}

// 7. Découverte LAN par UDP : le téléphone demande l'adresse du serveur.
{
  const host = new URL(base).hostname;
  const reply = await new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        /* déjà fermée */
      }
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 3000);
    socket.on('message', (message) => finish(message.toString('utf8')));
    socket.on('error', () => finish(null));
    socket.send(Buffer.from('JARVIS_DISCOVER_V1'), 3001, host, (error) => {
      if (error) finish(null);
    });
  });
  let parsed = null;
  try {
    parsed = reply ? JSON.parse(reply) : null;
  } catch {
    parsed = null;
  }
  check(
    'découverte UDP répond',
    Boolean(parsed?.jarvis && Array.isArray(parsed?.lan) && parsed.lan.length > 0),
    reply ? reply.slice(0, 140) : 'aucune réponse sur udp/3001',
  );
}

console.log(`base=${base}`);for (const result of results) {
  console.log(`${result.ok ? 'OK  ' : 'ECHEC'} ${result.label} — ${result.detail}`);
}
const failures = results.filter((result) => !result.ok).length;
console.log('');
console.log(failures === 0 ? `TOUT VÉRIFIÉ (${results.length} contrôles)` : `${failures} ÉCHEC(S) sur ${results.length}`);
process.exitCode = failures === 0 ? 0 : 1;
