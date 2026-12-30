import dns from 'dns';
import net from 'net';

export type LookupFn = (hostname: string) => Promise<string[]>;
export type FetchLike = (url: string, init: any) => Promise<any>;

export interface SafeFetchOptions {
  /** Domaines autorisés : « example.com » ou « *.example.com ». */
  allowlist: string[];
  /** Autorise http:// en plus de https:// (désactivé par défaut). */
  allowHttp?: boolean;
  lookup?: LookupFn;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

export interface SafeFetchResult {
  ok: boolean;
  status?: number;
  finalUrl?: string;
  contentType?: string;
  text?: string;
  truncated?: boolean;
  redirects?: number;
  error?: string;
}

const PRIVATE_V4 = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // CGNAT, utilisé par Tailscale notamment
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local / métadonnées cloud
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = (value << 8) | n;
  }
  return value >>> 0;
}

/** Vrai pour toute adresse non publique (locale, privée, réservée, métadonnées, etc.). */
export function isPrivateAddress(address: string): boolean {
  const raw = String(address || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!raw) return true;
  const zone = raw.indexOf('%');
  const ip = zone >= 0 ? raw.slice(0, zone) : raw;
  const family = net.isIP(ip);
  if (family === 4) {
    const value = ipv4ToInt(ip);
    if (value === null) return true;
    return PRIVATE_V4.some(([base, bits]) => {
      const baseValue = ipv4ToInt(base as string)!;
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - (bits as number))) >>> 0;
      return (value & mask) === (baseValue & mask);
    });
  }
  if (family === 6) {
    // IPv4 encapsulée (::ffff:127.0.0.1) ou ::1, ULA, link-local, multicast.
    const embedded = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (embedded) return isPrivateAddress(embedded[1]);
    if (ip === '::' || ip === '::1') return true;
    // Seules les adresses globales 2000::/3 sont publiques.
    const first = parseInt(ip.split(':')[0] || '0', 16);
    if (Number.isNaN(first)) return true;
    if ((first & 0xe000) !== 0x2000) return true;
    // 2001:db8::/32 (documentation) et 2001:10::/28 (ORCHID) ne sont pas routables.
    if (/^2001:(db8|0?10):/.test(ip)) return true;
    return false;
  }
  return true;
}

/** Vérifie qu'un hôte correspond à la liste blanche (correspondance exacte ou sous-domaine). */
export function hostMatchesAllowlist(hostname: string, allowlist: string[]): boolean {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  for (const rawEntry of allowlist || []) {
    const entry = String(rawEntry || '').trim().toLowerCase().replace(/\.$/, '');
    if (!entry) continue;
    if (entry.startsWith('*.')) {
      const suffix = entry.slice(2);
      if (suffix && host.endsWith(`.${suffix}`) && host !== suffix) return true;
    } else if (entry.startsWith('.')) {
      const suffix = entry.slice(1);
      if (suffix && (host === suffix || host.endsWith(`.${suffix}`))) return true;
    } else if (host === entry) {
      return true;
    }
  }
  return false;
}

async function defaultLookup(hostname: string): Promise<string[]> {
  const records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

interface UrlCheck {
  ok: boolean;
  url?: URL;
  error?: string;
}

async function checkUrl(rawUrl: string, options: SafeFetchOptions): Promise<UrlCheck> {
  let url: URL;
  try {
    url = new URL(String(rawUrl || ''));
  } catch {
    return { ok: false, error: 'URL invalide' };
  }
  const protocol = url.protocol.toLowerCase();
  if (protocol !== 'https:' && !(protocol === 'http:' && options.allowHttp === true)) {
    return { ok: false, error: 'Seul https:// est autorisé' };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'Identifiants dans l’URL refusés' };
  }
  const allowlist = Array.isArray(options.allowlist) ? options.allowlist : [];
  if (!allowlist.length) return { ok: false, error: 'Aucun domaine autorisé (liste blanche vide)' };
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostMatchesAllowlist(host, allowlist)) {
    return { ok: false, error: `Domaine hors liste blanche : ${host}` };
  }
  // Adresse IP littérale : vérifiée directement, sans DNS.
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) return { ok: false, error: 'Adresse réseau privée ou réservée refusée' };
    return { ok: true, url };
  }
  const lookup = options.lookup || defaultLookup;
  let addresses: string[];
  try {
    addresses = await lookup(host);
  } catch {
    return { ok: false, error: `Résolution DNS impossible : ${host}` };
  }
  if (!addresses.length) return { ok: false, error: `Aucune adresse DNS pour ${host}` };
  for (const address of addresses) {
    if (isPrivateAddress(address)) {
      return { ok: false, error: 'La résolution DNS pointe vers une adresse privée ou réservée' };
    }
  }
  return { ok: true, url };
}

async function readLimited(res: any, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  const declared = Number(res?.headers?.get?.('content-length') || 0);
  if (declared > maxBytes && !res?.body) {
    return { text: '', truncated: true };
  }
  let buffer: Buffer;
  if (res?.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const chunk = Buffer.from(value);
      if (total + chunk.length > maxBytes) {
        chunks.push(chunk.subarray(0, Math.max(0, maxBytes - total)));
        total = maxBytes;
        try {
          await reader.cancel();
        } catch {
          /* flux déjà terminé */
        }
        break;
      }
      chunks.push(chunk);
      total += chunk.length;
    }
    buffer = Buffer.concat(chunks);
    return { text: buffer.toString('utf-8'), truncated: total >= maxBytes };
  }
  if (typeof res.arrayBuffer === 'function') {
    const all = Buffer.from(await res.arrayBuffer());
    return { text: all.subarray(0, maxBytes).toString('utf-8'), truncated: all.length > maxBytes };
  }
  const text = String((await res.text?.()) || '');
  const sliced = text.slice(0, maxBytes);
  return { text: sliced, truncated: sliced.length < text.length };
}

/**
 * Requête HTTP sortante contrôlée : liste blanche de domaines, refus des adresses
 * privées (y compris via DNS et à chaque redirection), délai, taille maximale.
 * Aucune donnée d'identification n'est ajoutée et les redirections sont revérifiées.
 */
export async function safeFetchText(rawUrl: string, options: SafeFetchOptions): Promise<SafeFetchResult> {
  const timeoutMs = Math.max(1000, Math.min(60_000, Number(options.timeoutMs) || 15_000));
  const maxBytes = Math.max(256, Math.min(2 * 1024 * 1024, Number(options.maxBytes) || 256 * 1024));
  const rawMaxRedirects = options.maxRedirects === undefined ? 3 : Number(options.maxRedirects);
  const maxRedirects = Number.isFinite(rawMaxRedirects) ? Math.max(0, Math.min(5, Math.trunc(rawMaxRedirects))) : 3;
  const fetchImpl: FetchLike = options.fetchImpl || ((url, init) => fetch(url, init));
  const deadline = Date.now() + timeoutMs;

  let current = String(rawUrl || '');
  for (let redirect = 0; redirect <= maxRedirects; redirect += 1) {
    const checked = await checkUrl(current, options);
    if (!checked.ok || !checked.url) return { ok: false, error: checked.error };
    const remaining = deadline - Date.now();
    if (remaining < 500) return { ok: false, error: 'Délai dépassé' };
    let res: any;
    try {
      res = await fetchImpl(checked.url.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: {
          Accept: 'application/json, text/plain;q=0.9, text/html;q=0.5, */*;q=0.1',
          'User-Agent': 'JARVIS-Agent/1.0 (+auto-hébergé)',
        },
        signal: AbortSignal.timeout(Math.min(remaining, timeoutMs)),
      });
    } catch (error: any) {
      const name = String(error?.name || '');
      if (name === 'TimeoutError' || name === 'AbortError') return { ok: false, error: 'Délai dépassé' };
      return { ok: false, error: 'Échec réseau' };
    }
    const status = Number(res?.status) || 0;
    if (status >= 300 && status < 400) {
      const location = res?.headers?.get?.('location');
      if (!location) return { ok: false, error: `Redirection ${status} sans destination` };
      if (redirect === maxRedirects) return { ok: false, error: 'Trop de redirections' };
      try {
        current = new URL(String(location), checked.url).toString();
      } catch {
        return { ok: false, error: 'Redirection invalide' };
      }
      continue;
    }
    const contentType = String(res?.headers?.get?.('content-type') || '');
    if (contentType && !/json|text|xml|x-www-form-urlencoded/i.test(contentType)) {
      return { ok: false, status, finalUrl: current, error: `Type de contenu refusé : ${contentType.slice(0, 60)}` };
    }
    try {
      const { text, truncated } = await readLimited(res, maxBytes);
      return { ok: status >= 200 && status < 300, status, finalUrl: current, contentType, text, truncated, redirects: redirect };
    } catch (error: any) {
      if (String(error?.name || '') === 'TimeoutError' || String(error?.name || '') === 'AbortError') {
        return { ok: false, status, finalUrl: current, error: 'Délai dépassé pendant la lecture' };
      }
      return { ok: false, status, finalUrl: current, error: 'Lecture de la réponse impossible' };
    }
  }
  return { ok: false, error: 'Trop de redirections' };
}

export interface SafeJsonSendOptions {
  /** Domaines autorisés (liste blanche stricte, vide = refus). */
  allowlist: string[];
  method?: 'POST' | 'PUT';
  headers?: Record<string, string>;
  lookup?: LookupFn;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface SafeJsonSendResult {
  ok: boolean;
  status?: number;
  text?: string;
  error?: string;
}

/**
 * Envoi JSON sortant contrôlé (POST/PUT) : liste blanche de domaines, refus des
 * adresses privées via DNS, aucune redirection suivie, délai et réponse bornés.
 * Les erreurs sont génériques : URL, jetons et en-têtes ne sont jamais renvoyés.
 */
export async function safeSendJson(rawUrl: string, payload: unknown, options: SafeJsonSendOptions): Promise<SafeJsonSendResult> {
  const timeoutMs = Math.max(1000, Math.min(30_000, Number(options.timeoutMs) || 10_000));
  const maxBytes = Math.max(256, Math.min(64 * 1024, Number(options.maxBytes) || 16 * 1024));
  const checked = await checkUrl(rawUrl, {
    allowlist: options.allowlist,
    allowHttp: false,
    lookup: options.lookup,
    fetchImpl: options.fetchImpl,
    timeoutMs,
    maxBytes,
  });
  if (!checked.ok || !checked.url) return { ok: false, error: checked.error || 'URL refusée' };
  let body: string;
  try {
    body = JSON.stringify(payload ?? {});
  } catch {
    return { ok: false, error: 'Corps JSON invalide' };
  }
  if (Buffer.byteLength(body, 'utf8') > 32 * 1024) return { ok: false, error: 'Corps trop volumineux' };
  const fetchImpl: FetchLike = options.fetchImpl || ((url, init) => fetch(url, init));
  const method = options.method === 'PUT' ? 'PUT' : 'POST';
  try {
    const res = await fetchImpl(checked.url.toString(), {
      method,
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/plain;q=0.9, */*;q=0.1',
        'User-Agent': 'JARVIS-Agent/1.0 (+auto-hébergé)',
        ...(options.headers || {}),
      },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const status = Number(res?.status) || 0;
    if (status >= 300 && status < 400) return { ok: false, status, error: 'Redirection refusée' };
    let text = '';
    try {
      ({ text } = await readLimited(res, maxBytes));
    } catch {
      text = '';
    }
    if (status < 200 || status >= 300) return { ok: false, status, error: `HTTP ${status || 'inconnu'}` };
    return { ok: true, status, text };
  } catch (error: any) {
    const name = String(error?.name || '');
    if (name === 'TimeoutError' || name === 'AbortError') return { ok: false, error: 'Délai dépassé' };
    return { ok: false, error: 'Échec réseau' };
  }
}
