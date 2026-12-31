import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';

/**
 * Accès « APK uniquement » :
 * - les clés API historiques (admin / opérateur / lecteur) gardent leurs rôles ;
 * - une clé d'application (JARVIS_APP_KEY) embarquée dans l'APK ouvre les routes
 *   non-agent sans mot de passe ni saisie utilisateur ;
 * - quand JARVIS_APP_GATE est actif, toute requête /api/* venant du réseau (hors
 *   boucle locale) sans clé API valide ni clé d'application est refusée ;
 * - les liens de contenu (vidéos, photos, coffre, documents) peuvent être signés
 *   par HMAC pour être ouverts dans le navigateur externe du téléphone sans
 *   exposer la clé d'application dans l'URL.
 */

export type JarvisRole = 'admin' | 'operator' | 'viewer';

export type AuthScope = 'all' | 'agents';

export interface AppAccessConfig {
  adminKey: string;
  operatorKey: string;
  viewerKey: string;
  appKey: string;
  /** Refuse le réseau hors boucle locale sans clé API ou clé d'application. */
  appGate: boolean;
  authScope: AuthScope;
  publicPaths: ReadonlySet<string>;
  linkTtlSeconds: number;
  /** Horloge injectable (tests). */
  nowSeconds?: () => number;
  /** Résolution d'IP injectable (tests) ; par défaut req.ip / socket. */
  clientIp?: (req: Request) => string;
}

const SIGNABLE_APP_PATH = /^\/api\/v1\/(?:documents\/[^/]+\/content|vault\/items\/[^/]+\/(?:content|play)|media\/videos\/[^/]+\/(?:stream|play)|photos\/[^/]+\/content)$/;
const MAX_SIGNATURE_LIFETIME_SECONDS = 7 * 24 * 3600;
const SIGNATURE_CLOCK_SKEW_SECONDS = 60;

export function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

export function isLoopbackIp(ip: string | undefined | null): boolean {
  let raw = String(ip || '').trim();
  if (!raw) return false;
  if (raw.startsWith('::ffff:')) raw = raw.slice(7);
  if (raw === '::1' || raw === 'localhost') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(raw);
}

/** Vrai uniquement pour les chemins de contenu autorisés à porter une signature d'URL. */
export function isSignableAppPath(pathname: string): boolean {
  return typeof pathname === 'string' && SIGNABLE_APP_PATH.test(pathname);
}

function signaturePayload(pathname: string, expSeconds: number): string {
  return `jarvis-app-link-v1\n${pathname}\n${expSeconds}`;
}

function signatureHex(appKey: string, pathname: string, expSeconds: number): string {
  return crypto.createHmac('sha256', appKey).update(signaturePayload(pathname, expSeconds)).digest('hex');
}

function clampTtl(ttlSeconds: number): number {
  const value = Number.isFinite(ttlSeconds) ? Math.floor(ttlSeconds) : 3600;
  return Math.max(30, Math.min(MAX_SIGNATURE_LIFETIME_SECONDS, value));
}

/**
 * Ajoute `exp` et `sig` à un chemin de contenu. Retourne le chemin inchangé
 * s'il n'est pas signable ou si aucune clé d'application n'est configurée.
 */
export function signAppPath(
  appKey: string,
  pathname: string,
  ttlSeconds: number,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): string {
  if (!appKey || !pathname) return pathname;
  const queryIndex = pathname.indexOf('?');
  const basePath = queryIndex >= 0 ? pathname.slice(0, queryIndex) : pathname;
  const existingQuery = queryIndex >= 0 ? pathname.slice(queryIndex + 1) : '';
  if (!isSignableAppPath(basePath)) return pathname;
  const exp = Math.floor(nowSeconds) + clampTtl(ttlSeconds);
  const sig = signatureHex(appKey, basePath, exp);
  const extra = `exp=${exp}&sig=${sig}`;
  return `${basePath}?${existingQuery ? `${existingQuery}&` : ''}${extra}`;
}

/** Vérifie une signature d'URL : chemin autorisé, non expirée, HMAC constant-time. */
export function verifyAppSignature(
  appKey: string,
  pathname: string,
  expRaw: string,
  sigRaw: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!appKey || !isSignableAppPath(pathname)) return false;
  if (!/^\d{1,11}$/.test(expRaw) || !/^[0-9a-f]{64}$/i.test(sigRaw)) return false;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp)) return false;
  if (exp < nowSeconds - SIGNATURE_CLOCK_SKEW_SECONDS) return false;
  if (exp > nowSeconds + MAX_SIGNATURE_LIFETIME_SECONDS) return false;
  const expected = signatureHex(appKey, pathname, exp);
  return safeCompare(expected, sigRaw.toLowerCase());
}

export function resolveKeyRole(
  provided: string,
  config: Pick<AppAccessConfig, 'adminKey' | 'operatorKey' | 'viewerKey'>,
): JarvisRole | null {
  if (!provided) return null;
  if (config.adminKey && safeCompare(provided, config.adminKey)) return 'admin';
  if (config.operatorKey && safeCompare(provided, config.operatorKey)) return 'operator';
  if (config.viewerKey && safeCompare(provided, config.viewerKey)) return 'viewer';
  return null;
}

/**
 * Middleware d'authentification /api/* (remplace l'ancien middleware inline de server.ts).
 * L'IP est lue sur la socket (req.ip sans trust proxy) : un en-tête X-Forwarded-For
 * ne permet jamais de se faire passer pour la boucle locale.
 */
export function createAppAccessMiddleware(config: AppAccessConfig) {
  const anyApiKey = Boolean(config.adminKey || config.operatorKey || config.viewerKey);
  const nowSeconds = config.nowSeconds || (() => Math.floor(Date.now() / 1000));
  const clientIp = config.clientIp || ((req: Request) => req.ip || req.socket?.remoteAddress || '');

  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.path.startsWith('/api/')) {
      next();
      return;
    }

    const authHeader = req.get('Authorization') || '';
    const provided = String(req.get('X-Jarvis-Key') || authHeader.replace(/^Bearer\s+/i, '') || '');
    const role = resolveKeyRole(provided, config);
    (req as any).jarvisRole = role;

    if (config.publicPaths.has(req.path)) {
      next();
      return;
    }
    // Webhooks d'agents : authentifiés par signature HMAC dans la route dédiée.
    if (req.path.startsWith('/api/v1/agents/webhooks/')) {
      next();
      return;
    }
    if (role) {
      next();
      return;
    }

    const isAgentsRoute = req.path === '/api/v1/agents' || req.path.startsWith('/api/v1/agents/');

    let appClient = false;
    if (config.appKey && provided && safeCompare(provided, config.appKey)) {
      appClient = true;
    }
    if (
      !appClient &&
      config.appKey &&
      (req.method === 'GET' || req.method === 'HEAD')
    ) {
      const exp = typeof req.query.exp === 'string' ? req.query.exp : '';
      const sig = typeof req.query.sig === 'string' ? req.query.sig : '';
      if (exp && sig && verifyAppSignature(config.appKey, req.path, exp, sig, nowSeconds())) {
        appClient = true;
      }
    }

    if (appClient) {
      if (isAgentsRoute) {
        res.status(403).json({
          success: false,
          code: 'forbidden',
          error: 'Action réservée aux clés API administrateur, opérateur ou lecteur.',
        });
        return;
      }
      (req as any).jarvisAppClient = true;
      next();
      return;
    }

    if (config.appGate && !isLoopbackIp(clientIp(req))) {
      res.status(401).json({
        success: false,
        code: 'app_required',
        error: "Accès réservé à l'application JARVIS.",
        hint: 'Installez l’APK JARVIS ou fournissez une clé API valide.',
      });
      return;
    }

    if (!anyApiKey) {
      next();
      return;
    }
    if (config.authScope === 'agents' && !isAgentsRoute) {
      next();
      return;
    }

    res.status(401).json({
      success: false,
      code: 'api_key_required',
      error: 'Clé API JARVIS requise',
      hint: 'Envoyez l’en-tête X-Jarvis-Key (ou Authorization: Bearer <clé>).',
    });
  };
}
