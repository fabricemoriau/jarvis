import crypto from 'crypto';

export const WEBHOOK_SIGNATURE_HEADER = 'x-jarvis-signature';
export const WEBHOOK_TIMESTAMP_HEADER = 'x-jarvis-timestamp';
/** Longueur minimale exigée pour un secret HMAC (en caractères). */
export const WEBHOOK_MIN_SECRET_LENGTH = 16;

export interface WebhookSecretInfo {
  secret: string | null;
  source: 'agent' | 'global' | null;
}

/** Nom de variable d'environnement du secret propre à un agent (jamais stocké sur disque). */
export function webhookSecretEnvName(agentId: string): string {
  const normalized = String(agentId || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return normalized ? `AGENT_WEBHOOK_SECRET_${normalized}` : '';
}

/**
 * Résout le secret webhook d'un agent : secret dédié `AGENT_WEBHOOK_SECRET_<ID>` sinon
 * secret global `AGENT_WEBHOOK_SECRET`. Un secret trop court est ignoré.
 */
export function webhookSecretFor(env: Record<string, string | undefined>, agentId: string): WebhookSecretInfo {
  const specificName = webhookSecretEnvName(agentId);
  const specific = specificName ? String(env[specificName] || '').trim() : '';
  if (specific.length >= WEBHOOK_MIN_SECRET_LENGTH) return { secret: specific, source: 'agent' };
  const global = String(env.AGENT_WEBHOOK_SECRET || '').trim();
  if (global.length >= WEBHOOK_MIN_SECRET_LENGTH) return { secret: global, source: 'global' };
  return { secret: null, source: null };
}

/** Contenu signé : `<timestamp>.<agentId>.<corps brut>` (lie l'horodatage, l'agent et le corps). */
export function webhookSignedContent(timestamp: string | number, agentId: string, rawBody: string): string {
  return `${String(timestamp)}.${String(agentId)}.${String(rawBody ?? '')}`;
}

/** Calcule la signature HMAC-SHA256 hexadécimale attendue. */
export function signWebhookPayload(secret: string, timestamp: string | number, agentId: string, rawBody: string): string {
  return crypto.createHmac('sha256', String(secret)).update(webhookSignedContent(timestamp, agentId, rawBody), 'utf8').digest('hex');
}

/** Tolérance d'horodatage en millisecondes (30 s à 900 s, défaut 300 s). */
export function webhookToleranceMs(env: Record<string, string | undefined>): number {
  const raw = Number(env.AGENT_WEBHOOK_TOLERANCE_SECONDS);
  const seconds = Number.isFinite(raw) && raw >= 30 ? Math.min(900, Math.floor(raw)) : 300;
  return seconds * 1000;
}

export interface WebhookVerifyInput {
  secret: string;
  agentId: string;
  rawBody: string;
  timestamp: string | undefined;
  signature: string | undefined;
  now?: number;
  toleranceMs?: number;
  /** Cache partagé des signatures déjà consommées (anti-rejeu). */
  replayCache?: Map<string, number>;
}

export interface WebhookVerifyResult {
  ok: boolean;
  status?: number;
  code?: string;
  error?: string;
  timestamp?: number;
  signatureHash?: string;
}

function safeHexEqual(expectedHex: string, providedHex: string): boolean {
  const expected = Buffer.from(expectedHex, 'hex');
  const provided = Buffer.from(providedHex, 'hex');
  if (expected.length === 0 || expected.length !== provided.length) return false;
  return crypto.timingSafeEqual(expected, provided);
}

function purgeReplayCache(cache: Map<string, number>, nowMs: number): void {
  if (cache.size < 200 && cache.size % 32 !== 0) return;
  for (const [key, expiresAt] of cache) {
    if (expiresAt <= nowMs) cache.delete(key);
  }
  // Borne dure pour empêcher toute croissance illimitée.
  while (cache.size > 5000) {
    const first = cache.keys().next().value;
    if (first === undefined) break;
    cache.delete(first);
  }
}

/**
 * Vérifie une signature webhook : en-têtes présents, horodatage dans la fenêtre,
 * HMAC valide (comparaison à temps constant), puis anti-rejeu.
 */
export function verifyWebhookSignature(input: WebhookVerifyInput): WebhookVerifyResult {
  const nowMs = typeof input.now === 'number' ? input.now : Date.now();
  const toleranceMs = Math.max(1000, Number(input.toleranceMs) || 300_000);
  const timestampRaw = String(input.timestamp ?? '').trim();
  const signatureRaw = String(input.signature ?? '').trim();
  if (!signatureRaw || !timestampRaw) {
    return { ok: false, status: 401, code: 'missing_signature', error: 'En-têtes X-Jarvis-Timestamp et X-Jarvis-Signature requis.' };
  }
  if (!/^\d{1,12}$/.test(timestampRaw)) {
    return { ok: false, status: 401, code: 'invalid_timestamp', error: 'Horodatage webhook invalide (secondes Unix attendues).' };
  }
  const timestampSeconds = Number(timestampRaw);
  if (Math.abs(nowMs - timestampSeconds * 1000) > toleranceMs) {
    return {
      ok: false,
      status: 401,
      code: 'timestamp_out_of_range',
      error: `Horodatage hors de la fenêtre autorisée (±${Math.round(toleranceMs / 1000)} s).`,
    };
  }
  const providedHex = signatureRaw.replace(/^sha256=/i, '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) {
    return { ok: false, status: 401, code: 'invalid_signature', error: 'Signature webhook mal formée (HMAC-SHA256 hexadécimal attendu).' };
  }
  const expectedHex = signWebhookPayload(input.secret, timestampRaw, input.agentId, input.rawBody);
  if (!safeHexEqual(expectedHex, providedHex)) {
    return { ok: false, status: 401, code: 'invalid_signature', error: 'Signature webhook invalide.' };
  }
  const signatureHash = crypto.createHash('sha256').update(providedHex, 'utf8').digest('hex');
  if (input.replayCache) {
    purgeReplayCache(input.replayCache, nowMs);
    const key = `${input.agentId}:${signatureHash}`;
    const expiresAt = input.replayCache.get(key);
    if (expiresAt !== undefined && expiresAt > nowMs) {
      return { ok: false, status: 409, code: 'replay_detected', error: 'Requête déjà reçue (rejeu de signature refusé).' };
    }
    input.replayCache.set(key, Math.max(nowMs + 1000, timestampSeconds * 1000 + toleranceMs));
  }
  return { ok: true, timestamp: timestampSeconds, signatureHash };
}
