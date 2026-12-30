import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { AgentError } from '../server-platform/agents';
import type { AgentAuditEvent } from '../server-platform/agents';
import { AgentMemoryStore, createMemoryTools } from '../server-platform/agent-memory';
import { registerAgentPlatform } from '../server-platform/agent-routes';

const T0 = Date.parse('2026-12-28T14:00:00.000Z');
const SECRET_KEY = 'gemini-secret-key-0123456789abcdef';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-memory-'));
}

function makeStore(overrides: Partial<ConstructorParameters<typeof AgentMemoryStore>[0]> = {}) {
  let now = T0;
  const audits: AgentAuditEvent[] = [];
  const store = new AgentMemoryStore({
    stateDir: tempDir(),
    env: { GEMINI_API_KEY: SECRET_KEY },
    now: () => now,
    audit: (event) => audits.push(event),
    ...overrides,
  });
  return { store, audits, advance: (ms: number) => (now += ms) };
}

test('mémoire structurée : création, mise à jour par clé, portées partagée et personnelle isolées', () => {
  const { store, audits, advance } = makeStore();

  const shared = store.upsert({ scope: 'shared', key: 'preferences.langue', value: 'Français', tags: ['préférence', 'langue'], actor: 'admin' });
  assert.equal(shared.action, 'created');
  assert.equal(shared.entry.scope, 'shared');
  assert.equal(shared.entry.agentId, null);
  assert.equal(shared.entry.revision, 1);
  assert.deepEqual(shared.entry.tags, ['préférence', 'langue']);

  const mine = store.upsert({ scope: 'agent', agentId: 'ag_veille', key: 'veille.derniere', value: 'Dernière veille : facture EDF', tags: ['veille', 'facture'], actor: 'agent:ag_veille', runId: 'run_1' });
  assert.equal(mine.action, 'created');
  assert.equal(mine.entry.agentId, 'ag_veille');
  assert.equal(mine.entry.lastRunId, 'run_1');

  const other = store.upsert({ scope: 'agent', agentId: 'ag_autre', key: 'veille.derniere', value: 'Autre agent, même clé autorisée', actor: 'agent:ag_autre' });
  assert.equal(other.action, 'created');
  assert.notEqual(other.entry.id, mine.entry.id);

  advance(5_000);
  const updated = store.upsert({ scope: 'agent', agentId: 'ag_veille', key: 'veille.derniere', value: 'Dernière veille : facture EDF réglée', actor: 'agent:ag_veille', runId: 'run_2' });
  assert.equal(updated.action, 'updated');
  assert.equal(updated.entry.id, mine.entry.id);
  assert.equal(updated.entry.revision, 2);
  assert.equal(updated.entry.createdAt, mine.entry.createdAt);
  assert.equal(updated.entry.updatedAt, new Date(T0 + 5_000).toISOString());
  assert.deepEqual(updated.entry.tags, ['veille', 'facture'], 'tags conservés si absents');
  assert.equal(updated.entry.lastRunId, 'run_2');

  // Isolation : l'agent voit les fiches partagées et les siennes uniquement.
  const mineView = store.listForAgent('ag_veille');
  assert.deepEqual(mineView.map((entry) => `${entry.scope}:${entry.agentId}:${entry.key}`).sort(), [
    'agent:ag_veille:veille.derniere',
    'shared:null:preferences.langue',
  ]);
  const otherView = store.listForAgent('ag_autre');
  assert.equal(otherView.length, 2);
  assert.ok(otherView.every((entry) => entry.agentId !== 'ag_veille'));

  // Vue API : toutes portées, filtres par mots-clés, tag et agent.
  assert.equal(store.list().length, 3);
  assert.equal(store.list({ scope: 'shared' }).length, 1);
  assert.equal(store.list({ scope: 'agent', agentId: 'ag_veille' }).length, 1);
  assert.equal(store.listForAgent('ag_veille', { query: 'facture' }).length, 1);
  assert.equal(store.listForAgent('ag_veille', { query: 'inexistant' }).length, 0);
  assert.equal(store.listForAgent('ag_veille', { tag: 'langue' }).length, 1);
  assert.equal(store.listForAgent('ag_veille', { tag: 'facture' }).length, 1);

  // Audit sans valeur ni secret.
  assert.equal(audits.length, 4);
  assert.ok(audits.every((event) => event.action === 'agent.memory' && event.result === 'success'));
  assert.ok(audits.every((event) => !String(event.details).includes('facture EDF')));
  assert.match(audits[0].details || '', /action=created scope=shared key=preferences\.langue/);
  assert.match(audits[1].details || '', /action=created scope=agent agent=ag_veille key=veille\.derniere run=run_1/);
});

test('mémoire structurée : validation, tags bornés, limite de fiches et suppression', () => {
  const { store, audits } = makeStore({ maxEntries: 2 });

  const badKey = (key: string) => {
    try {
      store.upsert({ scope: 'shared', key, value: 'valeur', actor: 'admin' });
      assert.fail('clé invalide acceptée');
    } catch (error) {
      assert.ok(error instanceof AgentError);
      assert.equal(error.code, 'invalid_memory_key');
      assert.equal(error.status, 400);
    }
  };
  badKey('');
  badKey('clé avec espaces');
  badKey('a'.repeat(81));

  assert.throws(
    () => store.upsert({ scope: 'shared', key: 'k', value: '   ', actor: 'admin' }),
    (error: any) => error instanceof AgentError && error.code === 'invalid_memory_value',
  );
  assert.throws(
    () => store.upsert({ scope: 'shared', key: 'k', value: 'x'.repeat(2001), actor: 'admin' }),
    (error: any) => error instanceof AgentError && error.code === 'invalid_memory_value',
  );
  assert.throws(
    () => store.upsert({ scope: 'agent', agentId: '', key: 'k', value: 'v', actor: 'admin' }),
    (error: any) => error instanceof AgentError && error.code === 'agent_required',
  );
  assert.throws(
    () => store.upsert({ scope: 'autre' as any, key: 'k', value: 'v', actor: 'admin' }),
    (error: any) => error instanceof AgentError && error.code === 'invalid_scope',
  );

  const bounded = store.upsert({
    scope: 'shared',
    key: 'tags.bornes',
    value: 'valeur',
    tags: Array.from({ length: 12 }, (_, index) => `tag${index}`),
    actor: 'admin',
  });
  assert.equal(bounded.entry.tags.length, 8);
  assert.equal(bounded.entry.tags[7], 'tag7');

  const second = store.upsert({ scope: 'shared', key: 'deuxieme', value: 'valeur 2', actor: 'admin' });
  assert.equal(second.action, 'created');
  assert.throws(
    () => store.upsert({ scope: 'shared', key: 'troisieme', value: 'valeur 3', actor: 'admin' }),
    (error: any) => error instanceof AgentError && error.code === 'memory_limit_reached' && error.status === 409,
  );
  // Une mise à jour d'une fiche existante reste possible quand la limite est atteinte.
  const updated = store.upsert({ scope: 'shared', key: 'deuxieme', value: 'valeur 2 bis', actor: 'admin' });
  assert.equal(updated.action, 'updated');

  const storedFile = fs.readFileSync(path.join((store as any).store.path), 'utf8');
  assert.ok(JSON.parse(storedFile).entries.length === 2);

  assert.equal(store.remove('mem_inconnue', { actor: 'admin' }), null);
  const removed = store.remove(second.entry.id, { actor: 'operator:app' });
  assert.equal(removed?.id, second.entry.id);
  assert.equal(store.list().length, 1);
  const deleteAudit = audits.find((event) => /action=deleted/.test(String(event.details)));
  assert.equal(deleteAudit?.actor, 'operator:app');
  assert.match(deleteAudit?.details || '', /action=deleted scope=shared key=deuxieme/);
});

test('mémoire structurée : les secrets connus et jetons sont masqués avant stockage', () => {
  const { store, audits } = makeStore();
  const result = store.upsert({
    scope: 'agent',
    agentId: 'ag_veille',
    key: 'contact.cle',
    value: `Clé Gemini ${SECRET_KEY} et en-tête Authorization: Bearer abcdefghijklmnop`,
    actor: 'agent:ag_veille',
  });
  assert.ok(!result.entry.value.includes(SECRET_KEY));
  assert.ok(!result.entry.value.includes('abcdefghijklmnop'));
  assert.match(result.entry.value, /\*\*\*/);
  const raw = fs.readFileSync((store as any).store.path, 'utf8');
  assert.ok(!raw.includes(SECRET_KEY));
  assert.ok(!JSON.stringify(audits).includes(SECRET_KEY));
});

test('outils mémoire : permissions dédiées, écriture personnelle forcée, lecture des fiches partagées et personnelles', async () => {
  const { store } = makeStore();
  store.upsert({ scope: 'shared', key: 'procedure.factures', value: 'Classer les factures par mois', tags: ['facture'], actor: 'admin' });
  store.upsert({ scope: 'agent', agentId: 'ag_autre', key: 'prive.autre', value: 'Secret d’un autre agent', actor: 'agent:ag_autre' });

  const [lookup, save] = createMemoryTools(store);
  assert.equal(lookup.id, 'memory_lookup');
  assert.equal(lookup.permission, 'agents.memory.read');
  assert.equal(lookup.risk, 'read');
  assert.equal(save.id, 'memory_save');
  assert.equal(save.permission, 'agents.memory.write');
  assert.equal(save.risk, 'write');

  const ctx = { agentId: 'ag_veille', runId: 'run_42', simulation: false };
  const saved = await save.execute({ key: 'preference.format', value: 'Résumé en trois points', tags: 'préférence, résumé' }, ctx);
  assert.equal(saved.ok, true);
  assert.match(saved.summary, /Fiche « preference\.format » créée \(révision 1\)/);
  const stored = store.listForAgent('ag_veille').find((entry) => entry.key === 'preference.format');
  assert.equal(stored?.scope, 'agent');
  assert.equal(stored?.agentId, 'ag_veille');
  assert.deepEqual(stored?.tags, ['préférence', 'résumé']);
  assert.equal(stored?.lastRunId, 'run_42');

  // Même clé pour un autre agent : fiche distincte, jamais partagée.
  const savedOther = await save.execute({ key: 'preference.format', value: 'Autre format', tags: '' }, { agentId: 'ag_autre', runId: 'run_43', simulation: false });
  assert.equal(savedOther.ok, true);
  assert.equal(store.list({ scope: 'agent' }).filter((entry) => entry.key === 'preference.format').length, 2);

  const looked = await lookup.execute({ query: 'factures', limit: 5 }, ctx);
  assert.equal(looked.ok, true);
  assert.match(looked.summary, /procedure\.factures \(partagée \[tags: facture\]\)/);
  assert.match(looked.summary, /Classer les factures par mois/);
  assert.ok(!looked.summary.includes('prive.autre'), 'fiche personnelle d’un autre agent invisible');
  assert.equal((looked.data as any[]).length, 1);

  const mineLookup = await lookup.execute({ query: 'Résumé' }, ctx);
  assert.match(mineLookup.summary, /preference\.format \(personnelle \[tags: préférence, résumé\]\)/);
  assert.ok(!mineLookup.summary.includes('Autre format'));

  const empty = await lookup.execute({ query: 'introuvable' }, ctx);
  assert.equal(empty.ok, true);
  assert.equal((empty.data as any[]).length, 0);

  const invalid = await save.execute({ key: 'clé interdite', value: 'x' }, ctx);
  assert.equal(invalid.ok, false);
  assert.match(invalid.summary, /Mémoire structurée refusée/);
});

test('intégration moteur : un agent réel enregistre puis relit sa fiche ; la simulation n’écrit rien', async () => {
  const dir = tempDir();
  const audit: AgentAuditEvent[] = [];
  let turn = 0;
  const prompts: string[] = [];
  const router = {
    listProviders: () => [{ id: 'fake', configured: true, priority: 1 }],
    complete: async (request: any) => {
      prompts.push(String(request.prompt || ''));
      turn += 1;
      const outputs: Record<number, any> = {
        1: { type: 'tool', tool: 'memory_save', args: { key: 'veille.etat', value: 'Aucune anomalie détectée', tags: 'veille' } },
        2: { type: 'tool', tool: 'memory_lookup', args: { query: 'veille', limit: 5 } },
        3: { type: 'final', answer: 'Fiche enregistrée et relue.' },
      };
      return {
        ok: true,
        text: JSON.stringify(outputs[turn] || outputs[3]),
        providerId: 'fake',
        providerLabel: 'Faux fournisseur',
        model: 'fake-1',
        latencyMs: 1,
        attempts: [],
      };
    },
  };
  const app = express();
  app.use(express.json());
  const handle = registerAgentPlatform(app, {
    stateDir: dir,
    env: {},
    isPermissionAllowed: () => true,
    anyKeyConfigured: () => false,
    router: router as any,
    audit: (event) => audit.push(event),
  });

  // Simulation : memory_save est demandé mais n'est jamais exécuté.
  const sim = handle.engine.createAgent(
    { name: 'Simu Mémoire', objective: 'Simuler une écriture', tools: ['memory_save'], simulation: true },
    'admin',
  );
  handle.engine.validateAgent(sim.id, 'admin');
  turn = 0;
  const simRun = await handle.engine.runAgent(sim.id, 'Simule la mémorisation', { actor: 'test', trigger: 'api' });
  assert.equal(simRun.simulation, true);
  assert.equal(simRun.toolsUsed.length, 0);
  assert.equal(handle.memory.list().length, 0);

  // Réel : écriture dans la portée personnelle de l'agent, puis relecture dans la même exécution.
  const real = handle.engine.createAgent(
    { name: 'Veille Mémoire', objective: 'Mémoriser l’état de la veille', tools: ['memory_save', 'memory_lookup'], simulation: false },
    'admin',
  );
  handle.engine.validateAgent(real.id, 'admin');
  handle.engine.activateAgent(real.id, 'admin');
  turn = 0;
  prompts.length = 0;
  const run = await handle.engine.runAgent(real.id, 'Mémorise puis relis l’état', { actor: 'test', trigger: 'api' });
  assert.equal(run.ok, true);
  assert.deepEqual(run.toolsUsed, ['memory_save', 'memory_lookup']);

  const entries = handle.memory.listForAgent(real.id);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].scope, 'agent');
  assert.equal(entries[0].agentId, real.id);
  assert.equal(entries[0].value, 'Aucune anomalie détectée');
  assert.match(prompts[1], /OBSERVATION NON FIABLE outil=memory_save ok=true/);
  assert.match(prompts[2], /OBSERVATION NON FIABLE outil=memory_lookup ok=true/);
  assert.match(prompts[2], /veille\.etat \(personnelle \[tags: veille\]\) : Aucune anomalie détectée/);
  assert.ok(audit.some((event) => event.action === 'agent.memory' && event.actor === `agent:${real.id}`));
});

async function listen(app: express.Express): Promise<{ base: string; close: () => Promise<void> }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as any;
  return {
    base: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('routes /memory : rôles, permissions globales, CRUD, audit sans valeur et non-capture par /:id', async () => {
  const dir = tempDir();
  const audit: AgentAuditEvent[] = [];
  const allowed = new Set<string>(['agents.memory.read']);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = String(req.get('x-test-role') || '');
    (req as any).jarvisRole = ['admin', 'operator', 'viewer'].includes(role) ? role : null;
    next();
  });
  const handle = registerAgentPlatform(app, {
    stateDir: dir,
    env: { GEMINI_API_KEY: SECRET_KEY },
    isPermissionAllowed: (key) => allowed.has(key),
    anyKeyConfigured: () => true,
    router: { listProviders: () => [], complete: async () => ({ ok: false }) } as any,
    audit: (event) => audit.push(event),
  });
  const { base, close } = await listen(app);
  const call = async (method: string, pathname: string, role: string, body?: unknown) => {
    const res = await fetch(base + pathname, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Jarvis-Client': 'test-memoire', ...(role ? { 'x-test-role': role } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data: any = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = {};
    }
    return { status: res.status, data, text };
  };
  try {
    // Sans rôle : 401.
    let r = await call('GET', '/api/v1/agents/memory', '');
    assert.equal(r.status, 401);

    // Lecture désactivée : 403 permission_denied.
    allowed.delete('agents.memory.read');
    r = await call('GET', '/api/v1/agents/memory', 'viewer');
    assert.equal(r.status, 403);
    assert.equal(r.data.code, 'permission_denied');

    // Lecture activée, écriture désactivée : lecture viewer OK, écriture refusée.
    allowed.add('agents.memory.read');
    r = await call('GET', '/api/v1/agents/memory', 'viewer');
    assert.equal(r.status, 200);
    assert.equal(r.data.count, 0);
    r = await call('POST', '/api/v1/agents/memory', 'operator', { key: 'test.cle', value: 'valeur' });
    assert.equal(r.status, 403);
    assert.equal(r.data.code, 'permission_denied');
    r = await call('DELETE', '/api/v1/agents/memory/mem_x', 'operator');
    assert.equal(r.status, 403);
    assert.equal(r.data.code, 'permission_denied');

    allowed.add('agents.memory.write');
    // Rôle viewer : refusé avant la permission.
    r = await call('POST', '/api/v1/agents/memory', 'viewer', { key: 'test.cle', value: 'valeur' });
    assert.equal(r.status, 403);
    assert.equal(r.data.code, 'forbidden');

    // Fiche partagée créée par un opérateur, avec secret masqué.
    r = await call('POST', '/api/v1/agents/memory', 'operator', {
      key: 'preferences.ton',
      value: `Réponses courtes ; jeton ${SECRET_KEY}`,
      tags: ['preferences', 'style'],
    });
    assert.equal(r.status, 201);
    assert.equal(r.data.action, 'created');
    assert.equal(r.data.entry.scope, 'shared');
    assert.ok(!r.text.includes(SECRET_KEY));
    const sharedId = r.data.entry.id;

    // Mise à jour même clé → 200.
    r = await call('POST', '/api/v1/agents/memory', 'operator', { key: 'preferences.ton', value: 'Réponses courtes et factuelles' });
    assert.equal(r.status, 200);
    assert.equal(r.data.action, 'updated');
    assert.equal(r.data.entry.revision, 2);
    assert.equal(r.data.entry.id, sharedId);

    // Portée agent : agentId obligatoire et existant.
    r = await call('POST', '/api/v1/agents/memory', 'operator', { scope: 'agent', key: 'sans.agent', value: 'x' });
    assert.equal(r.status, 400);
    assert.equal(r.data.code, 'agent_required');
    r = await call('POST', '/api/v1/agents/memory', 'operator', { scope: 'agent', agentId: 'ag_inconnu', key: 'k', value: 'v' });
    assert.equal(r.status, 404);

    const createdAgent = handle.engine.createAgent({ name: 'Agent Mémoire', objective: 'Tester la mémoire', tools: ['memory_lookup'] }, 'admin');
    r = await call('POST', '/api/v1/agents/memory', 'operator', {
      scope: 'agent',
      agentId: createdAgent.id,
      key: 'veille.derniere',
      value: 'Dernière veille : RAS',
      tags: ['veille'],
    });
    assert.equal(r.status, 201);
    assert.equal(r.data.entry.agentId, createdAgent.id);
    const agentEntryId = r.data.entry.id;

    // Scopes, recherche et tag.
    r = await call('GET', '/api/v1/agents/memory?scope=agent', 'viewer');
    assert.equal(r.status, 200);
    assert.equal(r.data.count, 1);
    assert.equal(r.data.entries[0].id, agentEntryId);
    r = await call('GET', `/api/v1/agents/memory?q=${encodeURIComponent('veille RAS')}`, 'viewer');
    assert.equal(r.status, 200);
    assert.equal(r.data.count, 1);
    r = await call('GET', '/api/v1/agents/memory?tag=style', 'viewer');
    assert.equal(r.status, 200);
    assert.equal(r.data.count, 1, 'tags conservés lors d’une mise à jour sans tags');
    r = await call('GET', '/api/v1/agents/memory?tag=veille', 'viewer');
    assert.equal(r.data.count, 1);
    r = await call('GET', '/api/v1/agents/memory?tag=absent', 'viewer');
    assert.equal(r.data.count, 0);

    // La route /memory n'est pas capturée par /:id et les outils sont exposés.
    r = await call('GET', '/api/v1/agents/tools', 'viewer');
    assert.equal(r.status, 200);
    assert.ok(r.data.tools.some((tool: any) => tool.id === 'memory_lookup' && tool.permission === 'agents.memory.read' && tool.permissionAllowed === true));
    assert.ok(r.data.tools.some((tool: any) => tool.id === 'memory_save' && tool.permission === 'agents.memory.write' && tool.permissionAllowed === true));

    // Suppression : inconnue → 404, existante → 200.
    r = await call('DELETE', '/api/v1/agents/memory/mem_inconnue', 'operator');
    assert.equal(r.status, 404);
    assert.equal(r.data.code, 'memory_not_found');
    r = await call('DELETE', `/api/v1/agents/memory/${agentEntryId}`, 'operator');
    assert.equal(r.status, 200);
    assert.equal(r.data.removed, true);
    r = await call('GET', '/api/v1/agents/memory?scope=agent', 'viewer');
    assert.equal(r.data.count, 0);

    // Audit : créations, mise à jour et suppression, jamais la valeur ni les secrets.
    const memoryAudits = audit.filter((event) => event.action === 'agent.memory');
    assert.ok(memoryAudits.length >= 4);
    assert.ok(memoryAudits.every((event) => event.result === 'success'));
    assert.ok(memoryAudits.some((event) => /action=created scope=shared key=preferences\.ton/.test(String(event.details))));
    assert.ok(memoryAudits.some((event) => /action=updated scope=shared key=preferences\.ton/.test(String(event.details))));
    assert.ok(memoryAudits.some((event) => /action=deleted scope=agent/.test(String(event.details))));
    const auditText = JSON.stringify(audit);
    assert.ok(!auditText.includes('Réponses courtes'));
    assert.ok(!auditText.includes(SECRET_KEY));
  } finally {
    await close();
  }
});
