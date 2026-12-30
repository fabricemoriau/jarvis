import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { AgentEngine, AgentError, extractFirstJsonObject, quarantineModelText } from '../server-platform/agents';
import type { AgentAuditEvent } from '../server-platform/agents';
import type { AgentTool } from '../server-platform/tools';

interface ScriptedResponse {
  text?: string;
  ok?: boolean;
  error?: string;
  providerId?: string;
  model?: string;
}

function scriptedRouter(responses: ScriptedResponse[]) {
  const calls: any[] = [];
  let index = 0;
  const router = {
    calls,
    listProviders: () => [
      { id: 'fake', configured: true, priority: 1 },
      { id: 'other', configured: true, priority: 2 },
    ],
    complete: async (request: any) => {
      calls.push(request);
      const item = responses[Math.min(index, Math.max(0, responses.length - 1))] || { ok: false, error: 'vide' };
      index += 1;
      if (item.ok === false) {
        return { ok: false, error: item.error || 'indisponible', latencyMs: 1, attempts: [] };
      }
      return {
        ok: true,
        text: item.text || '',
        providerId: item.providerId || 'fake',
        providerLabel: 'Fake',
        model: item.model || 'fake-1',
        latencyMs: 1,
        attempts: [],
      };
    },
  };
  return router;
}

function makeTool(id: string, permission: string, calls: Array<{ id: string; args: any }>): AgentTool {
  return {
    id,
    label: id,
    description: `Outil de test ${id}`,
    permission,
    risk: 'read',
    parameters: {
      query: { type: 'string', description: 'requête', maxLength: 50 },
    },
    async execute(args) {
      calls.push({ id, args });
      return { ok: true, summary: `Résultat réel de ${id} pour ${JSON.stringify(args)}` };
    },
  };
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-agents-'));
}

function setup(options: {
  responses?: ScriptedResponse[];
  allowed?: (key: string) => boolean;
  now?: () => number;
  dir?: string;
  router?: any;
} = {}) {
  const dir = options.dir || tempDir();
  const toolCalls: Array<{ id: string; args: any }> = [];
  const tools = [makeTool('notes_list', 'notes.read', toolCalls), makeTool('http_fetch', 'agents.network', toolCalls)];
  const audit: AgentAuditEvent[] = [];
  const router = options.router || scriptedRouter(options.responses || []);
  const engine = new AgentEngine({
    stateDir: dir,
    router: router as any,
    tools,
    isPermissionAllowed: options.allowed || (() => true),
    audit: (event) => audit.push(event),
    now: options.now,
  });
  return { engine, router, dir, toolCalls, audit, tools };
}

const FINAL = (answer: string) => JSON.stringify({ type: 'final', answer });
const TOOL_CALL = (tool: string, args: Record<string, any> = {}) => JSON.stringify({ type: 'tool', tool, args });

test('création : validation stricte des entrées et valeurs par défaut sûres', () => {
  const { engine, audit } = setup();
  const expectCode = (fn: () => unknown, code: string) => {
    assert.throws(fn, (error: any) => error instanceof AgentError && error.code === code, `code attendu ${code}`);
  };
  expectCode(() => engine.createAgent({ name: 'Agent' }, 'admin'), 'invalid_objective');
  expectCode(() => engine.createAgent({ name: 'A', objective: 'Faire quelque chose' }, 'admin'), 'invalid_name');
  expectCode(() => engine.createAgent({ name: 'Agent', objective: 'Faire', hack: true }, 'admin'), 'unknown_field');
  expectCode(() => engine.createAgent({ name: 'Agent', objective: 'Faire', tools: ['inconnu'] }, 'admin'), 'unknown_tool');
  expectCode(() => engine.createAgent({ name: 'Agent', objective: 'Faire', tools: 'notes_list' }, 'admin'), 'invalid_tools');
  expectCode(() => engine.createAgent({ name: 'Agent', objective: 'Faire', limits: { maxSteps: 99 } }, 'admin'), 'invalid_limits');
  expectCode(() => engine.createAgent({ name: 'Agent', objective: 'Faire', limits: { inconnu: 1 } }, 'admin'), 'invalid_limits');
  expectCode(() => engine.createAgent({ name: 'Agent', objective: 'Faire', autonomy: 'scheduled' }, 'admin'), 'invalid_schedule');
  expectCode(() => engine.createAgent({ name: 'Agent', objective: 'Faire', providerPreference: 'inexistant' }, 'admin'), 'invalid_provider');

  const agent = engine.createAgent(
    { name: 'Veille Notes', objective: 'Surveiller les notes', tools: ['notes_list'], limits: { maxSteps: 4 } },
    'admin',
  );
  assert.equal(agent.id, 'ag_veille-notes');
  assert.equal(agent.status, 'draft');
  assert.equal(agent.simulation, true, 'simulation active par défaut');
  assert.equal(agent.autonomy, 'manual');
  assert.equal(agent.validatedAt, null);
  assert.deepEqual(agent.limits, { maxSteps: 4, maxToolCalls: 4, timeoutMs: 90_000, maxDailyRuns: 20, maxOutputChars: 4000 });
  const duplicate = engine.createAgent({ name: 'Veille Notes', objective: 'Doublon' }, 'admin');
  assert.equal(duplicate.id, 'ag_veille-notes-2');
  assert.ok(audit.some((event) => event.action === 'agent.create' && event.details.includes('ag_veille-notes')));
  assert.equal(engine.listAgents().length, 2);
});

test('cycle de vie : brouillon → validé → actif → pause, revalidation après modification matérielle', () => {
  const { engine } = setup();
  const created = engine.createAgent({ name: 'Cycle', objective: 'Tester le cycle', simulation: false }, 'admin');
  const expectCode = (fn: () => unknown, code: string) => {
    assert.throws(fn, (error: any) => error instanceof AgentError && error.code === code, `code attendu ${code}`);
  };
  expectCode(() => engine.activateAgent(created.id, 'admin'), 'invalid_transition');
  expectCode(() => engine.pauseAgent(created.id, 'admin'), 'invalid_transition');
  assert.equal(engine.validateAgent(created.id, 'admin').status, 'validated');
  expectCode(() => engine.validateAgent(created.id, 'admin'), 'invalid_transition');
  assert.equal(engine.activateAgent(created.id, 'admin').status, 'active');
  assert.equal(engine.pauseAgent(created.id, 'admin').status, 'paused');
  assert.equal(engine.validateAgent(created.id, 'admin').status, 'validated');
  assert.equal(engine.activateAgent(created.id, 'admin').status, 'active');

  expectCode(() => engine.updateAgent(created.id, { id: 'autre' }, 'admin'), 'immutable_field');
  expectCode(() => engine.updateAgent(created.id, { status: 'paused' }, 'admin'), 'immutable_field');
  expectCode(() => engine.updateAgent(created.id, { stats: { runs: 0 } }, 'admin'), 'immutable_field');
  expectCode(() => engine.updateAgent(created.id, { inconnu: 1 }, 'admin'), 'unknown_field');

  // Modification cosmétique : l'agent reste actif.
  const renamed = engine.updateAgent(created.id, { description: 'Description ajustée' }, 'admin');
  assert.equal(renamed.status, 'active');
  assert.equal(renamed.version, 2);

  // Modification matérielle : retour en brouillon, validation à refaire.
  const changed = engine.updateAgent(created.id, { objective: 'Nouvel objectif', limits: { maxSteps: 3 } }, 'admin');
  assert.equal(changed.status, 'draft');
  assert.equal(changed.validatedAt, null);
  assert.equal(changed.version, 3);
  assert.equal(changed.limits.maxSteps, 3);
  assert.equal(changed.limits.maxToolCalls, 4, 'les limites non modifiées sont conservées');
});

test('exécution réelle : boucle outil → observation non fiable → réponse finale, journal persisté', async () => {
  const { engine, router, dir, toolCalls, audit } = setup({
    responses: [
      { text: '```json\n' + TOOL_CALL('notes_list', { query: 'course' }) + '\n```' },
      { text: 'Voici le résultat : ' + FINAL('Une note trouvée : course.'), model: 'fake-2' },
    ],
  });
  const agent = engine.createAgent({ name: 'Chercheur', objective: 'Trouver les notes', tools: ['notes_list'], simulation: false }, 'admin');
  engine.validateAgent(agent.id, 'admin');
  engine.activateAgent(agent.id, 'admin');
  const run = await engine.runAgent(agent.id, 'Cherche mes notes sur la course', { actor: 'admin' });
  assert.equal(run.ok, true);
  assert.equal(run.status, 'ok');
  assert.equal(run.reply, 'Une note trouvée : course.');
  assert.equal(run.simulation, false);
  assert.deepEqual(run.toolsUsed, ['notes_list']);
  assert.deepEqual(run.steps.map((step) => step.type), ['model', 'tool', 'final']);
  assert.equal(run.providerId, 'fake');
  assert.equal(run.model, 'fake-2');
  assert.deepEqual(toolCalls, [{ id: 'notes_list', args: { query: 'course' } }]);
  assert.equal(router.calls.length, 2);
  assert.match(router.calls[1].prompt, /OBSERVATION NON FIABLE outil=notes_list ok=true/);
  assert.match(router.calls[1].prompt, /Résultat réel de notes_list/);
  assert.match(router.calls[0].system, /Tu ne modifies jamais tes autorisations/);
  assert.match(router.calls[0].system, /Mode : RÉEL/);

  const stored = engine.getAgent(agent.id);
  assert.equal(stored.stats.runs, 1);
  assert.equal(stored.stats.successes, 1);
  assert.equal(stored.stats.failures, 0);
  assert.equal(stored.stats.lastStatus, 'ok');
  assert.ok(audit.some((event) => event.action === 'agent.run' && event.result === 'success'));

  // Persistance : un nouvel engine relit disque et journal.
  const reloaded = new AgentEngine({
    stateDir: dir,
    router: scriptedRouter([]) as any,
    tools: [],
    isPermissionAllowed: () => true,
  });
  assert.equal(reloaded.listAgents().length, 1);
  assert.equal(reloaded.listRuns(agent.id).length, 1);
  assert.equal(reloaded.listRuns(agent.id)[0].reply, 'Une note trouvée : course.');
  assert.equal(fs.existsSync(path.join(dir, 'agents.json')), true);
  assert.equal(fs.existsSync(path.join(dir, 'agent-runs.json')), true);
});

test('simulation : aucun outil exécuté, aucune exécution réelle sans activation', async () => {
  const { engine, toolCalls } = setup({
    responses: [
      { text: TOOL_CALL('notes_list', { query: '' }) },
      { text: FINAL('Simulation terminée : une note serait lue.') },
    ],
  });
  const agent = engine.createAgent({ name: 'Simu', objective: 'Répéter', tools: ['notes_list'] }, 'admin');
  await assert.rejects(engine.runAgent(agent.id, 'Tester', { actor: 'admin' }), (error: any) => error.code === 'agent_not_validated');
  engine.validateAgent(agent.id, 'admin');
  const simulated = await engine.runAgent(agent.id, 'Tester en simulation', { actor: 'admin' });
  assert.equal(simulated.ok, true);
  assert.equal(simulated.simulation, true);
  assert.deepEqual(simulated.toolsUsed, []);
  assert.equal(toolCalls.length, 0, 'aucun outil réel en simulation');
  assert.match(simulated.steps.find((step) => step.type === 'tool')?.summary || '', /simulation/);
  await assert.rejects(
    engine.runAgent(agent.id, 'Tester en réel', { actor: 'admin', simulation: false }),
    (error: any) => error.code === 'agent_not_active',
  );
  const stored = engine.getAgent(agent.id);
  assert.equal(stored.stats.runs, 1);
  assert.equal(stored.simulation, true);
});

test('outils : refus hors liste, autorisation globale désactivée, arguments invalides', async () => {
  const { engine, toolCalls } = setup({
    allowed: (key) => key !== 'agents.network',
    responses: [
      { text: TOOL_CALL('notes_list', { query: 'ok' }) },
      { text: TOOL_CALL('http_fetch', { url: 'https://example.com' }) },
      { text: TOOL_CALL('notes_list', { query: 123 }) },
      { text: FINAL('Bilan : un seul outil autorisé a fonctionné.') },
    ],
  });
  // Agent déclare notes_list uniquement ; http_fetch est hors liste ET permission refusée.
  const agent = engine.createAgent({ name: 'Borne', objective: 'Tester les bornes', tools: ['notes_list'], simulation: false }, 'admin');
  engine.validateAgent(agent.id, 'admin');
  engine.activateAgent(agent.id, 'admin');
  const run = await engine.runAgent(agent.id, 'Essayer plusieurs outils', { actor: 'admin' });
  assert.equal(run.ok, true);
  assert.deepEqual(run.toolsUsed, ['notes_list']);
  assert.equal(toolCalls.length, 1, 'seul l’appel valide et autorisé est exécuté');
  assert.deepEqual(toolCalls[0], { id: 'notes_list', args: { query: 'ok' } });

  // On refait un passage pour vérifier les observations de refus.
  const { engine: engine2, toolCalls: calls2, router: router2 } = setup({
    allowed: (key) => key !== 'agents.network',
    responses: [
      { text: TOOL_CALL('http_fetch', { url: 'https://example.com' }) },
      { text: TOOL_CALL('notes_list', { query: 'x', extra: 'y' }) },
      { text: FINAL('Refus constatés.') },
    ],
  });
  const agent2 = engine2.createAgent({ name: 'Borne2', objective: 'Tester', tools: ['notes_list', 'http_fetch'], simulation: false }, 'admin');
  engine2.validateAgent(agent2.id, 'admin');
  engine2.activateAgent(agent2.id, 'admin');
  const run2 = await engine2.runAgent(agent2.id, 'Essayer', { actor: 'admin' });
  assert.equal(run2.ok, true);
  assert.equal(calls2.length, 0);
  const lastPrompt = router2.calls[router2.calls.length - 1].prompt;
  assert.match(lastPrompt, /désactivé par les autorisations JARVIS \(agents\.network\)/);
  assert.match(lastPrompt, /arguments refusés pour notes_list/);
});

test('sortie de modèle non conforme : deux tentatives puis échec honnête sans action', async () => {
  const { engine, toolCalls } = setup({ responses: [{ text: 'Bien sûr ! Je vais répondre en texte libre.' }, { text: 'Toujours pas du JSON.' }] });
  const agent = engine.createAgent({ name: 'Flou', objective: 'Tester', tools: ['notes_list'], simulation: false }, 'admin');
  engine.validateAgent(agent.id, 'admin');
  engine.activateAgent(agent.id, 'admin');
  const run = await engine.runAgent(agent.id, 'Fais quelque chose', { actor: 'admin' });
  assert.equal(run.ok, false);
  assert.equal(run.error, 'invalid_model_output');
  assert.match(run.reply, /deux tentatives/);
  assert.equal(toolCalls.length, 0);
  assert.equal(run.steps.filter((step) => step.type === 'model').length, 2);
  assert.ok(run.steps.some((step) => step.type === 'error'));
});

test('boucle stérile : un même appel d’outil répété n’est exécuté qu’une fois', async () => {
  const { engine, toolCalls, router } = setup({
    responses: [
      { text: TOOL_CALL('notes_list', { query: 'pain' }) },
      { text: TOOL_CALL('notes_list', { query: 'pain' }) },
      { text: FINAL('Une seule note trouvée.') },
    ],
  });
  const agent = engine.createAgent({ name: 'AntiBoucle', objective: 'Éviter les répétitions', tools: ['notes_list'], simulation: false }, 'admin');
  engine.validateAgent(agent.id, 'admin');
  engine.activateAgent(agent.id, 'admin');
  const run = await engine.runAgent(agent.id, 'Chercher pain', { actor: 'admin' });
  assert.equal(run.ok, true);
  assert.equal(toolCalls.length, 1, 'le second appel identique ne doit pas être exécuté');
  assert.ok(run.steps.some((step) => /Répétition ignorée/.test(step.summary)));
  assert.ok(run.steps.some((step) => step.type === 'tool'));
  assert.ok(run.steps.some((step) => step.type === 'final'));
  assert.equal(router.calls.length, 3);
  assert.match(router.calls[2].prompt, /déjà été appelé avec exactement les mêmes arguments/);
});

test('fournisseur indisponible : rapport factuel, pas d’invention, statistiques en échec', async () => {
  const { engine } = setup({ responses: [{ ok: false, error: 'Gemini : quota dépassé' }] });
  const agent = engine.createAgent({ name: 'Sans IA', objective: 'Tester', simulation: false }, 'admin');
  engine.validateAgent(agent.id, 'admin');
  engine.activateAgent(agent.id, 'admin');
  const run = await engine.runAgent(agent.id, 'Répondre', { actor: 'admin' });
  assert.equal(run.ok, false);
  assert.equal(run.error, 'provider_unavailable');
  assert.match(run.reply, /Aucun fournisseur IA n'a répondu/);
  assert.match(run.reply, /Gemini : quota dépassé/);
  const stored = engine.getAgent(agent.id);
  assert.equal(stored.stats.failures, 1);
  assert.equal(stored.stats.lastStatus, 'provider_unavailable');
});

test('limite quotidienne réelle et verrou d’exécution concurrente', async () => {
  let release: ((value: any) => void) | null = null;
  let calls = 0;
  const router = {
    listProviders: () => [{ id: 'fake', configured: true, priority: 1 }],
    complete: () => {
      calls += 1;
      if (calls === 1) {
        return new Promise((resolve) => {
          release = resolve;
        });
      }
      return Promise.resolve({
        ok: true,
        text: FINAL('Simulation terminée.'),
        providerId: 'fake',
        model: 'fake-1',
        providerLabel: 'Fake',
        latencyMs: 1,
        attempts: [],
      });
    },
  };
  const { engine } = setup({ router });
  const agent = engine.createAgent(
    { name: 'Unique', objective: 'Une seule fois', simulation: false, limits: { maxDailyRuns: 1 } },
    'admin',
  );
  engine.validateAgent(agent.id, 'admin');
  engine.activateAgent(agent.id, 'admin');

  const firstRun = engine.runAgent(agent.id, 'Première exécution', { actor: 'admin' });
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(
    engine.runAgent(agent.id, 'Exécution simultanée', { actor: 'admin' }),
    (error: any) => error.code === 'agent_busy',
  );
  release!({ ok: true, text: FINAL('Première terminée.'), providerId: 'fake', model: 'fake-1', providerLabel: 'Fake', latencyMs: 1, attempts: [] });
  const first = await firstRun;
  assert.equal(first.ok, true);

  await assert.rejects(
    engine.runAgent(agent.id, 'Deuxième exécution réelle', { actor: 'admin' }),
    (error: any) => error.code === 'daily_limit_reached',
  );
  const runs = engine.listRuns(agent.id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].simulation, false);

  // La simulation reste possible malgré le quota.
  const simulated = await engine.runAgent(agent.id, 'Simulation après quota', { actor: 'admin', simulation: true });
  assert.equal(simulated.ok, true);
  assert.equal(simulated.simulation, true);
  assert.equal(engine.listRuns(agent.id).length, 2);
});

test('extraction JSON et quarantaine des sorties de modèle', () => {
  const parsed = extractFirstJsonObject('Préambule {"type":"final","answer":"a {b} \\"c\\""} suffixe {"x":1}');
  assert.deepEqual(parsed, { type: 'final', answer: 'a {b} "c"' });
  assert.equal(extractFirstJsonObject('pas de json'), null);
  assert.deepEqual(extractFirstJsonObject('{"type":"final","answer":"a"}'), { type: 'final', answer: 'a' });
  const cleaned = quarantineModelText('Début<script>alert(1)</script> suite <iframe src="x"></iframe> fin', 500);
  assert.equal(cleaned.includes('<script'), false);
  assert.equal(cleaned.includes('alert'), false);
  assert.match(cleaned, /\[bloc retiré\]/);
  assert.equal(quarantineModelText('x'.repeat(1000), 100).length <= 100, true);
});
