import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { AgentEngine } from '../server-platform/agents';
import type { AgentAuditEvent } from '../server-platform/agents';
import { AgentScheduler } from '../server-platform/scheduler';
import { registerAgentPlatform, schedulerEnabledFromEnv } from '../server-platform/agent-routes';

const T0 = Date.parse('2026-12-28T10:00:00.000Z');
const FIVE_MIN = 5 * 60_000;

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-scheduler-'));
}

function fakeRouter(promptLog: string[] = []) {
  return {
    listProviders: () => [{ id: 'fake', configured: true, priority: 1 }],
    complete: async (request: any) => {
      promptLog.push(String(request.prompt || ''));
      return {
        ok: true,
        text: JSON.stringify({ type: 'final', answer: 'Exécution planifiée terminée.' }),
        providerId: 'fake',
        providerLabel: 'Faux fournisseur',
        model: 'fake-1',
        latencyMs: 1,
        attempts: [],
      };
    },
  };
}

function setup() {
  const dir = tempDir();
  let now = T0;
  const promptLog: string[] = [];
  const audit: AgentAuditEvent[] = [];
  const router = fakeRouter(promptLog);
  const engine = new AgentEngine({
    stateDir: dir,
    router: router as any,
    tools: [],
    isPermissionAllowed: () => true,
    audit: (event) => audit.push(event),
    now: () => now,
  });
  const scheduler = new AgentScheduler({ engine, audit: (event) => audit.push(event), now: () => now, tickMs: 1000 });
  const advance = (ms: number) => {
    now += ms;
  };
  return { engine, scheduler, audit, promptLog, advance, now: () => now };
}

test('planificateur : rien avant l’échéance, puis exécution unique avec trigger schedule et échéance avancée', async () => {
  const { engine, scheduler, audit, promptLog, advance, now } = setup();
  const created = engine.createAgent(
    {
      name: 'Veille Planifiée',
      objective: 'Surveiller les notes',
      scheduleTask: 'Résume les nouvelles notes',
      autonomy: 'scheduled',
      scheduleIntervalMinutes: 5,
      simulation: false,
    },
    'admin',
  );
  assert.equal(created.status, 'draft');
  assert.equal(created.autonomy, 'scheduled');
  assert.equal(created.scheduleTask, 'Résume les nouvelles notes');
  assert.equal(created.nextScheduledAt, null);
  assert.equal(created.lastScheduledAt, null);
  engine.validateAgent(created.id, 'admin');
  const activated = engine.activateAgent(created.id, 'admin');
  assert.equal(activated.status, 'active');
  assert.equal(activated.nextScheduledAt, new Date(T0 + FIVE_MIN).toISOString());

  assert.deepEqual(await scheduler.tick(), { checked: 0, started: [], skipped: [] });
  advance(FIVE_MIN - 1);
  assert.deepEqual(await scheduler.tick(), { checked: 0, started: [], skipped: [] });
  assert.equal(engine.listRuns(created.id).length, 0);

  advance(1);
  const first = await scheduler.tick();
  assert.equal(first.checked, 1);
  assert.deepEqual(first.started, [created.id]);
  await scheduler.whenIdle();

  const runs = engine.listRuns(created.id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].trigger, 'schedule');
  assert.equal(runs[0].actor, 'scheduler');
  assert.equal(runs[0].task, 'Résume les nouvelles notes');
  assert.equal(runs[0].simulation, false);
  assert.equal(runs[0].ok, true);
  assert.match(promptLog[0], /Résume les nouvelles notes/);

  const stored = engine.getAgent(created.id);
  assert.equal(stored.stats.runs, 1);
  assert.equal(stored.stats.successes, 1);
  assert.equal(stored.lastScheduledAt, new Date(T0 + FIVE_MIN).toISOString());
  assert.equal(stored.nextScheduledAt, new Date(T0 + 2 * FIVE_MIN).toISOString());
  assert.ok(audit.some((event) => event.action === 'agent.schedule' && event.result === 'success' && event.actor === 'scheduler'));
  assert.ok(audit.some((event) => event.action === 'agent.run' && event.result === 'success' && event.actor === 'scheduler'));

  // Pas de double déclenchement dans le même intervalle.
  assert.deepEqual(await scheduler.tick(), { checked: 0, started: [], skipped: [] });
  advance(FIVE_MIN);
  const second = await scheduler.tick();
  assert.deepEqual(second.started, [created.id]);
  await scheduler.whenIdle();
  assert.equal(engine.listRuns(created.id).length, 2);
  assert.equal(engine.getAgent(created.id).nextScheduledAt, new Date(T0 + 3 * FIVE_MIN).toISOString());
  assert.ok(now() > T0);
});

test('planificateur : tâche par défaut = objectif ; pause, reprise et modifications matérielles', async () => {
  const { engine, scheduler, promptLog, advance, now } = setup();
  const created = engine.createAgent(
    {
      name: 'Sans Tâche Dédiée',
      objective: 'Objectif servant de tâche planifiée',
      autonomy: 'scheduled',
      scheduleIntervalMinutes: 5,
      simulation: false,
    },
    'admin',
  );
  engine.validateAgent(created.id, 'admin');
  engine.activateAgent(created.id, 'admin');

  advance(FIVE_MIN);
  engine.pauseAgent(created.id, 'admin');
  assert.equal(engine.getAgent(created.id).nextScheduledAt, null);
  assert.equal(engine.listDueScheduled(now()).length, 0);
  assert.equal((await scheduler.tick()).checked, 0);

  // Un agent en pause doit être revalidé avant réactivation : la planification repart à zéro.
  const revalidated = engine.validateAgent(created.id, 'admin');
  assert.equal(revalidated.nextScheduledAt, null);
  const resumed = engine.activateAgent(created.id, 'admin');
  assert.equal(resumed.nextScheduledAt, new Date(now() + FIVE_MIN).toISOString());
  assert.equal((await scheduler.tick()).checked, 0, 'la reprise ne déclenche pas immédiatement');

  // Modification non matérielle : l'agent reste actif et planifié.
  const described = engine.updateAgent(created.id, { description: 'Description ajustée' }, 'admin');
  assert.equal(described.status, 'active');
  assert.equal(described.nextScheduledAt, resumed.nextScheduledAt);

  // Modification matérielle : retour en brouillon, planification suspendue.
  const changed = engine.updateAgent(created.id, { scheduleTask: 'Nouvelle tâche' }, 'admin');
  assert.equal(changed.status, 'draft');
  assert.equal(changed.nextScheduledAt, null);
  assert.throws(() => engine.activateAgent(created.id, 'admin'), (error: any) => error.code === 'invalid_transition');

  engine.validateAgent(created.id, 'admin');
  engine.activateAgent(created.id, 'admin');
  advance(FIVE_MIN);
  assert.equal((await scheduler.tick()).started.length, 1);
  await scheduler.whenIdle();
  assert.equal(engine.listRuns(created.id)[0].task, 'Nouvelle tâche');

  // Passage en autonomie manuelle : plus aucune échéance.
  const manual = engine.updateAgent(created.id, { autonomy: 'manual' }, 'admin');
  assert.equal(manual.status, 'draft');
  assert.equal(manual.scheduleIntervalMinutes, null);
  assert.equal(manual.nextScheduledAt, null);
  engine.validateAgent(created.id, 'admin');
  const manualActive = engine.activateAgent(created.id, 'admin');
  assert.equal(manualActive.nextScheduledAt, null);
  advance(10 * FIVE_MIN);
  assert.equal((await scheduler.tick()).checked, 0);
  assert.ok(promptLog.length >= 1);
});

test('planificateur : simulation respectée, agents manuels ignorés', async () => {
  const { engine, scheduler, advance } = setup();
  const manual = engine.createAgent({ name: 'Manuel', objective: 'Rester manuel', simulation: false }, 'admin');
  engine.validateAgent(manual.id, 'admin');
  engine.activateAgent(manual.id, 'admin');

  const simulated = engine.createAgent(
    {
      name: 'Planifié Simulation',
      objective: 'Simuler une veille',
      autonomy: 'scheduled',
      scheduleIntervalMinutes: 5,
      simulation: true,
    },
    'admin',
  );
  engine.validateAgent(simulated.id, 'admin');
  engine.activateAgent(simulated.id, 'admin');

  advance(FIVE_MIN);
  const tick = await scheduler.tick();
  assert.deepEqual(tick.started, [simulated.id]);
  assert.deepEqual(tick.skipped, []);
  await scheduler.whenIdle();
  const run = engine.listRuns(simulated.id)[0];
  assert.equal(run.simulation, true);
  assert.equal(run.trigger, 'schedule');
  assert.equal(engine.listRuns(manual.id).length, 0);
  assert.equal(engine.getAgent(manual.id).stats.runs, 0);
});

test('planificateur : quota quotidien refusé → audit denied, pas de seconde exécution, échéance avancée', async () => {
  const { engine, scheduler, audit, advance } = setup();
  const created = engine.createAgent(
    {
      name: 'Quota Planifié',
      objective: 'Une seule exécution par jour',
      autonomy: 'scheduled',
      scheduleIntervalMinutes: 5,
      simulation: false,
      limits: { maxDailyRuns: 1 },
    },
    'admin',
  );
  engine.validateAgent(created.id, 'admin');
  engine.activateAgent(created.id, 'admin');

  advance(FIVE_MIN);
  assert.equal((await scheduler.tick()).started.length, 1);
  await scheduler.whenIdle();
  assert.equal(engine.listRuns(created.id).length, 1);

  advance(FIVE_MIN);
  const second = await scheduler.tick();
  assert.deepEqual(second.started, [created.id]);
  await scheduler.whenIdle();
  assert.equal(engine.listRuns(created.id).length, 1, 'le quota quotidien bloque la seconde exécution');
  assert.equal(engine.getAgent(created.id).stats.runs, 1);
  assert.equal(engine.getAgent(created.id).nextScheduledAt, new Date(T0 + 3 * FIVE_MIN).toISOString());
  assert.ok(
    audit.some(
      (event) => event.action === 'agent.schedule' && event.result === 'denied' && event.details.includes('code=daily_limit_reached'),
    ),
  );
});

test('planificateur : démarrage/arrêt, bornes de période et indicateur d’environnement', () => {
  const { engine } = setup();
  assert.equal(schedulerEnabledFromEnv({}), true);
  assert.equal(schedulerEnabledFromEnv({ AGENT_SCHEDULER_ENABLED: '0' }), false);
  assert.equal(schedulerEnabledFromEnv({ AGENT_SCHEDULER_ENABLED: 'off' }), false);
  assert.equal(schedulerEnabledFromEnv({ AGENT_SCHEDULER_ENABLED: 'oui' }), true);
  assert.equal(new AgentScheduler({ engine, tickMs: 10 }).tickMs, 1000);
  assert.equal(new AgentScheduler({ engine, tickMs: 999_999 }).tickMs, 300_000);
  const scheduler = new AgentScheduler({ engine });
  assert.equal(scheduler.running, false);
  scheduler.start();
  assert.equal(scheduler.running, true);
  scheduler.start();
  assert.equal(scheduler.running, true);
  scheduler.stop();
  assert.equal(scheduler.running, false);
  scheduler.stop();
});

test('route /scheduler : statut lisible et non capturé par /:id', async () => {
  const app = express();
  app.use(express.json());
  const stateDir = tempDir();
  const handle = registerAgentPlatform(app, {
    stateDir,
    env: {},
    isPermissionAllowed: () => true,
    anyKeyConfigured: () => false,
    router: fakeRouter() as any,
    enableScheduler: false,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    const created = await fetch(`${base}/api/v1/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Statut Planifié',
        objective: 'Vérifier la route de statut',
        autonomy: 'scheduled',
        scheduleIntervalMinutes: 15,
        scheduleTask: 'Tâche de statut',
      }),
    }).then((res) => res.json() as Promise<any>);
    assert.equal(created.success, true);
    const id = created.agent.id;
    await fetch(`${base}/api/v1/agents/${id}/validate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    await fetch(`${base}/api/v1/agents/${id}/activate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });

    const res = await fetch(`${base}/api/v1/agents/scheduler`);
    assert.equal(res.status, 200);
    const data: any = await res.json();
    assert.equal(data.success, true);
    assert.equal(data.enabled, false);
    assert.equal(data.running, false);
    assert.equal(data.tickMs, 30_000);
    assert.equal(data.scheduled.length, 1);
    assert.equal(data.scheduled[0].id, id);
    assert.equal(data.scheduled[0].status, 'active');
    assert.equal(data.scheduled[0].intervalMinutes, 15);
    assert.ok(data.scheduled[0].nextScheduledAt);
    assert.equal(handle.scheduler.running, false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
