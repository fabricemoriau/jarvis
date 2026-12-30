import test from 'node:test';
import assert from 'node:assert/strict';
import { hostMatchesAllowlist, isPrivateAddress, safeFetchText } from '../server-platform/net-guard';

test('isPrivateAddress : bloque boucles, réseaux privés, métadonnées, IPv6 locales', () => {
  for (const ip of [
    '127.0.0.1',
    '10.1.2.3',
    '172.16.5.4',
    '192.168.1.70',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    '::ffff:127.0.0.1',
  ]) {
    assert.equal(isPrivateAddress(ip), true, `${ip} doit être refusée`);
  }
  for (const ip of ['93.184.216.34', '1.1.1.1', '2606:4700:4700::1111']) {
    assert.equal(isPrivateAddress(ip), false, `${ip} doit être publique`);
  }
});

test('hostMatchesAllowlist : exact et sous-domaine uniquement', () => {
  assert.equal(hostMatchesAllowlist('example.com', ['example.com']), true);
  assert.equal(hostMatchesAllowlist('api.example.com', ['*.example.com']), true);
  assert.equal(hostMatchesAllowlist('example.com', ['*.example.com']), false);
  assert.equal(hostMatchesAllowlist('notexample.com', ['example.com']), false);
  assert.equal(hostMatchesAllowlist('evil-example.com', ['*.example.com']), false);
  assert.equal(hostMatchesAllowlist('EXAMPLE.COM', ['example.com']), true);
});

function response(body: string | null, init: { status?: number; headers?: Record<string, string> } = {}) {
  return new Response(body, { status: init.status ?? 200, headers: init.headers });
}

function redirect(status: number, location: string) {
  return new Response(null, { status, headers: { location } });
}

test('safeFetchText : domaine hors liste blanche refusé sans appel réseau', async () => {
  let calls = 0;
  const result = await safeFetchText('https://evil.example.net/data', {
    allowlist: ['example.com'],
    lookup: async () => ['93.184.216.34'],
    fetchImpl: async () => {
      calls += 1;
      return response('ok');
    },
  });
  assert.equal(result.ok, false);
  assert.match(result.error || '', /hors liste blanche/);
  assert.equal(calls, 0);
});

test('safeFetchText : liste blanche vide = tout refusé', async () => {
  const result = await safeFetchText('https://example.com/', { allowlist: [], lookup: async () => ['93.184.216.34'] });
  assert.equal(result.ok, false);
  assert.match(result.error || '', /Aucun domaine autorisé/);
});

test('safeFetchText : DNS privé (rebinding) refusé', async () => {
  let calls = 0;
  const result = await safeFetchText('https://example.com/', {
    allowlist: ['example.com'],
    lookup: async () => ['93.184.216.34', '10.0.0.5'],
    fetchImpl: async () => {
      calls += 1;
      return response('secret interne');
    },
  });
  assert.equal(result.ok, false);
  assert.match(result.error || '', /adresse privée/);
  assert.equal(calls, 0);
});

test('safeFetchText : redirection vers un domaine interdit bloquée', async () => {
  const seen: string[] = [];
  const result = await safeFetchText('https://example.com/start', {
    allowlist: ['example.com'],
    lookup: async () => ['93.184.216.34'],
    fetchImpl: async (url: string) => {
      seen.push(url);
      if (url.startsWith('https://example.com/')) {
        return redirect(302, 'http://169.254.169.254/latest/meta-data/');
      }
      return response('ne doit jamais arriver');
    },
  });
  assert.equal(result.ok, false);
  assert.equal(seen.length, 1);
});

test('safeFetchText : redirection vers un sous-domaine autorisé suit et revérifie', async () => {
  const seen: string[] = [];
  const result = await safeFetchText('https://www.example.com/start', {
    allowlist: ['*.example.com'],
    lookup: async (host: string) => {
      assert.ok(host.endsWith('example.com'));
      return ['93.184.216.34'];
    },
    fetchImpl: async (url: string) => {
      seen.push(url);
      if (url === 'https://www.example.com/start') {
        return redirect(301, 'https://docs.example.com/page');
      }
      return response('contenu public', { headers: { 'content-type': 'text/plain' } });
    },
  });
  assert.equal(result.error, undefined);
  assert.equal(result.ok, true);
  assert.equal(result.text, 'contenu public');
  assert.equal(result.status, 200);
  assert.equal(seen.length, 2);
});

test('safeFetchText : http refusé par défaut, taille bornée, content-type binaire refusé', async () => {
  const httpRefused = await safeFetchText('http://example.com/', {
    allowlist: ['example.com'],
    lookup: async () => ['93.184.216.34'],
    fetchImpl: async () => response('ok'),
  });
  assert.equal(httpRefused.ok, false);

  const big = await safeFetchText('https://example.com/big', {
    allowlist: ['example.com'],
    lookup: async () => ['93.184.216.34'],
    maxBytes: 1024,
    fetchImpl: async () => response('a'.repeat(5000), { headers: { 'content-type': 'text/plain' } }),
  });
  assert.equal(big.ok, true);
  assert.equal(big.text?.length, 1024);
  assert.equal(big.truncated, true);

  const binary = await safeFetchText('https://example.com/image.png', {
    allowlist: ['example.com'],
    lookup: async () => ['93.184.216.34'],
    fetchImpl: async () => response('PNG', { headers: { 'content-type': 'image/png' } }),
  });
  assert.equal(binary.ok, false);
  assert.match(binary.error || '', /Type de contenu refusé/);

  const creds = await safeFetchText('https://user:pass@example.com/', {
    allowlist: ['example.com'],
    lookup: async () => ['93.184.216.34'],
    fetchImpl: async () => response('ok'),
  });
  assert.equal(creds.ok, false);
  assert.match(creds.error || '', /Identifiants/);
});
