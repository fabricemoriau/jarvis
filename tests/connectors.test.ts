import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createConnectorHub, createNotifyTool } from '../server-platform/connectors';
import { registerAgentPlatform } from '../server-platform/agent-routes';
import type { AgentAuditEvent } from '../server-platform/agents';

const WEBHOOK_URL = 'https://hooks.exemple.test/evenements';
const WEBHOOK_ALLOW = 'hooks.exemple.test';
const TELEGRAM_TOKEN = '123456789:AAHfakeTokenForTests_0123456789abcd';
const TELEGRAM_CHAT = '-1001234567890';
const DISCORD_URL = 'https://discord.com/api/webhooks/123456789/abcdefTOKENsecret0123456789';
const MATRIX_URL = 'https://matrix.exemple.test';
const MATRIX_TOKEN = 'syt_fake_matrix_token_0123456789abcdef';
const MATRIX_ROOM = '!salon:exemple.test';
const OUT_SECRET = 'secret-sortant-0123456789abcdef';

const ALL_SECRETS = [WEBHOOK_URL, TELEGRAM_TOKEN, DISCORD_URL, MATRIX_TOKEN, OUT_SECRET];

function fullEnv(): Record<string, string> {
  return {
    AGENT_CONNECTOR_WEBHOOK_URL: WEBHOOK_URL,
    AGENT_CONNECTOR_ALLOWLIST: WEBHOOK_ALLOW,
    AGENT_CONNECTOR_WEBHOOK_SECRET: OUT_SECRET,
    TELEGRAM_BOT_TOKEN: TELEGRAM_TOKEN,
    TELEGRAM_CHAT_ID: TELEGRAM_CHAT,
    DISCORD_WEBHOOK_URL: DISCORD_URL,
    MATRIX_HOMESERVER_URL: MATRIX_URL,
    MATRIX_ACCESS_TOKEN: MATRIX_TOKEN,
    MATRIX_ROOM_ID: MATRIX_ROOM,
  };
}

const publicLookup = async () => ['93.184.216.34'];

function noLeak(text: string) {
  for (const secret of ALL_SECRETS) assert.ok(!text.includes(secret), `fuite de secret détectée (${secret.slice(0, 12)}…)`);
}

function makeFetch(status = 200, body = '{"ok":true}') {
  const calls: Array<{ url: string; init: any }> = [];
  const fetchImpl = async (url: string, init: any) => {
    calls.push({ url, init });
    return new Response(body, { status, headers: { 'content-type': 'application/json' } });
  };
  return { calls, fetchImpl };
}

test('connecteurs : inventaire sans configuration et sans fuite de secret', () => {
  const hubEmpty = createConnectorHub({ env: {}, lookup: publicLookup });
  const empty = hubEmpty.list();
  assert.deepEqual(empty.map((entry) => entry.id), ['webhook', 'telegram', 'discord', 'matrix']);
  assert.equal(hubEmpty.configuredIds().length, 0);
  for (const entry of empty) {
    assert.equal(entry.configured, false);
    assert.ok(entry.missing.length > 0);
  }

  const hub = createConnectorHub({ env: fullEnv(), lookup: publicLookup });
  const list = hub.list();
  assert.deepEqual(hub.configuredIds(), ['webhook', 'telegram', 'discord', 'matrix']);
  assert.ok(list.every((entry) => entry.configured && entry.missing.length === 0));
  noLeak(JSON.stringify(list));
});

test('connecteurs : configurations invalides refusées (http, hôte hors liste blanche, secret trop court, jetons mal formés)', () => {
  const hub = createConnectorHub({
    env: {
      AGENT_CONNECTOR_WEBHOOK_URL: 'http://hooks.exemple.test/x',
      AGENT_CONNECTOR_ALLOWLIST: WEBHOOK_ALLOW,
      AGENT_CONNECTOR_WEBHOOK_SECRET: 'court',
      TELEGRAM_BOT_TOKEN: 'jeton avec espaces',
      TELEGRAM_CHAT_ID: '-100123',
      DISCORD_WEBHOOK_URL: 'https://evil.example/api/webhooks/1/abc',
      MATRIX_HOMESERVER_URL: 'https://matrix.exemple.test',
      MATRIX_ACCESS_TOKEN: MATRIX_TOKEN,
      MATRIX_ROOM_ID: 'salon-invalide',
    },
    lookup: publicLookup,
  });
  const list = hub.list();
  assert.equal(list.every((entry) => !entry.configured), true);
  const webhook = list.find((entry) => entry.id === 'webhook')!;
  assert.ok(webhook.missing.some((item) => item.includes('https')));
  assert.ok(webhook.missing.some((item) => item.includes('16 caractères')));
  const telegram = list.find((entry) => entry.id === 'telegram')!;
  assert.ok(telegram.missing.some((item) => item.includes('TELEGRAM_BOT_TOKEN')));
  const discord = list.find((entry) => entry.id === 'discord')!;
  assert.ok(discord.missing.some((item) => item.includes('Discord')));
  const matrix = list.find((entry) => entry.id === 'matrix')!;
  assert.ok(matrix.missing.some((item) => item.includes('MATRIX_ROOM_ID')));
  noLeak(JSON.stringify(list));
});

test('connecteur webhook sortant : POST signé HMAC, liste blanche et audit sans secret', async () => {
  const audits: AgentAuditEvent[] = [];
  const { calls, fetchImpl } = makeFetch();
  const env = fullEnv();
  const hub = createConnectorHub({ env, lookup: publicLookup, fetchImpl, audit: (e) => audits.push(e), now: () => 1_800_000_000_000 });

  const res = await hub.send('webhook', 'Bonjour\r\n  au   revoir  ', { agentId: 'ag_veille', runId: 'run_1' });
  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, WEBHOOK_URL);
  assert.equal(calls[0].init.method, 'POST');
  const body = String(calls[0].init.body);
  const payload = JSON.parse(body);
  assert.equal(payload.event, 'agent.notify');
  assert.equal(payload.message, 'Bonjour\n au revoir');
  assert.equal(payload.agentId, 'ag_veille');
  assert.equal(payload.runId, 'run_1');
  assert.equal(payload.sentAt, new Date(1_800_000_000_000).toISOString());
  const ts = calls[0].init.headers['X-Jarvis-Timestamp'];
  const expected = crypto.createHmac('sha256', OUT_SECRET).update(`${ts}.${body}`, 'utf8').digest('hex');
  assert.equal(calls[0].init.headers['X-Jarvis-Signature'], `sha256=${expected}`);
  assert.equal(calls[0].init.headers['X-Jarvis-Event'], 'agent.notify');

  // hôte hors liste blanche : aucun appel réseau, échec audité sans URL ni secret
  const envBlocked = { ...env, AGENT_CONNECTOR_WEBHOOK_URL: 'https://autre.exemple.test/evenements' };
  const hubBlocked = createConnectorHub({ env: envBlocked, lookup: publicLookup, fetchImpl, audit: (e) => audits.push(e) });
  const blocked = await hubBlocked.send('webhook', 'Message bloqué', { agentId: 'ag_veille' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'not_configured');
  assert.equal(calls.length, 1);
  noLeak(JSON.stringify(blocked));

  assert.equal(audits[0].action, 'agent.notify');
  assert.equal(audits[0].result, 'success');
  assert.equal(audits[0].actor, 'agent:ag_veille');
  assert.match(audits[0].details || '', /connector=webhook http=200/);
  assert.equal(audits[1].result, 'failure');
  noLeak(JSON.stringify(audits));
});

test('connecteurs Telegram, Discord et Matrix : requêtes conformes et secrets jamais exposés', async () => {
  const audits: AgentAuditEvent[] = [];
  const { calls, fetchImpl } = makeFetch(200, '{"ok":true,"event_id":"$abc"}');
  const hub = createConnectorHub({ env: fullEnv(), lookup: publicLookup, fetchImpl, audit: (e) => audits.push(e) });

  const tg = await hub.send('telegram', 'Alerte Telegram', { agentId: 'ag_1' });
  assert.equal(tg.ok, true);
  assert.equal(calls[0].url, `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    chat_id: TELEGRAM_CHAT,
    text: 'Alerte Telegram',
    disable_web_page_preview: true,
  });

  const dc = await hub.send('discord', 'Alerte Discord', { agentId: 'ag_1' });
  assert.equal(dc.ok, true);
  assert.equal(calls[1].url, DISCORD_URL);
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    content: 'Alerte Discord',
    allowed_mentions: { parse: [] },
  });

  const mx = await hub.send('matrix', 'Alerte Matrix', { agentId: 'ag_1' });
  assert.equal(mx.ok, true);
  assert.equal(calls[2].init.method, 'PUT');
  assert.match(calls[2].url, /^https:\/\/matrix\.exemple\.test\/_matrix\/client\/v3\/rooms\/!salon%3Aexemple\.test\/send\/m\.room\.message\/jarvis-/);
  assert.equal(calls[2].init.headers.Authorization, `Bearer ${MATRIX_TOKEN}`);
  assert.deepEqual(JSON.parse(calls[2].init.body), { msgtype: 'm.text', body: 'Alerte Matrix' });

  assert.equal(audits.length, 3);
  assert.ok(audits.every((entry) => entry.action === 'agent.notify' && entry.result === 'success'));
  noLeak(JSON.stringify(audits));
  noLeak(JSON.stringify([tg, dc, mx]));
});

test('connecteurs : erreurs génériques, audit d’échec et aucun appel réseau', async () => {
  const audits: AgentAuditEvent[] = [];
  const { calls, fetchImpl } = makeFetch(500, '{"error":"boom"}');
  const hub = createConnectorHub({
    env: { DISCORD_WEBHOOK_URL: DISCORD_URL },
    lookup: publicLookup,
    fetchImpl,
    audit: (e) => audits.push(e),
  });

  const unknown = await hub.send('irc', 'texte');
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, 'unknown_connector');
  const empty = await hub.send('discord', '   \n  ');
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'invalid_message');
  const notReady = await hub.send('webhook', 'texte');
  assert.equal(notReady.ok, false);
  assert.equal(notReady.code, 'not_configured');
  const failed = await hub.send('discord', 'texte');
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'send_failed');
  assert.equal(failed.status, 500);
  assert.equal(calls.length, 1);
  assert.equal(audits.length, 4);
  assert.ok(audits.every((entry) => entry.result === 'failure'));
  noLeak(JSON.stringify(audits));
  noLeak(JSON.stringify([unknown, notReady, failed]));
});

test('outil notify : permission dédiée, risque d’écriture, succès et échec résumés', async () => {
  const { calls, fetchImpl } = makeFetch();
  const hub = createConnectorHub({ env: fullEnv(), lookup: publicLookup, fetchImpl });
  const tool = createNotifyTool(hub);
  assert.equal(tool.id, 'notify');
  assert.equal(tool.permission, 'connectors.notify');
  assert.equal(tool.risk, 'write');

  const ok = await tool.execute(
    { connector: 'telegram', message: 'Résumé de veille' },
    { agentId: 'ag_1', runId: 'run_1', simulation: false },
  );
  assert.equal(ok.ok, true);
  assert.match(ok.summary, /Notification envoyée via telegram/);
  assert.deepEqual(ok.data, { connector: 'telegram', status: 200 });
  assert.equal(calls.length, 1);

  const bad = await tool.execute(
    { connector: 'irc', message: 'x' },
    { agentId: 'ag_1', runId: 'run_1', simulation: false },
  );
  assert.equal(bad.ok, false);
  assert.match(bad.summary, /Notification non envoyée via irc/);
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

test('routes connecteurs : inventaire masqué, envoi manuel audité, aucune capture par /:id', async () => {
  const audits: AgentAuditEvent[] = [];
  const { calls, fetchImpl } = makeFetch();
  const app = express();
  app.use(express.json());
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-connectors-'));
  registerAgentPlatform(app, {
    stateDir,
    env: fullEnv(),
    isPermissionAllowed: (key) => key === 'connectors.notify',
    anyKeyConfigured: () => false,
    lookup: publicLookup,
    httpFetchImpl: fetchImpl,
    audit: (event) => audits.push(event),
    router: {
      listProviders: () => [],
      complete: async () => ({ ok: false }),
    } as any,
  });
  const { base, close } = await listen(app);
  try {
    const listRes = await fetch(base + '/api/v1/agents/connectors');
    const listText = await listRes.text();
    const list = JSON.parse(listText);
    assert.equal(listRes.status, 200);
    assert.equal(list.count, 4);
    assert.deepEqual(list.configured, ['webhook', 'telegram', 'discord', 'matrix']);
    assert.equal(list.notifyPermissionAllowed, true);
    assert.deepEqual(list.connectors.map((entry: any) => entry.id), ['webhook', 'telegram', 'discord', 'matrix']);
    noLeak(listText);

    const sendRes = await fetch(base + '/api/v1/agents/connectors/telegram/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Jarvis-Client': 'smoke-connecteurs' },
      body: JSON.stringify({ message: 'Test manuel' }),
    });
    const sendText = await sendRes.text();
    const send = JSON.parse(sendText);
    assert.equal(sendRes.status, 200);
    assert.equal(send.success, true);
    assert.equal(send.connectorId, 'telegram');
    assert.equal(calls.length, 1);
    noLeak(sendText);
    const notifyAudit = audits.find((entry) => entry.action === 'agent.notify');
    assert.equal(notifyAudit?.result, 'success');
    assert.equal(notifyAudit?.actor, 'admin:smoke-connecteurs');
    noLeak(JSON.stringify(audits));

    const unknownRes = await fetch(base + '/api/v1/agents/connectors/irc/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Test' }),
    });
    assert.equal(unknownRes.status, 404);
    const emptyRes = await fetch(base + '/api/v1/agents/connectors/telegram/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '' }),
    });
    assert.equal(emptyRes.status, 400);
  } finally {
    await close();
  }
});
