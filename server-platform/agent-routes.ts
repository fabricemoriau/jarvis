import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { AgentEngine, AgentError } from './agents';
import type { AgentAuditEvent } from './agents';
import { FreeAiRouter } from './ai-providers';
import { createHttpFetchTool, createLocalReadTools } from './tools';
import type { AgentTool } from './tools';
import { knownSecretValues, redactSecrets } from './atomic-store';
import type { LookupFn } from './net-guard';
import { AgentScheduler } from './scheduler';
import { createConnectorHub, createNotifyTool } from './connectors';
import type { ConnectorHub } from './connectors';
import { AgentMemoryStore, createMemoryTools } from './agent-memory';
import {
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_TIMESTAMP_HEADER,
  verifyWebhookSignature,
  webhookSecretFor,
  webhookToleranceMs,
} from './webhooks';

export type JarvisRole = 'admin' | 'operator' | 'viewer';

export interface RegisterAgentPlatformOptions {
  stateDir: string;
  env?: Record<string, string | undefined>;
  isPermissionAllowed: (key: string) => boolean;
  audit?: (event: AgentAuditEvent) => void;
  /** Vrai si au moins une clé API (admin/opérateur/lecteur) est configurée côté serveur. */
  anyKeyConfigured: () => boolean;
  extraTools?: AgentTool[];
  router?: FreeAiRouter;
  now?: () => number;
  lookup?: LookupFn;
  httpFetchImpl?: (url: string, init: any) => Promise<any>;
  /** Démarre le planificateur d'agents (désactivé par défaut dans les tests). */
  enableScheduler?: boolean;
  /** Période du planificateur (ms) ; défaut : AGENT_SCHEDULER_TICK_MS ou 30 000. */
  schedulerTickMs?: number;
}

export interface AgentPlatformHandle {
  engine: AgentEngine;
  router: FreeAiRouter;
  tools: AgentTool[];
  scheduler: AgentScheduler;
  connectors: ConnectorHub;
  memory: AgentMemoryStore;
}

/** Vrai sauf si AGENT_SCHEDULER_ENABLED vaut 0/false/off/no (défaut : activé). */
export function schedulerEnabledFromEnv(env: Record<string, string | undefined>): boolean {
  return !['0', 'false', 'off', 'no'].includes(String(env.AGENT_SCHEDULER_ENABLED ?? '1').trim().toLowerCase());
}

function parseAllowlist(raw: string | undefined): string[] {
  return String(raw || '')
    .split(/[\s,;]+/)
    .map((entry) => entry.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .filter(Boolean);
}

function roleOf(req: Request, anyKeyConfigured: boolean): JarvisRole | null {
  const role = (req as any).jarvisRole as JarvisRole | null | undefined;
  if (role === 'admin' || role === 'operator' || role === 'viewer') return role;
  // Compatibilité avec le fonctionnement historique : sans aucune clé configurée,
  // le serveur reste ouvert sur le réseau local et agit comme administrateur local.
  if (!anyKeyConfigured) return 'admin';
  return null;
}

const ROLE_LABELS: Record<JarvisRole, string> = {
  admin: 'administrateur (accès complet, dont suppression)',
  operator: 'opérateur (créer, modifier, valider, activer, exécuter)',
  viewer: 'lecteur (consultation uniquement)',
};

export function registerAgentPlatform(app: express.Express, options: RegisterAgentPlatformOptions): AgentPlatformHandle {
  const env = options.env || process.env;
  const now = options.now || (() => Date.now());
  const router = options.router || new FreeAiRouter({ env, now });
  const allowlist = parseAllowlist(env.AGENT_HTTP_ALLOWLIST);
  const connectors = createConnectorHub({
    env,
    now,
    lookup: options.lookup,
    fetchImpl: options.httpFetchImpl,
    audit: options.audit,
  });
  const memory = new AgentMemoryStore({
    stateDir: options.stateDir,
    env,
    now,
    audit: options.audit,
  });
  const tools: AgentTool[] = [
    ...createLocalReadTools(options.stateDir, now),
    createHttpFetchTool({
      allowlist,
      allowHttp: ['1', 'true', 'yes', 'on'].includes(String(env.AGENT_HTTP_ALLOW_HTTP || '').toLowerCase()),
      lookup: options.lookup,
      fetchImpl: options.httpFetchImpl,
      timeoutMs: Math.max(1000, Number(env.AGENT_HTTP_TIMEOUT_MS) || 12_000),
      maxBytes: Math.max(1024, Number(env.AGENT_HTTP_MAX_BYTES) || 128 * 1024),
    }),
    createNotifyTool(connectors),
    ...createMemoryTools(memory),
    ...(options.extraTools || []),
  ];
  const engine = new AgentEngine({
    stateDir: options.stateDir,
    router,
    tools,
    isPermissionAllowed: options.isPermissionAllowed,
    audit: options.audit,
    now,
  });
  const secrets = knownSecretValues(env);
  const scheduler = new AgentScheduler({
    engine,
    audit: options.audit,
    now,
    tickMs: options.schedulerTickMs ?? (Number(env.AGENT_SCHEDULER_TICK_MS) || 30_000),
  });
  const schedulerEnabled = options.enableScheduler === true;
  const webhookReplays = new Map<string, number>();
  const api = express.Router();

  const logError = (error: unknown) => {
    const message = error instanceof AgentError ? error.message : String((error as any)?.message || error);
    console.warn('[JARVIS] Agents API :', redactSecrets(message, secrets).slice(0, 240));
  };

  const fail = (res: Response, error: unknown) => {
    if (error instanceof AgentError) {
      return res.status(error.status).json({ success: false, code: error.code, error: error.message });
    }
    logError(error);
    return res.status(500).json({ success: false, code: 'internal_error', error: 'Erreur interne de la plateforme d’agents.' });
  };

  const guard = (allowed: JarvisRole[]) => (req: Request, res: Response, next: NextFunction) => {
    const role = roleOf(req, options.anyKeyConfigured());
    if (!role) {
      return res.status(401).json({ success: false, code: 'unauthorized', error: 'Authentification requise.' });
    }
    if (!allowed.includes(role)) {
      return res.status(403).json({
        success: false,
        code: 'forbidden',
        error: `Action réservée aux rôles : ${allowed.join(', ')}. Votre rôle : ${role}.`,
      });
    }
    (req as any).agentRole = role;
    return next();
  };

  const actorOf = (req: Request): string => {
    const role = ((req as any).agentRole as JarvisRole) || 'local';
    const client = String(req.get('X-Jarvis-Client') || req.body?.client || '')
      .replace(/[^a-zA-Z0-9_.:-]/g, '')
      .slice(0, 40);
    return client ? `${role}:${client}` : role;
  };

  api.get('/tools', guard(['admin', 'operator', 'viewer']), (_req, res) => {
    res.json({ success: true, count: tools.length, tools: engine.listTools() });
  });

  api.get('/scheduler', guard(['admin', 'operator', 'viewer']), (_req, res) => {
    const scheduled = engine
      .listAgents()
      .filter((agent) => agent.autonomy === 'scheduled')
      .map((agent) => ({
        id: agent.id,
        name: agent.name,
        status: agent.status,
        intervalMinutes: agent.scheduleIntervalMinutes,
        simulation: agent.simulation,
        scheduleTask: agent.scheduleTask || null,
        lastScheduledAt: agent.lastScheduledAt,
        nextScheduledAt: agent.nextScheduledAt,
      }));
    res.json({
      success: true,
      enabled: schedulerEnabled,
      running: scheduler.running,
      tickMs: scheduler.tickMs,
      lastTickAt: scheduler.lastTickAt,
      pendingRuns: scheduler.pendingCount,
      scheduled,
    });
  });

  // Webhook entrant signé (HMAC-SHA256) : déclenche l'agent sans clé API JARVIS.
  // La simulation ne peut pas être forcée à false par l'appelant : l'agent garde son mode.
  api.post('/webhooks/:id', async (req, res) => {
    const agentId = String(req.params.id || '').slice(0, 80);
    const { secret } = webhookSecretFor(env, agentId);
    if (!secret) {
      return res.status(503).json({
        success: false,
        code: 'webhook_disabled',
        error: 'Webhook désactivé pour cet agent : aucun secret configuré (AGENT_WEBHOOK_SECRET ou AGENT_WEBHOOK_SECRET_<ID>, 16 caractères minimum).',
      });
    }
    const raw = (req as any).rawBody;
    if (!Buffer.isBuffer(raw) && typeof raw !== 'string') {
      return res.status(500).json({
        success: false,
        code: 'raw_body_unavailable',
        error: 'Corps brut indisponible : la vérification HMAC exige la capture du corps brut.',
      });
    }
    const rawBody = Buffer.isBuffer(raw) ? raw.toString('utf8') : raw;
    const verified = verifyWebhookSignature({
      secret,
      agentId,
      rawBody,
      timestamp: req.get('X-Jarvis-Timestamp') || undefined,
      signature: req.get('X-Jarvis-Signature') || undefined,
      now: now(),
      toleranceMs: webhookToleranceMs(env),
      replayCache: webhookReplays,
    });
    if (!verified.ok) {
      try {
        options.audit?.({
          action: 'agent.webhook',
          result: 'denied',
          actor: 'webhook',
          details: `agent=${agentId} motif=${verified.code || 'invalide'}`,
        });
      } catch {
        /* l'audit ne doit jamais bloquer la réponse */
      }
      return res.status(verified.status || 401).json({ success: false, code: verified.code, error: verified.error });
    }
    if (Buffer.byteLength(rawBody, 'utf8') > 256 * 1024) {
      return res.status(413).json({ success: false, code: 'payload_too_large', error: 'Corps webhook trop volumineux (256 Ko maximum).' });
    }
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ success: false, code: 'invalid_body', error: 'Corps JSON objet attendu : { "task": "…" }.' });
    }
    try {
      const run = await engine.runAgent(agentId, req.body.task, {
        actor: 'webhook',
        trigger: 'webhook',
      });
      return res.json({
        success: run.ok,
        simulation: run.simulation,
        reply: run.reply,
        error: run.error,
        toolsUsed: run.toolsUsed,
        durationMs: run.durationMs,
        runId: run.id,
        run,
      });
    } catch (error) {
      return fail(res, error);
    }
  });

  api.get('/providers', guard(['admin', 'operator', 'viewer']), (_req, res) => {
    const providers = router.listProviders();
    res.json({
      success: true,
      providers,
      configured: providers.filter((provider) => provider.configured).map((provider) => provider.id),
      networkAllowlist: allowlist,
    });
  });

  // Connecteurs sortants : la configuration reste en variables d'environnement,
  // seuls l'état configuré et les noms de variables manquantes sont exposés.
  api.get('/connectors', guard(['admin', 'operator', 'viewer']), (_req, res) => {
    const list = connectors.list();
    res.json({
      success: true,
      count: list.length,
      configured: connectors.configuredIds(),
      notifyPermissionAllowed: options.isPermissionAllowed('connectors.notify'),
      connectors: list,
    });
  });

  api.post('/connectors/:id/send', guard(['admin', 'operator']), async (req, res) => {
    try {
      const result = await connectors.send(String(req.params.id || ''), req.body?.message, {
        actor: actorOf(req),
      });
      const status = result.ok
        ? 200
        : result.code === 'unknown_connector'
          ? 404
          : result.code === 'invalid_message'
            ? 400
            : result.code === 'not_configured'
              ? 503
              : 502;
      res.status(status).json({ success: result.ok, ...result });
    } catch (error) {
      fail(res, error);
    }
  });

  const requireMemoryPermission = (res: Response, key: 'agents.memory.read' | 'agents.memory.write'): boolean => {
    if (options.isPermissionAllowed(key)) return true;
    res.status(403).json({
      success: false,
      code: 'permission_denied',
      error: `Autorisation « ${key} » désactivée dans les réglages de JARVIS.`,
    });
    return false;
  };

  // Mémoire structurée (agent-memory.json) : lisible/écrivable via API selon les
  // autorisations globales agents.memory.read (vraie par défaut) et
  // agents.memory.write (fausse par défaut). Déclarée avant /:id.
  api.get('/memory', guard(['admin', 'operator', 'viewer']), (req, res) => {
    if (!requireMemoryPermission(res, 'agents.memory.read')) return;
    try {
      const scopeRaw = String(req.query.scope || 'all').trim().toLowerCase();
      const scope = scopeRaw === 'shared' || scopeRaw === 'agent' ? scopeRaw : 'all';
      const query = String(req.query.q || req.query.query || '').slice(0, 200);
      const tag = req.query.tag === undefined ? undefined : String(req.query.tag).slice(0, 32);
      const agentId = req.query.agentId === undefined ? undefined : String(req.query.agentId).slice(0, 80);
      const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 50));
      const entries = memory.list({ scope, agentId, query, tag, limit });
      res.json({ success: true, count: entries.length, entries });
    } catch (error) {
      fail(res, error);
    }
  });

  api.post('/memory', guard(['admin', 'operator']), (req, res) => {
    if (!requireMemoryPermission(res, 'agents.memory.write')) return;
    try {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      const rawScope = body.scope === undefined ? 'shared' : body.scope;
      if (rawScope !== 'shared' && rawScope !== 'agent') {
        throw new AgentError(400, 'invalid_scope', 'Portée attendue : « shared » ou « agent ».');
      }
      const scope = rawScope as 'shared' | 'agent';
      let agentId: string | null = null;
      if (scope === 'agent') {
        agentId = String(body.agentId || '').trim();
        if (!agentId) throw new AgentError(400, 'agent_required', '« agentId » requis pour une fiche personnelle.');
        engine.getAgent(agentId);
      }
      const tags = Array.isArray(body.tags)
        ? body.tags
        : typeof body.tags === 'string'
          ? body.tags.split(/[,;\n]+/)
          : undefined;
      const result = memory.upsert({
        scope,
        agentId,
        key: body.key,
        value: body.value,
        tags,
        actor: actorOf(req),
        runId: typeof body.runId === 'string' ? body.runId : null,
      });
      res.status(result.action === 'created' ? 201 : 200).json({ success: true, ...result });
    } catch (error) {
      fail(res, error);
    }
  });

  api.delete('/memory/:id', guard(['admin', 'operator']), (req, res) => {
    if (!requireMemoryPermission(res, 'agents.memory.write')) return;
    try {
      const removed = memory.remove(String(req.params.id || ''), { actor: actorOf(req) });
      if (!removed) {
        return res.status(404).json({ success: false, code: 'memory_not_found', error: 'Fiche de mémoire introuvable.' });
      }
      res.json({ success: true, removed: true, entry: removed });
    } catch (error) {
      fail(res, error);
    }
  });

  api.get('/', guard(['admin', 'operator', 'viewer']), (_req, res) => {
    const agents = engine.listAgents();
    res.json({ success: true, count: agents.length, agents });
  });

  api.post('/', guard(['admin', 'operator']), (req, res) => {
    try {
      const agent = engine.createAgent(req.body, actorOf(req));
      res.status(201).json({ success: true, agent });
    } catch (error) {
      fail(res, error);
    }
  });

  api.get('/:id', guard(['admin', 'operator', 'viewer']), (req, res) => {
    try {
      res.json({ success: true, agent: engine.getAgent(String(req.params.id)) });
    } catch (error) {
      fail(res, error);
    }
  });

  api.patch('/:id', guard(['admin', 'operator']), (req, res) => {
    try {
      const agent = engine.updateAgent(String(req.params.id), req.body, actorOf(req));
      res.json({ success: true, agent, note: agent.status === 'draft' ? 'Modification matérielle : validation requise à nouveau.' : undefined });
    } catch (error) {
      fail(res, error);
    }
  });

  api.delete('/:id', guard(['admin']), (req, res) => {
    try {
      res.json({ success: true, ...engine.removeAgent(String(req.params.id), actorOf(req)) });
    } catch (error) {
      fail(res, error);
    }
  });

  api.post('/:id/validate', guard(['admin', 'operator']), (req, res) => {
    try {
      res.json({ success: true, agent: engine.validateAgent(String(req.params.id), actorOf(req)) });
    } catch (error) {
      fail(res, error);
    }
  });

  api.post('/:id/activate', guard(['admin', 'operator']), (req, res) => {
    try {
      res.json({ success: true, agent: engine.activateAgent(String(req.params.id), actorOf(req)) });
    } catch (error) {
      fail(res, error);
    }
  });

  api.post('/:id/pause', guard(['admin', 'operator']), (req, res) => {
    try {
      res.json({ success: true, agent: engine.pauseAgent(String(req.params.id), actorOf(req)) });
    } catch (error) {
      fail(res, error);
    }
  });

  api.post('/:id/run', guard(['admin', 'operator']), async (req, res) => {
    try {
      const simulation = req.body?.simulation === undefined ? undefined : Boolean(req.body.simulation);
      const run = await engine.runAgent(String(req.params.id), req.body?.task ?? req.body?.message, {
        actor: actorOf(req),
        simulation,
        trigger: 'api',
      });
      res.json({
        success: run.ok,
        simulation: run.simulation,
        replied: true,
        reply: run.reply,
        error: run.error,
        toolsUsed: run.toolsUsed,
        steps: run.steps,
        providerId: run.providerId,
        model: run.model,
        durationMs: run.durationMs,
        run,
      });
    } catch (error) {
      fail(res, error);
    }
  });

  api.get('/:id/webhook', guard(['admin', 'operator', 'viewer']), (req, res) => {
    try {
      const agent = engine.getAgent(String(req.params.id));
      const { secret, source } = webhookSecretFor(env, agent.id);
      res.json({
        success: true,
        agentId: agent.id,
        enabled: Boolean(secret),
        secretSource: source,
        path: `/api/v1/agents/webhooks/${agent.id}`,
        signatureHeader: 'X-Jarvis-Signature',
        timestampHeader: 'X-Jarvis-Timestamp',
        algorithm: 'HMAC-SHA256',
        signedContent: '<timestamp>.<agentId>.<corps brut>',
        signatureFormat: 'sha256=<hex>',
        toleranceSeconds: Math.round(webhookToleranceMs(env) / 1000),
        note: 'Le secret reste en variable d’environnement (AGENT_WEBHOOK_SECRET ou AGENT_WEBHOOK_SECRET_<ID>) et n’est jamais renvoyé.',
      });
    } catch (error) {
      fail(res, error);
    }
  });

  api.get('/:id/runs', guard(['admin', 'operator', 'viewer']), (req, res) => {
    try {
      engine.getAgent(String(req.params.id));
      const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));
      const runs = engine.listRuns(String(req.params.id), limit);
      res.json({ success: true, count: runs.length, runs });
    } catch (error) {
      fail(res, error);
    }
  });

  api.get('/:id/roles', (req, res) => {
    const role = roleOf(req, options.anyKeyConfigured());
    res.json({
      success: true,
      role: role || null,
      roles: ROLE_LABELS,
      overview: role ? ROLE_LABELS[role] : 'authentification requise',
    });
  });

  app.use('/api/v1/agents', api);
  if (schedulerEnabled) scheduler.start();
  return { engine, router, tools, scheduler, connectors, memory };
}
