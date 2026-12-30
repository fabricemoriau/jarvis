/**
 * Portail « Bureau » de JARVIS — port 3002.
 *
 * Espace volontairement séparé de JARVIS (port 3000) :
 * - authentification propre (mot de passe + cookie signé HMAC) ;
 * - interface sobre, distincte du HUD cyan de JARVIS ;
 * - fichiers, applications, captures, diagnostics, écran VNC ;
 * - page Ollama séparée, moteur local, lui aussi distinct.
 *
 * Aucune commande shell libre : applications et diagnostics sont des listes
 * blanches. VNC n'écoute que sur 127.0.0.1 ; le portail relaie après
 * authentification. Aucun secret n'est journalisé.
 */

import dotenv from 'dotenv';
import express, { type Request, type Response, type NextFunction } from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import os from 'os';
import net from 'net';
import crypto from 'crypto';
import { spawn, execFile, execFileSync, type ChildProcess } from 'child_process';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'gateway', 'public');
const NOVNC_DIR = path.join(__dirname, 'node_modules', '@novnc', 'novnc');
const DATA_DIR = path.join(__dirname, 'data');

const PORT = Number(process.env.BUREAU_PORT || 3002);
const PASSWORD = process.env.BUREAU_PASSWORD || '';
const SECRET = process.env.BUREAU_SECRET || '';
/** Clé interne pour l'API JARVIS (port 3000), jamais exposée au navigateur. */
const JARVIS_API_KEY = process.env.JARVIS_API_KEY || '';
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const VNC_PORT = 5900;
/** Bureau XFCE du serveur Debian, joint uniquement par Tailscale. */
const DEBIAN_VNC_HOST = process.env.DEBIAN_VNC_HOST || '100.67.0.126';
const DEBIAN_VNC_PORT = Number(process.env.DEBIAN_VNC_PORT) || 5900;
const SESSION_MS = 12 * 60 * 60 * 1000;

if (!PASSWORD || !SECRET) {
    console.error('[bureau] BUREAU_PASSWORD et BUREAU_SECRET doivent être définis dans .env.');
    process.exit(1);
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', false);

/* ------------------------------------------------------------------ */
/* Authentification                                                    */
/* ------------------------------------------------------------------ */

const COOKIE_NAME = 'bureau_session';
const passwordHash = crypto.createHash('sha256').update(PASSWORD).digest();

interface Attempt {
    count: number;
    firstAt: number;
    blockedUntil: number;
}

const attempts = new Map<string, Attempt>();
const MAX_ATTEMPTS = 6;
const WINDOW_MS = 10 * 60 * 1000;
const BLOCK_MS = 15 * 60 * 1000;

function clientIp(req: Request): string {
    return req.socket.remoteAddress || 'inconnu';
}

function parseCookies(header?: string): Record<string, string> {
    const out: Record<string, string> = {};
    if (!header) return out;
    for (const part of header.split(';')) {
        const index = part.indexOf('=');
        if (index < 0) continue;
        const name = part.slice(0, index).trim();
        const value = part.slice(index + 1).trim();
        if (!name) continue;
        try {
            out[name] = decodeURIComponent(value);
        } catch {
            // Cookie mal formé : on garde la valeur brute plutôt que de
            // faire échouer la requête (ou la poignée de main WebSocket).
            out[name] = value;
        }
    }
    return out;
}

function sign(value: string): string {
    return crypto.createHmac('sha256', SECRET).update(value).digest('base64url');
}

function issueSession(): string {
    const expires = String(Date.now() + SESSION_MS);
    return `${expires}.${sign(expires)}`;
}

function validSession(token: string | undefined): boolean {
    if (!token) return false;
    const dot = token.indexOf('.');
    if (dot <= 0) return false;
    const expires = token.slice(0, dot);
    const signature = token.slice(dot + 1);
    if (!/^\d{10,16}$/.test(expires)) return false;
    const expected = sign(expires);
    const actualBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expected);
    if (actualBuffer.length !== expectedBuffer.length) return false;
    if (!crypto.timingSafeEqual(actualBuffer, expectedBuffer)) return false;
    return Number(expires) > Date.now();
}

function isAuthenticated(req: Request): boolean {
    return validSession(parseCookies(req.headers.cookie)[COOKIE_NAME]);
}

/** N'accepte qu'un chemin interne : jamais une redirection ouverte. */
function safeNext(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null;
    return value;
}

function sameOrigin(req: Request): boolean {
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
        return new URL(origin).host === req.headers.host;
    } catch {
        return false;
    }
}

const requireAuth = (req: Request, res: Response, next: NextFunction) => {
    if (!isAuthenticated(req)) {
        res.status(401).json({ ok: false, error: 'authentification requise' });
        return;
    }
    next();
};

const requirePage = (req: Request, res: Response, next: NextFunction) => {
    if (!isAuthenticated(req)) {
        res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
        return;
    }
    next();
};

const requireWrite = (req: Request, res: Response, next: NextFunction) => {
    if (req.headers['x-bureau'] !== '1') {
        res.status(403).json({ ok: false, error: 'en-tête X-Bureau absent' });
        return;
    }
    next();
};

app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data: blob:; connect-src 'self' ws: wss:; font-src 'self'; frame-ancestors 'none'"
    );
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    next();
});

app.use(express.json({ limit: '64kb' }));

/* ------------------------------------------------------------------ */
/* Outils d'exécution bornés                                           */
/* ------------------------------------------------------------------ */

interface RunResult {
    code: number;
    out: string;
}

const MAX_OUTPUT = 24_000;

function trimOutput(text: string): string {
    if (text.length <= MAX_OUTPUT) return text;
    return `… (sortie tronquée)\n${text.slice(-MAX_OUTPUT)}`;
}

function runFile(cmd: string, args: string[], timeoutMs = 20_000): Promise<RunResult> {
    return new Promise(resolve => {
        execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
            const code = error && typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : error ? 1 : 0;
            resolve({ code, out: trimOutput(`${stdout || ''}${stderr || ''}`.trim() || '(aucune sortie)') });
        });
    });
}

function powershell(script: string, timeoutMs = 20_000): Promise<RunResult> {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    return new Promise(resolve => {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
            // PowerShell écrit ses avertissements de progression en CLIXML sur
            // stderr : les fusionner casse le JSON. On ne garde que stdout.
            const code = error && typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : error ? 1 : 0;
            resolve({ code, out: trimOutput((stdout || '').trim() || '(aucune sortie)') });
        });
    });
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<globalThis.Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...init, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

/* ------------------------------------------------------------------ */
/* Session : page publique                                            */
/* ------------------------------------------------------------------ */

app.get('/login', (req, res) => {
    if (isAuthenticated(req)) {
        res.redirect(safeNext(req.query.next) || '/');
        return;
    }
    res.sendFile(path.join(PUBLIC_DIR, 'login.html'));
});

app.post('/login', (req, res) => {
    if (!sameOrigin(req)) {
        res.status(403).json({ ok: false, error: 'origine refusée' });
        return;
    }
    const ip = clientIp(req);
    const now = Date.now();
    const attempt = attempts.get(ip);

    if (attempt && attempt.blockedUntil > now) {
        res.status(429).json({ ok: false, error: 'trop de tentatives, réessayez plus tard' });
        return;
    }

    const provided = typeof req.body?.password === 'string' ? req.body.password : '';
    const candidate = crypto.createHash('sha256').update(provided).digest();
    const good = candidate.length === passwordHash.length && crypto.timingSafeEqual(candidate, passwordHash);

    if (!good) {
        const current = attempt && now - attempt.firstAt < WINDOW_MS
            ? attempt
            : { count: 0, firstAt: now, blockedUntil: 0 };
        current.count += 1;
        if (current.count >= MAX_ATTEMPTS) current.blockedUntil = now + BLOCK_MS;
        attempts.set(ip, current);
        console.warn(`[bureau] échec de connexion depuis ${ip} (${current.count})`);
        res.status(401).json({ ok: false, error: 'mot de passe refusé' });
        return;
    }

    attempts.delete(ip);
    res.cookie(COOKIE_NAME, issueSession(), {
        httpOnly: true,
        sameSite: 'strict',
        maxAge: SESSION_MS,
        path: '/',
    });
    res.json({ ok: true });
});

app.post('/api/logout', requireAuth, (req, res) => {
    res.clearCookie(COOKIE_NAME, { path: '/' });
    res.json({ ok: true });
});

app.get('/api/health', (req, res) => {
    res.json({ ok: true, service: 'bureau', port: PORT });
});

app.get('/favicon.ico', (req, res) => res.status(204).end());

/* Pages protégées et ressources statiques */
app.get('/', requirePage, (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));
app.get('/ollama', requirePage, (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'ollama.html')));
app.get('/screen', requirePage, (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'screen.html')));
app.get('/debian', requirePage, (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'debian.html')));
app.get('/photos', requirePage, (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'photos.html')));
app.get('/videos', requirePage, (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'videos.html')));

for (const asset of ['portal.css', 'portal.js', 'ollama.js', 'screen.js', 'debian.js', 'photos.js', 'gallery.js', 'videos.js']) {
    app.get(`/${asset}`, (req, res) => {
        res.sendFile(path.join(PUBLIC_DIR, asset));
    });
}

app.use('/novnc', express.static(NOVNC_DIR, { index: false, fallthrough: false }));

/* ------------------------------------------------------------------ */
/* État du système                                                     */
/* ------------------------------------------------------------------ */

interface SystemStatus {
    host: string;
    user: string;
    os: string;
    version: string;
    uptime: number;
    memTotal: number;
    memFree: number;
    cpuName: string;
    cpuLoad: number;
    disks: { name: string; total: number; free: number }[];
    processes: { name: string; id: number; mem: number; cpu: number }[];
    ips: { iface: string; ip: string }[];
    capturedAt: number;
}

let statusCache: { at: number; data: SystemStatus | null } = { at: 0, data: null };

async function systemStatus(): Promise<SystemStatus | null> {
    if (statusCache.data && Date.now() - statusCache.at < 3_000) return statusCache.data;

    const script = `
$ErrorActionPreference = 'SilentlyContinue'
$os = Get-CimInstance Win32_OperatingSystem
$cpu = @(Get-CimInstance Win32_Processor)
$uptime = [int]((Get-Date) - $os.LastBootUpTime).TotalSeconds
$disks = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object {
    [pscustomobject]@{ name = $_.DeviceID; total = [int64]$_.Size; free = [int64]$_.FreeSpace }
})
$procs = @(Get-Process | Sort-Object -Property WS -Descending | Select-Object -First 10 | ForEach-Object {
    [pscustomobject]@{ name = $_.ProcessName; id = $_.Id; mem = [int64]$_.WS; cpu = [int]($_.CPU) }
})
$ips = @(Get-NetIPAddress -AddressFamily IPv4 | Where-Object {
    $_.IPAddress -ne '127.0.0.1' -and $_.IPAddress -notlike '169.254.*'
} | ForEach-Object {
    [pscustomobject]@{ iface = $_.InterfaceAlias; ip = $_.IPAddress }
})
$result = [pscustomobject]@{
    host = $env:COMPUTERNAME
    user = "$env:USERDOMAIN\\$env:USERNAME"
    os = $os.Caption
    version = $os.Version
    uptime = $uptime
    memTotal = [int64]$os.TotalVisibleMemorySize * 1024
    memFree = [int64]$os.FreePhysicalMemory * 1024
    cpuName = if ($cpu.Count -gt 0) { $cpu[0].Name } else { 'inconnu' }
    cpuLoad = if ($cpu.Count -gt 0) { [int]$cpu[0].LoadPercentage } else { 0 }
    disks = $disks
    processes = $procs
    ips = $ips
    capturedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
}
$result | ConvertTo-Json -Depth 6 -Compress
`;
    const result = await powershell(script, 15_000);
    try {
        const data = JSON.parse(result.out) as SystemStatus;
        if (!data || typeof data.host !== 'string') return null;
        statusCache = { at: Date.now(), data };
        return data;
    } catch {
        console.warn('[bureau] statut système illisible');
        return null;
    }
}

app.get('/api/system/status', requireAuth, async (req, res) => {
    const data = await systemStatus();
    if (!data) {
        res.status(503).json({ ok: false, error: 'statut indisponible' });
        return;
    }
    res.json({ ok: true, status: data });
});

/* ------------------------------------------------------------------ */
/* Fichiers                                                            */
/* ------------------------------------------------------------------ */

interface Root {
    label: string;
    path: string;
}

function listRoots(): Root[] {
    const home = os.homedir();
    const oneDrive = path.join(home, 'OneDrive');
    const candidates: Root[] = [
        { label: 'Documents', path: path.join(home, 'Documents') },
        { label: 'Documents OneDrive', path: path.join(oneDrive, 'Documents') },
        { label: 'Bureau', path: path.join(home, 'Desktop') },
        { label: 'Bureau OneDrive', path: path.join(oneDrive, 'Desktop') },
        { label: 'Téléchargements', path: path.join(home, 'Downloads') },
        { label: 'Images', path: path.join(home, 'Pictures') },
        { label: 'Vidéos', path: path.join(home, 'Videos') },
        { label: 'Musique', path: path.join(home, 'Music') },
        { label: 'Données JARVIS', path: DATA_DIR },
    ];
    const seen = new Set<string>();
    return candidates.filter(root => {
        try {
            if (!fs.statSync(root.path).isDirectory()) return false;
            const real = fs.realpathSync.native(root.path);
            if (seen.has(real)) return false;
            seen.add(real);
            root.path = real;
            return true;
        } catch {
            return false;
        }
    });
}

function realRoots(): string[] {
    return listRoots().map(root => fs.realpathSync.native(root.path));
}

function insideRoots(candidate: string): boolean {
    try {
        const real = fs.realpathSync.native(candidate);
        return realRoots().some(root => real === root || real.startsWith(root + path.sep));
    } catch {
        return false;
    }
}

app.get('/api/files', requireAuth, async (req, res) => {
    const roots = listRoots();
    const requested = typeof req.query.path === 'string' ? req.query.path.trim() : '';
    const dir = requested || roots[0]?.path;
    if (!dir) {
        res.status(404).json({ ok: false, error: 'aucun dossier autorisé' });
        return;
    }
    if (!insideRoots(dir)) {
        res.status(403).json({ ok: false, error: 'dossier hors périmètre' });
        return;
    }
    try {
        const real = fs.realpathSync.native(dir);
        if (!fs.statSync(real).isDirectory()) {
            res.status(400).json({ ok: false, error: 'ce n’est pas un dossier' });
            return;
        }
        const entries = await fs.promises.readdir(real, { withFileTypes: true });
        const items = [] as { name: string; dir: boolean; size: number; mtime: number }[];
        for (const entry of entries.slice(0, 800)) {
            try {
                const stat = await fs.promises.stat(path.join(real, entry.name));
                items.push({
                    name: entry.name,
                    dir: stat.isDirectory(),
                    size: stat.isFile() ? stat.size : 0,
                    mtime: stat.mtimeMs,
                });
            } catch {
                /* entrée illisible : ignorée */
            }
        }
        items.sort((a, b) => (Number(b.dir) - Number(a.dir)) || a.name.localeCompare(b.name, 'fr'));
        const parent = path.dirname(real);
        const parentAllowed = parent !== real && insideRoots(parent);
        res.json({ ok: true, path: real, parent: parentAllowed ? parent : null, roots, entries: items });
    } catch (error) {
        res.status(500).json({ ok: false, error: 'lecture impossible' });
    }
});

app.get('/api/files/download', requireAuth, (req, res) => {
    const target = typeof req.query.path === 'string' ? req.query.path : '';
    if (!target || !insideRoots(target)) {
        res.status(403).json({ ok: false, error: 'fichier hors périmètre' });
        return;
    }
    try {
        if (!fs.statSync(target).isFile()) {
            res.status(400).json({ ok: false, error: 'ce n’est pas un fichier' });
            return;
        }
        res.download(target, path.basename(target));
    } catch {
        res.status(404).json({ ok: false, error: 'fichier introuvable' });
    }
});

/* ---------- Photothèque : vignettes et téléchargement ---------- */
/** Dossier des photos JARVIS, borné aux racines autorisées. */
function photosDir(): string | null {
    const dir = path.join(DATA_DIR, 'photos');
    try {
        if (!fs.statSync(dir).isDirectory()) return null;
        return insideRoots(dir) ? fs.realpathSync.native(dir) : null;
    } catch {
        return null;
    }
}

const PHOTO_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.tif', '.tiff', '.heic']);

type PhotoEntry = { id: string; name: string; album: string; bytes: number; modifiedAt: string; path: string };
/** Cache de la liste : sans lui, chaque vignette relisait 400 fichiers (1,6 s). */
let photoCache: { at: number; entries: PhotoEntry[] } | null = null;
const PHOTO_CACHE_TTL_MS = 60_000;

function clearPhotoCache(): void { photoCache = null; }

/** Liste récursive bornée des photos, avec métadonnées réelles du disque. */
function listPhotoFiles(limit = 400, force = false): PhotoEntry[] {
    if (!force && photoCache && Date.now() - photoCache.at < PHOTO_CACHE_TTL_MS) {
        return photoCache.entries;
    }
    const root = photosDir();
    if (!root) return [];
    const found: PhotoEntry[] = [];
    const queue: string[] = [root];
    let seen = 0;
    while (queue.length > 0 && found.length < limit && seen < 5000) {
        const dir = queue.shift()!;
        let entries: fs.Dirent[] = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
        for (const entry of entries) {
            seen += 1;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                queue.push(full);
                continue;
            }
            if (!entry.isFile()) continue;
            const ext = path.extname(entry.name).toLowerCase();
            if (!PHOTO_EXTENSIONS.has(ext)) continue;
            let real: string;
            try { real = fs.realpathSync.native(full); } catch { continue; }
            if (!insideRoots(real)) continue;
            try {
                const stat = fs.statSync(real);
                found.push({
                    id: crypto.createHash('sha256').update(path.relative(root, real)).digest('hex').slice(0, 16),
                    name: entry.name,
                    album: path.relative(root, path.dirname(real)) || 'Racine',
                    bytes: stat.size,
                    modifiedAt: stat.mtime.toISOString(),
                    path: real,
                });
            } catch { /* fichier disparu entre temps */ }
            if (found.length >= limit) break;
        }
    }
    const sorted = found.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    photoCache = { at: Date.now(), entries: sorted };
    return sorted;
}

/** Retrouve une photo par son id, sans jamais faire confiance à un chemin fourni. */
function photoById(id: string) {
    return listPhotoFiles().find((item) => item.id === id) || null;
}

/* ---------- Galerie JARVIS : index complet avec dates de prise de vue ---------- */
/** Appel interne à l'API JARVIS (port 3000), avec la clé locale si définie. */
async function jarvisApi(pathname: string): Promise<{ ok: boolean; status: number; data: any }> {
    try {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (JARVIS_API_KEY) headers['X-Jarvis-Key'] = JARVIS_API_KEY;
        const response = await fetchWithTimeout(`http://127.0.0.1:3000${pathname}`, { headers }, 30_000);
        const text = await response.text();
        let data: any = {};
        try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 500) }; }
        return { ok: response.ok, status: response.status, data };
    } catch (error: any) {
        return { ok: false, status: 502, data: { error: error?.message || 'JARVIS injoignable' } };
    }
}

// GET /api/gallery — recherche par date dans l'index JARVIS (1518 photos).
app.get('/api/gallery', requireAuth, async (req, res) => {
    const params = new URLSearchParams();
    for (const key of ['from', 'to', 'q', 'album']) {
        const value = req.query[key];
        if (typeof value === 'string' && value.trim()) params.set(key, value.trim());
    }
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 60));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    params.set('limit', String(limit));
    params.set('offset', String(offset));
    const result = await jarvisApi(`/api/v1/photos/search?${params.toString()}`);
    if (!result.ok) {
        res.status(result.status).json({ ok: false, error: result.data?.error || 'recherche impossible' });
        return;
    }
    res.json({ ok: true, total: result.data.total ?? 0, returned: result.data.returned ?? 0, photos: result.data.photos ?? [] });
});

// GET /api/gallery/content — image JARVIS en inline ou téléchargement.
app.get('/api/gallery/content', requireAuth, async (req, res) => {
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) {
        res.status(400).json({ ok: false, error: 'identifiant invalide' });
        return;
    }
    const download = req.query.download === '1';
    const url = `http://127.0.0.1:3000/api/v1/photos/${encodeURIComponent(id)}/content${download ? '?download=1' : '?size=thumb'}`;
    try {
        const headers: Record<string, string> = {};
        if (JARVIS_API_KEY) headers['X-Jarvis-Key'] = JARVIS_API_KEY;
        const upstream = await fetchWithTimeout(url, { headers }, 30_000);
        if (!upstream.ok) {
            res.status(upstream.status).json({ ok: false, error: 'photo introuvable' });
            return;
        }
        const disposition = upstream.headers.get('content-disposition');
        if (disposition) res.setHeader('Content-Disposition', disposition);
        res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/octet-stream');
        res.setHeader('Cache-Control', 'private, max-age=86400');
        const buffer = Buffer.from(await upstream.arrayBuffer());
        res.end(buffer);
    } catch (error: any) {
        res.status(502).json({ ok: false, error: error?.message || 'lecture impossible' });
    }
});

/* ---------- Vidéothèque JARVIS : liste, lecture et téléchargement ---------- */
// GET /api/videos — liste des vidéos de l'index JARVIS.
app.get('/api/videos', requireAuth, async (req, res) => {
    const params = new URLSearchParams();
    for (const key of ['q', 'album']) {
        const value = req.query[key];
        if (typeof value === 'string' && value.trim()) params.set(key, value.trim());
    }
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 60));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    params.set('limit', String(limit));
    params.set('offset', String(offset));
    const result = await jarvisApi(`/api/v1/media/videos?${params.toString()}`);
    if (!result.ok) {
        res.status(result.status).json({ ok: false, error: result.data?.error || 'liste impossible' });
        return;
    }
    res.json({ ok: true, total: result.data.total ?? 0, returned: result.data.returned ?? 0, videos: result.data.videos ?? [] });
});

// GET /api/videos/stream — flux HTTP Range, proxy sans transcodage.
app.get('/api/videos/stream', requireAuth, async (req, res) => {
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) {
        res.status(400).json({ ok: false, error: 'identifiant invalide' });
        return;
    }
    const url = `http://127.0.0.1:3000/api/v1/media/videos/${encodeURIComponent(id)}/stream`;
    try {
        const headers: Record<string, string> = {};
        // Range et If-Range sont nécessaires à la lecture HTML5.
        for (const key of ['range', 'if-range']) {
            const value = req.headers[key];
            if (typeof value === 'string') headers[key] = value;
        }
        if (JARVIS_API_KEY) headers['X-Jarvis-Key'] = JARVIS_API_KEY;
        const upstream = await fetchWithTimeout(url, { headers }, 120_000);
        if (!upstream.ok && upstream.status !== 206) {
            res.status(upstream.status).json({ ok: false, error: 'flux indisponible' });
            return;
        }
        res.status(upstream.status);
        for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
            const value = upstream.headers.get(key);
            if (value) res.setHeader(key, value);
        }
        const buffer = Buffer.from(await upstream.arrayBuffer());
        res.end(buffer);
    } catch (error: any) {
        res.status(502).json({ ok: false, error: error?.message || 'lecture impossible' });
    }
});

// GET /api/videos/download — fichier complet avec le nom d'origine.
app.get('/api/videos/download', requireAuth, async (req, res) => {
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) {
        res.status(400).json({ ok: false, error: 'identifiant invalide' });
        return;
    }
    try {
        const list = await jarvisApi('/api/v1/media/videos?limit=200');
        const video = (list.data?.videos || []).find((v: any) => v.id === id);
        if (!video) {
            res.status(404).json({ ok: false, error: 'vidéo introuvable' });
            return;
        }
        const headers: Record<string, string> = {};
        if (JARVIS_API_KEY) headers['X-Jarvis-Key'] = JARVIS_API_KEY;
        const upstream = await fetchWithTimeout(`http://127.0.0.1:3000/api/v1/media/videos/${encodeURIComponent(id)}/stream`, { headers }, 120_000);
        if (!upstream.ok && upstream.status !== 206) {
            res.status(upstream.status).json({ ok: false, error: 'lecture impossible' });
            return;
        }
        res.setHeader('Content-Type', upstream.headers.get('content-type') || 'video/mp4');
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(path.basename(video.name))}"`);
        res.end(Buffer.from(await upstream.arrayBuffer()));
    } catch (error: any) {
        res.status(502).json({ ok: false, error: error?.message || 'téléchargement impossible' });
    }
});

app.get('/api/photos', requireAuth, (req, res) => {
    const all = listPhotoFiles();
    const albums = [...new Set(all.map((item) => item.album))].sort();
    const album = typeof req.query.album === 'string' ? req.query.album : '';
    const entries = album ? all.filter((item) => item.album === album) : all;
    res.json({
        ok: true,
        count: entries.length,
        total: all.length,
        albums,
        photos: entries.map(({ path: _path, ...meta }) => meta),
    });
});

/** Vignettes générées en mémoire, clées par id + date de modification. */
const thumbCache = new Map<string, { key: string; buffer: Buffer }>();
const THUMB_CACHE_MAX = 120;

app.get('/api/photos/thumb', requireAuth, async (req, res) => {
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    const photo = id ? photoById(id) : null;
    if (!photo) {
        res.status(404).json({ ok: false, error: 'photo inconnue' });
        return;
    }
    res.setHeader('Cache-Control', 'private, max-age=86400');
    const key = `${photo.path}|${photo.modifiedAt}`;
    const cached = thumbCache.get(id);
    if (cached && cached.key === key) {
        res.setHeader('Content-Type', 'image/jpeg');
        res.end(cached.buffer);
        return;
    }
    try {
        const sharp = (await import('sharp')).default;
        const buffer = await sharp(photo.path).rotate().resize(320, 240, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer();
        thumbCache.set(id, { key, buffer });
        if (thumbCache.size > THUMB_CACHE_MAX) {
            const oldest = thumbCache.keys().next().value;
            if (oldest) thumbCache.delete(oldest);
        }
        res.setHeader('Content-Type', 'image/jpeg');
        res.end(buffer);
    } catch {
        // Format exotique : on sert l'original en streaming.
        res.sendFile(photo.path);
    }
});

app.get('/api/photos/content', requireAuth, (req, res) => {
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    const photo = id ? photoById(id) : null;
    if (!photo) {
        res.status(404).json({ ok: false, error: 'photo inconnue' });
        return;
    }
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(path.basename(photo.name))}"`);
    res.sendFile(photo.path);
});

app.get('/api/photos/download', requireAuth, (req, res) => {
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    const photo = id ? photoById(id) : null;
    if (!photo) {
        res.status(404).json({ ok: false, error: 'photo inconnue' });
        return;
    }
    res.download(photo.path, path.basename(photo.name));
});

const UPLOAD_LIMIT = 2 * 1024 * 1024 * 1024;

app.put('/api/files/upload', requireAuth, requireWrite, (req, res) => {
    const dir = typeof req.query.dir === 'string' ? req.query.dir : '';
    const rawName = typeof req.query.name === 'string' ? req.query.name : '';
    const name = path.basename(rawName).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim();
    if (!dir || !name || name === '.' || name === '..') {
        res.status(400).json({ ok: false, error: 'nom ou dossier invalide' });
        return;
    }
    if (!insideRoots(dir)) {
        res.status(403).json({ ok: false, error: 'dossier hors périmètre' });
        return;
    }
    const target = path.join(dir, name);
    if (!insideRoots(path.dirname(target))) {
        res.status(403).json({ ok: false, error: 'destination refusée' });
        return;
    }
    if (fs.existsSync(target) && req.query.overwrite !== '1') {
        res.status(409).json({ ok: false, error: 'fichier déjà présent' });
        return;
    }
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > UPLOAD_LIMIT) {
        res.status(413).json({ ok: false, error: 'fichier trop volumineux (2 Go maximum)' });
        return;
    }

    const temporary = path.join(dir, `.envoi-${crypto.randomUUID()}.part`);
    const stream = fs.createWriteStream(temporary);
    let received = 0;
    let aborted = false;

    const cleanup = () => {
        aborted = true;
        stream.destroy();
        fs.promises.unlink(temporary).catch(() => undefined);
    };

    req.on('data', chunk => {
        received += chunk.length;
        if (received > UPLOAD_LIMIT) {
            cleanup();
            res.status(413).json({ ok: false, error: 'fichier trop volumineux (2 Go maximum)' });
        }
    });
    req.on('aborted', cleanup);
    req.on('error', cleanup);

    stream.on('error', () => {
        if (!aborted) {
            res.status(500).json({ ok: false, error: 'écriture impossible' });
        }
        cleanup();
    });

    stream.on('finish', () => {
        if (aborted) return;
        try {
            fs.renameSync(temporary, target);
            res.json({ ok: true, name, size: received });
        } catch {
            fs.promises.unlink(temporary).catch(() => undefined);
            res.status(500).json({ ok: false, error: 'enregistrement impossible' });
        }
    });

    req.pipe(stream);
});

/* ------------------------------------------------------------------ */
/* Applications (liste blanche)                                        */
/* ------------------------------------------------------------------ */

interface AppDef {
    id: string;
    label: string;
    description: string;
    cmd?: string;
    args?: string[];
    url?: string;
}

const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

const APP_DEFS: AppDef[] = [
    { id: 'explorer', label: 'Explorateur', description: 'Fichiers Windows', cmd: 'explorer.exe' },
    { id: 'notepad', label: 'Bloc-notes', description: 'Édition de texte', cmd: 'notepad.exe' },
    { id: 'calc', label: 'Calculatrice', description: 'Calculs Windows', cmd: 'calc.exe' },
    { id: 'paint', label: 'Paint', description: 'Dessin Windows', cmd: 'mspaint.exe' },
    { id: 'taskmgr', label: 'Gestionnaire des tâches', description: 'Processus et performance', cmd: 'taskmgr.exe' },
    { id: 'settings', label: 'Paramètres', description: 'Réglages Windows', cmd: 'explorer.exe', args: ['ms-settings:'] },
    { id: 'edge', label: 'Microsoft Edge', description: 'Navigateur', cmd: path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
    { id: 'chrome', label: 'Google Chrome', description: 'Navigateur', cmd: path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe') },
    { id: 'code', label: 'Visual Studio Code', description: 'Éditeur de code', cmd: path.join(localAppData, 'Programs', 'Microsoft VS Code', 'Code.exe') },
    { id: 'studio', label: 'Android Studio', description: 'Développement Android', cmd: path.join(programFiles, 'Android', 'Android Studio', 'bin', 'studio64.exe') },
    { id: 'ollama', label: 'Ollama', description: 'Moteur local', cmd: path.join(localAppData, 'Programs', 'Ollama', 'ollama app.exe') },
    { id: 'jarvis', label: 'Console JARVIS', description: 'Interface du serveur', url: 'http://127.0.0.1:3000' },
];

function appAvailable(def: AppDef): boolean {
    if (def.url) return true;
    if (!def.cmd) return false;
    if (!path.isAbsolute(def.cmd)) return true;
    return fs.existsSync(def.cmd);
}

app.get('/api/apps', requireAuth, (req, res) => {
    res.json({
        ok: true,
        apps: APP_DEFS.map(def => ({
            id: def.id,
            label: def.label,
            description: def.description,
            available: appAvailable(def),
        })),
    });
});

app.post('/api/apps/launch', requireAuth, requireWrite, (req, res) => {
    const id = typeof req.body?.id === 'string' ? req.body.id : '';
    const def = APP_DEFS.find(app => app.id === id);
    if (!def) {
        res.status(404).json({ ok: false, error: 'application inconnue' });
        return;
    }
    if (!appAvailable(def)) {
        res.status(409).json({ ok: false, error: 'application non installée' });
        return;
    }
    try {
        if (def.url) {
            spawn('cmd.exe', ['/c', 'start', '', def.url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
        } else {
            spawn(def.cmd as string, def.args || [], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
        }
        res.json({ ok: true });
    } catch {
        res.status(500).json({ ok: false, error: 'lancement impossible' });
    }
});

/* ------------------------------------------------------------------ */
/* Capture d'écran                                                     */
/* ------------------------------------------------------------------ */

app.get('/api/screen/capture', requireAuth, async (req, res) => {
    const file = path.join(os.tmpdir(), `bureau-capture-${crypto.randomUUID()}.png`);
    const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class BureauDpi {
    [DllImport("user32.dll")]
    public static extern bool SetProcessDPIAware();
}
"@
[BureauDpi]::SetProcessDPIAware() | Out-Null
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bitmap.Size)
$bitmap.Save('${file.replace(/\\/g, '/')}', [System.Drawing.Imaging.ImageFormat]::Png)
$graphics.Dispose()
$bitmap.Dispose()
'ok'
`;
    const result = await powershell(script, 20_000);
    try {
        if (result.out.trim() !== 'ok') throw new Error('capture échouée');
        const buffer = await fs.promises.readFile(file);
        res.type('png').send(buffer);
    } catch {
        if (!res.headersSent) res.status(503).json({ ok: false, error: 'capture indisponible' });
    } finally {
        fs.promises.unlink(file).catch(() => undefined);
    }
});

/* ------------------------------------------------------------------ */
/* Diagnostics (liste blanche)                                         */
/* ------------------------------------------------------------------ */

interface DiagDef {
    id: string;
    label: string;
    command: string;
    args: string[];
}

const tailscaleExe = path.join(programFiles, 'Tailscale', 'tailscale.exe');
const ollamaExe = path.join(localAppData, 'Programs', 'Ollama', 'ollama.exe');

const DIAG_DEFS: DiagDef[] = [
    { id: 'network', label: 'Configuration réseau', command: 'ipconfig.exe', args: ['/all'] },
    { id: 'identity', label: 'Identité Windows', command: 'whoami.exe', args: ['/all'] },
    { id: 'hostname', label: 'Nom de la machine', command: 'hostname.exe', args: [] },
    { id: 'ports', label: 'Ports en écoute', command: 'netstat.exe', args: ['-ano'] },
    { id: 'tailscale', label: 'État Tailscale', command: tailscaleExe, args: ['status'] },
    { id: 'ollama', label: 'Modèles Ollama', command: ollamaExe, args: ['list'] },
    { id: 'gpu', label: 'GPU NVIDIA', command: 'nvidia-smi.exe', args: [] },
    { id: 'git', label: 'État Git du projet', command: 'git.exe', args: ['-C', __dirname, 'status', '--short', '--branch'] },
    { id: 'services', label: 'Services actifs', command: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Service | Where-Object Status -eq Running | Select-Object -First 25 Name, DisplayName | Format-Table -AutoSize'] },
    { id: 'volumes', label: 'Volumes et espace', command: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Volume | Where-Object DriveLetter | Select-Object DriveLetter, FileSystemLabel, Size, SizeRemaining | Format-Table -AutoSize'] },
    { id: 'boot', label: 'Démarrage et mémoire', command: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; $os=Get-CimInstance Win32_OperatingSystem; [pscustomobject]@{ Demarre=$os.LastBootUpTime; MemoireLibreMo=[int]($os.FreePhysicalMemory/1024); MemoireTotaleMo=[int]($os.TotalVisibleMemorySize/1024) } | Format-List'] },
];

app.get('/api/diag/commands', requireAuth, (req, res) => {
    res.json({ ok: true, commands: DIAG_DEFS.map(def => ({ id: def.id, label: def.label })) });
});

app.post('/api/diag/run', requireAuth, requireWrite, async (req, res) => {
    const id = typeof req.body?.id === 'string' ? req.body.id : '';
    const def = DIAG_DEFS.find(diag => diag.id === id);
    if (!def) {
        res.status(404).json({ ok: false, error: 'diagnostic inconnu' });
        return;
    }
    if (path.isAbsolute(def.command) && !fs.existsSync(def.command)) {
        res.status(409).json({ ok: false, error: 'outil non installé' });
        return;
    }
    const result = await runFile(def.command, def.args, 25_000);
    res.json({ ok: true, code: result.code, output: result.out });
});

/* ------------------------------------------------------------------ */
/* Ollama (page séparée)                                               */
/* ------------------------------------------------------------------ */

interface OllamaModel {
    name: string;
    size: number;
    modified: string;
    family?: string;
    parameters?: string;
}

interface GpuInfo {
    name: string;
    total: number;
    used: number;
    utilization: number;
}

let ollamaCache: { at: number; models: OllamaModel[]; gpu: GpuInfo[] } = { at: 0, models: [], gpu: [] };

async function ollamaModels(): Promise<OllamaModel[]> {
    const response = await fetchWithTimeout(`${OLLAMA_URL}/api/tags`, { method: 'GET' }, 4_000);
    if (!response.ok) throw new Error('réponse Ollama invalide');
    const data = await response.json() as { models?: Array<{ name?: string; size?: number; modified_at?: string; details?: { family?: string; parameter_size?: string } }> };
    return (data.models || []).map(model => ({
        name: String(model.name || ''),
        size: Number(model.size || 0),
        modified: String(model.modified_at || ''),
        family: model.details?.family,
        parameters: model.details?.parameter_size,
    })).filter(model => model.name);
}

async function gpuInfo(): Promise<GpuInfo[]> {
    const result = await runFile('nvidia-smi.exe', ['--query-gpu=name,memory.total,memory.used,utilization.gpu', '--format=csv,noheader,nounits'], 8_000);
    if (result.code !== 0) return [];
    return result.out.split(/\r?\n/).map(line => {
        const [name, total, used, utilization] = line.split(',').map(part => part.trim());
        if (!name || !total) return null;
        return {
            name,
            total: Number(total) * 1024 * 1024,
            used: Number(used) * 1024 * 1024,
            utilization: Number(utilization) || 0,
        };
    }).filter((gpu): gpu is GpuInfo => Boolean(gpu));
}

app.get('/api/ollama/status', requireAuth, async (req, res) => {
    try {
        if (Date.now() - ollamaCache.at > 5_000) {
            const [models, gpu] = await Promise.all([ollamaModels(), gpuInfo()]);
            ollamaCache = { at: Date.now(), models, gpu };
        }
        res.json({ ok: true, up: true, models: ollamaCache.models, gpu: ollamaCache.gpu, endpoint: OLLAMA_URL });
    } catch {
        res.json({ ok: true, up: false, models: [], gpu: [], endpoint: OLLAMA_URL });
    }
});

app.post('/api/ollama/chat', requireAuth, requireWrite, async (req, res) => {
    const model = typeof req.body?.model === 'string' ? req.body.model : '';
    const rawMessages = Array.isArray(req.body?.messages) ? req.body.messages : [];
    if (!/^[A-Za-z0-9._:-]{1,80}$/.test(model)) {
        res.status(400).json({ ok: false, error: 'modèle invalide' });
        return;
    }
    const messages: { role: string; content: string }[] = [];
    let totalChars = 0;
    for (const item of rawMessages.slice(-20)) {
        const role = item?.role === 'assistant' ? 'assistant' : item?.role === 'system' ? 'system' : 'user';
        const content = typeof item?.content === 'string' ? item.content.slice(0, 4_000) : '';
        if (!content.trim()) continue;
        totalChars += content.length;
        messages.push({ role, content });
    }
    if (!messages.length || totalChars > 16_000) {
        res.status(400).json({ ok: false, error: 'message vide ou trop long' });
        return;
    }

    const system = 'Tu es Ollama, moteur local exécuté sur le PC de Monsieur, distinct de JARVIS. ' +
        'Réponds en français, avec précision et concision. Tu ne prétends jamais être JARVIS et tu n’exécutes aucune action système.';

    try {
        const response = await fetchWithTimeout(`${OLLAMA_URL}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model,
                stream: false,
                messages: [{ role: 'system', content: system }, ...messages],
                options: { num_ctx: 4096, temperature: 0.4, num_predict: 512 },
            }),
        }, 240_000);
        if (!response.ok) {
            res.status(502).json({ ok: false, error: `Ollama a répondu ${response.status}` });
            return;
        }
        const data = await response.json() as {
            message?: { content?: string };
            eval_count?: number;
            eval_duration?: number;
            prompt_eval_count?: number;
            total_duration?: number;
        };
        const content = data.message?.content || '';
        const seconds = data.eval_duration ? data.eval_duration / 1e9 : 0;
        res.json({
            ok: true,
            content,
            stats: {
                tokens: data.eval_count || 0,
                promptTokens: data.prompt_eval_count || 0,
                tokensPerSecond: seconds > 0 ? Math.round((data.eval_count || 0) / seconds) : 0,
                seconds: data.total_duration ? Math.round(data.total_duration / 1e8) / 10 : 0,
            },
        });
    } catch {
        res.status(503).json({ ok: false, error: 'Ollama injoignable' });
    }
});

/* ------------------------------------------------------------------ */
/* Écran : TightVNC en boucle locale + passerelle WebSocket            */
/* ------------------------------------------------------------------ */

function vncBinary(): string | null {
    const candidates = [
        process.env.BUREAU_VNC_BIN || '',
        path.join(localAppData, 'JarvisBureau', 'TightVNC', 'PFiles', 'TightVNC', 'tvnserver.exe'),
        path.join(localAppData, 'JarvisBureau', 'TigerVNC', 'winvnc.exe'),
        path.join(programFiles, 'TightVNC', 'tvnserver.exe'),
        path.join(programFiles, 'TigerVNC', 'winvnc.exe'),
    ].filter(Boolean);
    return candidates.find(candidate => fs.existsSync(candidate)) || null;
}

function configureVnc(): void {
    const binary = vncBinary();
    if (!binary || !binary.toLowerCase().endsWith('tvnserver.exe')) return;
    const values: [string, number][] = [
        ['AcceptRfbConnections', 1],
        ['AcceptHttpConnections', 0],
        ['RfbPort', VNC_PORT],
        ['HttpPort', 5800],
        ['LoopbackOnly', 1],
        ['AllowLoopback', 1],
        ['UseVncAuthentication', 0],
        ['UseControlAuthentication', 0],
        ['DisableTrayIcon', 1],
        ['LogLevel', 1],
    ];
    for (const [name, value] of values) {
        try {
            execFileSync('reg.exe', ['add', 'HKCU\\Software\\TightVNC\\Server', '/v', name, '/t', 'REG_DWORD', '/d', String(value), '/f'], { windowsHide: true, stdio: 'ignore' });
        } catch {
            /* configuration refusée : le serveur gardera ses réglages */
        }
    }
}

function vncProbe(timeoutMs = 700): Promise<boolean> {
    return new Promise(resolve => {
        const socket = net.connect({ host: '127.0.0.1', port: VNC_PORT });
        let settled = false;
        const done = (value: boolean) => {
            if (settled) return;
            settled = true;
            socket.destroy();
            resolve(value);
        };
        socket.once('connect', () => done(true));
        socket.once('error', () => done(false));
        socket.setTimeout(timeoutMs, () => done(false));
    });
}

let vncLaunching: Promise<boolean> | null = null;

async function startVnc(): Promise<boolean> {
    if (await vncProbe()) return true;
    if (vncLaunching) return vncLaunching;
    const binary = vncBinary();
    if (!binary) return false;
    vncLaunching = (async () => {
        configureVnc();
        try {
            const args = binary.toLowerCase().endsWith('winvnc.exe')
                ? ['-localhost', '-rfbport', String(VNC_PORT), '-SecurityTypes', 'None']
                : ['-run'];
            spawn(binary, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
        } catch {
            return false;
        }
        for (let index = 0; index < 12; index += 1) {
            await new Promise(resolve => setTimeout(resolve, 400));
            if (await vncProbe(500)) return true;
        }
        return false;
    })();
    try {
        return await vncLaunching;
    } finally {
        vncLaunching = null;
    }
}

async function stopVnc(): Promise<boolean> {
    const script = `
$ErrorActionPreference = 'SilentlyContinue'
$connection = Get-NetTCPConnection -LocalPort ${VNC_PORT} -State Listen | Select-Object -First 1
if (-not $connection) { 'absent'; exit 0 }
$process = Get-Process -Id $connection.OwningProcess
if ($process -and $process.ProcessName -match 'tvnc|winvnc') {
    Stop-Process -Id $process.Id -Force
    'arrete'
} else {
    'refus'
}
`;
    const result = await powershell(script, 10_000);
    return result.out.includes('arrete') || result.out.includes('absent');
}

app.get('/api/vnc/status', requireAuth, async (req, res) => {
    res.json({
        ok: true,
        available: Boolean(vncBinary()),
        running: await vncProbe(),
        port: VNC_PORT,
        loopbackOnly: true,
    });
});

app.post('/api/vnc/start', requireAuth, requireWrite, async (req, res) => {
    const started = await startVnc();
    res.status(started ? 200 : 503).json({ ok: started, running: started, available: Boolean(vncBinary()) });
});

app.post('/api/vnc/stop', requireAuth, requireWrite, async (req, res) => {
    const stopped = await stopVnc();
    res.json({ ok: stopped, running: !stopped });
});

/* ------------------------------------------------------------------ */
/* Démarrage                                                           */
/* ------------------------------------------------------------------ */

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

/** Relaie un WebSocket authentifié vers un serveur VNC TCP. */
function relayVnc(ws: WebSocket, host: string, port: number): void {
    const tcp = net.connect({ host, port });
    tcp.setNoDelay(true);

    ws.on('message', (data: Buffer) => {
        if (tcp.writable) tcp.write(data);
    });
    tcp.on('data', (chunk: Buffer) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(chunk);
    });
    ws.on('close', () => tcp.destroy());
    ws.on('error', () => tcp.destroy());
    tcp.on('error', () => {
        if (ws.readyState === WebSocket.OPEN) ws.close(1011, 'VNC injoignable');
    });
    tcp.on('close', () => {
        if (ws.readyState === WebSocket.OPEN) ws.close();
    });
}

server.on('upgrade', (req, socket, head) => {
    let requestUrl: URL;
    try {
        requestUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
        socket.destroy();
        return;
    }
    const target = requestUrl.pathname === '/ws/vnc'
        ? 'local'
        : requestUrl.pathname === '/ws/vnc-debian'
            ? 'debian'
            : null;
    if (!target) {
        socket.destroy();
        return;
    }
    if (!validSession(parseCookies(req.headers.cookie)[COOKIE_NAME])) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
    }
    wss.handleUpgrade(req, socket, head, async ws => {
        if (target === 'debian') {
            relayVnc(ws, DEBIAN_VNC_HOST, DEBIAN_VNC_PORT);
            return;
        }
        const ready = await startVnc();
        if (!ready) {
            ws.close(1011, 'VNC indisponible');
            return;
        }
        relayVnc(ws, '127.0.0.1', VNC_PORT);
    });
});

app.use((req, res) => {
    res.status(404).json({ ok: false, error: 'route inconnue' });
});

app.use((error: Error, req: Request, res: Response, next: NextFunction) => {
    console.error('[bureau] erreur serveur :', error.message);
    if (!res.headersSent) res.status(500).json({ ok: false, error: 'erreur interne' });
});

server.listen(PORT, '0.0.0.0', () => {
    console.log(`[bureau] portail prêt sur http://0.0.0.0:${PORT}`);
    console.log(`[bureau] VNC local : ${vncBinary() ? 'disponible' : 'absent'}`);
    void startVnc();
});
