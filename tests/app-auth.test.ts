import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import {
  createAppAccessMiddleware,
  isLoopbackIp,
  isSignableAppPath,
  signAppPath,
  verifyAppSignature,
  type AppAccessConfig,
} from '../server-platform/app-auth';

const ADMIN = 'admin-key-0123456789abcdef';
const OPERATOR = 'operator-key-0123456789abcdef';
const VIEWER = 'viewer-key-0123456789abcdef';
const APP_KEY = 'app-key-0123456789abcdef0123456789abcdef';
const PUBLIC_PATHS = new Set(['/api/v1', '/api/v1/health', '/api/health', '/api/v1/endpoints']);
const NOW = 1_800_000_000;

interface BuiltApp {
  base: string;
  close: () => Promise<void>;
}

async function buildTestApp(overrides: Partial<AppAccessConfig> = {}, fixedIp = '192.168.1.50'): Promise<BuiltApp> {
  const app = express();
  const config: AppAccessConfig = {
    adminKey: ADMIN,
    operatorKey: OPERATOR,
    viewerKey: VIEWER,
    appKey: APP_KEY,
    appGate: true,
    authScope: 'agents',
    publicPaths: PUBLIC_PATHS,
    linkTtlSeconds: 3600,
    nowSeconds: () => NOW,
    clientIp: () => fixedIp,
    ...overrides,
  };
  app.use(createAppAccessMiddleware(config));
  const echo = (req: express.Request, res: express.Response) => {
    res.json({
      success: true,
      role: (req as any).jarvisRole ?? null,
      appClient: Boolean((req as any).jarvisAppClient),
    });
  };
  app.all('/api/v1/health', echo);
  app.all('/api/v1', echo);
  app.all('/api/v1/endpoints', echo);
  app.all('/api/v1/agents/webhooks/ag_test', echo);
  app.all('/api/v1/agents', echo);
  app.all('/api/v1/agents/tools', echo);
  app.all('/api/v1/photos', echo);
  app.post('/api/v1/photos', echo);
  app.get('/api/v1/photos/:id/content', echo);
  app.get('/api/v1/vault/items/:id/content', echo);
  app.post('/api/v1/vault/items/:id/content', echo);
  app.all('/api/v1/emails', echo);
  app.all('/api/v1/documents/doc1/content', echo);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as any;
  return {
    base: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function call(base: string, method: string, pathname: string, key?: string) {
  const headers: Record<string, string> = {};
  if (key) headers['X-Jarvis-Key'] = key;
  const res = await fetch(base + pathname, { method, headers });
  const data: any = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

test('app-auth : signature d’URL — valide, altérée, expirée, chemin non autorisé', () => {
  const path = '/api/v1/vault/items/abc-123/content';
  assert.equal(isSignableAppPath(path), true);
  assert.equal(isSignableAppPath('/api/v1/emails'), false);
  assert.equal(isSignableAppPath('/api/v1/vault/items/abc-123'), false);

  const signed = signAppPath(APP_KEY, path, 3600, NOW);
  assert.notEqual(signed, path);
  assert.equal(signed.startsWith(`${path}?`), true);
  const params = new URL(signed, 'http://localhost').searchParams;
  const exp = params.get('exp') || '';
  const sig = params.get('sig') || '';
  assert.equal(verifyAppSignature(APP_KEY, path, exp, sig, NOW), true);
  // Expiration après le TTL (tolérance d’horloge de 60 s incluse).
  assert.equal(verifyAppSignature(APP_KEY, path, exp, sig, NOW + 3660 + 61), false);
  // Signature altérée / autre chemin / autre clé.
  assert.equal(verifyAppSignature(APP_KEY, path, exp, sig.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a')), NOW), false);
  assert.equal(verifyAppSignature(APP_KEY, '/api/v1/vault/items/autre/content', exp, sig, NOW), false);
  assert.equal(verifyAppSignature('autre-cle', path, exp, sig, NOW), false);
  // Date d’expiration absurde refusée même avec une signature correcte.
  const farExpNum = NOW + 30 * 24 * 3600;
  const farSig = crypto
    .createHmac('sha256', APP_KEY)
    .update(`jarvis-app-link-v1\n${path}\n${farExpNum}`)
    .digest('hex');
  assert.equal(verifyAppSignature(APP_KEY, path, String(farExpNum), farSig, NOW), false);

  // Un chemin non signable n’est jamais transformé.
  assert.equal(signAppPath(APP_KEY, '/api/v1/emails', 3600, NOW), '/api/v1/emails');
});

test('app-auth : détection boucle locale', () => {
  assert.equal(isLoopbackIp('127.0.0.1'), true);
  assert.equal(isLoopbackIp('127.0.0.42'), true);
  assert.equal(isLoopbackIp('::1'), true);
  assert.equal(isLoopbackIp('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackIp('192.168.1.50'), false);
  assert.equal(isLoopbackIp('100.64.0.10'), false);
  assert.equal(isLoopbackIp(''), false);
});

test('app-auth : portail APK — réseau sans clé refusé, clé APK acceptée hors agents, agents protégés', async () => {
  const { base, close } = await buildTestApp();
  try {
    const anon = await call(base, 'GET', '/api/v1/photos');
    assert.equal(anon.status, 401);
    assert.equal(anon.data.code, 'app_required');

    const bad = await call(base, 'GET', '/api/v1/photos', 'mauvaise-cle');
    assert.equal(bad.status, 401);
    assert.equal(bad.data.code, 'app_required');

    const app = await call(base, 'GET', '/api/v1/photos', APP_KEY);
    assert.equal(app.status, 200);
    assert.equal(app.data.appClient, true);
    assert.equal(app.data.role, null);

    const appPost = await call(base, 'POST', '/api/v1/photos', APP_KEY);
    assert.equal(appPost.status, 200);
    assert.equal(appPost.data.appClient, true);

    const admin = await call(base, 'GET', '/api/v1/photos', ADMIN);
    assert.equal(admin.status, 200);
    assert.equal(admin.data.role, 'admin');
    assert.equal(admin.data.appClient, false);

    const viewer = await call(base, 'GET', '/api/v1/agents/tools', VIEWER);
    assert.equal(viewer.status, 200);
    assert.equal(viewer.data.role, 'viewer');

    // La clé APK n’ouvre jamais la plateforme d’agents.
    const appAgents = await call(base, 'GET', '/api/v1/agents/tools', APP_KEY);
    assert.equal(appAgents.status, 403);
    assert.equal(appAgents.data.code, 'forbidden');

    // Routes publiques et webhooks signés (route dédiée) restent ouverts.
    assert.equal((await call(base, 'GET', '/api/v1/health')).status, 200);
    assert.equal((await call(base, 'GET', '/api/v1/endpoints')).status, 200);
    assert.equal((await call(base, 'POST', '/api/v1/agents/webhooks/ag_test')).status, 200);

    // Agents sans clé sur le réseau : refusés.
    const anonAgents = await call(base, 'GET', '/api/v1/agents');
    assert.equal(anonAgents.status, 401);
    assert.equal(anonAgents.data.code, 'app_required');
  } finally {
    await close();
  }
});

test('app-auth : liens signés — GET de contenu uniquement, pas de POST ni de route JSON', async () => {
  const { base, close } = await buildTestApp();
  try {
    const signedVault = signAppPath(APP_KEY, '/api/v1/vault/items/abc/content', 600, NOW);
    const ok = await call(base, 'GET', signedVault);
    assert.equal(ok.status, 200);
    assert.equal(ok.data.appClient, true);

    const signedDoc = signAppPath(APP_KEY, '/api/v1/documents/doc1/content', 600, NOW);
    assert.equal((await call(base, 'GET', signedDoc)).status, 200);

    // Une signature valide n’autorise jamais un POST.
    const post = await call(base, 'POST', signedVault);
    assert.equal(post.status, 401);
    assert.equal(post.data.code, 'app_required');

    // Signature expirée.
    const expired = signAppPath(APP_KEY, '/api/v1/vault/items/abc/content', 30, NOW - 120);
    assert.equal((await call(base, 'GET', expired)).status, 401);

    // Signature valide mais chemin hors liste blanche : jamais acceptée.
    const farParams = new URL(signAppPath(APP_KEY, '/api/v1/photos/p1/content', 600, NOW), 'http://localhost').search;
    const emails = await call(base, 'GET', `/api/v1/emails${farParams}`);
    assert.equal(emails.status, 401);
    assert.equal(emails.data.code, 'app_required');
  } finally {
    await close();
  }
});

test('app-auth : boucle locale — interface PC conservée, agents toujours protégés', async () => {
  const { base, close } = await buildTestApp({}, '127.0.0.1');
  try {
    const localPhotos = await call(base, 'GET', '/api/v1/photos');
    assert.equal(localPhotos.status, 200);
    assert.equal(localPhotos.data.appClient, false);

    const localAgents = await call(base, 'GET', '/api/v1/agents');
    assert.equal(localAgents.status, 401);
    assert.equal(localAgents.data.code, 'api_key_required');

    const localAdmin = await call(base, 'GET', '/api/v1/agents', ADMIN);
    assert.equal(localAdmin.status, 200);
    assert.equal(localAdmin.data.role, 'admin');

    // IPv6 mappée de la boucle locale acceptée aussi.
    const v6 = await buildTestApp({}, '::ffff:127.0.0.1');
    try {
      assert.equal((await call(v6.base, 'GET', '/api/v1/photos')).status, 200);
    } finally {
      await v6.close();
    }
  } finally {
    await close();
  }
});

test('app-auth : portail inactif — comportement historique (LAN non-agent ouvert, agents avec clé)', async () => {
  const { base, close } = await buildTestApp({ appGate: false });
  try {
    const photos = await call(base, 'GET', '/api/v1/photos');
    assert.equal(photos.status, 200);

    const agents = await call(base, 'GET', '/api/v1/agents');
    assert.equal(agents.status, 401);
    assert.equal(agents.data.code, 'api_key_required');

    // Même portail inactif, la clé APK reste valide hors agents et refusée sur agents.
    assert.equal((await call(base, 'GET', '/api/v1/photos', APP_KEY)).status, 200);
    assert.equal((await call(base, 'GET', '/api/v1/agents', APP_KEY)).status, 403);
  } finally {
    await close();
  }
});

test('app-auth : portée all et absence de clés API', async () => {
  const scopeAll = await buildTestApp({ authScope: 'all' }, '127.0.0.1');
  try {
    const localNoKey = await call(scopeAll.base, 'GET', '/api/v1/photos');
    assert.equal(localNoKey.status, 401);
    assert.equal(localNoKey.data.code, 'api_key_required');
    const localApp = await call(scopeAll.base, 'GET', '/api/v1/photos', APP_KEY);
    assert.equal(localApp.status, 200);
  } finally {
    await scopeAll.close();
  }

  const noKeys = await buildTestApp({ adminKey: '', operatorKey: '', viewerKey: '' });
  try {
    // Portail actif sans clé API : le réseau exige quand même la clé APK.
    const lan = await call(noKeys.base, 'GET', '/api/v1/photos');
    assert.equal(lan.status, 401);
    assert.equal(lan.data.code, 'app_required');
    const lanApp = await call(noKeys.base, 'GET', '/api/v1/photos', APP_KEY);
    assert.equal(lanApp.status, 200);
  } finally {
    await noKeys.close();
  }
});
