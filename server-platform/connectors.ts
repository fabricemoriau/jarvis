import crypto from 'crypto';
import { knownSecretValues, redactSecrets } from './atomic-store';
import { hostMatchesAllowlist, safeSendJson } from './net-guard';
import type { FetchLike, LookupFn } from './net-guard';
import type { AgentAuditEvent } from './agents';
import type { AgentTool } from './tools';

export type ConnectorId = 'webhook' | 'telegram' | 'discord' | 'matrix';
export const CONNECTOR_IDS: ConnectorId[] = ['webhook', 'telegram', 'discord', 'matrix'];

export interface ConnectorListEntry {
  id: ConnectorId;
  label: string;
  configured: boolean;
  description: string;
  envVars: string[];
  missing: string[];
}

export interface ConnectorSendMeta {
  agentId?: string;
  runId?: string;
  actor?: string;
}

export interface ConnectorSendResult {
  ok: boolean;
  connectorId: string;
  status?: number;
  error?: string;
  code?: 'unknown_connector' | 'not_configured' | 'invalid_message' | 'send_failed';
}

export interface ConnectorHubOptions {
  env: Record<string, string | undefined>;
  now?: () => number;
  lookup?: LookupFn;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  audit?: (event: AgentAuditEvent) => void;
}

export interface ConnectorHub {
  list(): ConnectorListEntry[];
  configuredIds(): ConnectorId[];
  send(connectorId: string, message: unknown, meta?: ConnectorSendMeta): Promise<ConnectorSendResult>;
}

function parseAllowlist(raw: string | undefined): string[] {
  return String(raw || '')
    .split(/[\s,;]+/)
    .map((entry) => entry.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .filter(Boolean);
}

function parseHttpsUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

function cleanMessage(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trimEnd())
    .join('\n')
    .trim()
    .slice(0, 2000);
}

function cleanLine(value: unknown, max: number): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function envString(env: Record<string, string | undefined>, name: string): string {
  return String(env[name] || '').trim();
}

interface WebhookConfig {
  configured: boolean;
  missing: string[];
  url: string;
  allowlist: string[];
  secret: string;
}

function webhookConfig(env: Record<string, string | undefined>): WebhookConfig {
  const url = envString(env, 'AGENT_CONNECTOR_WEBHOOK_URL');
  const allowlist = parseAllowlist(env.AGENT_CONNECTOR_ALLOWLIST);
  const secret = envString(env, 'AGENT_CONNECTOR_WEBHOOK_SECRET');
  const parsed = parseHttpsUrl(url);
  const missing: string[] = [];
  if (!url) missing.push('AGENT_CONNECTOR_WEBHOOK_URL');
  else if (!parsed) missing.push('AGENT_CONNECTOR_WEBHOOK_URL (URL https valide attendue)');
  const host = parsed ? parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '') : '';
  if (!allowlist.length) missing.push('AGENT_CONNECTOR_ALLOWLIST');
  else if (parsed && host && !hostMatchesAllowlist(host, allowlist)) {
    missing.push('AGENT_CONNECTOR_ALLOWLIST (domaine de l’URL absent)');
  }
  const secretOk = !secret || secret.length >= 16;
  if (!secretOk) missing.push('AGENT_CONNECTOR_WEBHOOK_SECRET (16 caractères minimum)');
  return {
    configured: Boolean(parsed && allowlist.length && host && hostMatchesAllowlist(host, allowlist) && secretOk),
    missing,
    url,
    allowlist,
    secret,
  };
}

const TELEGRAM_TOKEN_RE = /^[A-Za-z0-9:_-]{10,200}$/;
const TELEGRAM_CHAT_RE = /^(?:-?\d{1,20}|@[A-Za-z0-9_]{3,64})$/;

function telegramConfig(env: Record<string, string | undefined>): { configured: boolean; missing: string[]; token: string; chatId: string } {
  const token = envString(env, 'TELEGRAM_BOT_TOKEN');
  const chatId = envString(env, 'TELEGRAM_CHAT_ID');
  const missing: string[] = [];
  if (!token) missing.push('TELEGRAM_BOT_TOKEN');
  else if (!TELEGRAM_TOKEN_RE.test(token)) missing.push('TELEGRAM_BOT_TOKEN (format de jeton attendu)');
  if (!chatId) missing.push('TELEGRAM_CHAT_ID');
  else if (!TELEGRAM_CHAT_RE.test(chatId)) missing.push('TELEGRAM_CHAT_ID (identifiant numérique ou @salon attendu)');
  return {
    configured: Boolean(TELEGRAM_TOKEN_RE.test(token) && TELEGRAM_CHAT_RE.test(chatId)),
    missing,
    token,
    chatId,
  };
}

function discordConfig(env: Record<string, string | undefined>): { configured: boolean; missing: string[]; url: string } {
  const url = envString(env, 'DISCORD_WEBHOOK_URL');
  const parsed = parseHttpsUrl(url);
  const missing: string[] = [];
  let valid = false;
  if (!url) missing.push('DISCORD_WEBHOOK_URL');
  else if (!parsed) missing.push('DISCORD_WEBHOOK_URL (URL https valide attendue)');
  else {
    const host = parsed.hostname.toLowerCase();
    const hostOk = host === 'discord.com' || host === 'discordapp.com' || host.endsWith('.discord.com');
    const pathOk = parsed.pathname.startsWith('/api/webhooks/');
    valid = hostOk && pathOk;
    if (!hostOk) missing.push('DISCORD_WEBHOOK_URL (hôte Discord attendu)');
    else if (!pathOk) missing.push('DISCORD_WEBHOOK_URL (/api/webhooks/ attendu)');
  }
  return { configured: Boolean(parsed && valid), missing, url };
}

function matrixConfig(env: Record<string, string | undefined>): {
  configured: boolean;
  missing: string[];
  baseUrl: string;
  hostname: string;
  token: string;
  roomId: string;
} {
  const baseUrl = envString(env, 'MATRIX_HOMESERVER_URL').replace(/\/+$/, '');
  const token = envString(env, 'MATRIX_ACCESS_TOKEN');
  const roomId = envString(env, 'MATRIX_ROOM_ID');
  const parsed = parseHttpsUrl(baseUrl);
  const missing: string[] = [];
  if (!baseUrl) missing.push('MATRIX_HOMESERVER_URL');
  else if (!parsed) missing.push('MATRIX_HOMESERVER_URL (URL https valide attendue)');
  if (!token) missing.push('MATRIX_ACCESS_TOKEN');
  const roomOk = /^[!#][^\s/]{1,200}$/.test(roomId);
  if (!roomId) missing.push('MATRIX_ROOM_ID');
  else if (!roomOk) missing.push('MATRIX_ROOM_ID (identifiant de salon Matrix attendu)');
  return {
    configured: Boolean(parsed && token && roomOk),
    missing,
    baseUrl,
    hostname: parsed ? parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '') : '',
    token,
    roomId,
  };
}

/**
 * Connecteurs sortants de notification, configurés uniquement par variables
 * d'environnement. Aucun secret n'est stocké sur disque ni renvoyé par l'API.
 */
export function createConnectorHub(options: ConnectorHubOptions): ConnectorHub {
  const env = options.env || {};
  const now = options.now || (() => Date.now());
  const timeoutMs = Math.max(1000, Math.min(30_000, Number(options.timeoutMs) || 10_000));
  const secrets = knownSecretValues(env);
  const audit = options.audit;

  const definitions: Array<Pick<ConnectorListEntry, 'id' | 'label' | 'description' | 'envVars'> & { status: () => { configured: boolean; missing: string[] } }> = [
    {
      id: 'webhook',
      label: 'Webhook sortant',
      description: 'POST JSON (événement agent.notify) vers une URL https de la liste blanche, signé HMAC-SHA256 si un secret est défini.',
      envVars: ['AGENT_CONNECTOR_WEBHOOK_URL', 'AGENT_CONNECTOR_ALLOWLIST', 'AGENT_CONNECTOR_WEBHOOK_SECRET (facultatif)'],
      status: () => {
        const cfg = webhookConfig(env);
        return { configured: cfg.configured, missing: cfg.missing };
      },
    },
    {
      id: 'telegram',
      label: 'Telegram (Bot API)',
      description: 'Message texte vers un unique salon destinataire via un bot Telegram.',
      envVars: ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'],
      status: () => {
        const cfg = telegramConfig(env);
        return { configured: cfg.configured, missing: cfg.missing };
      },
    },
    {
      id: 'discord',
      label: 'Discord (webhook de salon)',
      description: 'Message texte via un webhook de salon Discord (mentions de masse désactivées).',
      envVars: ['DISCORD_WEBHOOK_URL'],
      status: () => {
        const cfg = discordConfig(env);
        return { configured: cfg.configured, missing: cfg.missing };
      },
    },
    {
      id: 'matrix',
      label: 'Matrix (Client API)',
      description: 'Message texte dans un salon Matrix via le jeton d’accès du compte.',
      envVars: ['MATRIX_HOMESERVER_URL', 'MATRIX_ACCESS_TOKEN', 'MATRIX_ROOM_ID'],
      status: () => {
        const cfg = matrixConfig(env);
        return { configured: cfg.configured, missing: cfg.missing };
      },
    },
  ];

  const list = (): ConnectorListEntry[] =>
    definitions.map((def) => {
      const state = def.status();
      return {
        id: def.id,
        label: def.label,
        configured: state.configured,
        description: def.description,
        envVars: def.envVars,
        missing: state.missing,
      };
    });

  const configuredIds = (): ConnectorId[] => list().filter((entry) => entry.configured).map((entry) => entry.id);

  const emit = (result: ConnectorSendResult, meta: ConnectorSendMeta) => {
    if (!audit) return;
    const actor = meta.actor ? cleanLine(meta.actor, 80) : meta.agentId ? `agent:${cleanLine(meta.agentId, 60)}` : 'manual';
    const detailParts = [`connector=${cleanLine(result.connectorId, 24) || 'inconnu'}`];
    if (meta.agentId) detailParts.unshift(`agent=${cleanLine(meta.agentId, 60)}`);
    if (result.status) detailParts.push(`http=${result.status}`);
    if (result.error) detailParts.push(`erreur=${redactSecrets(result.error, secrets).slice(0, 140)}`);
    try {
      audit({ action: 'agent.notify', result: result.ok ? 'success' : 'failure', actor, details: detailParts.join(' ') });
    } catch {
      /* l'audit ne doit jamais bloquer l'envoi */
    }
  };

  const send = async (connectorIdRaw: string, messageRaw: unknown, meta: ConnectorSendMeta = {}): Promise<ConnectorSendResult> => {
    const connectorId = String(connectorIdRaw || '').trim().toLowerCase();
    let result: ConnectorSendResult;
    if (!(CONNECTOR_IDS as string[]).includes(connectorId)) {
      result = { ok: false, connectorId: cleanLine(connectorId, 24), code: 'unknown_connector', error: 'Connecteur inconnu (attendu : webhook, telegram, discord, matrix).' };
      emit(result, meta);
      return result;
    }
    const id = connectorId as ConnectorId;
    const message = cleanMessage(messageRaw);
    if (!message) {
      result = { ok: false, connectorId: id, code: 'invalid_message', error: 'Message vide ou invalide (2000 caractères maximum).' };
      emit(result, meta);
      return result;
    }

    const failed = (error: string, status?: number, code: ConnectorSendResult['code'] = 'send_failed'): ConnectorSendResult => ({
      ok: false,
      connectorId: id,
      ...(status ? { status } : {}),
      error,
      code,
    });

    try {
      if (id === 'webhook') {
        const cfg = webhookConfig(env);
        if (!cfg.configured) {
          result = failed(`Connecteur webhook non configuré (${cfg.missing.join(', ') || 'configuration incomplète'}).`, undefined, 'not_configured');
        } else {
          const payload = {
            event: 'agent.notify',
            message,
            agentId: meta.agentId ? cleanLine(meta.agentId, 60) : null,
            runId: meta.runId ? cleanLine(meta.runId, 80) : null,
            sentAt: new Date(now()).toISOString(),
          };
          const body = JSON.stringify(payload);
          const headers: Record<string, string> = {};
          if (cfg.secret.length >= 16) {
            const ts = String(Math.floor(now() / 1000));
            const signature = crypto.createHmac('sha256', cfg.secret).update(`${ts}.${body}`, 'utf8').digest('hex');
            headers['X-Jarvis-Timestamp'] = ts;
            headers['X-Jarvis-Signature'] = `sha256=${signature}`;
            headers['X-Jarvis-Event'] = 'agent.notify';
          }
          const res = await safeSendJson(cfg.url, payload, {
            allowlist: cfg.allowlist,
            headers,
            lookup: options.lookup,
            fetchImpl: options.fetchImpl,
            timeoutMs,
          });
          result = res.ok ? { ok: true, connectorId: id, status: res.status } : failed(res.error || 'Échec du webhook sortant', res.status);
        }
      } else if (id === 'telegram') {
        const cfg = telegramConfig(env);
        if (!cfg.configured) {
          result = failed(`Connecteur Telegram non configuré (${cfg.missing.join(', ') || 'configuration incomplète'}).`, undefined, 'not_configured');
        } else {
          const res = await safeSendJson(
            `https://api.telegram.org/bot${cfg.token}/sendMessage`,
            { chat_id: cfg.chatId, text: message, disable_web_page_preview: true },
            { allowlist: ['api.telegram.org'], lookup: options.lookup, fetchImpl: options.fetchImpl, timeoutMs },
          );
          if (!res.ok) {
            result = failed(res.error || 'Échec Telegram', res.status);
          } else {
            let parsed: any = null;
            try {
              parsed = JSON.parse(res.text || '{}');
            } catch {
              parsed = null;
            }
            result = parsed && parsed.ok === false ? failed('Telegram a refusé le message.', res.status) : { ok: true, connectorId: id, status: res.status };
          }
        }
      } else if (id === 'discord') {
        const cfg = discordConfig(env);
        if (!cfg.configured) {
          result = failed(`Connecteur Discord non configuré (${cfg.missing.join(', ') || 'configuration incomplète'}).`, undefined, 'not_configured');
        } else {
          const res = await safeSendJson(
            cfg.url,
            { content: message.slice(0, 2000), allowed_mentions: { parse: [] } },
            { allowlist: ['discord.com', 'discordapp.com'], lookup: options.lookup, fetchImpl: options.fetchImpl, timeoutMs },
          );
          result = res.ok ? { ok: true, connectorId: id, status: res.status } : failed(res.error || 'Échec Discord', res.status);
        }
      } else {
        const cfg = matrixConfig(env);
        if (!cfg.configured) {
          result = failed(`Connecteur Matrix non configuré (${cfg.missing.join(', ') || 'configuration incomplète'}).`, undefined, 'not_configured');
        } else {
          const txnId = crypto.randomBytes(6).toString('hex');
          const url = `${cfg.baseUrl}/_matrix/client/v3/rooms/${encodeURIComponent(cfg.roomId)}/send/m.room.message/jarvis-${now()}-${txnId}`;
          const res = await safeSendJson(
            url,
            { msgtype: 'm.text', body: message },
            {
              method: 'PUT',
              allowlist: [cfg.hostname],
              headers: { Authorization: `Bearer ${cfg.token}` },
              lookup: options.lookup,
              fetchImpl: options.fetchImpl,
              timeoutMs,
            },
          );
          result = res.ok ? { ok: true, connectorId: id, status: res.status } : failed(res.error || 'Échec Matrix', res.status);
        }
      }
    } catch {
      result = failed('Échec inattendu du connecteur');
    }
    emit(result, meta);
    return result;
  };

  return { list, configuredIds, send };
}

/** Outil d'agent `notify` : envoie un message court via un connecteur configuré. */
export function createNotifyTool(hub: ConnectorHub): AgentTool {
  const configured = hub.configuredIds();
  return {
    id: 'notify',
    label: 'Notifications (connecteurs)',
    description: configured.length
      ? `Envoie un message texte court via un connecteur configuré : ${configured.join(', ')}.`
      : 'Aucun connecteur de notification configuré (webhook sortant, Telegram, Discord, Matrix).',
    permission: 'connectors.notify',
    risk: 'write',
    parameters: {
      connector: { type: 'string', description: 'Connecteur cible', required: true, maxLength: 20, enum: [...CONNECTOR_IDS] },
      message: { type: 'string', description: 'Message à envoyer (2000 caractères maximum)', required: true, maxLength: 2000 },
    },
    async execute(args, ctx) {
      const result = await hub.send(String(args.connector || ''), args.message, { agentId: ctx.agentId, runId: ctx.runId });
      if (!result.ok) {
        return {
          ok: false,
          summary: `Notification non envoyée via ${result.connectorId || 'connecteur inconnu'} : ${result.error || 'échec'}`,
        };
      }
      return {
        ok: true,
        summary: `Notification envoyée via ${result.connectorId}${result.status ? ` (HTTP ${result.status})` : ''}.`,
        data: { connector: result.connectorId, status: result.status || null },
      };
    },
  };
}
