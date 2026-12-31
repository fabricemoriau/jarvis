import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { registerAgentPlatform } from '../server-platform/agent-routes';

function fakeRouter() {
  return {
    listProviders: () => [
      { id: 'fake', label: 'Faux fournisseur', kind: 'openai-chat', model: 'fake-1', configured: true, requiresKey: false, anonymous: true, priority: 1, coolingDown: false, cooldownRemainingMs: 0, quotaNote: 'test', docs: '' },
    ],
    complete: async () => ({
      ok: true,
      text: JSON.stringify({ type: 'final', answer: 'Réponse de test.' }),
      providerId: 'fake',
      providerLabel: 'Faux fournisseur',
      model: 'fake-1',
      latencyMs: 2,
      attempts: [],
    }),
  };
}

async function listen(app: express.Express): Promise<{ base: string; close: () => Promise<void> }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as any;
  return {
    base: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function call(base: string, method: string, pathname: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + pathname, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data: any = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function buildApp(requireRole: boolean) {
  const app = express();
  app.use(express.json());
  if (requireRole) {
    app.use((req, _res, next) => {
      const role = String(req.get('x-test-role') || '');
      (req as any).jarvisRole = ['admin', 'operator', 'viewer'].includes(role) ? role : null;
      next();
    });
  }
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-routes-'));
  const handle = registerAgentPlatform(app, {
    stateDir,
    env: {},
    isPermissionAllowed: () => true,
    anyKeyConfigured: () => requireRole,
    router: fakeRouter() as any,
  });
  return { app, stateDir, handle };
}

test('routes agents : parcours complet sans clé configurée (mode LAN historique = administrateur local)', async () => {
  const { app } = buildApp(false);
  const { base, close } = await listen(app);
  try {
    const tools = await call(base, 'GET', '/api/v1/agents/tools');
    assert.equal(tools.status, 200);
    assert.ok(tools.data.tools.some((tool: any) => tool.id === 'notes_list'));
    assert.ok(tools.data.tools.some((tool: any) => tool.id === 'http_fetch'));

    const providers = await call(base, 'GET', '/api/v1/agents/providers');
    assert.equal(providers.status, 200);
    assert.deepEqual(providers.data.configured, ['fake']);
    assert.deepEqual(providers.data.networkAllowlist, []);

    const created = await call(base, 'POST', '/api/v1/agents', {
      name: 'Agent API',
      objective: 'Répondre aux questions de test',
      tools: ['notes_list'],
      simulation: false,
    });
    assert.equal(created.status, 201);
    const id = created.data.agent.id;
    assert.equal(created.data.agent.status, 'draft');

    const refusedRun = await call(base, 'POST', `/api/v1/agents/${id}/run`, { task: 'Bonjour' });
    assert.equal(refusedRun.status, 409);
    assert.equal(refusedRun.data.code, 'agent_not_validated');

    assert.equal((await call(base, 'POST', `/api/v1/agents/${id}/validate`, {})).status, 200);
    const activated = await call(base, 'POST', `/api/v1/agents/${id}/activate`, {});
    assert.equal(activated.status, 200);
    assert.equal(activated.data.agent.status, 'active');

    const run = await call(base, 'POST', `/api/v1/agents/${id}/run`, { task: 'Dis bonjour' });
    assert.equal(run.status, 200);
    assert.equal(run.data.success, true);
    assert.equal(run.data.reply, 'Réponse de test.');
    assert.equal(run.data.simulation, false);
    assert.equal(run.data.run.ok, true);

    const runs = await call(base, 'GET', `/api/v1/agents/${id}/runs`);
    assert.equal(runs.status, 200);
    assert.equal(runs.data.count, 1);

    const list = await call(base, 'GET', '/api/v1/agents');
    assert.equal(list.data.count, 1);

    const missing = await call(base, 'GET', '/api/v1/agents/ag_inconnu');
    assert.equal(missing.status, 404);
    assert.equal(missing.data.code, 'agent_not_found');

    const badField = await call(base, 'POST', '/api/v1/agents', { name: 'Agent', objectif: 'faute de frappe' });
    assert.equal(badField.status, 400);
    assert.equal(badField.data.code, 'unknown_field');
    const badObjective = await call(base, 'POST', '/api/v1/agents', { name: 'Agent sans objectif' });
    assert.equal(badObjective.status, 400);
    assert.equal(badObjective.data.code, 'invalid_objective');
  } finally {
    await close();
  }
});

test('routes agents : rôles lecteur / opérateur / administrateur', async () => {
  const { app } = buildApp(true);
  const { base, close } = await listen(app);
  try {
    const anonymous = await call(base, 'GET', '/api/v1/agents');
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.data.code, 'unauthorized');

    const viewerCreate = await call(base, 'POST', '/api/v1/agents', { name: 'Test', objective: 'Essai' }, { 'x-test-role': 'viewer' });
    assert.equal(viewerCreate.status, 403);
    assert.equal(viewerCreate.data.code, 'forbidden');

    const viewerList = await call(base, 'GET', '/api/v1/agents', undefined, { 'x-test-role': 'viewer' });
    assert.equal(viewerList.status, 200);

    const operatorCreate = await call(
      base,
      'POST',
      '/api/v1/agents',
      { name: 'Agent Op', objective: 'Créé par un opérateur', tools: ['notes_list'] },
      { 'x-test-role': 'operator' },
    );
    assert.equal(operatorCreate.status, 201);
    const id = operatorCreate.data.agent.id;

    for (const action of ['validate', 'activate', 'pause']) {
      const res = await call(base, 'POST', `/api/v1/agents/${id}/${action}`, {}, { 'x-test-role': 'operator' });
      assert.equal(res.status, 200, `${action} doit être permis à l’opérateur`);
    }
    const operatorDelete = await call(base, 'DELETE', `/api/v1/agents/${id}`, undefined, { 'x-test-role': 'operator' });
    assert.equal(operatorDelete.status, 403);

    const viewerPatch = await call(base, 'PATCH', `/api/v1/agents/${id}`, { description: 'x' }, { 'x-test-role': 'viewer' });
    assert.equal(viewerPatch.status, 403);

    const clientHeader = { 'x-test-role': 'operator', 'x-jarvis-client': 'test-suite' };
    const operatorRun = await call(base, 'POST', `/api/v1/agents/${id}/run`, { task: 'Simulation' }, clientHeader);
    assert.equal(operatorRun.status, 200);
    assert.equal(operatorRun.data.success, true);

    const runs = await call(base, 'GET', `/api/v1/agents/${id}/runs`, undefined, clientHeader);
    assert.equal(runs.data.runs[0].actor, 'operator:test-suite');

    const adminDelete = await call(base, 'DELETE', `/api/v1/agents/${id}`, undefined, { 'x-test-role': 'admin' });
    assert.equal(adminDelete.status, 200);
    assert.equal(adminDelete.data.removed, true);
    const afterDelete = await call(base, 'GET', `/api/v1/agents/${id}`, undefined, { 'x-test-role': 'admin' });
    assert.equal(afterDelete.status, 404);

    const invalidRun = await call(base, 'POST', '/api/v1/agents/ag_absent/run', { task: 'Bonjour' }, { 'x-test-role': 'admin' });
    assert.equal(invalidRun.status, 404);
  } finally {
    await close();
  }
});
