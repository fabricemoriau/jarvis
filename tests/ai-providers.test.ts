import test from 'node:test';
import assert from 'node:assert/strict';
import { FreeAiRouter, buildDefaultProviders } from '../server-platform/ai-providers';

const GEMINI_KEY = 'AQ.test-secret-gemini-key-0123456789';
const OPENROUTER_KEY = 'sk-or-v1-test-secret-0123456789abcdef';

function jsonResponse(status: number, payload: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json', ...headers } });
}

interface Call {
  url: string;
  headers: Record<string, string>;
  body: any;
}

function fakeFetch(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = async (url: string, init: any): Promise<Response> => {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(init?.headers || {})) headers[key.toLowerCase()] = String(value);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const call = { url, headers, body };
    calls.push(call);
    return handler(call);
  };
  return { impl, calls };
}

test('ordre des fournisseurs : Gemini (clé) passe avant Pollinations anonyme, Ollama est ignoré par défaut', async () => {
  const env = { GEMINI_API_KEY: GEMINI_KEY, GEMINI_MODEL: 'gemini-3.6-flash', POLLINATIONS_MODEL: 'openai-fast' };
  const { impl, calls } = fakeFetch((call) => {
    if (call.url.includes('generativelanguage.googleapis.com')) {
      return jsonResponse(200, { candidates: [{ content: { parts: [{ text: 'bonjour gemini' }] } }] });
    }
    return jsonResponse(500, { error: 'ne doit pas être appelé' });
  });
  const router = new FreeAiRouter({ env, fetchImpl: impl });
  const result = await router.complete({ system: 'sys', prompt: 'question' });
  assert.equal(result.ok, true);
  assert.equal(result.providerId, 'gemini');
  assert.equal(result.text, 'bonjour gemini');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.includes('gemini-3.6-flash:generateContent'));
  assert.equal(result.attempts[0].providerId, 'ollama');
  assert.match(result.attempts[0].skipped || '', /désactivé/);
  assert.ok(!JSON.stringify(result).includes(GEMINI_KEY), 'la clé ne doit jamais apparaître dans le résultat');
});

test('bascule automatique : quota Gemini puis quota Pollinations → OpenRouter, sans fuite de clé', async () => {
  const env = {
    GEMINI_API_KEY: GEMINI_KEY,
    OPENROUTER_API_KEY: OPENROUTER_KEY,
    OPENROUTER_MODEL: 'meta-llama/llama-3.3-8b-instruct:free',
  };
  const { impl, calls } = fakeFetch((call) => {
    if (call.url.includes('generativelanguage.googleapis.com')) {
      return jsonResponse(429, { error: { message: `quota dépassé pour la clé ${GEMINI_KEY}` } });
    }
    if (call.url.includes('text.pollinations.ai')) {
      return jsonResponse(402, { error: { code: 'FREE_LIMIT', message: 'Free limit reached: 1 reply every 45 seconds' } }, { 'retry-after': '45' });
    }
    if (call.url.includes('openrouter.ai')) {
      return jsonResponse(200, { choices: [{ message: { content: 'bonjour openrouter' } }] });
    }
    return jsonResponse(500, {});
  });
  const router = new FreeAiRouter({ env, fetchImpl: impl });
  const result = await router.complete({ system: 'sys', prompt: 'question' });
  assert.equal(result.ok, true);
  assert.equal(result.providerId, 'openrouter');
  assert.equal(result.text, 'bonjour openrouter');
  assert.deepEqual(
    result.attempts.map((a) => [a.providerId, a.ok, a.status]),
    [
      ['ollama', false, undefined],
      ['gemini', false, 429],
      ['pollinations', false, 402],
      ['openrouter', true, 200],
    ],
  );
  const pollinationsCall = calls.find((c) => c.url.includes('pollinations'))!;
  assert.equal(pollinationsCall.headers.authorization, undefined, 'aucune clé ne part vers Pollinations anonyme');
  const openrouterCall = calls.find((c) => c.url.includes('openrouter'))!;
  assert.equal(openrouterCall.headers.authorization, `Bearer ${OPENROUTER_KEY}`);
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(GEMINI_KEY));
  assert.ok(!serialized.includes(OPENROUTER_KEY));
  assert.ok(!/AQ\.test-secret/.test(serialized));
});

test('refroidissement : un fournisseur en quota est ignoré au passage suivant', async () => {
  const env = { GEMINI_API_KEY: GEMINI_KEY, OPENROUTER_API_KEY: OPENROUTER_KEY, OPENROUTER_MODEL: 'modele:free' };
  const counts: Record<string, number> = { gemini: 0, pollinations: 0, openrouter: 0 };
  const { impl } = fakeFetch((call) => {
    if (call.url.includes('generativelanguage')) {
      counts.gemini += 1;
      return jsonResponse(429, { error: 'rate limited' });
    }
    if (call.url.includes('pollinations')) {
      counts.pollinations += 1;
      return jsonResponse(402, { error: 'limit' });
    }
    counts.openrouter += 1;
    return jsonResponse(200, { choices: [{ message: { content: 'ok' } }] });
  });
  let now = 1_000_000;
  const router = new FreeAiRouter({ env, fetchImpl: impl, now: () => now, sleep: async () => {} });
  assert.equal((await router.complete({ system: 's', prompt: 'p' })).providerId, 'openrouter');
  now += 2_000;
  const second = await router.complete({ system: 's', prompt: 'p' });
  assert.equal(second.providerId, 'openrouter');
  assert.equal(counts.gemini, 1, 'Gemini ne doit pas être rappelé pendant son refroidissement');
  assert.equal(counts.pollinations, 1, 'Pollinations ne doit pas être rappelé pendant son quota');
  assert.equal(counts.openrouter, 2);
  assert.match(second.attempts.find((a) => a.providerId === 'gemini')?.skipped || '', /refroidissement/);
});

test('Ollama local : prioritaire seulement si AGENT_OLLAMA_ENABLED=1', async () => {
  const env = { AGENT_OLLAMA_ENABLED: '1', OLLAMA_BASE_URL: 'http://127.0.0.1:11434', OLLAMA_MODEL: 'smollm2:360m' };
  const { impl, calls } = fakeFetch((call) => {
    assert.ok(call.url.endsWith('/api/generate'));
    return jsonResponse(200, { response: 'réponse locale' });
  });
  const router = new FreeAiRouter({ env, fetchImpl: impl });
  const result = await router.complete({ system: 'sys', prompt: 'question' });
  assert.equal(result.ok, true);
  assert.equal(result.providerId, 'ollama');
  assert.equal(calls.length, 1);
  const disabled = new FreeAiRouter({ env: {}, fetchImpl: async () => jsonResponse(500, {}) });
  assert.equal(disabled.listProviders().find((p) => p.id === 'ollama')?.configured, false);
});

test('fournisseurs à clé sans modèle : non configurés et signalés', () => {
  const providers = buildDefaultProviders({ OPENROUTER_API_KEY: 'x'.repeat(20), POLLINATIONS_API_KEY: '' });
  const openrouter = providers.find((p) => p.id === 'openrouter')!;
  assert.equal(openrouter.model, '');
  const router = new FreeAiRouter({ env: { OPENROUTER_API_KEY: 'x'.repeat(20) } });
  const listed = router.listProviders();
  const entry = listed.find((p) => p.id === 'openrouter')!;
  assert.equal(entry.configured, false);
  assert.match(entry.missing || '', /modèle non défini/);
  assert.ok(!JSON.stringify(listed).includes('x'.repeat(20)));
});

test('aucun fournisseur disponible : échec honnête et journal des tentatives', async () => {
  const { impl } = fakeFetch(() => {
    throw Object.assign(new Error('getaddrinfo ENOTFOUND text.pollinations.ai'), { name: 'TypeError' });
  });
  const router = new FreeAiRouter({ env: {}, fetchImpl: impl });
  const result = await router.complete({ system: 's', prompt: 'p' });
  assert.equal(result.ok, false);
  const pollinations = result.attempts.find((a) => a.providerId === 'pollinations')!;
  assert.equal(pollinations.ok, false);
  assert.ok(result.error && result.error.length > 0);
  assert.equal(result.attempts.find((a) => a.providerId === 'gemini')?.skipped?.includes('GEMINI_API_KEY'), true);
});

test('préférence d’agent : fournisseur imposé essayé en premier, inconnu signalé', async () => {
  const env = { GEMINI_API_KEY: GEMINI_KEY };
  const order: string[] = [];
  const { impl } = fakeFetch((call) => {
    order.push(call.url);
    if (call.url.includes('pollinations')) return jsonResponse(200, { choices: [{ message: { content: 'pollinations' } }] });
    return jsonResponse(200, { candidates: [{ content: { parts: [{ text: 'gemini' }] } }] });
  });
  const router = new FreeAiRouter({ env, fetchImpl: impl });
  const result = await router.complete({ system: 's', prompt: 'p', preferredProvider: 'pollinations' });
  assert.equal(result.providerId, 'pollinations');
  assert.ok(order[0].includes('pollinations'));
  const unknown = await router.complete({ system: 's', prompt: 'p', preferredProvider: 'inexistant' });
  assert.equal(unknown.ok, true);
  assert.match(unknown.attempts.find((a) => a.providerId === 'inexistant')?.skipped || '', /fournisseur inconnu/);
});

test('Ollama : une panne réseau déclenche le disjoncteur (plus d’appel pendant 5 min)', async () => {
  const env = { AGENT_OLLAMA_ENABLED: '1', OLLAMA_BASE_URL: 'http://127.0.0.1:11434' };
  let ollamaCalls = 0;
  const { impl } = fakeFetch((call) => {
    if (call.url.includes('11434')) {
      ollamaCalls += 1;
      throw Object.assign(new Error('connect ECONNREFUSED'), { name: 'TypeError' });
    }
    return jsonResponse(200, { choices: [{ message: { content: 'secours' } }] });
  });
  let now = 5_000_000;
  const router = new FreeAiRouter({ env, fetchImpl: impl, now: () => now });
  const first = await router.complete({ system: 's', prompt: 'p' });
  assert.equal(first.providerId, 'pollinations');
  now += 50_000;
  const second = await router.complete({ system: 's', prompt: 'p' });
  assert.equal(second.providerId, 'pollinations');
  assert.equal(ollamaCalls, 1);
  assert.match(second.attempts.find((a) => a.providerId === 'ollama')?.skipped || '', /refroidissement/);
});
