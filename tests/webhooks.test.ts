import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { registerAgentPlatform } from '../server-platform/agent-routes';
import type { AgentAuditEvent } from '../server-platform/agents';
import {
  WEBHOOK_MIN_SECRET_LENGTH,
  signWebhookPayload,
  verifyWebhookSignature,
  webhookSecretEnvName,
  webhookSecretFor,
  webhookToleranceMs,
} from '../server-platform/webhooks';

const SECRET = 'secret-webhook-test-0123456789abcdef';

function fakeRouter() {
  return {
    listProviders: () => [
      { id: 'fake', label: 'Faux fournisseur', kind: 'openai-chat', model: 'fake-1', configured: true, requiresKey: false, anonymous: true, priority: 1, coolingDown: false, cooldownRemainingMs: 0, quotaNote: 'test', docs: '' },
    ],
    complete: async () => ({
      ok: true,
      text: JSON.stringify({ type: 'final', answer: 'Réponse webhook de test.' }),
      providerId: 'fake',
      providerLabel: 'Faux fournisseur',
      model: 'fake-1',
      latencyMs: 1,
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

async function buildPlatform(env: Record<string, string | undefined>, audit?: (event: AgentAuditEvent) => void) {
  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as any).rawBody = Buffer.from(buf);
      },
    }),
  );
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-webhooks-'));
  const handle = registerAgentPlatform(app, {
    stateDir,
    env,
    isPermissionAllowed: () => true,
    anyKeyConfigured: () => false,
    router: fakeRouter() as any,
    audit,
    enableScheduler: false,
  });
  const { base, close } = await listen(app);
  return { base, close, handle, stateDir };
}

async function callJson(base: string, method: string, pathname: string, body?: unknown) {
  const res = await fetch(base + pathname, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as any };
}

function sign(agentId: string, rawBody: string, secret = SECRET, timestamp?: string) {
  const ts = timestamp ?? String(Math.floor(Date.now() / 1000));
  const signature = signWebhookPayload(secret, ts, agentId, rawBody);
  return { 'X-Jarvis-Timestamp': ts, 'X-Jarvis-Signature': `sha256=${signature}` };
}

async function postWebhook(base: string, agentId: string, rawBody: string, headers: Record<string, string>) {
  const res = await fetch(`${base}/api/v1/agents/webhooks/${agentId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: rawBody,
  });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as any };
}

test('secrets webhook : variables d’environnement uniquement, longueur minimale, secret dédié prioritaire', () => {
  assert.equal(WEBHOOK_MIN_SECRET_LENGTH, 16);
  assert.equal(webhookSecretEnvName('ag_veille-notes'), 'AGENT_WEBHOOK_SECRET_AG_VEILLE_NOTES');
  assert.equal(webhookSecretFor({}, 'ag_test').secret, null);
  assert.equal(webhookSecretFor({ AGENT_WEBHOOK_SECRET: 'trop-court' }, 'ag_test').secret, null);
  assert.deepEqual(webhookSecretFor({ AGENT_WEBHOOK_SECRET: SECRET }, 'ag_test'), { secret: SECRET, source: 'global' });
  const specific = 'secret-dedie-agent-0123456789';
  assert.deepEqual(webhookSecretFor({ AGENT_WEBHOOK_SECRET: SECRET, AGENT_WEBHOOK_SECRET_AG_TEST: specific }, 'ag_test'), {
    secret: specific,
    source: 'agent',
  });
  assert.equal(webhookToleranceMs({}), 300_000);
  assert.equal(webhookToleranceMs({ AGENT_WEBHOOK_TOLERANCE_SECONDS: '120' }), 120_000);
  assert.equal(webhookToleranceMs({ AGENT_WEBHOOK_TOLERANCE_SECONDS: '5' }), 300_000);
  assert.equal(webhookToleranceMs({ AGENT_WEBHOOK_TOLERANCE_SECONDS: '99999' }), 900_000);
});

test('vérification HMAC : signature valide, altération, mauvais agent, horodatage, rejeu', () => {
  const now = 1_700_000_000_000;
  const timestamp = '1700000000';
  const body = '{"task":"Faire le point"}';
  const signature = `sha256=${signWebhookPayload(SECRET, timestamp, 'ag_test', body)}`;
  const base = { secret: SECRET, agentId: 'ag_test', rawBody: body, timestamp, signature, now, toleranceMs: 300_000 };

  const cache = new Map<string, number>();
  const first = verifyWebhookSignature({ ...base, replayCache: cache });
  assert.equal(first.ok, true);
  assert.equal(first.timestamp, 1_700_000_000);

  const replay = verifyWebhookSignature({ ...base, replayCache: cache });
  assert.equal(replay.ok, false);
  assert.equal(replay.code, 'replay_detected');
  assert.equal(replay.status, 409);

  // Même signature acceptée par un cache neuf (pas de faux positif).
  assert.equal(verifyWebhookSignature({ ...base }).ok, true);

  const tampered = verifyWebhookSignature({ ...base, rawBody: '{"task":"Autre chose"}' });
  assert.equal(tampered.code, 'invalid_signature');
  assert.equal(tampered.status, 401);

  const otherAgent = verifyWebhookSignature({ ...base, agentId: 'ag_autre' });
  assert.equal(otherAgent.code, 'invalid_signature');

  const wrongSecret = verifyWebhookSignature({ ...base, secret: 'autre-secret-0123456789abcdef' });
  assert.equal(wrongSecret.code, 'invalid_signature');

  assert.equal(verifyWebhookSignature({ ...base, signature: undefined }).code, 'missing_signature');
  assert.equal(verifyWebhookSignature({ ...base, timestamp: undefined }).code, 'missing_signature');
  assert.equal(verifyWebhookSignature({ ...base, signature: 'sha256=abc' }).code, 'invalid_signature');
  assert.equal(verifyWebhookSignature({ ...base, timestamp: '1700000' }).code, 'timestamp_out_of_range');
  assert.equal(verifyWebhookSignature({ ...base, timestamp: 'hier' }).code, 'invalid_timestamp');
  // Signature sans préfixe sha256= acceptée.
  assert.equal(verifyWebhookSignature({ ...base, signature: signature.replace('sha256=', '') }).ok, true);
});

test('route webhook : déclenche un agent actif, refuse rejeu et altération, journalise l’audit', async () => {
  const audit: AgentAuditEvent[] = [];
  const { base, close } = await buildPlatform({ AGENT_WEBHOOK_SECRET: SECRET }, (event) => audit.push(event));
  try {
    const created = await callJson(base, 'POST', '/api/v1/agents', {
      name: 'Webhook Réel',
      objective: 'Répondre aux webhooks signés',
      simulation: false,
    });
    assert.equal(created.status, 201);
    const id = created.data.agent.id;
    assert.equal(created.data.agent.autonomy, 'manual');
    await callJson(base, 'POST', `/api/v1/agents/${id}/validate`, {});
    await callJson(base, 'POST', `/api/v1/agents/${id}/activate`, {});

    const body = JSON.stringify({ task: 'Faire le point sur les notes' });
    const headers = sign(id, body);
    const ok = await postWebhook(base, id, body, headers);
    assert.equal(ok.status, 200);
    assert.equal(ok.data.success, true);
    assert.equal(ok.data.reply, 'Réponse webhook de test.');
    assert.equal(ok.data.simulation, false);
    assert.ok(ok.data.runId);

    const replay = await postWebhook(base, id, body, headers);
    assert.equal(replay.status, 409);
    assert.equal(replay.data.code, 'replay_detected');

    const tamperedBody = JSON.stringify({ task: 'Autre tâche' });
    const tampered = await postWebhook(base, id, tamperedBody, headers);
    assert.equal(tampered.status, 401);
    assert.equal(tampered.data.code, 'invalid_signature');

    const wrongAgent = await postWebhook(base, id, body, sign('ag_inconnu', body));
    assert.equal(wrongAgent.status, 401);

    const missing = await postWebhook(base, id, body, {});
    assert.equal(missing.status, 401);
    assert.equal(missing.data.code, 'missing_signature');

    const runs = await callJson(base, 'GET', `/api/v1/agents/${id}/runs`);
    assert.equal(runs.data.count, 1);
    assert.equal(runs.data.runs[0].actor, 'webhook');
    assert.equal(runs.data.runs[0].trigger, 'webhook');
    assert.equal(runs.data.runs[0].task, 'Faire le point sur les notes');

    const denied = audit.filter((event) => event.action === 'agent.webhook' && event.result === 'denied');
    assert.ok(denied.length >= 3);
    assert.ok(denied.every((event) => !JSON.stringify(event).includes(SECRET)));
    assert.ok(audit.some((event) => event.action === 'agent.run' && event.result === 'success' && event.actor === 'webhook'));
  } finally {
    await close();
  }
});

test('route webhook : la simulation de l’agent ne peut pas être contournée, corps invalide refusé', async () => {
  const { base, close } = await buildPlatform({ AGENT_WEBHOOK_SECRET: SECRET });
  try {
    const created = await callJson(base, 'POST', '/api/v1/agents', {
      name: 'Webhook Simu',
      objective: 'Rester en simulation',
      tools: ['notes_list'],
      simulation: true,
    });
    const id = created.data.agent.id;
    await callJson(base, 'POST', `/api/v1/agents/${id}/validate`, {});

    const body = JSON.stringify({ task: 'Lister les notes', simulation: false });
    const result = await postWebhook(base, id, body, sign(id, body));
    assert.equal(result.status, 200);
    assert.equal(result.data.success, true);
    assert.equal(result.data.simulation, true, 'le webhook ne peut pas imposer le mode réel');
    const runs = await callJson(base, 'GET', `/api/v1/agents/${id}/runs`);
    assert.equal(runs.data.runs[0].simulation, true);
    assert.deepEqual(runs.data.runs[0].toolsUsed, []);

    const arrayBody = '[1,2,3]';
    const invalidBody = await postWebhook(base, id, arrayBody, sign(id, arrayBody));
    assert.equal(invalidBody.status, 400);
    assert.equal(invalidBody.data.code, 'invalid_body');

    const shortTask = JSON.stringify({ task: 'x' });
    const refusedTask = await postWebhook(base, id, shortTask, sign(id, shortTask));
    assert.equal(refusedTask.status, 400);
    assert.equal(refusedTask.data.code, 'invalid_task');
  } finally {
    await close();
  }
});

test('route webhook : agent inconnu (signature valide) → 404, webhook désactivé sans secret → 503', async () => {
  const configured = await buildPlatform({ AGENT_WEBHOOK_SECRET: SECRET });
  try {
    const body = JSON.stringify({ task: 'Bonjour' });
    const unknown = await postWebhook(configured.base, 'ag_absent', body, sign('ag_absent', body));
    assert.equal(unknown.status, 404);
    assert.equal(unknown.data.code, 'agent_not_found');
  } finally {
    await configured.close();
  }

  const disabled = await buildPlatform({});
  try {
    const created = await callJson(disabled.base, 'POST', '/api/v1/agents', {
      name: 'Sans Secret',
      objective: 'Ne pas être joignable',
    });
    const id = created.data.agent.id;
    const body = JSON.stringify({ task: 'Bonjour' });
    const result = await postWebhook(disabled.base, id, body, sign(id, body));
    assert.equal(result.status, 503);
    assert.equal(result.data.code, 'webhook_disabled');

    const status = await callJson(disabled.base, 'GET', `/api/v1/agents/${id}/webhook`);
    assert.equal(status.status, 200);
    assert.equal(status.data.enabled, false);
    assert.equal(status.data.secretSource, null);
  } finally {
    await disabled.close();
  }
});

test('route webhook : fiche de statut sans fuite du secret', async () => {
  const { base, close } = await buildPlatform({ AGENT_WEBHOOK_SECRET: SECRET });
  try {
    const created = await callJson(base, 'POST', '/api/v1/agents', {
      name: 'Fiche Webhook',
      objective: 'Vérifier la fiche de statut',
    });
    const id = created.data.agent.id;
    const status = await callJson(base, 'GET', `/api/v1/agents/${id}/webhook`);
    assert.equal(status.status, 200);
    assert.equal(status.data.enabled, true);
    assert.equal(status.data.secretSource, 'global');
    assert.equal(status.data.algorithm, 'HMAC-SHA256');
    assert.equal(status.data.path, `/api/v1/agents/webhooks/${id}`);
    assert.equal(status.data.toleranceSeconds, 300);
    assert.ok(!JSON.stringify(status.data).includes(SECRET));
  } finally {
    await close();
  }
});
