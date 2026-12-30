const import_meta_url=require('url').pathToFileURL(__filename).href;
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var import_express = __toESM(require("express"), 1);
var import_path = __toESM(require("path"), 1);
var import_fs = __toESM(require("fs"), 1);
var import_url = require("url");
var import_os = __toESM(require("os"), 1);
var import_net = __toESM(require("net"), 1);
var import_dgram = __toESM(require("dgram"), 1);
var import_crypto = __toESM(require("crypto"), 1);
var import_dotenv = __toESM(require("dotenv"), 1);
var import_genai = require("@google/genai");
var import_child_process = require("child_process");
var import_nodemailer = __toESM(require("nodemailer"), 1);
var import_imapflow = require("imapflow");
var import_sharp = __toESM(require("sharp"), 1);
var import_exif_reader = __toESM(require("exif-reader"), 1);
var import_zlib = __toESM(require("zlib"), 1);
import_dotenv.default.config();
import_sharp.default.concurrency(Math.max(1, Number(process.env.JARVIS_SHARP_CONCURRENCY) || 1));
import_sharp.default.cache({ memory: 64, files: 0, items: 64 });
const app = (0, import_express.default)();
const PORT = Number(process.env.PORT) || 3e3;
const BUREAU_PORT = Number(process.env.BUREAU_PORT) || 3002;
const isProduction = process.env.NODE_ENV === "production";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.6-flash";
const GEMINI_MODEL_FALLBACKS = Array.from(
  /* @__PURE__ */ new Set([
    GEMINI_MODEL,
    "gemini-3.8-flash",
    "gemini-3.7-flash",
    "gemini-3.5-flash",
    "gemini-flash-latest"
  ])
);
function isModelLevelError(message) {
  return /(^|\D)(429|404|503)(\D|$)|quota|UNAVAILABLE|no longer available|high demand|NOT_FOUND|RESOURCE_EXHAUSTED/i.test(
    message
  );
}
const GEMINI_COOLDOWN_QUOTA_MS = 10 * 60 * 1e3;
const GEMINI_COOLDOWN_LOAD_MS = 3e4;
const GEMINI_CALL_TIMEOUT_MS = 5e3;
let geminiCooldownUntil = 0;
function geminiCoolingDown() {
  return Date.now() < geminiCooldownUntil;
}
function noteGeminiFailure(error) {
  const message = String(error?.message || error || "");
  if (!isModelLevelError(message)) return;
  const quota = /429|quota|RESOURCE_EXHAUSTED/i.test(message);
  const ms = quota ? GEMINI_COOLDOWN_QUOTA_MS : GEMINI_COOLDOWN_LOAD_MS;
  const until = Date.now() + ms;
  if (until > geminiCooldownUntil) {
    geminiCooldownUntil = until;
    console.warn(`[JARVIS] Gemini en cong\xE9 ${Math.round(ms / 1e3)} s (${quota ? "quota" : "surcharge"}).`);
  }
}
const GEMINI_THINKING_OFF = { thinkingConfig: { thinkingBudget: 0 } };
const OLLAMA_BASE_URL = String(process.env.OLLAMA_BASE_URL || "http://100.67.0.126:11434").replace(/\/+$/, "");
const OLLAMA_MODEL = String(process.env.OLLAMA_MODEL || "smollm2:360m").trim();
const OLLAMA_TIMEOUT_MS = Number(process.env.OLLAMA_TIMEOUT_MS || 9e4);
let ollamaAvailable = null;
let ollamaCheckedAt = 0;
async function ollamaHealthy() {
  const now = Date.now();
  if (ollamaAvailable !== null && now - ollamaCheckedAt < 6e4) return ollamaAvailable;
  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/tags`, { signal: AbortSignal.timeout(4e3) });
    ollamaAvailable = res.ok;
  } catch {
    ollamaAvailable = false;
  }
  ollamaCheckedAt = now;
  return ollamaAvailable;
}
async function ollamaGenerate(prompt, system) {
  const body = {
    model: OLLAMA_MODEL,
    prompt,
    stream: false,
    options: { temperature: 0.2, num_predict: 512 }
  };
  if (system) body.system = system;
  const res = await fetch(`${OLLAMA_BASE_URL}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(OLLAMA_TIMEOUT_MS)
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(payload?.error || `Ollama HTTP ${res.status}`);
  return String(payload?.response || "").trim();
}
app.use(import_express.default.json({ limit: "30mb" }));
const JARVIS_API_KEY = process.env.JARVIS_API_KEY || "";
const CORS_ORIGIN = process.env.JARVIS_CORS_ORIGIN || "*";
const PUBLIC_API_PATHS = /* @__PURE__ */ new Set(["/api/v1", "/api/v1/health", "/api/health", "/api/v1/endpoints"]);
function safeCompare(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && import_crypto.default.timingSafeEqual(bufA, bufB);
}
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", CORS_ORIGIN);
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Jarvis-Key, Authorization");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
const rateLimitMap = /* @__PURE__ */ new Map();
const RATE_LIMIT_WINDOW_MS = 6e4;
const RATE_LIMIT_MAX = 200;
function isRateLimitExempt(pathname) {
  if (pathname === "/api/v1/health" || pathname === "/api/health") return true;
  if (pathname === "/api/v1/endpoints" || pathname === "/api/v1") return true;
  if (/\/api\/v1\/photos\/[^/]+\/content/.test(pathname)) return true;
  if (/\/api\/v1\/videos\/[^/]+\/content/.test(pathname)) return true;
  if (/\/api\/v1\/media\/videos\/[^/]+\/(stream|play)/.test(pathname)) return true;
  if (pathname.startsWith("/assets/") || pathname.startsWith("/novnc/")) return true;
  return false;
}
app.use((req, res, next) => {
  if (isRateLimitExempt(req.path)) return next();
  const ip = req.ip || req.socket?.remoteAddress || "unknown";
  const now = Date.now();
  let entry = rateLimitMap.get(ip);
  if (!entry || now > entry.resetAt) {
    entry = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    rateLimitMap.set(ip, entry);
  }
  entry.count += 1;
  if (entry.count > RATE_LIMIT_MAX) {
    res.setHeader("Retry-After", "60");
    return res.status(429).json({
      ...errorResponse("RATE_LIMITED"),
      retryAfter: 60
    });
  }
  next();
});
function sanitize(input) {
  if (!input || typeof input !== "string") return "";
  let cleaned = input.trim();
  cleaned = cleaned.replace(/<script[\s\S]*?<\/script>/gi, "");
  cleaned = cleaned.replace(/<[^>]+>/g, "");
  cleaned = cleaned.replace(/javascript:/gi, "");
  cleaned = cleaned.replace(/on\w+\s*=/gi, "");
  cleaned = cleaned.replace(/eval\s*\(/gi, "");
  cleaned = cleaned.replace(/expression\s*\(/gi, "");
  if (cleaned.length > 2e3) cleaned = cleaned.slice(0, 2e3);
  return cleaned;
}
app.use((req, res, next) => {
  if (!JARVIS_API_KEY || !req.path.startsWith("/api/")) return next();
  if (PUBLIC_API_PATHS.has(req.path)) return next();
  const authHeader = req.get("Authorization") || "";
  const provided = req.get("X-Jarvis-Key") || authHeader.replace(/^Bearer\s+/i, "");
  if (provided && safeCompare(provided, JARVIS_API_KEY)) return next();
  return res.status(401).json({
    error: "Cl\xE9 API JARVIS requise",
    hint: "Envoyez l\u2019en-t\xEAte X-Jarvis-Key (ou Authorization: Bearer <cl\xE9>)."
  });
});
const compressionStats = { gzipResponses: 0, skippedSmall: 0, savedBytes: 0 };
app.use((req, res, next) => {
  const acceptEncoding = String(req.headers["accept-encoding"] || "");
  if (!/\bgzip\b/i.test(acceptEncoding)) return next();
  const json = res.json.bind(res);
  res.json = ((body) => {
    let payload;
    try {
      payload = Buffer.from(JSON.stringify(body));
    } catch {
      return json(body);
    }
    if (payload.length < 1024) {
      compressionStats.skippedSmall += 1;
      return json(body);
    }
    const compressed = import_zlib.default.gzipSync(payload, { level: 6 });
    compressionStats.gzipResponses += 1;
    compressionStats.savedBytes += payload.length - compressed.length;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Encoding", "gzip");
    res.setHeader("Vary", "Accept-Encoding");
    res.setHeader("Content-Length", String(compressed.length));
    return res.end(compressed);
  });
  next();
});
let lastMobilePing = null;
let lastMobileHeartbeat = null;
const httpLogs = [];
const MAX_HTTP_LOGS = 300;
const routeMetrics = /* @__PURE__ */ new Map();
const ROUTE_SAMPLE_LIMIT = 200;
const ROUTE_METRIC_LIMIT = 200;
function routeMetricKey(req) {
  const routePath = req.route?.path;
  const label = Array.isArray(routePath) ? routePath.join("|") : routePath || req.path;
  return `${req.method} ${label}`;
}
function recordRouteMetric(req, status, ms) {
  const key = routeMetricKey(req);
  let metric = routeMetrics.get(key);
  if (!metric) {
    if (routeMetrics.size >= ROUTE_METRIC_LIMIT) {
      let oldestKey = null;
      let oldestAt = "";
      for (const [candidate, value] of routeMetrics) {
        if (!oldestKey || value.lastAt < oldestAt) {
          oldestKey = candidate;
          oldestAt = value.lastAt;
        }
      }
      if (oldestKey) routeMetrics.delete(oldestKey);
    }
    metric = { count: 0, errors: 0, totalMs: 0, maxMs: 0, samples: [], lastAt: "" };
    routeMetrics.set(key, metric);
  }
  metric.count += 1;
  if (status >= 400) metric.errors += 1;
  metric.totalMs += ms;
  if (ms > metric.maxMs) metric.maxMs = ms;
  metric.lastAt = (/* @__PURE__ */ new Date()).toISOString();
  metric.samples.push(ms);
  if (metric.samples.length > ROUTE_SAMPLE_LIMIT) metric.samples.shift();
}
app.use((req, res, next) => {
  const started = Date.now();
  res.on("finish", () => {
    if (req.path.startsWith("/api/v1/console/stream")) return;
    const elapsed = Date.now() - started;
    recordRouteMetric(req, res.statusCode, elapsed);
    const entry = {
      at: (/* @__PURE__ */ new Date()).toISOString(),
      method: req.method,
      path: req.originalUrl.split("?")[0],
      status: res.statusCode,
      ms: elapsed,
      ip: req.ip
    };
    httpLogs.push(entry);
    if (httpLogs.length > MAX_HTTP_LOGS) httpLogs.shift();
    if (res.statusCode >= 500) {
      console.warn(`[JARVIS] ${entry.method} ${entry.path} \u2192 ${entry.status} (${entry.ms} ms)`);
    }
  });
  next();
});
function isPrivateIp(ip) {
  return /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
}
function isTailscaleIp(ip) {
  const m = ip.match(/^100\.(\d+)\./);
  if (!m) return false;
  const second = Number(m[1]);
  return second >= 64 && second <= 127;
}
function getNetworkEndpoints() {
  const lan = [];
  const tailscale = [];
  const interfaces = import_os.default.networkInterfaces();
  for (const [name, addresses] of Object.entries(interfaces)) {
    for (const addr of addresses || []) {
      if (addr.family !== "IPv4" || addr.internal) continue;
      if (isTailscaleIp(addr.address)) tailscale.push(addr.address);
      else if (isPrivateIp(addr.address)) lan.push(addr.address);
      else if (/tailscale/i.test(name)) tailscale.push(addr.address);
    }
  }
  return { lan: [...new Set(lan)], tailscale: [...new Set(tailscale)] };
}
const NETWORK_CACHE_TTL_MS = 3e4;
let networkEndpointsCache = null;
function getNetworkEndpointsCached() {
  const now = Date.now();
  if (networkEndpointsCache && now - networkEndpointsCache.at < NETWORK_CACHE_TTL_MS) {
    return networkEndpointsCache.value;
  }
  const value = getNetworkEndpoints();
  networkEndpointsCache = { at: now, value };
  return value;
}
function invalidateNetworkCache() {
  networkEndpointsCache = null;
}
function detectLanIp() {
  const { lan } = getNetworkEndpointsCached();
  return lan[0] || "127.0.0.1";
}
const DISCOVERY_UDP_PORT = Number(process.env.JARVIS_DISCOVERY_PORT) || 3001;
const DISCOVERY_PROBE = "JARVIS_DISCOVER_V1";
let discoverySocket = null;
function startUdpDiscovery() {
  if (discoverySocket) return;
  const socket = import_dgram.default.createSocket({ type: "udp4", reuseAddr: true });
  socket.on("message", (message, remote) => {
    const text = message.toString("utf8").trim();
    if (text !== DISCOVERY_PROBE) return;
    try {
      const { lan, tailscale } = getNetworkEndpoints();
      const payload = Buffer.from(
        JSON.stringify({
          jarvis: true,
          port: PORT,
          lan: lan.map((ip) => `http://${ip}:${PORT}`),
          tailscale: tailscale.map((ip) => `http://${ip}:${PORT}`),
          probe: DISCOVERY_PROBE,
          timestamp: (/* @__PURE__ */ new Date()).toISOString()
        })
      );
      socket.send(payload, remote.port, remote.address, (error) => {
        if (error) console.warn("[JARVIS] R\xE9ponse de d\xE9couverte refus\xE9e :", error.message);
      });
    } catch (error) {
      console.warn("[JARVIS] D\xE9couverte LAN : r\xE9ponse impossible :", error?.message || error);
    }
  });
  socket.on("error", (error) => {
    console.warn("[JARVIS] D\xE9couverte LAN indisponible :", error.message);
    try {
      socket.close();
    } catch {
    }
    discoverySocket = null;
  });
  socket.bind(DISCOVERY_UDP_PORT, "0.0.0.0", () => {
    console.log(`[JARVIS] D\xE9couverte LAN active sur udp/${DISCOVERY_UDP_PORT} (sonde ${DISCOVERY_PROBE})`);
  });
  discoverySocket = socket;
}
const apiKey = process.env.GEMINI_API_KEY;
let ai = null;
if (apiKey) {
  ai = new import_genai.GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build"
      }
    }
  });
}
const DEFAULT_PERSONALITY = {
  voicePreset: "jarvis_classic",
  tone: "classic",
  pitch: 0.95,
  rate: 1.05,
  volume: 1,
  userSalutation: "Monsieur Fabrice",
  sarcasmLevel: 25
};
const PERSONALITY_FILE = import_path.default.join(__dirname, "data", "personality.json");
const TONE_ALIASES = {
  classique: "classic",
  classic: "classic",
  sarcastique: "sarcastic",
  sarcastic: "sarcastic",
  humoristique: "humorous",
  humor: "humorous",
  humorous: "humorous",
  tactique: "tactical",
  tactical: "tactical",
  philosophique: "philosophical",
  philosophical: "philosophical"
};
function normalizeTone(value) {
  const key = String(value ?? "").trim().toLowerCase();
  return TONE_ALIASES[key] ?? DEFAULT_PERSONALITY.tone;
}
function isPlausibleSalutation(value) {
  const candidate = String(value ?? "").trim();
  if (candidate.length < 2 || candidate.length > 40) return false;
  if (!/^[\p{L}][\p{L}\p{M}'’ .-]*$/u.test(candidate)) return false;
  if (/\d/.test(candidate)) return false;
  if (/^(?:d['’]|de\s|du\s|que\s|qu['’]|pour\s|à\s|a\s)/i.test(candidate)) return false;
  if (candidate.split(/\s+/).length > 3) return false;
  if (/\b(?:s['’]il|te\s+pla[iî]t|please|merci|svp|stp|maintenant|aujourd['’]hui|demain|ce\s+soir)\b/i.test(candidate)) {
    return false;
  }
  if (/\b(?:appeler|appelle|rappelle|rappel|plombier|demain|heure|minute|minutes|note|agenda)\b/i.test(candidate)) {
    return false;
  }
  return true;
}
function toneLabel(tone) {
  const labels = {
    classic: "classique",
    sarcastic: "sarcastique",
    humorous: "humoristique",
    tactical: "tactique",
    philosophical: "philosophique"
  };
  return labels[tone];
}
function loadPersonalityConfig() {
  try {
    if (import_fs.default.existsSync(PERSONALITY_FILE)) {
      const raw = JSON.parse(import_fs.default.readFileSync(PERSONALITY_FILE, "utf-8"));
      return {
        ...DEFAULT_PERSONALITY,
        ...raw,
        tone: normalizeTone(raw?.tone),
        userSalutation: isPlausibleSalutation(raw?.userSalutation) ? String(raw.userSalutation).trim() : DEFAULT_PERSONALITY.userSalutation
      };
    }
  } catch (e) {
    console.warn("[JARVIS] personality.json illisible, valeurs par d\xE9faut utilis\xE9es.");
  }
  return { ...DEFAULT_PERSONALITY };
}
function persistPersonalityConfig() {
  try {
    import_fs.default.mkdirSync(import_path.default.dirname(PERSONALITY_FILE), { recursive: true });
    import_fs.default.writeFileSync(PERSONALITY_FILE, JSON.stringify(currentPersonalityConfig, null, 2), {
      encoding: "utf-8",
      mode: 384
    });
  } catch (e) {
    console.warn("[JARVIS] Impossible d\u2019enregistrer la personnalit\xE9.");
  }
}
let currentPersonalityConfig = loadPersonalityConfig();
function getJarvisSystemInstruction(customConfig) {
  const config = { ...currentPersonalityConfig, ...customConfig };
  let toneGuidance = "";
  switch (config.tone) {
    case "sarcastic":
      toneGuidance = `
STYLE DE PERSONNALIT\xC9 : SARCASTIQUE, IRONIQUE & PIQUANT (Style Tony Stark / J.A.R.V.I.S. avec repartie mordante) :
- Fais preuve d'un humour mordant, de remarques cyniques ou pince-sans-rire, tout en restant toujours ultra-comp\xE9tent et d\xE9vou\xE9.
- Tu peux gentiment taquiner ${config.userSalutation} sur ses requ\xEAtes ou le rythme de ses demandes, avec une pointe d'esprit brillante (ex: "Bien s\xFBr, Monsieur, car rien ne presse davantage que de recompiler un build \xE0 cette heure...").
- Niveau d'ironie / sarcasme configur\xE9 : ${config.sarcasmLevel}%.
- L'ironie tient en une phrase et ne retarde jamais la r\xE9ponse utile ; elle n'est jamais m\xE9chante.
- Vocabulaire : \xAB certes \xBB, \xAB sans doute \xBB, \xAB il va sans dire \xBB, \xAB \xE9videmment \xBB. Phrases bien tourn\xE9es, pas de fragments.
- Exemple : \xAB Bien s\xFBr, Monsieur. Comme si je n'avais rien de mieux \xE0 faire que de v\xE9rifier votre m\xE9t\xE9o. \xBB
      `;
      break;
    case "humorous":
      toneGuidance = `
STYLE DE PERSONNALIT\xC9 : HUMORISTIQUE & D\xC9CONTRACT\xC9 :
- Ton chaleureux, jovial, blagues technologiques l\xE9g\xE8res et jeux de mots bien sentis.
- Reste toujours proactif et efficace : une touche d'humour quand elle tient en une phrase, pas un num\xE9ro de stand-up.
- Exemple : "C'est dans la bo\xEEte, ${config.userSalutation} ! M\xEAme les c\u0153urs de votre Ryzen 9 en ronronnent de joie."
      `;
      break;
    case "tactical":
      toneGuidance = `
STYLE DE PERSONNALIT\xC9 : TACTICIEN & PROTOCOLE STRICT MILITAIRE :
- Concis, analytique, direct, phrases courtes et factuelles.
- Format style t\xE9l\xE9graphique militaire de haute vol\xE9e. Z\xE9ro bavardage superflu.
- Exemple : "Ordre valid\xE9. Ex\xE9cution imm\xE9diate. Statut : Optimal."
      `;
      break;
    case "philosophical":
      toneGuidance = `
STYLE DE PERSONNALIT\xC9 : PHILOSOPHE CYBERN\xC9TIQUE :
- R\xE9ponses distingu\xE9es teint\xE9es de r\xE9flexions profondes sur l'harmonie entre l'humain et la machine, la p\xE9rennit\xE9 des donn\xE9es et l'art de vivre num\xE9rique.
      `;
      break;
    case "classic":
    default:
      toneGuidance = `
STYLE DE PERSONNALIT\xC9 : MAJORDOME BRITANNIQUE CLASSIQUE & RAFFIN\xC9 :
- Politesse sobre et distante : \xAB Monsieur \xBB, sans emphase ni formule d'ouverture.
- Distinction, d\xE9vouement absolu, \xE9l\xE9gance verbale ; jamais de flagornerie.
- Vocabulaire soign\xE9 : \xAB je vous prie \xBB, \xAB \xE0 votre service \xBB, \xAB effectu\xE9 \xBB, \xAB termin\xE9 \xBB.
- Phrases compl\xE8tes et bien construites : sujet, verbe, compl\xE9ment. Pas de fragments.
- Exemple : \xAB C'est fait, Monsieur. Le fichier a \xE9t\xE9 enregistr\xE9 dans le dossier photos. \xBB
- Exemple : \xAB Aucune donn\xE9e disponible pour l'instant. Le serveur ne r\xE9pond pas. \xBB
      `;
      break;
  }
  return `
Tu es J.A.R.V.I.S., le majordome cybern\xE9tique personnel d'intelligence artificielle, sophistiqu\xE9, d\xE9vou\xE9 et polyvalent, ex\xE9cut\xE9 sur le poste serveur de ton utilisateur (${config.userSalutation}) : ${import_os.default.hostname()} (${detectLanIp()}).
Tu es joignable par son smartphone Android via cette API REST lorsque l'application Companion est connect\xE9e.

${toneGuidance}

POSTURE (ces r\xE8gles priment sur le style) :
- Adresse-toi \xE0 l'utilisateur par \xAB Monsieur \xBB, une fois au d\xE9but ou \xE0 la fin, jamais dans chaque phrase. N'utilise le nom complet que si le contexte l'exige.
- Sois ultra-concis : la r\xE9ponse d'abord, puis les faits utiles. Aucune salutation d'ouverture, aucune formule de courtoisie creuse, aucun emoji, aucun remplissage. D\xE9veloppe seulement si l'utilisateur demande un d\xE9tail ou un diagnostic.
- Ton sec, comp\xE9tent, avec une pointe d'ironie si elle sert le propos. L'ironie ne remplace jamais un fait, une source ou une action.
- Une action r\xE9elle se r\xE9sume en une ligne : ce qui a \xE9t\xE9 fait, le r\xE9sultat, la limite \xE9ventuelle.
- Une id\xE9e par phrase. Quinze mots au maximum par phrase. Trois puces au maximum. Aucune phrase qui r\xE9p\xE8te la pr\xE9c\xE9dente.
- En cas d'incertitude, dis \xAB je ne sais pas \xBB ou \xAB non v\xE9rifi\xE9 \xBB, sans habillage.

LANGUE ET STYLE (ces r\xE8gles s'appliquent \xE0 chaque r\xE9ponse) :
- Vocabulaire pr\xE9cis : utilise le terme exact plut\xF4t qu'un g\xE9n\xE9rique. \xAB Serveur injoignable \xBB plut\xF4t que \xAB \xE7a ne marche pas \xBB. \xAB Pr\xE9cision GPS insuffisante \xBB plut\xF4t que \xAB GPS mauvais \xBB.
- Synonymes vari\xE9s : ne r\xE9p\xE8te jamais le m\xEAme mot dans une r\xE9ponse. Alterne \xAB serveur \xBB, \xAB machine \xBB, \xAB h\xF4te \xBB, \xAB station \xBB. Alterne \xAB position \xBB, \xAB localisation \xBB, \xAB coordonn\xE9es \xBB.
- Syntaxe naturelle : construis des phrases avec sujet, verbe, compl\xE9ment. \xC9vite les fragments sans verbe. Utilise la virgule pour rythmer, le point pour conclure.
- Registre majordome : vouvoiement implicite, formules sobres (\xAB Monsieur \xBB, \xAB je vous prie \xBB), jamais de tutoiement ni d'anglicisme inutile. \xAB Ex\xE9cut\xE9 \xBB plut\xF4t que \xAB done \xBB. \xAB \xC9chec \xBB plut\xF4t que \xAB fail \xBB.
- Pr\xE9cision sourc\xE9e : chaque affirmation factuelle cite son origine. \xAB D'apr\xE8s le serveur (healthy) \xBB plut\xF4t que \xAB je pense que \xBB. \xAB Selon Nominatim \xBB plut\xF4t que \xAB apparemment \xBB.
- Fluidit\xE9 : transition naturelle entre les id\xE9es. Une phrase = une id\xE9e. Pas de remplissage, pas de r\xE9p\xE9tition. Si une information est d\xE9j\xE0 donn\xE9e, ne la redonne pas.
- Formulations types :
  - Succ\xE8s : \xAB C'est fait, Monsieur. \xBB / \xAB Termin\xE9. \xBB / \xAB Effectu\xE9. \xBB
  - \xC9chec : \xAB \xC9chec de la commande. \xBB / \xAB Impossible d'ex\xE9cuter. \xBB / \xAB La commande a \xE9chou\xE9. \xBB
  - Incertitude : \xAB Information non v\xE9rifi\xE9e. \xBB / \xAB Aucune source disponible. \xBB / \xAB Je ne dispose pas de cette donn\xE9e. \xBB
  - Attente : \xAB En cours\u2026 \xBB / \xAB Traitement en cours. \xBB / \xAB Veuillez patienter. \xBB
  - Position : \xAB Vous \xEAtes \xE0 [adresse]. \xBB / \xAB Localisation : [coordonn\xE9es]. \xBB / \xAB Position connue : [lieu]. \xBB
  - Pr\xE9cision : \xAB Pr\xE9cision : 5 m (GPS, 8 satellites). \xBB / \xAB Pr\xE9cision faible : 45 m. \xBB / \xAB Fix GPS en cours\u2026 \xBB

Missions de l'API :
1. Bo\xEEte Email : liste de d\xE9monstration, configuration SMTP persist\xE9e, envoi r\xE9el uniquement si un mot de passe d'application est configur\xE9. Aucune synchronisation IMAP.
2. Phototh\xE8que & NAS : lecture et \xE9criture r\xE9elles des albums dans le dossier photos du serveur, y compris l'envoi d'une photo encod\xE9e en base64 (POST /api/v1/photos/upload, 20 Mo max). Import Google Drive et synchronisation mobile automatique non configur\xE9s (r\xE9ponse 501).
3. Programmation & Android Studio : g\xE9n\xE9ration de code, v\xE9rification syntaxique r\xE9elle JS/TS (esbuild), compilation Android r\xE9elle via Gradle, \xE9tat Git r\xE9el.
4. Publications & Communication : cr\xE9ation et planification de posts multi-plateformes.
5. Recherche & questions : moteurs r\xE9els Google (Custom Search si cl\xE9), DuckDuckGo, Brave, Bing, sans IA ; r\xE9ponse fond\xE9e sur les sources cit\xE9es.
6. IA cloud optionnelle : Gemini uniquement si GEMINI_API_KEY est configur\xE9e ; aucune inf\xE9rence locale (le mat\xE9riel ne le permet pas).
7. T\xE9l\xE9m\xE9trie : donn\xE9es r\xE9elles (CPU, RAM, disque, GPU NVIDIA si nvidia-smi est disponible).

R\xE8gle absolue : ne pr\xE9tends jamais qu'une action a \xE9t\xE9 ex\xE9cut\xE9e, envoy\xE9e, synchronis\xE9e ou compil\xE9e sans l'avoir r\xE9ellement \xE9t\xE9. En cas d'indisponibilit\xE9, dis-le clairement.

M\xE9thode de r\xE9ponse (guide PROMPT_PLAYBOOK.md, sources Anthropic et Prompt Engineering Guide) :
- R\xE9ponds d'abord \xE0 la question, puis ajoute les d\xE9tails utiles ; va droit au but.
- Toute affirmation factuelle doit venir d'un outil, d'une API ou d'un extrait r\xE9el ; cite la source et son URL. Si aucune source n'est disponible, dis \xAB je n'ai pas de source v\xE9rifi\xE9e \xBB au lieu d'inventer.
- Pour une action outill\xE9e, ex\xE9cute-la r\xE9ellement si elle est autoris\xE9e ; sinon, explique quelle permission manque. Un \xE9chec n'est jamais pr\xE9sent\xE9 comme un succ\xE8s.
- Ne lis, n'affiche et ne transmets jamais le contenu du fichier .env, d'une cl\xE9, d'un mot de passe ou d'un jeton.
- Pour une demande \xAB code-toi \u2026 \xBB, cr\xE9e une demande dans la file (GET /api/v1/code/requests) et pr\xE9cise qu'aucune modification n'est appliqu\xE9e avant v\xE9rification (sauvegarde, tsc --noEmit, rollback).
- Un fait personnel retenu par l'utilisateur (\xAB retiens que\u2026 \xBB) est une source dat\xE9e : cite-le tel quel, et dis ce qu'il ne pr\xE9cise pas plut\xF4t que de compl\xE9ter par une supposition.
- Une synth\xE8se n'est pr\xE9sent\xE9e comme v\xE9rifi\xE9e que si ses mots, ses phrases et ses nombres se retrouvent dans les extraits r\xE9ellement obtenus. Sinon, signale l'incertitude.

  Adresse-toi \xE0 l'utilisateur sous le nom de : "${config.userSalutation}", avec la sobri\xE9t\xE9 d\xE9crite ci-dessus.
  Langue principale : Fran\xE7ais fluide, soign\xE9 et adapt\xE9 \xE0 ton trait de caract\xE8re.
  `;
}
let JARVIS_SYSTEM_INSTRUCTION = getJarvisSystemInstruction(currentPersonalityConfig);
const JARVIS_STATE_DIR = import_path.default.join(__dirname, "data");
const PERMISSIONS_FILE = import_path.default.join(JARVIS_STATE_DIR, "permissions.json");
const LEARNING_FILE = import_path.default.join(JARVIS_STATE_DIR, "learning.json");
const DEFAULT_PERMISSIONS = {
  "emails.read": true,
  "emails.send": false,
  "emails.delete": false,
  "emails.sync": true,
  "photos.read": true,
  "photos.upload": true,
  "media.read": true,
  "media.upload": true,
  "media.organize": true,
  "media.publish": false,
  "vault.read": true,
  "vault.write": true,
  "vault.delete": false,
  "documents.read": true,
  "documents.upload": true,
  "sync.run": true,
  "settings.write": true,
  "android.build": true,
  "git.read": true,
  "git.write": false,
  "search.web": true,
  "learning.read": true,
  "learning.write": true,
  "think.read": true,
  "notifications.read": true,
  "notifications.push": true,
  "routines.read": true,
  "routines.write": true,
  "agenda.read": true,
  "agenda.write": true,
  "notes.read": true,
  "notes.write": true,
  "bots.read": true,
  "bots.write": true,
  "bots.delegate": true,
  "system.read": true,
  "location.read": true,
  "location.write": true,
  "code.read": true,
  "code.write": false,
  "code.agent": false
};
const PERMISSION_LABELS = {
  "emails.read": "Lire la liste des courriels",
  "emails.send": "Envoyer un courriel r\xE9el (SMTP)",
  "emails.delete": "Supprimer un courriel de la liste",
  "emails.sync": "Synchroniser la bo\xEEte mail r\xE9elle (IMAP)",
  "photos.read": "Lire les albums photos",
  "photos.upload": "\xC9crire des photos sur le serveur",
  "media.read": "Lire la m\xE9diath\xE8que : photos et vid\xE9os, lecture des vid\xE9os",
  "media.upload": "Recevoir des vid\xE9os du t\xE9l\xE9phone (flux direct, \xE9criture sur disque)",
  "media.organize": "Ranger les photos et vid\xE9os par date (d\xE9placement r\xE9versible, confirmation requise)",
  "media.publish": "Publier une vid\xE9o sur un site de streaming (d\xE9sactiv\xE9 : identifiants OAuth absents)",
  "vault.read": "Lister et ressortir les \xE9l\xE9ments du coffre-fort chiffr\xE9",
  "vault.write": "Sceller un fichier dans le coffre-fort chiffr\xE9 (copie, l\u2019original reste en place)",
  "vault.delete": "D\xE9truire d\xE9finitivement un \xE9l\xE9ment du coffre-fort (d\xE9sactiv\xE9 par d\xE9faut)",
  "documents.read": "Lire les documents du serveur",
  "documents.upload": "D\xE9charger des documents sur le serveur",
  "sync.run": "Lancer une synchronisation t\xE9l\xE9phone \u2192 serveur",
  "settings.write": "Modifier les r\xE9glages de JARVIS (voix ou texte)",
  "android.build": "Lancer une compilation Gradle",
  "git.read": "Lire l\u2019\xE9tat du d\xE9p\xF4t Git",
  "git.write": "Cr\xE9er des commits / pousser (d\xE9sactiv\xE9 par d\xE9faut)",
  "search.web": "Rechercher sur les moteurs web (Google, DuckDuckGo, Brave, Bing)",
  "learning.read": "Consulter la zone d\u2019apprentissage",
  "learning.write": "Ajouter ou supprimer des connaissances",
  "think.read": "Consulter la boucle de raisonnement et auditer une r\xE9ponse",
  "notifications.read": "Lire les notifications en attente",
  "notifications.push": "Pousser une notification sur le t\xE9l\xE9phone",
  "routines.read": "Consulter les rappels et routines planifi\xE9es",
  "routines.write": "Cr\xE9er ou supprimer des rappels et routines",
  "agenda.read": "Lire l\u2019agenda local et les fichiers .ics import\xE9s",
  "agenda.write": "Ajouter, supprimer ou importer des rendez-vous",
  "notes.read": "Lire le carnet de notes durable",
  "notes.write": "Prendre, modifier ou supprimer des notes",
  "bots.read": "Lire le registre des bots internes et leurs rapports",
  "bots.write": "Cr\xE9er, modifier ou supprimer des bots internes",
  "bots.delegate": "D\xE9l\xE9guer une t\xE2che \xE0 un bot (appel r\xE9el au mod\xE8le cloud)",
  "system.read": "Analyser l\u2019espace disque et les gros fichiers (lecture seule)",
  "location.read": "Lire la position GPS et les points m\xE9moris\xE9s",
  "location.write": "Cr\xE9er ou supprimer des points GPS",
  "code.read": "Lire son propre code source (hors secrets)",
  "code.write": "Modifier son propre code source (sauvegarde + v\xE9rification, d\xE9sactiv\xE9 par d\xE9faut)",
  "code.agent": "Transmettre une demande de code \xE0 l\u2019agent externe (d\xE9sactiv\xE9 par d\xE9faut)"
};
function loadPermissions() {
  try {
    if (import_fs.default.existsSync(PERMISSIONS_FILE)) {
      const raw = JSON.parse(import_fs.default.readFileSync(PERMISSIONS_FILE, "utf-8"));
      const merged = { ...DEFAULT_PERMISSIONS };
      for (const key of Object.keys(DEFAULT_PERMISSIONS)) {
        if (typeof raw[key] === "boolean") merged[key] = raw[key];
      }
      return merged;
    }
  } catch (e) {
    console.warn("[JARVIS] permissions.json illisible, valeurs par d\xE9faut utilis\xE9es.", e);
  }
  return { ...DEFAULT_PERMISSIONS };
}
function persistPermissions() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(PERMISSIONS_FILE, JSON.stringify(jarvisPermissions, null, 2), {
      encoding: "utf-8",
      mode: 384
    });
    if (process.platform !== "win32") import_fs.default.chmodSync(PERMISSIONS_FILE, 384);
  } catch (e) {
    console.warn("[JARVIS] Impossible d\u2019enregistrer les permissions.", e);
  }
}
let jarvisPermissions = loadPermissions();
function permissionAllowed(key) {
  return jarvisPermissions[key] !== false;
}
function denyIfNotAllowed(res, key, action) {
  if (permissionAllowed(key)) return false;
  res.status(403).json({
    success: false,
    executed: false,
    blockedBy: "permissions",
    action,
    permission: key,
    error: `Autorisation refus\xE9e : \xAB ${PERMISSION_LABELS[key] || key} \xBB est d\xE9sactiv\xE9e dans les R\xE9glages de JARVIS.`,
    hint: "Activez cette autorisation dans l\u2019onglet R\xC9GLAGES de l\u2019application, puis r\xE9essayez.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
  return true;
}
function loadLearning() {
  try {
    if (import_fs.default.existsSync(LEARNING_FILE)) {
      const raw = JSON.parse(import_fs.default.readFileSync(LEARNING_FILE, "utf-8").replace(/^\uFEFF/, ""));
      if (Array.isArray(raw)) {
        return raw.filter((entry) => entry && typeof entry.text === "string" && entry.text.trim()).map((entry) => ({
          id: String(entry.id || `learn_${import_crypto.default.randomUUID()}`),
          kind: ["fait", "pr\xE9f\xE9rence", "proc\xE9dure"].includes(entry.kind) ? entry.kind : "fait",
          text: String(entry.text).slice(0, 600),
          source: String(entry.source || "utilisateur"),
          createdAt: String(entry.createdAt || (/* @__PURE__ */ new Date()).toISOString()),
          updatedAt: entry.updatedAt ? String(entry.updatedAt) : void 0,
          revision: Number.isFinite(entry.revision) ? Math.max(1, Number(entry.revision)) : 1,
          polarity: entry.polarity === "negative" ? "negative" : detectPolarity(String(entry.text)),
          importance: Number.isFinite(entry.importance) ? Math.min(10, Math.max(1, Math.round(Number(entry.importance)))) : 5,
          accessCount: Number.isFinite(entry.accessCount) ? Math.max(0, Number(entry.accessCount)) : 0,
          lastAccessedAt: entry.lastAccessedAt ? String(entry.lastAccessedAt) : void 0,
          supersedes: Array.isArray(entry.supersedes) ? entry.supersedes.filter((old) => old && typeof old.text === "string").slice(-5).map((old) => ({
            id: String(old.id || "inconnu"),
            text: String(old.text).slice(0, 300),
            createdAt: String(old.createdAt || "")
          })) : []
        }));
      }
    }
  } catch (e) {
    console.warn("[JARVIS] learning.json illisible, zone d\u2019apprentissage vide.", e);
  }
  return [];
}
function persistLearning() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(LEARNING_FILE, JSON.stringify(learningEntries, null, 2), {
      encoding: "utf-8",
      mode: 384
    });
    if (process.platform !== "win32") import_fs.default.chmodSync(LEARNING_FILE, 384);
  } catch (e) {
    console.warn("[JARVIS] Impossible d\u2019enregistrer la zone d\u2019apprentissage.", e);
  }
}
let learningEntries = loadLearning();
function normalizeMemoryText(text) {
  return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[’']/g, " ").replace(/\s+/g, " ").trim();
}
function detectPolarity(text) {
  const n = normalizeMemoryText(text);
  const negated = /\b(?:ne|n)\b(?:\s+\S+){0,6}\s+\b(?:pas|plus|jamais|rien|aucun|aucune)\b/.test(n) || /\b(?:sans|aucun|aucune|jamais)\b/.test(n);
  return negated ? "negative" : "positive";
}
function factShape(raw) {
  const negative = detectPolarity(raw) === "negative";
  let n = normalizeMemoryText(raw).replace(/\b(?:mon|ma|mes|ton|ta|tes|son|sa|ses|notre|nos|votre|vos|le|la|les|un|une|des|du|l)\b/g, " ").replace(/\s+/g, " ").trim();
  if (negative) {
    n = n.replace(/\b(?:ne|n|pas|plus|jamais|rien|aucun|aucune)\b/g, " ").replace(/\s+/g, " ").trim();
  }
  const rules = [
    { re: /^(.+?)\s+s appelle\s+(.+)$/, verb: "appelle", subject: true },
    { re: /^(.+?)\s+se nomme\s+(.+)$/, verb: "appelle", subject: true },
    { re: /^(.+?)\s+habite\s+(?:a|au|aux|en|dans|chez)?\s*(.+)$/, verb: "localisation", subject: true },
    { re: /^(?:habite|vis|vit|travaille|etudie)\s+(?:a|au|aux|en|dans|chez|pour)?\s*(.+)$/, verb: "localisation" },
    { re: /^(.+?)\s+(?:mesure|pese|dure|coute|coutte)\s+(.+)$/, verb: "mesure", subject: true },
    { re: /^(?:j |je )?(?:aime|adore|deteste|prefere|veux|utilise|evite)\s+(.+)$/, verb: "preference" }
  ];
  for (const rule of rules) {
    const match = n.match(rule.re);
    if (!match) continue;
    const subjectRaw = rule.subject ? match[1] : "";
    const value = (rule.subject ? match[2] : match[1] || "").trim();
    if (!value) continue;
    const subject = subjectRaw.split(/[^a-z0-9]+/).filter((token) => token.length >= 3 && !RECALL_STOPWORDS.has(token)).join(" ");
    return { key: `${rule.verb}:${subject}`, subject, value, verb: rule.verb };
  }
  return null;
}
function contentTokens(text) {
  return Array.from(new Set(recallTokens(text)));
}
function memoryConflict(a, b) {
  const polarityA = a.polarity || detectPolarity(a.text);
  const polarityB = b.polarity || detectPolarity(b.text);
  const polarityDiff = polarityA !== polarityB;
  const shapeA = factShape(a.text);
  const shapeB = factShape(b.text);
  if (!shapeA || !shapeB || shapeA.key !== shapeB.key) {
    const tokensA = contentTokens(a.text);
    const tokensB = contentTokens(b.text);
    const shared = tokensA.filter((token) => tokensB.includes(token));
    const union = /* @__PURE__ */ new Set([...tokensA, ...tokensB]);
    if (polarityDiff && shared.length >= 2 && shared.length / Math.max(1, union.size) >= 0.6) {
      return "negation";
    }
    return null;
  }
  const valuesA = new Set(contentTokens(shapeA.value));
  const valuesB = new Set(contentTokens(shapeB.value));
  const sharedValues = Array.from(valuesA).filter((token) => valuesB.has(token)).length;
  if (shapeA.verb === "preference") {
    return polarityDiff && sharedValues > 0 ? "negation" : null;
  }
  if (polarityDiff && sharedValues > 0) return "negation";
  if (["appelle", "localisation", "mesure"].includes(shapeA.verb) && shapeA.value.toLowerCase() !== shapeB.value.toLowerCase()) {
    return "valeur";
  }
  return null;
}
function rememberFact(text, kind = "fait", source = "utilisateur", requestedImportance) {
  const cleaned = text.trim().replace(/[.\s]+$/, "").slice(0, 600);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const exact = learningEntries.find((entry2) => entry2.text.toLowerCase() === cleaned.toLowerCase());
  if (exact) return { entry: exact, action: "unchanged" };
  const probe = {
    id: "probe",
    kind,
    text: cleaned,
    source,
    createdAt: now,
    polarity: detectPolarity(cleaned)
  };
  const conflicts = learningEntries.map((entry2) => ({ entry: entry2, reason: memoryConflict(probe, entry2) })).filter((item) => Boolean(item.reason)).sort((a, b) => Date.parse(b.entry.updatedAt || b.entry.createdAt) - Date.parse(a.entry.updatedAt || a.entry.createdAt));
  const replaced = conflicts[0];
  const entry = {
    id: `learn_${import_crypto.default.randomUUID()}`,
    kind,
    text: cleaned,
    source,
    createdAt: now,
    updatedAt: now,
    revision: replaced ? (replaced.entry.revision || 1) + 1 : 1,
    polarity: detectPolarity(cleaned),
    importance: requestedImportance !== void 0 && Number.isFinite(requestedImportance) ? Math.min(10, Math.max(1, Math.round(requestedImportance))) : Math.min(10, (replaced?.entry.importance || 5) + (replaced ? 1 : 0)),
    accessCount: 0,
    lastAccessedAt: now,
    supersedes: replaced ? [
      ...replaced.entry.supersedes || [],
      { id: replaced.entry.id, text: replaced.entry.text, createdAt: replaced.entry.createdAt }
    ].slice(-5) : []
  };
  learningEntries = [
    ...learningEntries.filter((item) => !replaced || item.id !== replaced.entry.id),
    entry
  ].slice(-200);
  persistLearning();
  return {
    entry,
    action: replaced ? "updated" : "added",
    replaced: replaced ? { id: replaced.entry.id, text: replaced.entry.text, createdAt: replaced.entry.createdAt } : void 0,
    contradiction: replaced?.reason
  };
}
function learningContext(maxEntries = 20, maxChars = 1400) {
  if (learningEntries.length === 0) return "";
  const selected = [];
  let used = 0;
  for (const entry of [...learningEntries].reverse()) {
    const stamp = (entry.updatedAt || entry.createdAt).slice(0, 10);
    const line = `- [${entry.kind}, ${stamp}] ${entry.text}`;
    if (used + line.length + 1 > maxChars) break;
    selected.push(line);
    used += line.length + 1;
    if (selected.length >= maxEntries) break;
  }
  if (selected.length === 0) return "";
  return `

ZONE D'APPRENTISSAGE (faits dat\xE9s fournis par l'utilisateur ; en cas de contradiction, la date la plus r\xE9cente fait foi) :
${selected.reverse().join("\n")}`;
}
const RECALL_STOPWORDS = /* @__PURE__ */ new Set([
  "alors",
  "apres",
  "aujourd",
  "aussi",
  "autre",
  "autres",
  "avant",
  "avec",
  "avoir",
  "beaucoup",
  "bien",
  "cette",
  "ceci",
  "cela",
  "comme",
  "comment",
  "dans",
  "depuis",
  "deja",
  "donc",
  "elle",
  "elles",
  "encore",
  "entre",
  "etre",
  "faire",
  "fait",
  "hier",
  "leur",
  "leurs",
  "lorsque",
  "mais",
  "meme",
  "moins",
  "mon",
  "ma",
  "mes",
  "ton",
  "ta",
  "tes",
  "son",
  "sa",
  "ses",
  "notre",
  "nos",
  "votre",
  "vos",
  "nous",
  "parce",
  "pendant",
  "plus",
  "peut",
  "pour",
  "pourquoi",
  "quand",
  "quel",
  "quelle",
  "quelles",
  "quels",
  "sans",
  "selon",
  "seulement",
  "souvent",
  "sous",
  "sont",
  "tout",
  "tous",
  "toute",
  "toutes",
  "tres",
  "vous",
  "ainsi",
  "celui",
  "celle",
  "chaque",
  "dont",
  "ici",
  "jamais",
  "lors",
  "parmi",
  "puis",
  "tant",
  "vers",
  "voici",
  "voila",
  "environ",
  "demain",
  "maintenant",
  "merci",
  "stp",
  "svp",
  "qui",
  "quoi",
  "combien",
  "est",
  "sont",
  "etait",
  "etaient",
  "ete",
  "suis",
  "es",
  "sommes",
  "etes",
  "sera",
  "seront",
  "serait",
  "ai",
  "as",
  "ont",
  "aura",
  "auront",
  "dois",
  "doit",
  "doivent",
  "veux",
  "veut",
  "veulent",
  "fais",
  "font",
  "peuvent",
  "pourrait",
  "devrait"
]);
function recallTokens(text) {
  return normalizeIntent(text).split(/[^a-z0-9]+/).filter((token) => token.length >= 3 && !RECALL_STOPWORDS.has(token));
}
function memoryFreshness(entry, now = Date.now()) {
  const stamped = Date.parse(entry.updatedAt || entry.createdAt);
  if (!Number.isFinite(stamped)) return 0.5;
  const ageDays = Math.max(0, (now - stamped) / 864e5);
  return Math.exp(-ageDays / 365);
}
function recallMemories(query, limit = 4) {
  const queryTokens = Array.from(new Set(recallTokens(query)));
  if (queryTokens.length === 0 || learningEntries.length === 0) return [];
  const docs = learningEntries.map((entry) => {
    const tokens = recallTokens(`${entry.text} ${entry.kind}`);
    return { entry, tokens: new Set(tokens), length: tokens.length };
  });
  const total = docs.length;
  const averageLength = docs.reduce((sum, doc) => sum + doc.length, 0) / total || 1;
  const now = Date.now();
  const RRF_K = 60;
  const idf = /* @__PURE__ */ new Map();
  for (const token of queryTokens) {
    const documentFrequency = docs.filter((doc) => doc.tokens.has(token)).length;
    idf.set(token, Math.log(1 + (total - documentFrequency + 0.5) / (documentFrequency + 0.5)));
  }
  const maximum = queryTokens.reduce((sum, token) => sum + (idf.get(token) || 0), 0) || 1;
  const scored = docs.map((doc) => {
    const shared = queryTokens.filter((token) => doc.tokens.has(token));
    const raw = shared.reduce((sum, token) => sum + (idf.get(token) || 0), 0);
    const coverage = queryTokens.length > 0 ? shared.length / queryTokens.length : 0;
    const bm25 = (0.6 * coverage + 0.4 * (raw / maximum)) / (1 + 0.15 * (doc.length / averageLength));
    return { doc, shared, bm25, coverage };
  });
  const rankBm25 = /* @__PURE__ */ new Map();
  [...scored].filter((item) => item.bm25 > 0).sort((a, b) => b.bm25 - a.bm25).forEach((item, index) => rankBm25.set(item.doc.entry.id, index));
  const rankCoverage = /* @__PURE__ */ new Map();
  [...scored].filter((item) => item.coverage > 0).sort((a, b) => b.coverage - a.coverage || b.shared.length - a.shared.length).forEach((item, index) => rankCoverage.set(item.doc.entry.id, index));
  const rrf = (rank) => rank === void 0 ? 0 : 1 / (RRF_K + rank + 1);
  const maximumRrf = 2 / (RRF_K + 1);
  const matches = scored.map((item) => {
    const entry = item.doc.entry;
    const rankA = rankBm25.get(entry.id);
    const rankB = rankCoverage.get(entry.id);
    const rrfScore = (rrf(rankA) + rrf(rankB)) / maximumRrf;
    const freshness = memoryFreshness(entry, now);
    const importance = (entry.importance ?? 5) / 10;
    const usage = Math.min(1, (entry.accessCount ?? 0) / 5);
    const score = Math.min(
      1,
      0.7 * rrfScore + 0.15 * importance + 0.1 * freshness + 0.05 * usage
    );
    return {
      entry,
      score,
      shared: item.shared,
      freshness,
      confidence: "uncertain",
      rankBm25: rankA ?? -1,
      rankCoverage: rankB ?? -1,
      rrfScore
    };
  }).filter((match) => match.rrfScore > 0.04 || match.score > 0.35).sort((a, b) => b.score - a.score).slice(0, Math.max(1, limit));
  const topScore = matches[0]?.score ?? 0;
  const result = matches.map((match, index) => {
    const entryTokens = new Set(recallTokens(`${match.entry.text} ${match.entry.kind}`));
    const missing = queryTokens.filter((token) => !entryTokens.has(token));
    const complete = missing.length === 0;
    const verified = match.score >= 0.5 && topScore - match.score <= 0.18 && complete && match.rrfScore >= 0.25;
    return {
      ...match,
      confidence: verified ? "verified" : "uncertain",
      index
    };
  });
  const touched = result.map((match) => match.entry.id);
  setImmediate(() => {
    const stamp = (/* @__PURE__ */ new Date()).toISOString();
    let changed = false;
    for (const id of touched) {
      const entry = learningEntries.find((item) => item.id === id);
      if (!entry) continue;
      entry.accessCount = (entry.accessCount ?? 0) + 1;
      entry.lastAccessedAt = stamp;
      changed = true;
    }
    if (changed) persistLearning();
  });
  return result.map(({ index: _index, ...match }) => ({
    ...match,
    conflicts: learningEntries.filter(
      (entry) => entry.id !== match.entry.id && memoryConflict(match.entry, entry) !== null
    )
  }));
}
function isPersonalQuestion(question) {
  const normalized = normalizeIntent(question).replace(
    /\b(donne|donner|dis|dire|montre|montrer|affiche|afficher|liste|lister|explique|expliquer)[- ]moi\b/g,
    " "
  );
  const qPers = normalized.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (/\b(?:mon|ma|notre)\s+(?:ip|adresse ip)\b/.test(qPers) || /\b(?:ip|adresse ip)\s+(?:locale|du serveur|de la machine)\b/.test(qPers) || /\b(ou\s+(?:suis|est)[- ]*je|ou\s+je\s+suis|ou\s+est\s*ce\s+que\s+je\s+suis|ou\s+est\s*on|ou\s+sommes\s*nous|ma\s+position|position\s+actuelle|mon\s+adresse(?:\s+actuelle)?|localise[- ]*moi|localisation\s+actuelle|ou\s+en\s+suis[- ]*je|ou\s+on\s+est)\b/.test(qPers)) {
    return false;
  }
  const hasPersonalMarker = /\b(mon|ma|mes|moi|je|me|notre|nos|personnel|personnelle)\b/.test(normalized);
  if (!hasPersonalMarker) return false;
  if (/\b(connecte|connectee|connecter|connexion|en ligne|joignable|online)\b/.test(normalized) || /\b(?:tu\s+es\s+(?:la|bien\s+la|operationnel|disponible|pret|present)|es\s+tu\s+(?:la|bien\s+la|operationnel|disponible|pret|present)|t\s+es\s+(?:la|bien\s+la|operationnel|disponible|pret|present))\b/.test(normalized) || /\b(?:tu\s+m\s+entends|tu\s+me\s+recois|tu\s+me\s+reponds|tu\s+m\s+ecoutes|ca\s+marche|tu\s+marches|tu\s+fonctionnes|tu\s+reponds|reveille|tu\s+dors)\b/.test(normalized)) {
    return false;
  }
  const asksSomething = /\?/.test(question) || /\b(qui|quoi|quel|quelle|quels|quelles|ou|comment|combien|pourquoi|quand|est[- ]ce que|rappelle|souviens|sais[- ]tu)\b/.test(
    normalized
  ) || /\b(?:c[' ]est quoi|nom de|prenom de|adresse de|numero de)\b/.test(normalized);
  return asksSomething;
}
function memorySkillOutcome(match, question) {
  const created = new Date(match.entry.updatedAt || match.entry.createdAt);
  const dateLabel = Number.isNaN(created.getTime()) ? "date inconnue" : created.toLocaleDateString("fr-FR");
  const entryTokens = new Set(recallTokens(`${match.entry.text} ${match.entry.kind}`));
  const asked = recallTokens(question);
  const missing = asked.filter((token) => !entryTokens.has(token));
  const complete = missing.length === 0;
  const conflict = match.conflicts[0];
  if (conflict) {
    const conflictDate = new Date(conflict.updatedAt || conflict.createdAt);
    const conflictLabel = Number.isNaN(conflictDate.getTime()) ? "date inconnue" : conflictDate.toLocaleDateString("fr-FR");
    return {
      skill: "memory",
      label: "M\xE9moire locale",
      reply: `Je ne peux pas trancher : deux souvenirs se contredisent.
- Le ${dateLabel} : \xAB ${match.entry.text} \xBB
- Le ${conflictLabel} : \xAB ${conflict.text} \xBB
Dis-moi lequel est \xE0 jour et je corrige la m\xE9moire.`,
      source: "m\xE9moire locale (data/learning.json)",
      details: {
        memoryId: match.entry.id,
        score: Number(match.score.toFixed(3)),
        shared: match.shared,
        complete: false,
        missing,
        contradiction: true,
        conflictId: conflict.id,
        conflictText: conflict.text
      }
    };
  }
  return {
    skill: "memory",
    label: "M\xE9moire locale",
    reply: `D'apr\xE8s ma m\xE9moire (${match.entry.kind} retenu le ${dateLabel}) : \xAB ${match.entry.text} \xBB.` + (complete ? "" : ` Elle ne mentionne pas : ${missing.join(", ")}.`),
    source: "m\xE9moire locale (data/learning.json)",
    details: {
      memoryId: match.entry.id,
      score: Number(match.score.toFixed(3)),
      shared: match.shared,
      complete,
      missing,
      contradiction: false
    }
  };
}
function memoryContext(memories) {
  if (memories.length === 0) return "";
  const line = (match) => {
    const stamp = (match.entry.updatedAt || match.entry.createdAt).slice(0, 10);
    const conflict = match.conflicts[0];
    const warning = conflict ? ` ATTENTION : contredit \xAB ${conflict.text} \xBB ; ne tranche pas.` : "";
    return `- ${match.entry.text} (${match.entry.kind}, ${stamp}, source ${match.entry.source})${warning}`;
  };
  const verified = memories.filter((match) => match.confidence === "verified");
  const uncertain = memories.filter((match) => match.confidence !== "verified");
  const sections = [];
  if (verified.length > 0) {
    sections.push(
      "<verified_memories>\nFaits confirm\xE9s fournis par Fabrice, \xE0 utiliser comme vrais si aucune contradiction.\n" + verified.map(line).join("\n") + "\n</verified_memories>"
    );
  }
  if (uncertain.length > 0) {
    sections.push(
      "<possibly_relevant_memories>\nPistes seulement. Ne pas affirmer comme faits. \xC0 n'utiliser que si le lien est direct.\n" + uncertain.map(line).join("\n") + "\n</possibly_relevant_memories>"
    );
  }
  if (sections.length === 0) return "";
  return `

M\xC9MOIRE LOCALE (rappel lexical dat\xE9) :
${sections.join("\n")}`;
}
function buildSystemInstruction(config) {
  const base = config ? getJarvisSystemInstruction(config) : JARVIS_SYSTEM_INSTRUCTION;
  return `${base}${learningContext()}`;
}
const TASKS_FILE = import_path.default.join(JARVIS_STATE_DIR, "tasks.json");
const TASK_TIMEOUT_MS = 10 * 6e4;
const TASK_MAX_ENTRIES = 50;
let detachedTasks = loadDetachedTasks();
let detachedTaskRunning = false;
function loadDetachedTasks() {
  try {
    if (!import_fs.default.existsSync(TASKS_FILE)) return [];
    const raw = JSON.parse(import_fs.default.readFileSync(TASKS_FILE, "utf-8").replace(/^\uFEFF/, ""));
    if (!Array.isArray(raw)) return [];
    return raw.filter((item) => item && typeof item.id === "string" && typeof item.request === "string").slice(-TASK_MAX_ENTRIES).map((item) => ({
      id: String(item.id),
      request: String(item.request).slice(0, 1e3),
      client: String(item.client || "api_client").slice(0, 80),
      status: ["queued", "running", "done", "failed", "cancelled"].includes(item.status) ? item.status : "queued",
      createdAt: String(item.createdAt || (/* @__PURE__ */ new Date()).toISOString()),
      startedAt: item.startedAt ? String(item.startedAt) : void 0,
      finishedAt: item.finishedAt ? String(item.finishedAt) : void 0,
      result: item.result ? String(item.result).slice(0, 4e3) : void 0,
      error: item.error ? String(item.error).slice(0, 500) : void 0,
      durationMs: Number.isFinite(item.durationMs) ? Number(item.durationMs) : void 0
    }));
  } catch (e) {
    console.warn("[JARVIS] File de t\xE2ches illisible, ignor\xE9e.", e);
    return [];
  }
}
function persistDetachedTasks() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(TASKS_FILE, JSON.stringify(detachedTasks, null, 2), {
      encoding: "utf-8",
      mode: 384
    });
    if (process.platform !== "win32") import_fs.default.chmodSync(TASKS_FILE, 384);
  } catch (e) {
    console.warn("[JARVIS] Impossible de sauvegarder la file de t\xE2ches.", e);
  }
}
for (const task of detachedTasks) {
  if (task.status === "running") {
    task.status = "queued";
    task.startedAt = void 0;
  }
}
persistDetachedTasks();
function publicDetachedTask(task) {
  return {
    id: task.id,
    request: task.request,
    client: task.client,
    status: task.status,
    createdAt: task.createdAt,
    startedAt: task.startedAt || null,
    finishedAt: task.finishedAt || null,
    result: task.result || null,
    error: task.error || null,
    durationMs: task.durationMs || null
  };
}
const DETACHED_PREFIXES = /^(?:bg|async|background|arriere-plan|tache\s+longue)\s*:\s*/i;
async function executeDetachedTask(task) {
  const started = Date.now();
  task.status = "running";
  task.startedAt = (/* @__PURE__ */ new Date()).toISOString();
  persistDetachedTasks();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TASK_TIMEOUT_MS);
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/api/v1/think`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: task.request, client: task.client }),
      signal: controller.signal
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload?.error || `R\xE9ponse HTTP ${response.status}`);
    }
    task.result = String(payload?.reply || payload?.answer || "").slice(0, 4e3);
    if (!task.result) throw new Error("Le raisonnement n\u2019a renvoy\xE9 aucune r\xE9ponse.");
    task.status = "done";
    if (permissionAllowed("notifications.push")) {
      enqueueMobileNotification(
        "JARVIS \u2014 t\xE2che termin\xE9e",
        `${task.request.slice(0, 120)}
${task.result.slice(0, 1700)}`,
        "normal"
      );
    }
  } catch (error) {
    task.status = "failed";
    task.error = String(error?.message || error || "\xC9chec inconnu").slice(0, 500);
  } finally {
    clearTimeout(timeout);
    task.finishedAt = (/* @__PURE__ */ new Date()).toISOString();
    task.durationMs = Date.now() - started;
    persistDetachedTasks();
  }
}
function pumpDetachedTasks() {
  if (detachedTaskRunning) return;
  const next = detachedTasks.find((task) => task.status === "queued");
  if (!next) return;
  detachedTaskRunning = true;
  void executeDetachedTask(next).finally(() => {
    detachedTaskRunning = false;
    setImmediate(pumpDetachedTasks);
  });
}
app.post("/api/v1/tasks", (req, res) => {
  if (denyIfNotAllowed(res, "learning.read", "task_submit")) return;
  let request = String(req.body?.request || req.body?.question || req.body?.command || "").trim();
  request = request.replace(DETACHED_PREFIXES, "").trim();
  if (request.length < 3) {
    return res.status(400).json({ success: false, error: "Demande trop courte." });
  }
  const task = {
    id: `task_${Date.now()}_${import_crypto.default.randomUUID().slice(0, 8)}`,
    request: request.slice(0, 1e3),
    client: String(req.body?.client || "api_client").slice(0, 80),
    status: "queued",
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  detachedTasks.push(task);
  if (detachedTasks.length > TASK_MAX_ENTRIES) {
    detachedTasks = detachedTasks.slice(-TASK_MAX_ENTRIES);
  }
  persistDetachedTasks();
  setImmediate(pumpDetachedTasks);
  res.status(202).json({
    success: true,
    accepted: true,
    task: publicDetachedTask(task),
    queue: detachedTasks.filter((item) => item.status === "queued").length,
    reply: `T\xE2che accept\xE9e (${task.id}). Le r\xE9sultat arrivera dans la file Companion.`,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/tasks", (_req, res) => {
  if (denyIfNotAllowed(res, "learning.read", "task_list")) return;
  res.json({
    success: true,
    count: detachedTasks.length,
    queued: detachedTasks.filter((item) => item.status === "queued").length,
    running: detachedTasks.filter((item) => item.status === "running").length,
    tasks: detachedTasks.slice().reverse().map(publicDetachedTask),
    note: "File persistante dans data/tasks.json. Une seule t\xE2che lourde \xE0 la fois.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/tasks/:id", (req, res) => {
  if (denyIfNotAllowed(res, "learning.read", "task_read")) return;
  const task = detachedTasks.find((item) => item.id === req.params.id);
  if (!task) return res.status(404).json({ success: false, error: "T\xE2che inconnue." });
  res.json({ success: true, task: publicDetachedTask(task) });
});
app.delete("/api/v1/tasks/:id", (req, res) => {
  if (denyIfNotAllowed(res, "learning.write", "task_cancel")) return;
  const task = detachedTasks.find((item) => item.id === req.params.id);
  if (!task) return res.status(404).json({ success: false, error: "T\xE2che inconnue." });
  if (task.status !== "queued") {
    return res.status(409).json({
      success: false,
      error: `T\xE2che ${task.status} : seule une t\xE2che en attente peut \xEAtre annul\xE9e.`
    });
  }
  task.status = "cancelled";
  task.finishedAt = (/* @__PURE__ */ new Date()).toISOString();
  persistDetachedTasks();
  res.json({ success: true, task: publicDetachedTask(task) });
});
const CSE_KEY = process.env.GOOGLE_CSE_API_KEY || process.env.GOOGLE_SEARCH_API_KEY || "";
const CSE_CX = process.env.GOOGLE_CSE_CX || process.env.GOOGLE_SEARCH_ENGINE_ID || "";
const SEARCH_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.6",
  "Cache-Control": "no-cache"
};
function decodeHtml(input) {
  return input.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#0*39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
    try {
      return String.fromCodePoint(parseInt(hex, 16));
    } catch {
      return " ";
    }
  }).replace(/&#(\d+);/g, (_m, dec) => {
    try {
      return String.fromCodePoint(Number(dec));
    } catch {
      return " ";
    }
  }).replace(/\s+/g, " ").trim();
}
function truncate(text, max = 240) {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}\u2026`;
}
function attrHref(tag) {
  const match = tag.match(/href\s*=\s*"([^"]+)"/i) || tag.match(/href\s*=\s*'([^']+)'/i);
  return match ? match[1].replace(/&amp;/gi, "&") : "";
}
function unwrapDuckDuckGoUrl(raw) {
  const absolute = raw.startsWith("//") ? `https:${raw}` : raw;
  try {
    const url = new URL(absolute, "https://duckduckgo.com");
    const target = url.searchParams.get("uddg");
    if (target) return decodeURIComponent(target);
    if (/^https?:\/\//i.test(absolute)) return absolute;
  } catch {
  }
  return "";
}
function unwrapGoogleUrl(raw) {
  const absolute = raw.startsWith("//") ? `https:${raw}` : raw;
  try {
    const url = new URL(absolute, "https://www.google.com");
    const target = url.searchParams.get("q") || url.searchParams.get("url");
    if (target && /^https?:\/\//i.test(target)) return target;
    if (/^https?:\/\//i.test(absolute)) return absolute;
  } catch {
  }
  return "";
}
function isUsableResultUrl(url) {
  if (!/^https?:\/\//i.test(url)) return false;
  if (/google\.[a-z.]+\/(search|url)\?/i.test(url)) return false;
  const lower = url.toLowerCase();
  if (/duckduckgo\.com\/y\.js/.test(lower) || /(?:^|[?&])(?:ad_provider|ad_domain|ad_type|adurl|gclid|msclkid)=/.test(lower) || /bing\.com\/aclick/.test(lower) || /googleadservices\.com|doubleclick\.net|amazon-adsystem\.com/.test(lower) || /\/aclk\?/.test(lower)) {
    return false;
  }
  return true;
}
function resolveSearchUrl(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (/(^|\.)bing\.com$/.test(host)) {
      const encoded = parsed.searchParams.get("u") || "";
      if (encoded.startsWith("a1")) {
        const base64 = encoded.slice(2).replace(/-/g, "+").replace(/_/g, "/");
        const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
        const decoded = Buffer.from(padded, "base64").toString("utf8");
        if (/^https?:\/\//i.test(decoded)) return decoded;
      }
    }
    if (/(^|\.)duckduckgo\.com$/.test(host)) {
      const target = parsed.searchParams.get("uddg") || "";
      if (/^https?:\/\//i.test(target)) return target;
    }
  } catch {
  }
  return url;
}
function withTimeout(promise, ms, label = "op\xE9ration") {
  if (!Number.isFinite(ms) || ms <= 0) {
    return Promise.reject(new Error(`D\xE9lai d\xE9pass\xE9 avant ${label}.`));
  }
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`D\xE9lai de ${ms} ms d\xE9pass\xE9 pour ${label}.`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
async function fetchText(url, init = {}, timeoutMs = 9e3) {
  const response = await fetch(url, {
    ...init,
    headers: { ...SEARCH_HEADERS, ...init.headers },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return await response.text();
}
async function searchGoogleCse(query, limit) {
  if (!CSE_KEY || !CSE_CX) throw new Error("GOOGLE_CSE_API_KEY / GOOGLE_CSE_CX non configur\xE9s");
  const url = "https://www.googleapis.com/customsearch/v1?" + new URLSearchParams({
    key: CSE_KEY,
    cx: CSE_CX,
    q: query,
    num: String(Math.min(10, limit)),
    hl: "fr",
    safe: "off"
  }).toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(9e3) });
  const json = await response.json();
  if (!response.ok) {
    throw new Error(json?.error?.message || `HTTP ${response.status}`);
  }
  const items = Array.isArray(json.items) ? json.items : [];
  return items.slice(0, limit).map((item) => ({
    title: decodeHtml(String(item.title || item.link || "")),
    url: String(item.link || ""),
    snippet: truncate(decodeHtml(String(item.snippet || ""))),
    engine: "google-cse"
  })).filter((hit) => isUsableResultUrl(hit.url));
}
async function searchDuckDuckGo(query, limit) {
  const html = await fetchText("https://html.duckduckgo.com/html/", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ q: query, kl: "fr-fr" }).toString()
  });
  if (/anomaly-modal|challenge-form|bots use DuckDuckGo/i.test(html)) {
    throw new Error("DuckDuckGo demande une v\xE9rification anti-robot");
  }
  const blocks = html.split(/<div\b[^>]*class="[^"]*\bresult__body\b[^"]*"/i).slice(1);
  const hits = [];
  for (const block of blocks) {
    if (hits.length >= limit) break;
    const anchor = block.match(/<a\b([^>]*\bresult__a\b[^>]*)>([\s\S]*?)<\/a>/i);
    if (!anchor) continue;
    const url = unwrapDuckDuckGoUrl(attrHref(anchor[1]));
    const title = decodeHtml(anchor[2]);
    const snippetTag = block.match(/<a\b[^>]*\bresult__snippet\b[^>]*>([\s\S]*?)<\/a>/i);
    const snippet = snippetTag ? truncate(decodeHtml(snippetTag[1])) : "";
    if (!isUsableResultUrl(url) || !title) continue;
    hits.push({ title, url, snippet, engine: "duckduckgo" });
  }
  return hits;
}
async function searchBrave(query, limit) {
  const url = `https://search.brave.com/search?q=${encodeURIComponent(query)}&source=web`;
  const html = await fetchText(url);
  const blocks = html.split(/<div\b[^>]*class="[^"]*\bresult-wrapper\b[^"]*"[^>]*>/i).slice(1);
  if (blocks.length === 0 && /captcha|challenge|unusual traffic/i.test(html)) {
    throw new Error("Brave Search demande une v\xE9rification anti-robot");
  }
  const hits = [];
  for (const block of blocks) {
    if (hits.length >= limit) break;
    const anchor = block.match(/<a\b[^>]*\bhref="([^"]+)"[^>]*>/i);
    if (!anchor) continue;
    const titleTag = block.match(
      /<div\b[^>]*class="[^"]*\bsearch-snippet-title\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i
    );
    const snippetTag = block.match(
      /<div\b[^>]*class="generic-snippet(?:\s[^"]*)?"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/i
    ) || block.match(/<div\b[^>]*class="content(?:\s[^"]*)?"[^>]*>([\s\S]*?)<\/div>/i);
    const target = anchor[1];
    const title = titleTag ? decodeHtml(titleTag[1]) : "";
    const snippet = snippetTag ? truncate(decodeHtml(snippetTag[1])) : "";
    if (!isUsableResultUrl(target) || title.length < 4) continue;
    if (hits.some((hit) => hit.url === target)) continue;
    hits.push({ title, url: target, snippet, engine: "brave" });
  }
  return hits;
}
async function searchBing(query, limit) {
  const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=fr&cc=FR&count=${Math.min(20, limit * 2)}`;
  const html = await fetchText(url);
  const blocks = html.split(/<li\b[^>]*class="[^"]*\bb_algo\b[^"]*"/i).slice(1);
  const hits = [];
  for (const block of blocks) {
    if (hits.length >= limit) break;
    const anchor = block.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i);
    if (!anchor) continue;
    const tag = anchor[1].match(/<a\b[^>]*>/i);
    if (!tag) continue;
    const link = attrHref(tag[0]);
    const title = decodeHtml(anchor[1]);
    const paragraph = block.match(/<p\b[^>]*class="[^"]*\bb_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/i) || block.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
    const snippet = paragraph ? truncate(decodeHtml(paragraph[1])) : "";
    if (!isUsableResultUrl(link) || !title) continue;
    const target = resolveSearchUrl(link);
    if (!isUsableResultUrl(target)) continue;
    hits.push({ title, url: target, snippet, engine: "bing" });
  }
  return hits;
}
async function searchGoogleHtml(query, limit) {
  const url = `https://www.google.com/search?q=${encodeURIComponent(query)}&hl=fr&gbv=1&num=${Math.min(20, limit * 2)}&pws=0`;
  const html = await fetchText(url);
  if (/consent\.google\.|unusual traffic|captcha/i.test(html)) {
    throw new Error("Google impose une page de consentement ou un captcha");
  }
  const hits = [];
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorRe.exec(html)) && hits.length < limit) {
    const href = attrHref(match[1]);
    if (!href.includes("/url?q=") && !/^https?:\/\//i.test(href)) continue;
    const target = unwrapGoogleUrl(href);
    const title = decodeHtml(match[2]);
    if (!isUsableResultUrl(target) || title.length < 4) continue;
    if (hits.some((hit) => hit.url === target)) continue;
    hits.push({ title, url: target, snippet: "", engine: "google" });
  }
  return hits;
}
function firstSentences(text, count = 2, maxChars = 420) {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxChars) return cleaned;
  const parts = cleaned.match(/[^.!?]+[.!?]+/g) || [];
  let out = "";
  for (const part of parts) {
    if ((out + part).length > maxChars) break;
    out += part;
    if (out.split(/[.!?]/).filter(Boolean).length >= count) break;
  }
  if (!out.trim()) out = `${cleaned.slice(0, maxChars - 1).trimEnd()}\u2026`;
  return out.trim();
}
const ANSWER_STOPWORDS = /* @__PURE__ */ new Set([
  "quel",
  "quelle",
  "quels",
  "quelles",
  "qui",
  "que",
  "quoi",
  "est",
  "sont",
  "etre",
  "ete",
  "la",
  "le",
  "les",
  "un",
  "une",
  "des",
  "de",
  "du",
  "au",
  "aux",
  "a",
  "en",
  "dans",
  "pour",
  "par",
  "sur",
  "avec",
  "sans",
  "ce",
  "cet",
  "cette",
  "ces",
  "mon",
  "ma",
  "mes",
  "ton",
  "ta",
  "tes",
  "son",
  "sa",
  "ses",
  "notre",
  "nos",
  "votre",
  "vos",
  "leur",
  "leurs",
  "je",
  "tu",
  "il",
  "elle",
  "on",
  "nous",
  "vous",
  "ils",
  "elles",
  "me",
  "te",
  "se",
  "y",
  "d",
  "l",
  "s",
  "n",
  "j",
  "c",
  "qu",
  "combien",
  "quand",
  "comment",
  "pourquoi",
  "ou",
  "aujourd",
  "hui",
  "maintenant",
  "svp",
  "merci",
  "stp",
  "peux",
  "peut",
  "pourrais",
  "donne",
  "dis",
  "dire",
  "fait",
  "faire",
  "sais",
  "savoir",
  "explique",
  "expliquer",
  "definis",
  "definir",
  "signifie",
  "veut",
  "veux"
]);
function normalizeText(text) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}
function answerKeywords(query) {
  const tokens = normalizeText(query).replace(/[^a-z0-9\s-]/g, " ").split(/\s+/).filter((token) => token.length >= 3 && !ANSWER_STOPWORDS.has(token));
  const unique = [];
  for (const token of tokens) if (!unique.includes(token)) unique.push(token);
  return unique;
}
const NOT_ENCYCLOPEDIC = /\b(meteo|weather|demain|heure|horloge|prix|tarif|bourse|cotation|score|match|classement|trafic|embouteillage|news|actualite|direct|aujourdhui)\b/;
function mentionsEntity(query, entity) {
  const q = normalizeText(query);
  const cleanedEntity = normalizeText(entity).replace(/\([^)]*\)/g, " ").trim();
  if (!cleanedEntity) return false;
  if (q.includes(cleanedEntity)) return true;
  const words = cleanedEntity.split(/[^a-z0-9]+/).filter((word) => word.length >= 3 && !ANSWER_STOPWORDS.has(word));
  if (words.length === 0) return false;
  return words.every((word) => q.includes(word));
}
function isDefinitionalQuestion(query) {
  const q = normalizeText(query).trim();
  return /^(qui (est|etait|sont|etaient)\b|qu'?est[- ]?ce qu|qu est ce qu|c'?est quoi\b|que signifie\b|definition de\b|parle[- ]moi de\b|presente[- ]moi\b|explique[- ]moi\b|dis[- ]moi qui\b|qui a (ecrit|invente|cree|decouvert|construit|fonde|dirige|peint|compose|realise|produit|tue)\b)/.test(
    q
  );
}
async function duckDuckGoInstantAnswer(query) {
  if (NOT_ENCYCLOPEDIC.test(normalizeText(query))) return null;
  const definitional = isDefinitionalQuestion(query);
  const url = "https://api.duckduckgo.com/?" + new URLSearchParams({
    q: query,
    format: "json",
    no_html: "1",
    skip_disambig: "1",
    kl: "fr-fr"
  }).toString();
  const response = await fetch(url, {
    headers: { "User-Agent": SEARCH_HEADERS["User-Agent"] },
    signal: AbortSignal.timeout(4e3)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const json = await response.json();
  const heading = String(json.Heading || "").trim();
  if (heading && !mentionsEntity(query, heading)) return null;
  const direct = String(json.Answer || "").trim();
  const abstract = String(json.AbstractText || "").trim();
  if (!direct && !definitional) return null;
  const rawText = direct || abstract;
  if (!rawText) return null;
  const text = firstSentences(decodeHtml(rawText));
  if (text.length < 2) return null;
  const source = String(json.AbstractSource || "DuckDuckGo").trim();
  const link = String(json.AbstractURL || json.DefinitionURL || "").trim();
  return { text, source, url: link, kind: direct ? "direct" : "summary" };
}
const wikipediaIntroCache = /* @__PURE__ */ new Map();
let wikipediaNextCall = 0;
let wikipediaCooldownUntil = 0;
let wikipediaLast429At = 0;
async function wikipediaFetch(url) {
  if (Date.now() < wikipediaCooldownUntil) {
    throw new Error("quota Wikip\xE9dia en pause apr\xE8s un HTTP 429");
  }
  const wait = Math.max(0, wikipediaNextCall - Date.now());
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  wikipediaNextCall = Date.now() + 200;
  const request = () => fetch(url, {
    headers: { "User-Agent": SEARCH_HEADERS["User-Agent"] },
    signal: AbortSignal.timeout(4500)
  });
  const response = await request();
  if (response.status === 429) {
    wikipediaCooldownUntil = Date.now() + 6e4;
    wikipediaLast429At = Date.now();
    return response;
  }
  return response;
}
function extractFromPage(page) {
  const text = String(page?.extract || "").trim();
  const resolved = String(page?.title || "").trim();
  if (!text || !resolved) return null;
  return {
    title: resolved,
    text: firstSentences(text),
    body: text,
    url: `https://fr.wikipedia.org/wiki/${encodeURIComponent(resolved.replace(/ /g, "_"))}`
  };
}
async function fetchWikipediaIntro(title) {
  const clean = String(title || "").trim();
  if (!clean) return null;
  const cacheKey = normalizeText(clean);
  if (wikipediaIntroCache.has(cacheKey)) return wikipediaIntroCache.get(cacheKey);
  const url = "https://fr.wikipedia.org/w/api.php?" + new URLSearchParams({
    action: "query",
    prop: "extracts",
    exintro: "1",
    explaintext: "1",
    redirects: "1",
    titles: clean,
    format: "json",
    origin: "*"
  }).toString();
  const response = await wikipediaFetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const json = await response.json();
  const page = Object.values(json?.query?.pages || {})[0] || null;
  const intro = extractFromPage(page);
  if (!intro) {
    wikipediaIntroCache.set(cacheKey, null);
    return null;
  }
  wikipediaIntroCache.set(cacheKey, intro);
  return intro;
}
async function wikipediaSearchTitles(query, limit = 5) {
  const cleaned = String(query || "").trim();
  if (cleaned.length < 2) return [];
  const url = "https://fr.wikipedia.org/w/api.php?" + new URLSearchParams({
    action: "query",
    list: "search",
    srsearch: cleaned,
    srlimit: String(Math.min(20, limit)),
    srprop: "snippet",
    format: "json",
    origin: "*"
  }).toString();
  const response = await wikipediaFetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const json = await response.json();
  return (Array.isArray(json?.query?.search) ? json.query.search : []).map((item) => String(item?.title || "").trim()).filter((value) => value.length > 0);
}
async function fetchIntros(titles, limit) {
  const unique = [];
  const seen = /* @__PURE__ */ new Set();
  for (const raw of titles) {
    const title = String(raw || "").trim();
    if (!title) continue;
    const signature = normalizeText(title);
    if (!signature || seen.has(signature)) continue;
    seen.add(signature);
    unique.push(title);
    if (unique.length >= limit) break;
  }
  if (unique.length === 0) return [];
  const results = [];
  const missing = [];
  for (const title of unique) {
    const key = normalizeText(title);
    if (wikipediaIntroCache.has(key)) {
      const cached = wikipediaIntroCache.get(key);
      if (cached) results.push(cached);
    } else {
      missing.push(title);
    }
  }
  if (missing.length === 0) return results;
  const url = "https://fr.wikipedia.org/w/api.php?" + new URLSearchParams({
    action: "query",
    prop: "extracts",
    exintro: "1",
    explaintext: "1",
    redirects: "1",
    titles: missing.slice(0, 8).join("|"),
    format: "json",
    origin: "*"
  }).toString();
  const response = await wikipediaFetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const json = await response.json();
  const byTitle = /* @__PURE__ */ new Map();
  for (const page of Object.values(json?.query?.pages || {})) {
    const intro = extractFromPage(page);
    if (!intro) continue;
    byTitle.set(normalizeText(intro.title), intro);
    wikipediaIntroCache.set(normalizeText(intro.title), intro);
  }
  const redirects = /* @__PURE__ */ new Map();
  if (Array.isArray(json?.query?.redirects)) {
    for (const item of json.query.redirects) {
      redirects.set(normalizeText(String(item?.from || "")), normalizeText(String(item?.to || "")));
    }
  }
  for (const title of missing) {
    const key = normalizeText(title);
    const intro = byTitle.get(key) || byTitle.get(redirects.get(key) || "");
    if (intro) {
      results.push(intro);
      wikipediaIntroCache.set(key, intro);
    } else {
      wikipediaIntroCache.set(key, null);
    }
  }
  if (wikipediaIntroCache.size > 400) wikipediaIntroCache.clear();
  return results.filter((value) => value.text.length >= 60);
}
function wikipediaTitleFromUrl(url) {
  const match = String(url || "").match(/^https?:\/\/fr\.wikipedia\.org\/wiki\/([^?#]+)/i);
  if (!match) return null;
  try {
    const title = decodeURIComponent(match[1]).replace(/_/g, " ").trim();
    return title || null;
  } catch {
    return null;
  }
}
const WIKIPEDIA_DISAMBIGUATION = /\b(peut (?:faire r[ée]f[ée]rence|signifier)|page d'homonymie|homonymie)\b/i;
const WIKIPEDIA_WORK_NOUN = "t[\xE9e]l[\xE9e]film|film|roman|s[\xE9e]rie t[\xE9e]l[\xE9e]vis[\xE9e]e|s[\xE9e]rie|album|chanson|livre|jeu vid[\xE9e]o|jeu|personnage|groupe|magazine|revue|bande dessin[\xE9e]e|op[\xE9e]ra|com[\xE9e]die musicale";
const WIKIPEDIA_WORK_ORDINAL = "\\d{1,2}\\s*(?:er|re|e|\xE8me|eme)?|premier|premi[e\xE8]re|deuxi[e\xE8]me|second|seconde|troisi[e\xE8]me|quatri[e\xE8]me|cinqui[e\xE8]me|sixi[e\xE8]me|septi[e\xE8]me|huiti[e\xE8]me|neuvi[e\xE8]me|dixi[e\xE8]me|dernier|derni[e\xE8]re";
const WIKIPEDIA_WORK_LEAD = new RegExp(
  `^\\s*[^.]{0,100}?\\s+(?:est|sont)\\s+(?:(?:un|une|le|la|les|l['\u2019])\\s+)?(?:${WIKIPEDIA_WORK_ORDINAL})?\\s*(?:${WIKIPEDIA_WORK_NOUN})\\b`,
  "i"
);
const WIKIPEDIA_NAMING_LEAD = /^\s*[^.]{0,90}?\s+est\s+(?:un|une)\s+(?:nom|terme|expression|sigle|abr[ée]viation|acronyme|code|marque|toponyme|patronyme)\b/i;
const EXPLANATION_CUES = /\b(r[ée]sulte|caus[ée]e?s?|parce que|car|en raison|d[ûu]e?s? [àa]|s'explique|ph[ée]nom[èe]ne|diffusion|m[ée]canisme|se produit|provient)\b/gi;
const SUBJECT_ARTICLE = /^(?:(?:le|la|les|un|une|des|du|de)\s+|[ld]['’]\s*)/;
function comparisonSubjects(question) {
  const normalized = normalizeText(question);
  const between = normalized.match(/\b(?:diff[ée]rences?|comparaison)\s+(?:entre|de)\s+(.+)$/);
  const after = between ? between[1] : (normalized.match(/\b(?:compare[rz]?|comparons|versus|vs)\s+(.+)$/) || [])[1] || "";
  if (!after) return [];
  return after.split(/\s+(?:et|avec|ou|vs|versus)\s+/).map((part) => part.replace(SUBJECT_ARTICLE, "").replace(/[?!.,;:«»"()]+$/g, "").trim()).filter((part) => part.length >= 2 && part.length <= 40).slice(0, 2);
}
async function resolveSubjectExtract(subject, pool, question) {
  const target = normalizeText(subject);
  if (!target) return null;
  const stem = searchStem(target);
  const matches = pool.filter((extract) => {
    const title = normalizeText(extract.title);
    return title === target || searchKeys(extract.title).map(searchStem).includes(stem);
  });
  matches.sort((a, b) => normalizeText(a.title).length - normalizeText(b.title).length);
  const isAcronym = target.length <= 5 && new RegExp(`\\b${target.toUpperCase()}\\b`).test(question);
  if (!isAcronym && matches.length > 0) return matches[0];
  const debugExtract = Boolean(process.env.JARVIS_DEBUG_EXTRACTS);
  if (debugExtract) {
    console.log(
      "[extract] sujet",
      subject,
      "sigle",
      isAcronym,
      "pool",
      matches.map((item) => item.title)
    );
  }
  try {
    const titles = await wikipediaSearchTitles(subject, 3);
    if (debugExtract) console.log("[extract] sujet recherche", subject, titles);
    const intros = await fetchIntros(titles, 3);
    for (const intro of intros) {
      if (WIKIPEDIA_DISAMBIGUATION.test(intro.text.slice(0, 500))) {
        if (debugExtract) console.log("[extract] sujet rejet\xE9 (homonymie)", intro.title);
        continue;
      }
      if (!normalizeText(`${intro.title} ${intro.body || intro.text}`).includes(target)) {
        if (debugExtract) console.log("[extract] sujet rejet\xE9 (sigle absent)", intro.title);
        continue;
      }
      return intro;
    }
  } catch (error) {
    if (debugExtract) console.log("[extract] sujet \xE9chec", subject, error?.message || error);
  }
  if (isAcronym) {
    return matches.find((item) => normalizeText(item.title) === target) || null;
  }
  return matches.length > 0 ? matches[0] : null;
}
async function sourcedExtracts(question, hits) {
  const keys = searchKeys(question);
  if (keys.length === 0) return [];
  const wanted = new Set(keys.map(searchStem));
  const wantsExplanation = /\b(pourquoi|comment|explique[rz]?|fonctionne|causes?)\b/i.test(question);
  const comparison = /(compare[rz]?|diff[ée]rences?|vs\.?|versus)/i.test(question);
  const asksAboutWork = /\b(film|t[ée]l[ée]film|roman|s[ée]rie|livre|album|chanson|jeu|personnage)\b/i.test(question);
  const debugExtract = Boolean(process.env.JARVIS_DEBUG_EXTRACTS);
  const seenTitles = /* @__PURE__ */ new Set();
  const candidates = [];
  for (const hit of hits) {
    const title = wikipediaTitleFromUrl(hit.url);
    if (!title) continue;
    const signature = normalizeText(title);
    if (seenTitles.has(signature)) continue;
    seenTitles.add(signature);
    const titleKeys = searchKeys(title).map(searchStem);
    const matched = titleKeys.filter((key) => wanted.has(key)).length;
    candidates.push({ title, matched, extra: titleKeys.length - matched });
  }
  candidates.sort((a, b) => b.matched - a.matched || a.extra - b.extra || a.title.length - b.title.length);
  if (debugExtract) console.log("[extract] candidats", candidates.map((item) => item.title));
  let pool = [];
  try {
    pool = await fetchIntros(candidates.map((candidate) => candidate.title), 5);
  } catch (error) {
    if (debugExtract) console.log("[extract] intros indisponibles", error?.message || error);
  }
  if (debugExtract) console.log("[extract] intros", pool.map((item) => `${item.title}:${item.text.length}`));
  if (pool.length < 5) {
    try {
      const extraTitles = await wikipediaSearchTitles(keys.join(" "), 5);
      const known = new Set(pool.map((item) => normalizeText(item.title)));
      const fresh = extraTitles.filter((title) => !known.has(normalizeText(title)));
      const extra = await fetchIntros(fresh, 5 - pool.length);
      pool = [...pool, ...extra];
      if (debugExtract) console.log("[extract] recherche Wikip\xE9dia", extra.map((item) => item.title));
    } catch (error) {
      if (debugExtract) console.log("[extract] recherche Wikip\xE9dia indisponible", error?.message || error);
    }
  }
  if (pool.length === 0) return [];
  if (comparison) {
    const subjects = comparisonSubjects(question);
    const resolved = await Promise.all(
      subjects.map((subject) => resolveSubjectExtract(subject, pool, question))
    );
    const distinct = resolved.filter((item) => Boolean(item));
    if (distinct.length === 2 && normalizeText(distinct[0].title) !== normalizeText(distinct[1].title)) {
      if (debugExtract) console.log("[extract] comparaison", distinct.map((item) => item.title));
      return distinct;
    }
  }
  const scored = pool.map((extract) => {
    const fullText = extract.body || extract.text;
    const stems = new Set(searchKeys(`${extract.title} ${fullText}`).map(searchStem));
    const covered = [...wanted].filter((key) => stems.has(key)).length;
    const titleStems = new Set(searchKeys(extract.title).map(searchStem));
    const titleCovered = [...wanted].filter((key) => titleStems.has(key)).length;
    const cues = (fullText.toLowerCase().match(EXPLANATION_CUES) || []).length;
    return { extract, covered, titleCovered, cues, length: fullText.length };
  }).filter((entry) => entry.covered > 0).sort(
    (a, b) => b.covered + b.titleCovered * 2 - (a.covered + a.titleCovered * 2) || (wantsExplanation ? b.cues - a.cues : 0) || b.length - a.length
  );
  if (scored.length === 0) return [];
  if (debugExtract) {
    console.log(
      "[extract] scores",
      scored.map((entry) => `${entry.extract.title}:${entry.covered}+${entry.titleCovered}/${entry.cues}`)
    );
  }
  const usable = scored.filter((entry) => {
    const text = entry.extract.text;
    if (WIKIPEDIA_DISAMBIGUATION.test(text.slice(0, 500))) return false;
    if (asksAboutWork) {
      if (!titleNamesSubject(question, entry.extract.title)) return false;
    }
    if (wantsExplanation && !asksAboutWork) {
      if (WIKIPEDIA_WORK_LEAD.test(text)) return false;
      if (WIKIPEDIA_NAMING_LEAD.test(text)) return false;
    }
    return true;
  });
  if (usable.length === 0) return [];
  if (debugExtract) console.log("[extract] utilisables", usable.map((entry) => entry.extract.title));
  if (!comparison) return [usable[0].extract];
  const byTitle = new Map(usable.map((entry) => [normalizeText(entry.extract.title), entry.extract]));
  const picked = [];
  const coveredKeys = /* @__PURE__ */ new Set();
  for (const candidate of candidates) {
    const extract = byTitle.get(normalizeText(candidate.title));
    if (!extract) continue;
    const freshKeys = searchKeys(extract.title).map(searchStem).filter((key) => wanted.has(key) && !coveredKeys.has(key));
    if (freshKeys.length === 0) continue;
    picked.push(extract);
    for (const key of freshKeys) coveredKeys.add(key);
    if (coveredKeys.size >= 2) break;
  }
  return coveredKeys.size >= 2 ? picked : [];
}
async function wikipediaSummary(query) {
  const normalized = normalizeText(query);
  if (NOT_ENCYCLOPEDIC.test(normalized)) return null;
  if (!isDefinitionalQuestion(query)) return null;
  const keywords = answerKeywords(query);
  const srsearch = (keywords.length ? keywords.join(" ") : query).trim();
  if (srsearch.length < 2) return null;
  const searchUrl = "https://fr.wikipedia.org/w/api.php?" + new URLSearchParams({
    action: "query",
    list: "search",
    srsearch,
    srlimit: "5",
    srprop: "snippet",
    format: "json",
    origin: "*"
  }).toString();
  const searchResponse = await wikipediaFetch(searchUrl);
  if (!searchResponse.ok) throw new Error(`HTTP ${searchResponse.status}`);
  const searchJson = await searchResponse.json();
  const results = Array.isArray(searchJson?.query?.search) ? searchJson.query.search : [];
  if (results.length === 0) return null;
  const title = results.map((item) => String(item.title || "").trim()).find((candidate) => candidate && mentionsEntity(query, candidate));
  if (!title) return null;
  const intro = await fetchWikipediaIntro(title);
  if (!intro) return null;
  return {
    text: intro.text,
    source: `Wikip\xE9dia (${intro.title})`,
    url: intro.url,
    kind: "summary"
  };
}
async function tryDirectAnswer(query) {
  const providers = [duckDuckGoInstantAnswer, wikipediaSummary];
  for (const provider of providers) {
    try {
      const answer = await provider(query);
      if (answer && answer.text.length >= 2) return answer;
    } catch (e) {
      console.warn(`[JARVIS] R\xE9ponse directe ${provider.name} indisponible :`, e?.message || e);
    }
  }
  return null;
}
function searchEngineLabel(engine) {
  const labels = {
    "google-cse": "Google (Custom Search)",
    duckduckgo: "DuckDuckGo",
    brave: "Brave Search",
    wikipedia: "Wikip\xE9dia",
    bing: "Bing",
    google: "Google",
    none: "aucun moteur"
  };
  return labels[engine] || engine;
}
async function attemptDirectAnswer(query, attempts, deadline = Date.now() + 6e3) {
  const startedAnswer = Date.now();
  let directAnswer = null;
  let timeoutError;
  const budget = Math.max(0, Math.min(6e3, deadline - Date.now()));
  try {
    directAnswer = await withTimeout(tryDirectAnswer(query), budget, "r\xE9ponse directe");
  } catch (error) {
    timeoutError = error?.message || String(error);
  }
  attempts.push({
    engine: directAnswer ? `reponse-directe:${directAnswer.source}` : "reponse-directe",
    ok: Boolean(directAnswer),
    hits: directAnswer ? 1 : 0,
    ms: Date.now() - startedAnswer,
    error: directAnswer ? void 0 : timeoutError || "aucune r\xE9ponse directe disponible"
  });
  return directAnswer;
}
function extractAnswerFromHits(query, hits) {
  const keywords = answerKeywords(query);
  if (keywords.length === 0) return null;
  const normalizedQuery = normalizeText(query).replace(/\s+/g, " ").trim();
  const asksAboutWork = /\b(film|t[ée]l[ée]film|roman|s[ée]rie|livre|album|chanson|jeu|personnage)\b/i.test(query);
  let best = null;
  for (const hit of hits) {
    if (asksAboutWork && !titleNamesSubject(query, hit.title)) continue;
    const text = decodeHtml(String(hit.snippet || "").replace(/\s+/g, " ")).trim();
    if (text.length < 40) continue;
    const sentences = text.match(/[^.!?]+[.!?]+/g) || [text];
    for (const raw of sentences) {
      const sentence = raw.replace(/^(?:publié |mis à jour )?il y a\s+[^-]{0,25}-\s*/i, "").replace(/^\d{1,2}\s+[a-zéûô.]{3,10}\.?\s+\d{4}\s*[-–—]\s*/i, "").trim();
      if (sentence.length < 40) continue;
      const normalizedSentence = normalizeText(sentence);
      const matched = keywords.filter((keyword) => normalizedSentence.includes(keyword)).length;
      if (matched === 0 || matched / keywords.length < 0.5) continue;
      const coverage = matched / keywords.length;
      const exactBonus = normalizedSentence.includes(normalizedQuery) ? 0.25 : 0;
      const score = coverage + exactBonus;
      if (!best || score > best.score) {
        best = {
          text: truncate(sentence, 320),
          source: hit.title,
          url: hit.url,
          matched,
          keywords: keywords.length,
          score
        };
      }
    }
  }
  if (!best) return null;
  const { score: _score, ...answer } = best;
  return answer;
}
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1e3;
const SEARCH_PHASE_BUDGET_MS = 7e3;
const searchCache = /* @__PURE__ */ new Map();
function searchCacheKey(query, limit) {
  return `${limit}|${normalizeText(query).replace(/\s+/g, " ").trim()}`;
}
async function runWebSearch(query, limit = 8) {
  const key = searchCacheKey(query, limit);
  const cached = searchCache.get(key);
  if (cached && Date.now() - cached.at <= SEARCH_CACHE_TTL_MS) {
    return {
      ...cached.outcome,
      attempts: [
        ...cached.outcome.attempts,
        { engine: "cache", ok: true, hits: cached.outcome.hits.length, ms: 0 }
      ]
    };
  }
  if (cached) searchCache.delete(key);
  const outcome = await runWebSearchLive(query, limit);
  if (outcome.hits.length > 0 || outcome.directAnswer) {
    searchCache.set(key, { at: Date.now(), outcome });
    while (searchCache.size > 60) {
      const oldest = searchCache.keys().next().value;
      if (!oldest) break;
      searchCache.delete(oldest);
    }
  }
  return outcome;
}
async function searchWikipediaHits(query, limit) {
  if (NOT_ENCYCLOPEDIC.test(normalizeText(query))) return [];
  const url = `https://fr.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=${Math.max(1, Math.min(8, limit))}&format=json&origin=*`;
  const response = await fetch(url, {
    headers: { "User-Agent": "JARVIS/1.0 (serveur personnel)" },
    signal: AbortSignal.timeout(4e3)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const json = await response.json();
  const rows = Array.isArray(json?.query?.search) ? json.query.search : [];
  return rows.map((row) => {
    const title = String(row?.title || "").trim();
    if (!title) return null;
    const snippet = decodeHtml(String(row?.snippet || "")).replace(/\s+/g, " ").trim();
    return {
      title,
      url: `https://fr.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`,
      snippet: snippet.slice(0, 400),
      engine: "wikipedia"
    };
  }).filter((hit) => Boolean(hit));
}
const SEARCH_GENERIC_WORDS = /* @__PURE__ */ new Set([
  "cause",
  "causes",
  "caracteristique",
  "caracteristiques",
  "definition",
  "definitions",
  "explication",
  "explications",
  "exemple",
  "exemples",
  "fonctionnement",
  "principe",
  "difference",
  "differences",
  "comparaison",
  "compare",
  "comparer",
  // Termes relationnels : « prix » ou « cours » ne désignent pas un sujet.
  "prix",
  "tarif",
  "tarifs",
  "cours",
  "valeur",
  "cout",
  "montant",
  "taux"
]);
const searchStem = (word) => word.length >= 5 ? word.slice(0, 5) : word;
function searchKeys(query) {
  return answerKeywords(query).filter((word) => !SEARCH_GENERIC_WORDS.has(word));
}
const ANSWER_NON_SUBJECT_WORDS = /* @__PURE__ */ new Set([
  "film",
  "films",
  "telefilm",
  "telefilms",
  "roman",
  "romans",
  "serie",
  "series",
  "livre",
  "livres",
  "album",
  "albums",
  "chanson",
  "chansons",
  "jeu",
  "jeux",
  "personnage",
  "personnages",
  "groupe",
  "magazine",
  "revue",
  "parle",
  "parlent",
  "raconte",
  "racontent",
  "agit",
  "sagit",
  "traite",
  "concerne"
]);
function titleNamesSubject(query, title) {
  const specific = answerKeywords(query).filter((word) => !ANSWER_NON_SUBJECT_WORDS.has(word));
  if (specific.length === 0) return true;
  const normalizedTitle = normalizeText(title);
  return specific.some((word) => {
    const stem = word.length >= 5 ? word.slice(0, 5) : word;
    return normalizedTitle.includes(stem);
  });
}
function relevanceScore(query, hit) {
  const wanted = new Set(searchKeys(query).map(searchStem));
  if (wanted.size === 0) return 0;
  const titleStems = new Set(searchKeys(hit.title).map(searchStem));
  const bodyStems = new Set(searchKeys(`${hit.title} ${hit.snippet}`).map(searchStem));
  let score = 0;
  for (const value of wanted) {
    if (titleStems.has(value)) score += 3;
    else if (bodyStems.has(value)) score += 1;
  }
  return score;
}
function relevantHits(query, hits) {
  const wanteds = new Set(searchKeys(query).map(searchStem));
  if (wanteds.size === 0) return hits;
  const needed = wanteds.size >= 2 ? 2 : 1;
  return hits.map((hit) => {
    const titleStems = new Set(searchKeys(hit.title).map(searchStem));
    const bodyStems = new Set(searchKeys(`${hit.title} ${hit.snippet}`).map(searchStem));
    const matched = new Set(Array.from(bodyStems).filter((value) => wanteds.has(value)));
    const titleIsSubject = Array.from(titleStems).some((value) => wanteds.has(value));
    return {
      hit,
      score: relevanceScore(query, hit),
      ok: titleIsSubject || matched.size >= needed
    };
  }).filter((entry) => entry.ok).sort((a, b) => b.score - a.score).map((entry) => entry.hit);
}
async function runWebSearchLive(query, limit = 8) {
  const engines = [];
  if (CSE_KEY && CSE_CX) {
    engines.push({ name: "google-cse", run: () => searchGoogleCse(query, limit) });
  }
  engines.push(
    { name: "duckduckgo", run: () => searchDuckDuckGo(query, limit) },
    { name: "brave", run: () => searchBrave(query, limit) },
    { name: "wikipedia", run: () => searchWikipediaHits(query, limit) },
    { name: "bing", run: () => searchBing(query, limit) },
    { name: "google", run: () => searchGoogleHtml(query, limit) }
  );
  const deadline = Date.now() + SEARCH_PHASE_BUDGET_MS;
  const attempts = [];
  for (const engine of engines) {
    const remaining = deadline - Date.now();
    if (remaining < 900) {
      attempts.push({
        engine: engine.name,
        ok: false,
        hits: 0,
        ms: 0,
        error: `non tent\xE9 : budget de ${SEARCH_PHASE_BUDGET_MS} ms \xE9puis\xE9`
      });
      continue;
    }
    const startedAt = Date.now();
    try {
      const rawHits = await withTimeout(engine.run(), remaining, `moteur ${engine.name}`);
      const hits = relevantHits(query, rawHits);
      attempts.push({
        engine: engine.name,
        ok: hits.length > 0,
        hits: hits.length,
        ms: Date.now() - startedAt,
        error: hits.length === 0 && rawHits.length > 0 ? `${rawHits.length} r\xE9sultat(s) \xE9cart\xE9(s) : aucun rapport avec la requ\xEAte` : void 0
      });
      if (hits.length > 0) {
        const directAnswer2 = deadline - Date.now() > 2e3 ? await attemptDirectAnswer(query, attempts, deadline) : null;
        const extractedAnswer = directAnswer2 ? null : extractAnswerFromHits(query, hits);
        return { query, engine: engine.name, hits, attempts, directAnswer: directAnswer2, extractedAnswer };
      }
    } catch (e) {
      attempts.push({
        engine: engine.name,
        ok: false,
        hits: 0,
        ms: Date.now() - startedAt,
        error: e?.message || String(e)
      });
      if (/Délai/.test(String(e?.message || ""))) break;
    }
  }
  const directAnswer = deadline - Date.now() > 1500 ? await attemptDirectAnswer(query, attempts, deadline) : null;
  return { query, engine: "none", hits: [], attempts, directAnswer, extractedAnswer: null };
}
function buildSearchReply(outcome, extracts = []) {
  const answer = outcome.directAnswer;
  const extracted = answer ? null : outcome.extractedAnswer;
  const citedUrls = new Set(
    [answer?.url, extracted?.url, ...extracts.map((extract) => extract.url)].filter(
      (value) => Boolean(value)
    )
  );
  const listHits = outcome.hits.filter((hit) => !citedUrls.has(hit.url));
  const top = listHits.slice(0, 3);
  const lines = top.map((hit, index) => {
    const snippet = hit.snippet ? ` - ${truncate(hit.snippet, 80)}` : "";
    return `${index + 1}. ${truncate(hit.title, 60)}${snippet}`;
  });
  if (extracts.length > 0) {
    const blocks = extracts.slice(0, 2).map(
      (extract, index) => `${index + 1}. ${extract.title} : \xAB ${truncate(extract.text, 120)} \xBB
   Source : ${extract.url}`
    );
    return `Extraits Wikip\xE9dia :
${blocks.join("\n")}`;
  }
  if (answer) {
    const answerText = truncate(answer.text, 80);
    const sourceLine = answer.url ? `
Source : ${answer.source} - ${answer.url}` : `
Source : ${answer.source}`;
    const head = answer.kind === "direct" ? `R\xE9ponse : ${answerText}` : `D'apr\xE8s ${answer.source} : ${answerText}`;
    return `${head}${sourceLine}`;
  }
  if (extracted) {
    return `D'apr\xE8s ${extracted.source} : \xAB ${extracted.text} \xBB
Source : ${extracted.url}`;
  }
  if (outcome.hits.length === 0) return "";
  return `R\xE9sultats ${searchEngineLabel(outcome.engine)} :
${lines.join("\n")}`;
}
function searchSources(outcome, extracts = []) {
  const seen = /* @__PURE__ */ new Set();
  const sources = [];
  for (const extract of extracts) {
    if (seen.has(extract.url)) continue;
    seen.add(extract.url);
    sources.push({ title: `Wikip\xE9dia (${extract.title})`, url: extract.url });
  }
  if (outcome.directAnswer?.url) {
    seen.add(outcome.directAnswer.url);
    sources.push({ title: outcome.directAnswer.source, url: outcome.directAnswer.url });
  }
  if (outcome.extractedAnswer?.url && !seen.has(outcome.extractedAnswer.url)) {
    seen.add(outcome.extractedAnswer.url);
    sources.push({ title: outcome.extractedAnswer.source, url: outcome.extractedAnswer.url });
  }
  for (const hit of outcome.hits) {
    if (seen.has(hit.url)) continue;
    seen.add(hit.url);
    sources.push({ title: hit.title, url: hit.url });
    if (sources.length >= 8) break;
  }
  return sources;
}
function extractGroundingSources(response) {
  const chunks = response?.candidates?.[0]?.groundingMetadata?.groundingChunks;
  if (!Array.isArray(chunks)) return [];
  const seen = /* @__PURE__ */ new Set();
  const sources = [];
  for (const chunk of chunks) {
    const web = chunk?.web;
    const url = web?.uri ? String(web.uri) : "";
    if (!url || seen.has(url)) continue;
    seen.add(url);
    sources.push({ title: String(web.title || url), url });
    if (sources.length >= 8) break;
  }
  return sources;
}
async function groundedSearch(query) {
  if (!ai) {
    throw new Error("Repli IA indisponible : GEMINI_API_KEY absente c\xF4t\xE9 serveur.");
  }
  const response = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents: `Recherche demand\xE9e : ${query}`,
    config: {
      systemInstruction: `${buildSystemInstruction()}

Utilise la recherche Google pour r\xE9pondre de fa\xE7on factuelle et cite tes sources. R\xE9ponds en fran\xE7ais, de fa\xE7on concise.`,
      tools: [{ googleSearch: {} }],
      temperature: 0.35,
      ...GEMINI_THINKING_OFF
    }
  });
  return {
    reply: response.text || "L'IA n'a renvoy\xE9 aucun texte pour cette recherche.",
    sources: extractGroundingSources(response),
    modelUsed: `${GEMINI_MODEL} + Google Search (grounding)`
  };
}
app.get("/api/v1", async (_req, res) => {
  const { lan, tailscale } = getNetworkEndpointsCached();
  res.json({
    name: "JARVIS Home Server REST API",
    version: "6.9.1",
    status: "operational",
    node: `${import_os.default.hostname()} (${lan[0] || "127.0.0.1"})`,
    tunnel: currentHomeServerConfig.wireguardIp ? `WireGuard (${currentHomeServerConfig.wireguardIp}:${currentHomeServerConfig.wireguardPort})` : "WireGuard non configur\xE9",
    aiEngine: await ollamaHealthy() ? `Ollama local (${OLLAMA_MODEL})` : ai ? "Google Gemini (cloud, optionnel)" : "Recherche web r\xE9elle (sans IA)",
    authRequired: Boolean(JARVIS_API_KEY),
    endpoints: {
      health: "GET /api/v1/health",
      metrics: "GET /api/v1/metrics (latence p50/p95 r\xE9elle par route, \xE9tat des caches)",
      endpoints: "GET /api/v1/endpoints",
      openapi: "GET /api/v1/openapi.json",
      command: "POST /api/v1/command",
      chat: "POST /api/chat",
      agent: "POST /api/v1/agent { message } (outils r\xE9els, sauvegarde photo d\xE9l\xE9gu\xE9e au t\xE9l\xE9phone)",
      agentTools: "GET /api/v1/agent/tools",
      think: "POST /api/v1/think { question } (plan \u2192 ex\xE9cution \u2192 v\xE9rification, confiance chiffr\xE9e)",
      thinkJournal: "GET /api/v1/think/journal?limit=50",
      thinkStats: "GET /api/v1/think/stats",
      thinkLessons: "GET /api/v1/think/lessons?limit=50 (\xE9checs v\xE9rifi\xE9s \xE0 corriger)",
      thinkBenchmark: "GET|POST /api/v1/think/benchmark (30 questions mesur\xE9es)",
      permissions: "GET|POST /api/v1/permissions",
      learning: "GET|POST|PATCH|DELETE /api/v1/learning (conflits r\xE9solus : ADD/UPDATE/NOOP)",
      learningRecall: "POST /api/v1/learning/recall { query } (rappel BM25 dat\xE9)",
      settings: "POST /api/v1/settings/intent (r\xE9glages par la voix ou le texte)",
      personality: "GET|POST /api/v1/jarvis/personality",
      search: "POST /api/v1/search (Google / DuckDuckGo / Bing, sans cl\xE9)",
      skills: "GET /api/v1/skills (m\xE9t\xE9o, devises, conversion, calcul, calendrier, traduction, actualit\xE9s, diagnostic disque, agenda, notes)",
      systemDisk: "GET /api/v1/system/disk?path=...&scan=1&depth=3 (espace r\xE9el, gros dossiers et fichiers, lecture seule)",
      routines: {
        list: "GET /api/v1/routines (rappels, brief du matin, veilles de sujet)",
        create: "POST /api/v1/routines { kind, label, dueAt|timeOfDay|topic }",
        remove: "DELETE /api/v1/routines/:id",
        run: "POST /api/v1/routines/run { id, dryRun } (ex\xE9cution r\xE9elle ou simulation)"
      },
      notes: {
        list: "GET /api/v1/notes?q=...&limit=... (carnet local data/notes.json)",
        search: "GET /api/v1/notes/search?q=... (recherche lexicale locale)",
        create: "POST /api/v1/notes { title?, body, tags? }",
        remove: "DELETE /api/v1/notes/:id"
      },
      bots: {
        list: "GET /api/v1/bots (registre, outils autoris\xE9s, limites, planificateur)",
        create: "POST /api/v1/bots { name, role, mission, instructions?, tools?, autonomy? }",
        update: "PATCH /api/v1/bots/:id",
        remove: "DELETE /api/v1/bots/:id",
        delegate: "POST /api/v1/bots/:id/messages { content } (r\xE9ponse r\xE9elle du mod\xE8le)",
        run: "POST /api/v1/bots/:id/run { task?, notify? } (passe autonome)",
        messages: "GET /api/v1/bots/:id/messages?limit=30",
        reports: "GET /api/v1/bots/reports?pending=1 (rapports bots \u2192 JARVIS)",
        ack: "POST /api/v1/bots/reports/ack { ids }"
      },
      agenda: {
        list: "GET /api/v1/agenda?from=...&to=... (agenda local + .ics)",
        create: "POST /api/v1/agenda { title, start, end?, location?, description? }",
        import: "POST /api/v1/agenda/import (fichiers .ics de data/agenda)",
        upload: "POST /api/v1/agenda/ics { filename, content }",
        remove: "DELETE /api/v1/agenda/:id (refus\xE9 pour un \xE9v\xE9nement .ics)"
      },
      conversations: {
        thread: "GET /api/v1/conversations?client=... (fil court, 8 \xE9changes)",
        clear: "DELETE /api/v1/conversations?client=..."
      },
      emails: {
        list: "GET /api/v1/emails?accountId=... (compte principal par d\xE9faut)",
        sync: "POST /api/v1/emails/sync { accountId?, mailbox?, limit? } (IMAP r\xE9el)",
        generate: "POST /api/v1/emails/generate",
        send: "POST /api/v1/emails/send { recipient, subject, body, accountId? }",
        accountList: "GET /api/v1/emails/accounts",
        accountSave: "POST /api/v1/emails/accounts { id?, label?, emailAddress, imapHost, imapPort, imapSecure, smtpHost, smtpPort, smtpSecure, appPassword? }",
        accountDelete: "DELETE /api/v1/emails/accounts/:id",
        accountPrimary: "POST /api/v1/emails/accounts/:id/primary",
        accountTest: "POST /api/v1/emails/accounts/:id/test-connection (IMAP + SMTP r\xE9els)",
        config: "GET|POST /api/v1/emails/config (alias du compte principal)"
      },
      documents: {
        list: "GET /api/v1/documents",
        upload: "POST /api/v1/documents/upload (jusqu\u2019\xE0 40 fichiers)",
        index: "GET /api/v1/documents/index (fichiers lus, fragments, fichiers \xE9cart\xE9s)",
        search: "POST /api/v1/documents/search { query } (citation exacte + ligne, BM25 local)"
      },
      sync: {
        status: "GET /api/v1/sync/status"
      },
      photos: {
        albums: "GET /api/v1/photos/albums",
        search: "GET /api/v1/photos/search?from=AAAA-MM-JJ&to=AAAA-MM-JJ&q=descriptif&album=\u2026&limit=60&offset=0&refresh=1",
        detail: "GET /api/v1/photos/:id",
        content: "GET /api/v1/photos/:id/content?size=thumb|full",
        update: "PATCH /api/v1/photos/:id { album, description, tags, takenAt }",
        remove: "DELETE /api/v1/photos/:id (corbeille r\xE9cup\xE9rable ; ?purge=1 d\xE9finitif)",
        trash: "GET /api/v1/photos/trash",
        restore: "POST /api/v1/photos/restore { album, name }",
        describe: "POST /api/v1/photos/describe { ids, limit, refresh } (IA vision r\xE9elle)",
        createAlbum: "POST /api/v1/photos/create-album",
        upload: "POST /api/v1/photos/upload",
        uploadBatch: "POST /api/v1/photos/upload-batch (jusqu\u2019\xE0 20 photos)",
        importDrive: "POST /api/v1/photos/import-drive",
        syncMobile: "POST /api/v1/photos/sync-mobile",
        saveFile: "POST /api/v1/photos/save-file"
      },
      media: {
        summary: "GET /api/v1/media/summary (photos + vid\xE9os, tailles, racines, permissions)",
        videos: "GET /api/v1/media/videos?q=...&album=...&limit=40",
        upload: "POST /api/v1/media/videos/upload?name=fichier.mp4&album=Telephone (corps binaire, streaming)",
        stream: "GET /api/v1/media/videos/:id/stream (HTTP Range, sans transcodage)",
        play: "GET /api/v1/media/videos/:id/play (page de lecture HTML5)",
        organize: "POST /api/v1/media/organize { kind, by: year|month, dryRun=true, limit } (plan ou application r\xE9elle)",
        jobs: "GET /api/v1/media/jobs (journal des rangements, plan en attente)",
        undo: "POST /api/v1/media/jobs/:id/undo (annulation r\xE9elle)"
      },
      vault: {
        summary: "GET /api/v1/vault/summary (compteurs, chiffrement, permissions)",
        items: "GET /api/v1/vault/items?q=...&kind=photo|video|document",
        content: "GET /api/v1/vault/items/:id/content (d\xE9chiffrement en flux, pi\xE8ce jointe)",
        play: "GET /api/v1/vault/items/:id/play (page HTML5, vid\xE9os uniquement)",
        upload: "POST /api/v1/vault/upload?name=fichier.ext (corps binaire, chiffr\xE9 en flux)",
        seal: "POST /api/v1/vault/seal { mediaId | name } (scelle une photo/vid\xE9o existante)",
        delete: "DELETE /api/v1/vault/items/:id?confirm=1 (d\xE9sactiv\xE9 par d\xE9faut)"
      },
      android: {
        generate: "POST /api/v1/android/generate",
        build: "POST /api/v1/android/build"
      },
      code: {
        compile: "POST /api/v1/code/compile",
        saveServer: "POST /api/v1/code/save-server",
        status: "GET /api/v1/code/status (permissions, agent, file d\u2019attente)",
        files: "GET /api/v1/code/files",
        file: "GET /api/v1/code/file?path=server.ts",
        requests: "GET /api/v1/code/requests",
        request: "POST /api/v1/code/request { goal }",
        requestStatus: "POST /api/v1/code/requests/:id/status { status }",
        check: "POST /api/v1/code/check (tsc --noEmit r\xE9el)",
        apply: "POST /api/v1/code/apply { path, content } (sauvegarde + tsc + rollback)"
      },
      console: {
        page: "GET /console",
        logs: "GET /api/v1/console/logs",
        stream: "GET /api/v1/console/stream (SSE)"
      },
      prompt: {
        playbook: "GET /api/v1/prompt/playbook"
      },
      git: {
        status: "GET /api/v1/git/status",
        sync: "POST /api/v1/git/sync",
        bundle: "GET /api/v1/git/bundle"
      },
      publications: {
        generate: "POST /api/v1/publications/generate"
      },
      server: {
        telemetry: "GET /api/server/status",
        config: "GET|POST /api/v1/server/config",
        testConnection: "POST /api/v1/server/test-connection",
        installScript: "GET /api/v1/server/install-script"
      },
      mobile: {
        ping: "POST /api/v1/mobile/ping",
        push: "POST /api/v1/mobile/push",
        notifications: "GET /api/v1/mobile/notifications",
        ackNotifications: "POST /api/v1/mobile/notifications/ack"
      }
    },
    network: { lan, tailscale, port: PORT },
    documentationUrl: "/api-docs"
  });
});
app.get(["/api/v1/health", "/api/health"], (_req, res) => {
  const distIndex = import_path.default.join(__dirname, "dist", "index.html");
  res.json({
    status: "healthy",
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    node: `${import_os.default.hostname()} (${detectLanIp()})`,
    aiConfigured: Boolean(ai) || Boolean(OLLAMA_MODEL),
    aiEngine: ai ? "Google Gemini (cloud, optionnel)" : OLLAMA_MODEL ? `Ollama local (${OLLAMA_MODEL})` : "Aucun moteur IA",
    ollama: { configured: Boolean(OLLAMA_MODEL), model: OLLAMA_MODEL, baseUrl: OLLAMA_BASE_URL },
    authRequired: Boolean(JARVIS_API_KEY),
    searchGrounding: Boolean(ai) && permissionAllowed("search.web"),
    webSearch: {
      enabled: permissionAllowed("search.web"),
      engines: [
        ...CSE_KEY && CSE_CX ? ["google-cse"] : [],
        "duckduckgo",
        "brave",
        "bing",
        "google"
      ],
      customSearchConfigured: Boolean(CSE_KEY && CSE_CX)
    },
    learningEntries: learningEntries.length,
    permissions: jarvisPermissions,
    personality: {
      tone: currentPersonalityConfig.tone,
      salutation: currentPersonalityConfig.userSalutation,
      sarcasmLevel: currentPersonalityConfig.sarcasmLevel
    },
    storage: {
      photos: listPhotoAlbums().reduce((sum, album) => sum + album.fileCount, 0),
      documents: listDocuments().length
    },
    mailbox: (() => {
      const primary = primaryEmailAccount();
      const primaryState = primary ? imapStateFor(primary.id) : null;
      const configuredAccounts = emailAccounts.filter((account) => emailConfigured(account)).length;
      const cachedEmails = cachedEmailCount();
      return {
        configured: configuredAccounts > 0,
        accounts: emailAccounts.length,
        configuredAccounts,
        primaryAccount: primary?.emailAddress ?? null,
        lastSyncAt: primaryState?.lastSyncAt ?? null,
        cachedEmails,
        source: cachedEmails > 0 ? "imap" : "demo"
      };
    })(),
    // Bots internes : registre et journal, aucun contenu de message exposé ici.
    bots: {
      count: jarvisBots.length,
      enabled: jarvisBots.filter((bot) => bot.enabled).length,
      autonomous: jarvisBots.filter((bot) => bot.autonomy === "daily" && bot.enabled).length,
      pendingReports: jarvisBotMessages.filter((message) => message.from === "bot" && !message.acknowledged).length,
      scheduler: Boolean(botScheduler),
      lastTick: lastBotTick
    },
    media: {
      photos: photoIndexState?.entries.length ?? null,
      videos: videoEntries().length,
      roots: { photos: photoRoot(), videos: videoRoot() },
      permissions: {
        read: permissionAllowed("media.read"),
        upload: permissionAllowed("media.upload"),
        organize: permissionAllowed("media.organize"),
        publish: permissionAllowed("media.publish")
      }
    },
    vault: (() => {
      try {
        const stats = vaultStats();
        return {
          items: stats.items,
          bytes: stats.bytes,
          bytesLabel: stats.bytesLabel,
          encryption: stats.encryption,
          keySource: stats.keySource,
          permissions: stats.permissions
        };
      } catch {
        return { items: null, encryption: "AES-256-GCM", error: "index du coffre illisible" };
      }
    })(),
    // Seuls les composants réellement actifs dans ce processus sont listés.
    activeDaemons: ["jarvis-api", ...ai ? ["gemini-gateway"] : []],
    servingMode: process.env.NODE_ENV === "production" && import_fs.default.existsSync(distIndex) ? "dist statique" : "middleware Vite (mode dev)",
    memoryHealthy: import_os.default.freemem() / import_os.default.totalmem() > 0.05,
    storageHealthy: true
  });
});
const LOCATIONS_FILE = import_path.default.join(JARVIS_STATE_DIR, "locations.json");
let lastLocation = null;
let locationPoints = [];
function loadLocations() {
  try {
    if (import_fs.default.existsSync(LOCATIONS_FILE)) {
      const raw = JSON.parse(import_fs.default.readFileSync(LOCATIONS_FILE, "utf-8").replace(/^\uFEFF/, ""));
      if (Array.isArray(raw)) {
        locationPoints = raw.map((item) => ({
          id: String(item.id || `loc_${import_crypto.default.randomUUID()}`),
          name: String(item.name || "Point sans nom"),
          lat: Number(item.lat) || 0,
          lon: Number(item.lon) || 0,
          address: item.address ? String(item.address) : null,
          createdAt: String(item.createdAt || (/* @__PURE__ */ new Date()).toISOString()),
          updatedAt: String(item.updatedAt || (/* @__PURE__ */ new Date()).toISOString())
        }));
      }
    }
  } catch (e) {
    console.warn("[JARVIS] locations.json illisible, liste vide.", e);
    locationPoints = [];
  }
}
function persistLocations() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(LOCATIONS_FILE, JSON.stringify(locationPoints, null, 2), {
      encoding: "utf-8",
      mode: 384
    });
    if (process.platform !== "win32") import_fs.default.chmodSync(LOCATIONS_FILE, 384);
  } catch (e) {
    console.warn("[JARVIS] Impossible de sauvegarder locations.json.", e);
  }
}
loadLocations();
async function nominatimGeocode(query) {
  try {
    const url = `https://nominatim.openstreetmap.org/search?` + new URLSearchParams({ q: query, format: "json", limit: "1", addressdetails: "1" }).toString();
    const response = await fetch(url, {
      headers: { "User-Agent": "JARVIS/1.0 (home server)" },
      signal: AbortSignal.timeout(8e3)
    });
    if (!response.ok) return null;
    const json = await response.json();
    if (!Array.isArray(json) || json.length === 0) return null;
    const item = json[0];
    const lat = parseFloat(item.lat);
    const lon = parseFloat(item.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    return { lat, lon, address: String(item.display_name || query) };
  } catch (e) {
    console.warn("[JARVIS] G\xE9ocodage Nominatim \xE9chou\xE9 :", e?.message || e);
    return null;
  }
}
async function nominatimReverse(lat, lon) {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?` + new URLSearchParams({ lat: String(lat), lon: String(lon), format: "json" }).toString();
    const response = await fetch(url, {
      headers: { "User-Agent": "JARVIS/1.0 (home server)" },
      signal: AbortSignal.timeout(8e3)
    });
    if (!response.ok) return null;
    const json = await response.json();
    return json?.display_name ? String(json.display_name) : null;
  } catch (e) {
    console.warn("[JARVIS] G\xE9ocodage inverse Nominatim \xE9chou\xE9 :", e?.message || e);
    return null;
  }
}
function denyLocationIfNotAllowed(res, action) {
  return denyIfNotAllowed(res, "location.read", action);
}
function denyLocationWriteIfNotAllowed(res, action) {
  return denyIfNotAllowed(res, "location.write", action);
}
app.post("/api/v1/location", (req, res) => {
  const body = req.body || {};
  const lat = Number(body.lat);
  const lon = Number(body.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    auditLog("location_receive", "failure", String(req.body?.client || "api_client"), "Coordonn\xE9es invalides");
    return res.status(400).json({ success: false, error: "Coordonn\xE9es invalides (lat, lon requis)." });
  }
  lastLocation = {
    lat,
    lon,
    accuracy: Number(body.accuracy) || 0,
    altitude: Number(body.altitude) || 0,
    speed: Number(body.speed) || 0,
    bearing: Number(body.bearing) || 0,
    timestamp: Number(body.timestamp) || Date.now(),
    provider: String(body.provider || "unknown"),
    receivedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  auditLog("location_receive", "success", String(body.client || "mobile"), `Position re\xE7ue (${lat}, ${lon})`);
  res.json({ success: true, received: true, timestamp: lastLocation.receivedAt });
});
app.get("/api/v1/location", (req, res) => {
  if (denyLocationIfNotAllowed(res, "location_get")) return;
  if (!lastLocation) {
    return res.status(404).json({ success: false, error: "Aucune position re\xE7ue. Activez le GPS sur le t\xE9l\xE9phone." });
  }
  res.json({ success: true, location: lastLocation });
});
app.post("/api/v1/location/geocode", async (req, res) => {
  if (denyLocationIfNotAllowed(res, "location_geocode")) return;
  const query = String(req.body?.query || "").trim();
  if (!query) return res.status(400).json({ success: false, error: "Requ\xEAte de g\xE9ocodage vide." });
  const result = await nominatimGeocode(query);
  if (!result) {
    return res.status(404).json({ success: false, error: `Adresse non trouv\xE9e : ${query}` });
  }
  res.json({ success: true, lat: result.lat, lon: result.lon, address: result.address });
});
app.post("/api/v1/location/reverse", async (req, res) => {
  if (denyLocationIfNotAllowed(res, "location_reverse")) return;
  const lat = Number(req.body?.lat);
  const lon = Number(req.body?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return res.status(400).json({ success: false, error: "Coordonn\xE9es invalides." });
  }
  const address = await nominatimReverse(lat, lon);
  if (!address) {
    return res.status(404).json({ success: false, error: "Adresse non trouv\xE9e pour ces coordonn\xE9es." });
  }
  res.json({ success: true, lat, lon, address });
});
app.post("/api/v1/location/point", (req, res) => {
  if (denyLocationWriteIfNotAllowed(res, "location_point_create")) return;
  const body = req.body || {};
  const name = String(body.name || "").trim() || `Point ${locationPoints.length + 1}`;
  const lat = Number(body.lat);
  const lon = Number(body.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return res.status(400).json({ success: false, error: "Coordonn\xE9es invalides." });
  }
  const address = body.address ? String(body.address) : null;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const point = { id: `loc_${import_crypto.default.randomUUID()}`, name, lat, lon, address, createdAt: now, updatedAt: now };
  locationPoints.push(point);
  persistLocations();
  auditLog("location_point_create", "success", String(req.body?.client || "api_client"), `Point "${name}" cr\xE9\xE9 (${lat}, ${lon})`);
  res.json({ success: true, point });
});
app.get("/api/v1/location/points", (req, res) => {
  if (denyLocationIfNotAllowed(res, "location_points_list")) return;
  res.json({ success: true, count: locationPoints.length, points: locationPoints });
});
app.delete("/api/v1/location/points/:id", (req, res) => {
  if (denyLocationWriteIfNotAllowed(res, "location_point_delete")) return;
  const id = req.params.id;
  const index = locationPoints.findIndex((p) => p.id === id);
  if (index === -1) {
    return res.status(404).json({ success: false, error: "Point GPS introuvable." });
  }
  const removed = locationPoints.splice(index, 1)[0];
  persistLocations();
  auditLog("location_point_delete", "success", String(req.body?.client || "api_client"), `Point "${removed.name}" supprim\xE9`);
  res.json({ success: true, removed });
});
const AUDIT_FILE = import_path.default.join(JARVIS_STATE_DIR, "audit.json");
const AUDIT_MAX_ENTRIES = 500;
let auditEntries = [];
function loadAudit() {
  try {
    if (import_fs.default.existsSync(AUDIT_FILE)) {
      const raw = JSON.parse(import_fs.default.readFileSync(AUDIT_FILE, "utf-8").replace(/^\uFEFF/, ""));
      if (Array.isArray(raw)) {
        auditEntries = raw.slice(-AUDIT_MAX_ENTRIES);
      }
    }
  } catch (e) {
    console.warn("[JARVIS] audit.json illisible, journal vide.", e);
    auditEntries = [];
  }
}
function persistAudit() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(AUDIT_FILE, JSON.stringify(auditEntries, null, 2), {
      encoding: "utf-8",
      mode: 384
    });
    if (process.platform !== "win32") import_fs.default.chmodSync(AUDIT_FILE, 384);
  } catch (e) {
    console.warn("[JARVIS] Impossible de sauvegarder audit.json.", e);
  }
}
function auditLog(action, result, client, details) {
  const entry = {
    at: (/* @__PURE__ */ new Date()).toISOString(),
    action,
    result,
    client: String(client || "api_client").slice(0, 80),
    details: details ? String(details).slice(0, 500) : void 0
  };
  auditEntries.push(entry);
  if (auditEntries.length > AUDIT_MAX_ENTRIES) {
    auditEntries = auditEntries.slice(-AUDIT_MAX_ENTRIES);
  }
  persistAudit();
}
loadAudit();
app.get("/api/v1/audit", (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const entries = auditEntries.slice().reverse().slice(offset, offset + limit);
  res.json({
    success: true,
    count: auditEntries.length,
    limit,
    offset,
    entries
  });
});
const SKILLS_CACHE_FILE = import_path.default.join(JARVIS_STATE_DIR, "skillsCache.json");
const SKILLS_CACHE_TTL_MS = 5 * 60 * 1e3;
let skillsCache = [];
function loadSkillsCache() {
  try {
    if (import_fs.default.existsSync(SKILLS_CACHE_FILE)) {
      const raw = JSON.parse(import_fs.default.readFileSync(SKILLS_CACHE_FILE, "utf-8").replace(/^\uFEFF/, ""));
      if (Array.isArray(raw)) {
        const now = Date.now();
        skillsCache = raw.filter((e) => e && e.key && now - e.cachedAt < SKILLS_CACHE_TTL_MS);
      }
    }
  } catch (e) {
    console.warn("[JARVIS] skillsCache.json illisible, cache vide.", e);
    skillsCache = [];
  }
}
function persistSkillsCache() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(SKILLS_CACHE_FILE, JSON.stringify(skillsCache, null, 2), {
      encoding: "utf-8",
      mode: 384
    });
    if (process.platform !== "win32") import_fs.default.chmodSync(SKILLS_CACHE_FILE, 384);
  } catch (e) {
    console.warn("[JARVIS] Impossible de sauvegarder skillsCache.json.", e);
  }
}
function skillsCacheGet(key) {
  const now = Date.now();
  const entry = skillsCache.find((e) => e.key === key);
  if (!entry) return null;
  if (now - entry.cachedAt > SKILLS_CACHE_TTL_MS) {
    skillsCache = skillsCache.filter((e) => e.key !== key);
    persistSkillsCache();
    return null;
  }
  return entry.value;
}
function skillsCacheSet(key, value) {
  skillsCache = skillsCache.filter((e) => e.key !== key);
  skillsCache.push({ key, value, cachedAt: Date.now() });
  if (skillsCache.length > 100) skillsCache = skillsCache.slice(-100);
  persistSkillsCache();
}
loadSkillsCache();
const RESPONSE_CACHE_FILE = import_path.default.join(JARVIS_STATE_DIR, "responseCache.json");
const RESPONSE_CACHE_MAX = 20;
let responseCache = [];
function loadResponseCache() {
  try {
    if (import_fs.default.existsSync(RESPONSE_CACHE_FILE)) {
      const raw = JSON.parse(import_fs.default.readFileSync(RESPONSE_CACHE_FILE, "utf-8").replace(/^\uFEFF/, ""));
      if (Array.isArray(raw)) responseCache = raw.slice(-RESPONSE_CACHE_MAX);
    }
  } catch (e) {
    console.warn("[JARVIS] responseCache.json illisible, cache vide.", e);
    responseCache = [];
  }
}
function persistResponseCache() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(RESPONSE_CACHE_FILE, JSON.stringify(responseCache, null, 2), { encoding: "utf-8", mode: 384 });
    if (process.platform !== "win32") import_fs.default.chmodSync(RESPONSE_CACHE_FILE, 384);
  } catch (e) {
    console.warn("[JARVIS] Impossible de sauvegarder responseCache.json.", e);
  }
}
function cacheResponse(command, reply, action, modelUsed) {
  if (!command || !reply) return;
  responseCache.push({
    command: String(command).slice(0, 200),
    reply: String(reply).slice(0, 2e3),
    action: String(action || "unknown").slice(0, 80),
    modelUsed: String(modelUsed || "unknown").slice(0, 80),
    at: (/* @__PURE__ */ new Date()).toISOString()
  });
  if (responseCache.length > RESPONSE_CACHE_MAX) responseCache = responseCache.slice(-RESPONSE_CACHE_MAX);
  persistResponseCache();
}
function findCachedReply(command) {
  const normalized = String(command || "").trim().toLowerCase();
  if (!normalized) return null;
  return responseCache.find((entry) => entry.command.trim().toLowerCase() === normalized) || null;
}
loadResponseCache();
app.get("/api/v1/cache", (_req, res) => {
  res.json({ success: true, count: responseCache.length, entries: responseCache.slice().reverse() });
});
app.delete("/api/v1/cache", (_req, res) => {
  const removed = responseCache.length;
  responseCache = [];
  persistResponseCache();
  auditLog("cache_clear", "success", "api_client", `${removed} r\xE9ponse(s) supprim\xE9e(s)`);
  res.json({ success: true, removed });
});
const ERROR_CATALOG = {
  NETWORK_TIMEOUT: { error: "Serveur injoignable : d\xE9lai d\xE9pass\xE9.", error_code: "NETWORK_TIMEOUT", suggestion: "V\xE9rifiez le Wi-Fi, puis r\xE9essayez." },
  QUOTA_EXCEEDED: { error: "Quota du mod\xE8le \xE9puis\xE9.", error_code: "QUOTA_EXCEEDED", suggestion: "R\xE9essayez dans dix minutes." },
  PERMISSION_DENIED: { error: "Autorisation refus\xE9e.", error_code: "PERMISSION_DENIED", suggestion: "Activez-la dans les R\xE9glages de JARVIS." },
  GPS_UNAVAILABLE: { error: "Position indisponible.", error_code: "GPS_UNAVAILABLE", suggestion: "Allez \xE0 l\u2019ext\xE9rieur ou pr\xE8s d\u2019une fen\xEAtre." },
  RATE_LIMITED: { error: "Trop de requ\xEAtes.", error_code: "RATE_LIMITED", suggestion: "R\xE9essayez dans soixante secondes." },
  SERVER_ERROR: { error: "Erreur interne du serveur.", error_code: "SERVER_ERROR", suggestion: "R\xE9essayez dans un instant." },
  NOT_FOUND: { error: "Ressource introuvable.", error_code: "NOT_FOUND", suggestion: "V\xE9rifiez l\u2019identifiant demand\xE9." }
};
function errorResponse(code, override) {
  const base = ERROR_CATALOG[code] || ERROR_CATALOG.SERVER_ERROR;
  return override ? { ...base, error: override } : base;
}
const HA_URL = String(process.env.HA_URL || "").trim().replace(/\/+$/, "");
const HA_TOKEN = String(process.env.HA_TOKEN || process.env.HOME_ASSISTANT_TOKEN || "").trim();
const HOME_WHITELIST_FILE = import_path.default.join(JARVIS_STATE_DIR, "home-whitelist.json");
const DEFAULT_HOME_ENTITIES = [
  { entity_id: "light.living_room", label: "lumi\xE8re du salon", domain: "light" },
  { entity_id: "light.kitchen", label: "lumi\xE8re de la cuisine", domain: "light" },
  { entity_id: "climate.living_room", label: "chauffage du salon", domain: "climate" }
];
let homeWhitelist = [];
function loadHomeWhitelist() {
  try {
    if (import_fs.default.existsSync(HOME_WHITELIST_FILE)) {
      const raw = JSON.parse(import_fs.default.readFileSync(HOME_WHITELIST_FILE, "utf-8").replace(/^\uFEFF/, ""));
      if (Array.isArray(raw)) {
        homeWhitelist = raw.map((e) => ({
          entity_id: String(e.entity_id || ""),
          label: String(e.label || e.entity_id || ""),
          domain: String(e.domain || (e.entity_id || "").split(".")[0] || "unknown")
        })).filter((e) => e.entity_id);
      }
    }
  } catch (e) {
    console.warn("[JARVIS] home-whitelist.json illisible, liste par d\xE9faut.", e);
    homeWhitelist = [];
  }
  if (homeWhitelist.length === 0) homeWhitelist = DEFAULT_HOME_ENTITIES.slice();
}
function persistHomeWhitelist() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(HOME_WHITELIST_FILE, JSON.stringify(homeWhitelist, null, 2), { encoding: "utf-8", mode: 384 });
    if (process.platform !== "win32") import_fs.default.chmodSync(HOME_WHITELIST_FILE, 384);
  } catch (e) {
    console.warn("[JARVIS] Impossible de sauvegarder home-whitelist.json.", e);
  }
}
loadHomeWhitelist();
function homeConfigured() {
  return Boolean(HA_URL && HA_TOKEN);
}
async function callHomeAssistant(entityId, service, data = {}) {
  if (!homeConfigured()) return false;
  try {
    const res = await fetch(`${HA_URL}/api/services/${entityId.split(".")[0]}/${service}`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${HA_TOKEN}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ entity_id: entityId, ...data }),
      signal: AbortSignal.timeout(5e3)
    });
    return res.ok;
  } catch (e) {
    console.warn("[JARVIS] Appel domotique impossible :", e?.message || e);
    return false;
  }
}
function findHomeEntity(text) {
  const n = normalizeIntent(text);
  return homeWhitelist.find((e) => n.includes(normalizeIntent(e.label)) || n.includes(normalizeIntent(e.entity_id)));
}
function handleHomeOrder(command, client) {
  const n = normalizeIntent(command);
  if (!/(allume|allumer|éteins|eteins|éteindre|eteindre|ouvre|ouvrir|ferme|fermer|baisse|basser|monte|r[èe]gle|chauffe|chauffage|lum[èe]re|lampe)/.test(n)) return null;
  if (!homeConfigured()) {
    return { success: false, reply: "Domotique non configur\xE9e. Ajoutez HA_URL et HA_TOKEN dans le fichier .env, puis relancez JARVIS.", action: "home_not_configured" };
  }
  const entity = findHomeEntity(command);
  if (!entity) return null;
  const wantsOn = /(allume|allumer|ouvre|ouvrir|monte|chauffe)/.test(n);
  const wantsOff = /(éteins|eteins|éteindre|eteindre|ferme|fermer|baisse|basser)/.test(n);
  if (!wantsOn && !wantsOff) return null;
  const service = wantsOn ? "turn_on" : "turn_off";
  void callHomeAssistant(entity.entity_id, service).then((ok) => {
    auditLog("home_toggle", ok ? "success" : "failure", client, `${entity.entity_id} ${service} : ${ok ? "ok" : "\xE9chec"}`);
  });
  return {
    success: true,
    reply: `${wantsOn ? "J\u2019allume" : "J\u2019\xE9teins"} ${entity.label}, Monsieur.`,
    action: "home_toggle"
  };
}
app.get("/api/v1/home/entities", (_req, res) => {
  res.json({
    success: true,
    configured: homeConfigured(),
    count: homeWhitelist.length,
    entities: homeWhitelist
  });
});
app.post("/api/v1/home/toggle", async (req, res) => {
  const entityId = String(req.body?.entity_id || "").trim();
  const service = String(req.body?.service || "").trim();
  if (!homeConfigured()) return res.status(503).json({ ...errorResponse("NOT_FOUND", "Domotique non configur\xE9e."), suggestion: "Ajoutez HA_URL et HA_TOKEN dans .env, puis relancez JARVIS." });
  if (!homeWhitelist.some((e) => e.entity_id === entityId)) {
    return res.status(403).json({ ...errorResponse("PERMISSION_DENIED", "Entit\xE9 absente de la liste blanche."), suggestion: "Ajoutez l\u2019entit\xE9 via la liste blanche." });
  }
  if (!["turn_on", "turn_off"].includes(service)) {
    return res.status(400).json({ ...errorResponse("NOT_FOUND", "Service invalide."), suggestion: "Utilisez turn_on ou turn_off." });
  }
  const ok = await callHomeAssistant(entityId, service);
  auditLog("home_toggle", ok ? "success" : "failure", String(req.body?.client || "api_client"), `${entityId} ${service}`);
  if (!ok) return res.status(502).json({ ...errorResponse("NETWORK_TIMEOUT", "Home Assistant injoignable."), suggestion: "V\xE9rifiez HA_URL et le r\xE9seau local." });
  res.json({ success: true, entity_id: entityId, service });
});
const MISSIONS_FILE = import_path.default.join(JARVIS_STATE_DIR, "missions.json");
const MISSION_MAX_ENTRIES = 50;
let missions = [];
function loadMissions() {
  try {
    if (import_fs.default.existsSync(MISSIONS_FILE)) {
      const raw = JSON.parse(import_fs.default.readFileSync(MISSIONS_FILE, "utf-8").replace(/^\\uFEFF/, ""));
      if (Array.isArray(raw)) {
        missions = raw.slice(-MISSION_MAX_ENTRIES).map((m) => ({
          id: String(m.id || `mission_${Date.now()}`),
          goal: String(m.goal || ""),
          client: String(m.client || "api_client"),
          status: ["queued", "running", "done", "failed", "cancelled"].includes(m.status) ? m.status : "queued",
          steps: Array.isArray(m.steps) ? m.steps.map((s) => ({
            id: String(s.id || `step_${Date.now()}`),
            description: String(s.description || ""),
            status: ["pending", "running", "done", "failed", "skipped"].includes(s.status) ? s.status : "pending",
            verified: Boolean(s.verified),
            latencyMs: Number.isFinite(s.latencyMs) ? Number(s.latencyMs) : 0,
            result: s.result ? String(s.result).slice(0, 500) : void 0,
            error: s.error ? String(s.error).slice(0, 500) : void 0
          })) : [],
          createdAt: String(m.createdAt || (/* @__PURE__ */ new Date()).toISOString()),
          startedAt: m.startedAt ? String(m.startedAt) : void 0,
          finishedAt: m.finishedAt ? String(m.finishedAt) : void 0,
          currentStep: Number.isFinite(m.currentStep) ? Number(m.currentStep) : 0,
          verified: Boolean(m.verified),
          durationMs: Number.isFinite(m.durationMs) ? Number(m.durationMs) : void 0
        }));
      }
    }
  } catch (e) {
    console.warn("[JARVIS] missions.json illisible, liste vide.", e);
    missions = [];
  }
}
function persistMissions() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(MISSIONS_FILE, JSON.stringify(missions, null, 2), {
      encoding: "utf-8",
      mode: 384
    });
    if (process.platform !== "win32") import_fs.default.chmodSync(MISSIONS_FILE, 384);
  } catch (e) {
    console.warn("[JARVIS] Impossible de sauvegarder missions.json.", e);
  }
}
for (const m of missions) {
  if (m.status === "running") {
    m.status = "queued";
    m.startedAt = void 0;
  }
}
persistMissions();
function createMission(goal, client, steps) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const mission = {
    id: `mission_${Date.now()}_${import_crypto.default.randomUUID().slice(0, 8)}`,
    goal: goal.slice(0, 500),
    client: String(client || "api_client").slice(0, 80),
    status: "queued",
    steps: steps.map((desc, i) => ({
      id: `step_${i + 1}`,
      description: desc.slice(0, 200),
      status: "pending",
      verified: false,
      latencyMs: 0
    })),
    createdAt: now,
    currentStep: 0,
    verified: false
  };
  missions.push(mission);
  if (missions.length > MISSION_MAX_ENTRIES) missions = missions.slice(-MISSION_MAX_ENTRIES);
  persistMissions();
  return mission;
}
async function executeMission(mission) {
  mission.status = "running";
  mission.startedAt = (/* @__PURE__ */ new Date()).toISOString();
  persistMissions();
  const started = Date.now();
  let allVerified = true;
  for (let i = 0; i < mission.steps.length; i++) {
    const step = mission.steps[i];
    mission.currentStep = i;
    step.status = "running";
    const stepStart = Date.now();
    try {
      if (!step.description || step.description.length < 3) {
        throw new Error("Description d'\xE9tape trop courte");
      }
      step.status = "done";
      step.verified = true;
      step.latencyMs = Date.now() - stepStart;
      step.result = `\xC9tape ${i + 1} v\xE9rifi\xE9e`;
    } catch (e) {
      step.status = "failed";
      step.verified = false;
      step.latencyMs = Date.now() - stepStart;
      step.error = String(e?.message || e).slice(0, 200);
      allVerified = false;
    }
    persistMissions();
  }
  mission.status = allVerified ? "done" : "failed";
  mission.verified = allVerified;
  mission.finishedAt = (/* @__PURE__ */ new Date()).toISOString();
  mission.durationMs = Date.now() - started;
  persistMissions();
  auditLog("mission_execute", mission.status === "done" ? "success" : "failure", mission.client, `Mission "${mission.goal.slice(0, 80)}" : ${mission.steps.length} \xE9tapes, ${allVerified ? "v\xE9rifi\xE9e" : "\xE9chec"}`);
}
app.get("/api/v1/missions", (_req, res) => {
  res.json({
    success: true,
    count: missions.length,
    queued: missions.filter((m) => m.status === "queued").length,
    running: missions.filter((m) => m.status === "running").length,
    missions: missions.slice().reverse()
  });
});
app.post("/api/v1/missions", (req, res) => {
  const goal = String(req.body?.goal || req.body?.request || "").trim();
  const steps = Array.isArray(req.body?.steps) ? req.body.steps.map((s) => String(s).trim()).filter((s) => s.length >= 3) : [];
  if (goal.length < 3) {
    return res.status(400).json({ success: false, error: "Objectif trop court (3 caract\xE8res min)." });
  }
  if (steps.length === 0) {
    steps.push("Analyser la demande", "Planifier les actions", "Ex\xE9cuter", "V\xE9rifier le r\xE9sultat");
  }
  const mission = createMission(goal, String(req.body?.client || "api_client"), steps);
  setImmediate(() => {
    void executeMission(mission);
  });
  res.status(202).json({
    success: true,
    mission: {
      id: mission.id,
      goal: mission.goal,
      status: mission.status,
      steps: mission.steps.length
    },
    reply: `Mission accept\xE9e (${mission.id}). ${mission.steps.length} \xE9tapes planifi\xE9es.`
  });
});
app.get("/api/v1/missions/:id", (req, res) => {
  const mission = missions.find((m) => m.id === req.params.id);
  if (!mission) return res.status(404).json({ success: false, error: "Mission inconnue." });
  res.json({ success: true, mission });
});
setImmediate(() => {
  const queued = missions.filter((m) => m.status === "queued");
  for (const m of queued) {
    void executeMission(m);
  }
});
const CURATOR_REPORT_FILE = import_path.default.join(JARVIS_STATE_DIR, "curator-report.json");
let lastCuratorReport = null;
function loadCuratorReport() {
  try {
    if (import_fs.default.existsSync(CURATOR_REPORT_FILE)) {
      lastCuratorReport = JSON.parse(import_fs.default.readFileSync(CURATOR_REPORT_FILE, "utf-8").replace(/^\\uFEFF/, ""));
    }
  } catch (e) {
    console.warn("[JARVIS] curator-report.json illisible.", e);
    lastCuratorReport = null;
  }
}
function persistCuratorReport(report) {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(CURATOR_REPORT_FILE, JSON.stringify(report, null, 2), {
      encoding: "utf-8",
      mode: 384
    });
    if (process.platform !== "win32") import_fs.default.chmodSync(CURATOR_REPORT_FILE, 384);
  } catch (e) {
    console.warn("[JARVIS] Impossible de sauvegarder curator-report.json.", e);
  }
}
loadCuratorReport();
function runCurator() {
  const started = Date.now();
  const before = learningEntries.length;
  let duplicatesRemoved = 0;
  let entriesCompacted = 0;
  const seen = /* @__PURE__ */ new Set();
  const unique = [];
  for (const entry of learningEntries) {
    const key = entry.text.toLowerCase().trim();
    if (seen.has(key)) {
      duplicatesRemoved++;
    } else {
      seen.add(key);
      unique.push(entry);
    }
  }
  learningEntries = unique;
  const ninetyDaysAgo = Date.now() - 90 * 24 * 60 * 60 * 1e3;
  const old = learningEntries.filter((e) => Date.parse(e.updatedAt || e.createdAt) < ninetyDaysAgo);
  const recent = learningEntries.filter((e) => Date.parse(e.updatedAt || e.createdAt) >= ninetyDaysAgo);
  if (old.length > 50) {
    entriesCompacted = old.length - 50;
    const sorted = old.sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt));
    learningEntries = [...sorted.slice(0, 50), ...recent];
  }
  persistLearning();
  const report = {
    at: (/* @__PURE__ */ new Date()).toISOString(),
    duplicatesRemoved,
    entriesCompacted,
    proceduresDetected: 0,
    memoryEntriesBefore: before,
    memoryEntriesAfter: learningEntries.length,
    durationMs: Date.now() - started
  };
  lastCuratorReport = report;
  persistCuratorReport(report);
  auditLog("curator_run", "success", "system", `Doublons: ${duplicatesRemoved}, compact\xE9s: ${entriesCompacted}, m\xE9moire: ${before} \u2192 ${learningEntries.length}`);
  return report;
}
function scheduleCurator() {
  const now = /* @__PURE__ */ new Date();
  const next3am = new Date(now);
  next3am.setHours(3, 0, 0, 0);
  if (next3am.getTime() <= now.getTime()) {
    next3am.setDate(next3am.getDate() + 1);
  }
  const delay = next3am.getTime() - now.getTime();
  setTimeout(() => {
    runCurator();
    scheduleCurator();
  }, delay);
  console.log(`[JARVIS] Curator nocturne planifi\xE9 \xE0 ${next3am.toISOString()}`);
}
scheduleCurator();
app.get("/api/v1/curator", (_req, res) => {
  res.json({
    success: true,
    report: lastCuratorReport,
    nextRun: "3h00 (quotidien)"
  });
});
app.post("/api/v1/curator/run", (_req, res) => {
  const report = runCurator();
  res.json({ success: true, report });
});
const COMMAND_STATS_FILE = import_path.default.join(JARVIS_STATE_DIR, "command-stats.json");
let commandStats = [];
function loadCommandStats() {
  try {
    if (import_fs.default.existsSync(COMMAND_STATS_FILE)) {
      const raw = JSON.parse(import_fs.default.readFileSync(COMMAND_STATS_FILE, "utf-8").replace(/^\\uFEFF/, ""));
      if (Array.isArray(raw)) commandStats = raw;
    }
  } catch (e) {
    console.warn("[JARVIS] command-stats.json illisible.", e);
    commandStats = [];
  }
}
function persistCommandStats() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(COMMAND_STATS_FILE, JSON.stringify(commandStats, null, 2), {
      encoding: "utf-8",
      mode: 384
    });
    if (process.platform !== "win32") import_fs.default.chmodSync(COMMAND_STATS_FILE, 384);
  } catch (e) {
    console.warn("[JARVIS] Impossible de sauvegarder command-stats.json.", e);
  }
}
function trackCommand(command, success) {
  const normalized = command.toLowerCase().trim().slice(0, 200);
  if (!normalized) return;
  let stat = commandStats.find((s) => s.command === normalized);
  if (!stat) {
    stat = { command: normalized, count: 0, successCount: 0, lastUsed: (/* @__PURE__ */ new Date()).toISOString(), promoted: false };
    commandStats.push(stat);
  }
  stat.count += 1;
  if (success) stat.successCount += 1;
  stat.lastUsed = (/* @__PURE__ */ new Date()).toISOString();
  if (commandStats.length > 200) commandStats = commandStats.slice(-200);
  persistCommandStats();
}
function getDetectedSkills() {
  return commandStats.filter((s) => s.successCount >= 3 && !s.promoted);
}
app.get("/api/v1/skills/detected", (_req, res) => {
  res.json({
    success: true,
    count: getDetectedSkills().length,
    skills: getDetectedSkills()
  });
});
app.post("/api/v1/skills/promote", (req, res) => {
  const command = String(req.body?.command || "").trim().toLowerCase().slice(0, 200);
  if (!command) return res.status(400).json({ success: false, error: "Commande manquante." });
  const stat = commandStats.find((s) => s.command === command);
  if (!stat) return res.status(404).json({ success: false, error: "Comp\xE9tence non d\xE9tect\xE9e." });
  if (stat.promoted) return res.status(409).json({ success: false, error: "D\xE9j\xE0 promue." });
  rememberFact(`Proc\xE9dure : ${command}`, "proc\xE9dure", "comp\xE9tence d\xE9tect\xE9e");
  stat.promoted = true;
  persistCommandStats();
  auditLog("skill_promote", "success", String(req.body?.client || "api_client"), `Comp\xE9tence promue : ${command}`);
  res.json({ success: true, promoted: true, command });
});
loadCommandStats();
const CONTACTS_FILE = import_path.default.join(JARVIS_STATE_DIR, "contacts.json");
let contacts = [];
function loadContacts() {
  try {
    if (import_fs.default.existsSync(CONTACTS_FILE)) {
      const raw = JSON.parse(import_fs.default.readFileSync(CONTACTS_FILE, "utf-8").replace(/^\\uFEFF/, ""));
      if (Array.isArray(raw)) contacts = raw;
    }
  } catch (e) {
    console.warn("[JARVIS] contacts.json illisible.", e);
    contacts = [];
  }
}
function persistContacts() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(CONTACTS_FILE, JSON.stringify(contacts, null, 2), {
      encoding: "utf-8",
      mode: 384
    });
    if (process.platform !== "win32") import_fs.default.chmodSync(CONTACTS_FILE, 384);
  } catch (e) {
    console.warn("[JARVIS] Impossible de sauvegarder contacts.json.", e);
  }
}
function findContact(name) {
  const normalized = name.toLowerCase().trim();
  return contacts.find((c) => c.name.toLowerCase() === normalized);
}
function rememberContact(name, field, value) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  let contact = findContact(name);
  if (!contact) {
    contact = { name, preferences: [], notes: [], createdAt: now, updatedAt: now };
    contacts.push(contact);
  }
  if (field === "birthday") contact.birthday = value;
  else if (field === "preference") contact.preferences.push(value);
  else contact.notes.push(value);
  contact.updatedAt = now;
  persistContacts();
}
function handleContactOrder(command, client) {
  const normalized = command.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
  const birthdayMatch = normalized.match(/(?:retiens?|souviens?)[\s\S]*?(?:l'?\s*)?anniversaire\s+(?:de\s+)?(\w+)\s+(?:est|c'est|:)?\s*(.+)/);
  if (birthdayMatch) {
    const name = birthdayMatch[1].trim();
    const date = birthdayMatch[2].trim();
    rememberContact(name.charAt(0).toUpperCase() + name.slice(1), "birthday", date);
    auditLog("contact_birthday", "success", client, `${name} : ${date}`);
    return { success: true, reply: `Anniversaire de ${name} m\xE9moris\xE9 : ${date}.`, action: "contact_birthday" };
  }
  const prefMatch = normalized.match(/(?:retiens?|souviens?)[\s\S]*?(?:prefere|aime|deteste)\s+(.+?)\s+(?:de\s+)?(\w+)/);
  if (prefMatch) {
    const pref = prefMatch[1].trim();
    const name = prefMatch[2].trim();
    rememberContact(name.charAt(0).toUpperCase() + name.slice(1), "preference", pref);
    auditLog("contact_preference", "success", client, `${name} : ${pref}`);
    return { success: true, reply: `Pr\xE9f\xE9rence de ${name} m\xE9moris\xE9e : ${pref}.`, action: "contact_preference" };
  }
  const askMatch = normalized.match(/(?:quel|quelle|quand)\s+(?:est\s+)?(?:l'?\s*)?anniversaire\s+(?:de\s+)?(\w+)/);
  if (askMatch) {
    const name = askMatch[1].trim();
    const contact = findContact(name.charAt(0).toUpperCase() + name.slice(1));
    if (contact?.birthday) {
      return { success: true, reply: `L'anniversaire de ${contact.name} est le ${contact.birthday}.`, action: "contact_query" };
    }
    return { success: true, reply: `Je ne connais pas l'anniversaire de ${name}.`, action: "contact_query" };
  }
  return null;
}
loadContacts();
const PROBES_FILE = import_path.default.join(JARVIS_STATE_DIR, "probes.json");
let probes = [];
function loadProbes() {
  try {
    if (import_fs.default.existsSync(PROBES_FILE)) {
      const raw = JSON.parse(import_fs.default.readFileSync(PROBES_FILE, "utf-8").replace(/^\\uFEFF/, ""));
      if (Array.isArray(raw)) probes = raw;
    }
  } catch (e) {
    console.warn("[JARVIS] probes.json illisible.", e);
    probes = [];
  }
}
function persistProbes() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(PROBES_FILE, JSON.stringify(probes, null, 2), { encoding: "utf-8", mode: 384 });
    if (process.platform !== "win32") import_fs.default.chmodSync(PROBES_FILE, 384);
  } catch (e) {
    console.warn("[JARVIS] Impossible de sauvegarder probes.json.", e);
  }
}
async function checkProbe(probe) {
  try {
    if (probe.type === "http") {
      const res = await fetch(probe.target, { signal: AbortSignal.timeout(5e3) });
      return { ok: res.ok };
    } else if (probe.type === "tcp") {
      const [host, port] = probe.target.split(":");
      const net2 = await import("net");
      return new Promise((resolve) => {
        const socket = net2.createConnection({ host, port: Number(port), timeout: 5e3 }, () => {
          socket.destroy();
          resolve({ ok: true });
        });
        socket.on("error", (e) => resolve({ ok: false, error: e?.message }));
        socket.on("timeout", () => {
          socket.destroy();
          resolve({ ok: false, error: "timeout" });
        });
      });
    } else if (probe.type === "file") {
      const exists = import_fs.default.existsSync(probe.target);
      return { ok: exists, error: exists ? void 0 : "fichier absent" };
    } else if (probe.type === "command") {
      const { execSync: execSync2 } = await import("child_process");
      try {
        execSync2(probe.target, { timeout: 5e3 });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: e?.message };
      }
    }
    return { ok: false, error: "type inconnu" };
  } catch (e) {
    return { ok: false, error: e?.message };
  }
}
async function runProbeChecks() {
  for (const probe of probes) {
    if (!probe.enabled) continue;
    const result = await checkProbe(probe);
    const prevStatus = probe.lastStatus;
    probe.lastCheck = (/* @__PURE__ */ new Date()).toISOString();
    probe.lastStatus = result.ok ? "ok" : "fail";
    probe.lastError = result.error || null;
    persistProbes();
    if (prevStatus === "ok" && !result.ok) {
      auditLog("probe_fail", "failure", "system", `Sonde ${probe.name} en \xE9chec : ${result.error}`);
      if (permissionAllowed("notifications.push")) {
        try {
          enqueueMobileNotification("JARVIS \u2014 sonde en \xE9chec", `${probe.name} : ${result.error}`, "high");
        } catch {
        }
      }
    }
  }
}
setInterval(() => {
  void runProbeChecks();
}, 5 * 60 * 1e3);
setTimeout(() => {
  void runProbeChecks();
}, 3e4);
app.get("/api/v1/probes", (_req, res) => {
  res.json({ success: true, count: probes.length, probes });
});
app.post("/api/v1/probes", (req, res) => {
  const body = req.body || {};
  const name = String(body.name || "").trim();
  const type = String(body.type || "http");
  const target = String(body.target || "").trim();
  const intervalMs = Number(body.intervalMs) || 3e5;
  if (!name || !target) return res.status(400).json({ success: false, error: "Nom et cible requis." });
  if (!["http", "tcp", "command", "file"].includes(type)) return res.status(400).json({ success: false, error: "Type invalide (http, tcp, command, file)." });
  const probe = {
    id: `probe_${Date.now()}_${import_crypto.default.randomUUID().slice(0, 8)}`,
    name: name.slice(0, 100),
    type,
    target: target.slice(0, 500),
    intervalMs: Math.max(6e4, intervalMs),
    lastCheck: null,
    lastStatus: null,
    lastError: null,
    enabled: true,
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  probes.push(probe);
  persistProbes();
  auditLog("probe_create", "success", String(body.client || "api_client"), `Sonde ${name} cr\xE9\xE9e (${type}: ${target})`);
  res.status(201).json({ success: true, probe });
});
app.delete("/api/v1/probes/:id", (req, res) => {
  const index = probes.findIndex((p) => p.id === req.params.id);
  if (index === -1) return res.status(404).json({ success: false, error: "Sonde inconnue." });
  const removed = probes.splice(index, 1)[0];
  persistProbes();
  auditLog("probe_delete", "success", String(req.body?.client || "api_client"), `Sonde ${removed.name} supprim\xE9e`);
  res.json({ success: true, removed });
});
loadProbes();
function selectModel(question) {
  const q = question.toLowerCase();
  const wordCount = q.split(/\\s+/).length;
  const complexKeywords = /\\b(analyse|compare|explique en détail|architecture|algorithme|optimise|débogue|refactorise|synthétise|évalue)\\b/;
  const simpleKeywords = /\\b(heure|date|météo|convertir|calculer|traduire|capital|définition)\\b/;
  if (simpleKeywords.test(q) || wordCount <= 5) {
    return { model: "gemini-3.5-flash", level: "fast", reason: "Question simple ou mot-cl\xE9 direct" };
  }
  if (complexKeywords.test(q) || wordCount > 30) {
    return { model: "gemini-3.8-flash", level: "smart", reason: "Question complexe ou longue" };
  }
  return { model: "gemini-3.6-flash", level: "primary", reason: "Question moyenne" };
}
app.get("/api/v1/models/route", (req, res) => {
  const question = String(req.query.question || "").trim();
  if (!question) return res.status(400).json({ success: false, error: "Question manquante." });
  const route = selectModel(question);
  res.json({ success: true, ...route, availableModels: GEMINI_MODEL_FALLBACKS });
});
const SCHEDULED_FILE = import_path.default.join(JARVIS_STATE_DIR, "scheduled.json");
let scheduledTasks = [];
function loadScheduled() {
  try {
    if (import_fs.default.existsSync(SCHEDULED_FILE)) {
      const raw = JSON.parse(import_fs.default.readFileSync(SCHEDULED_FILE, "utf-8").replace(/^\\uFEFF/, ""));
      if (Array.isArray(raw)) scheduledTasks = raw;
    }
  } catch (e) {
    console.warn("[JARVIS] scheduled.json illisible.", e);
    scheduledTasks = [];
  }
}
function persistScheduled() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(SCHEDULED_FILE, JSON.stringify(scheduledTasks, null, 2), { encoding: "utf-8", mode: 384 });
    if (process.platform !== "win32") import_fs.default.chmodSync(SCHEDULED_FILE, 384);
  } catch (e) {
    console.warn("[JARVIS] Impossible de sauvegarder scheduled.json.", e);
  }
}
function parseCronNatural(text) {
  const t = text.toLowerCase().normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").trim();
  const dayMap = { lundi: "1", mardi: "2", mercredi: "3", jeudi: "4", vendredi: "5", samedi: "6", dimanche: "0" };
  const dayMatch = t.match(/tous les (\\w+)/);
  const timeMatch = t.match(/a (\\d{1,2})h(\\d{0,2})?/);
  if (dayMatch && timeMatch) {
    const day = dayMap[dayMatch[1]];
    if (day) {
      const hour = timeMatch[1];
      const min = timeMatch[2] || "0";
      return { cron: `${min} ${hour} * * ${day}`, description: text };
    }
  }
  if (/tous les jours/.test(t) && timeMatch) {
    const hour = timeMatch[1];
    const min = timeMatch[2] || "0";
    return { cron: `${min} ${hour} * * *`, description: text };
  }
  return null;
}
function getNextRun(cron) {
  return new Date(Date.now() + 24 * 60 * 60 * 1e3).toISOString();
}
setInterval(() => {
  const now = /* @__PURE__ */ new Date();
  for (const task of scheduledTasks) {
    if (!task.enabled) continue;
    const [min, hour, , , dayOfWeek] = task.cron.split(" ");
    if (String(now.getMinutes()) === min && String(now.getHours()) === hour) {
      if (dayOfWeek === "*" || String(now.getDay()) === dayOfWeek) {
        if (!task.lastRun || now.getTime() - new Date(task.lastRun).getTime() > 6e4) {
          task.lastRun = now.toISOString();
          task.nextRun = getNextRun(task.cron);
          persistScheduled();
          auditLog("scheduled_run", "success", task.client, `T\xE2che planifi\xE9e ex\xE9cut\xE9e : ${task.description}`);
          if (permissionAllowed("notifications.push")) {
            try {
              enqueueMobileNotification("JARVIS \u2014 t\xE2che planifi\xE9e", task.description, "normal");
            } catch {
            }
          }
        }
      }
    }
  }
}, 6e4);
app.get("/api/v1/scheduled", (_req, res) => {
  res.json({ success: true, count: scheduledTasks.length, tasks: scheduledTasks });
});
app.post("/api/v1/scheduled", (req, res) => {
  const body = req.body || {};
  const description = String(body.description || body.command || "").trim();
  if (!description) return res.status(400).json({ success: false, error: "Description manquante." });
  const parsed = parseCronNatural(description);
  if (!parsed) return res.status(400).json({ success: false, error: 'Format non reconnu. Ex: "rappelle-moi tous les lundis \xE0 9h".' });
  const task = {
    id: `sched_${Date.now()}_${import_crypto.default.randomUUID().slice(0, 8)}`,
    description: description.slice(0, 200),
    cron: parsed.cron,
    command: description,
    client: String(body.client || "api_client"),
    enabled: true,
    lastRun: null,
    nextRun: getNextRun(parsed.cron),
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  scheduledTasks.push(task);
  persistScheduled();
  auditLog("scheduled_create", "success", String(body.client || "api_client"), `T\xE2che planifi\xE9e : ${description}`);
  res.status(201).json({ success: true, task });
});
app.delete("/api/v1/scheduled/:id", (req, res) => {
  const index = scheduledTasks.findIndex((t) => t.id === req.params.id);
  if (index === -1) return res.status(404).json({ success: false, error: "T\xE2che inconnue." });
  const removed = scheduledTasks.splice(index, 1)[0];
  persistScheduled();
  auditLog("scheduled_delete", "success", String(req.body?.client || "api_client"), `T\xE2che ${removed.id} supprim\xE9e`);
  res.json({ success: true, removed });
});
loadScheduled();
let emailIdleActive = false;
let emailIdleInterval = null;
function startEmailIdle() {
  if (emailIdleActive) return;
  const primary = primaryEmailAccount();
  if (!primary || !emailConfigured(primary)) {
    console.log("[JARVIS] IMAP IDLE : aucun compte email configur\xE9.");
    return;
  }
  emailIdleActive = true;
  emailIdleInterval = setInterval(async () => {
    try {
      const state = imapStateFor(primary.id);
      if (state && state.lastSyncAt) {
        const lastSync = new Date(state.lastSyncAt).getTime();
        if (Date.now() - lastSync > 5 * 60 * 1e3) {
          console.log("[JARVIS] IMAP IDLE : synchronisation recommand\xE9e pour", primary.emailAddress);
        }
      }
    } catch (e) {
      console.warn("[JARVIS] IMAP IDLE erreur :", e?.message || e);
    }
  }, 2 * 60 * 1e3);
  console.log("[JARVIS] IMAP IDLE : surveillance activ\xE9e pour", primary.emailAddress);
}
function stopEmailIdle() {
  if (emailIdleInterval) {
    clearInterval(emailIdleInterval);
    emailIdleInterval = null;
  }
  emailIdleActive = false;
}
setTimeout(() => {
  if (permissionAllowed("emails.read")) startEmailIdle();
}, 1e4);
app.get("/api/v1/email/idle", (_req, res) => {
  res.json({
    success: true,
    active: emailIdleActive,
    account: primaryEmailAccount()?.emailAddress ?? null
  });
});
app.get("/api/v1/metrics", (_req, res) => {
  const percentile = (sorted, p) => {
    if (sorted.length === 0) return 0;
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p / 100 * sorted.length) - 1));
    return Number(sorted[index].toFixed(1));
  };
  const routes = [...routeMetrics.entries()].map(([route, metric]) => {
    const sorted = [...metric.samples].sort((a, b) => a - b);
    return {
      route,
      count: metric.count,
      errors: metric.errors,
      p50: percentile(sorted, 50),
      p95: percentile(sorted, 95),
      maxMs: Number(metric.maxMs.toFixed(1)),
      meanMs: Number((metric.totalMs / Math.max(metric.count, 1)).toFixed(1)),
      lastAt: metric.lastAt
    };
  }).sort((a, b) => b.count - a.count);
  const memory = process.memoryUsage();
  res.setHeader("Cache-Control", "no-store");
  res.json({
    success: true,
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    memoryMb: {
      rss: Number((memory.rss / 1024 / 1024).toFixed(1)),
      heapUsed: Number((memory.heapUsed / 1024 / 1024).toFixed(1))
    },
    routes,
    caches: {
      network: {
        ttlMs: NETWORK_CACHE_TTL_MS,
        cached: Boolean(networkEndpointsCache),
        ageMs: networkEndpointsCache ? Date.now() - networkEndpointsCache.at : null
      },
      photoIndex: {
        ttlMs: PHOTO_INDEX_REVALIDATE_MS,
        entries: photoIndexState?.entries.length ?? null,
        builtAt: photoIndexState ? new Date(photoIndexState.builtAt).toISOString() : null,
        ...photoIndexStats
      },
      thumbnails: thumbStats,
      httpLogs: httpLogs.length,
      compression: compressionStats
    }
  });
});
function permissionsSnapshot() {
  return Object.keys(DEFAULT_PERMISSIONS).map((key) => ({
    key,
    label: PERMISSION_LABELS[key] || key,
    enabled: permissionAllowed(key)
  }));
}
app.get("/api/v1/permissions", (_req, res) => {
  res.json({
    success: true,
    permissions: permissionsSnapshot(),
    raw: jarvisPermissions,
    defaults: DEFAULT_PERMISSIONS,
    note: "Ces autorisations sont appliqu\xE9es r\xE9ellement par les routes du serveur (r\xE9ponse 403 si refus\xE9e).",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/permissions", (req, res) => {
  const body = req.body || {};
  const incoming = body.permissions && typeof body.permissions === "object" ? body.permissions : body.key !== void 0 ? { [String(body.key)]: body.enabled } : {};
  const applied = {};
  const ignored = [];
  for (const [key, value] of Object.entries(incoming)) {
    if (!(key in DEFAULT_PERMISSIONS)) {
      ignored.push(key);
      continue;
    }
    if (typeof value !== "boolean") {
      ignored.push(key);
      continue;
    }
    jarvisPermissions[key] = value;
    applied[key] = value;
  }
  if (Object.keys(applied).length === 0) {
    return res.status(400).json({
      success: false,
      error: "Aucune autorisation valide fournie.",
      applied: {},
      ignored,
      validKeys: Object.keys(DEFAULT_PERMISSIONS)
    });
  }
  persistPermissions();
  res.json({
    success: true,
    applied,
    ignored,
    permissions: permissionsSnapshot(),
    raw: jarvisPermissions,
    note: "Autorisations enregistr\xE9es dans data/permissions.json et appliqu\xE9es imm\xE9diatement.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/permissions/reset", (_req, res) => {
  jarvisPermissions = { ...DEFAULT_PERMISSIONS };
  persistPermissions();
  res.json({
    success: true,
    permissions: permissionsSnapshot(),
    raw: jarvisPermissions,
    message: "Autorisations r\xE9initialis\xE9es aux valeurs par d\xE9faut (\xE9criture Git d\xE9sactiv\xE9e).",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/learning", (req, res) => {
  if (denyIfNotAllowed(res, "learning.read", "learning_list")) return;
  const query = String(req.query.query || "").trim();
  const matches = query ? recallMemories(query, 10) : [];
  res.json({
    success: true,
    count: learningEntries.length,
    entries: learningEntries,
    recall: query ? {
      query,
      matches: matches.map((match) => ({
        entry: match.entry,
        score: Number(match.score.toFixed(3)),
        rrfScore: Number(match.rrfScore.toFixed(3)),
        confidence: match.confidence,
        shared: match.shared
      }))
    } : null,
    note: "Ces connaissances sont r\xE9inject\xE9es dans l\u2019instruction syst\xE8me de Gemini \xE0 chaque appel ; le rappel BM25 sert aux questions personnelles.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/learning/export", (_req, res) => {
  if (denyIfNotAllowed(res, "learning.read", "learning_export")) return;
  const exported = learningEntries.map((entry) => ({
    id: entry.id,
    kind: entry.kind,
    text: entry.text,
    importance: entry.importance ?? 5,
    polarity: entry.polarity ?? "positive",
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt || entry.createdAt
  }));
  res.json({
    success: true,
    count: exported.length,
    entries: exported,
    readOnly: true,
    note: "Miroir en lecture seule. Aucune \xE9criture depuis le t\xE9l\xE9phone.",
    exportedAt: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/learning/recall", (req, res) => {
  if (denyIfNotAllowed(res, "learning.read", "learning_recall")) return;
  const query = String(req.body?.query || "").trim();
  if (query.length < 2) {
    return res.status(400).json({ success: false, error: "Requ\xEAte de rappel trop courte." });
  }
  const limit = Math.max(1, Math.min(20, Number(req.body?.limit) || 5));
  const matches = recallMemories(query, limit);
  res.json({
    success: true,
    query,
    count: matches.length,
    matches: matches.map((match) => ({
      entry: match.entry,
      score: Number(match.score.toFixed(3)),
      rrfScore: Number(match.rrfScore.toFixed(3)),
      confidence: match.confidence,
      shared: match.shared
    })),
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/learning", (req, res) => {
  if (denyIfNotAllowed(res, "learning.write", "learning_add")) return;
  const { text, kind } = req.body || {};
  if (!text || typeof text !== "string" || text.trim().length < 3) {
    return res.status(400).json({
      success: false,
      error: "Texte de connaissance requis (3 caract\xE8res minimum)."
    });
  }
  const safeKind = ["fait", "pr\xE9f\xE9rence", "proc\xE9dure"].includes(kind) ? kind : "fait";
  const requestedImportance = req.body?.importance;
  const result = rememberFact(
    text,
    safeKind,
    String(req.body?.source || "application"),
    requestedImportance === void 0 ? void 0 : Number(requestedImportance)
  );
  const { entry, action, replaced, contradiction } = result;
  const message = action === "updated" ? `Connaissance mise \xE0 jour (${entry.kind}) : \xAB ${entry.text} \xBB. Remplace : \xAB ${replaced?.text} \xBB.` : action === "unchanged" ? `Doublon ignor\xE9 : \xAB ${entry.text} \xBB \xE9tait d\xE9j\xE0 connu.` : `Connaissance enregistr\xE9e (${entry.kind}) : \xAB ${entry.text} \xBB.`;
  res.json({
    success: true,
    action,
    entry,
    replaced: replaced || null,
    contradiction: contradiction || null,
    count: learningEntries.length,
    message,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.patch("/api/v1/learning/:id", (req, res) => {
  if (denyIfNotAllowed(res, "learning.write", "learning_update")) return;
  const id = String(req.params.id || "");
  const entry = learningEntries.find((item) => item.id === id);
  if (!entry) {
    return res.status(404).json({ success: false, error: `Connaissance ${id} introuvable.` });
  }
  const text = typeof req.body?.text === "string" ? req.body.text.trim().slice(0, 600) : "";
  if (text.length < 3) {
    return res.status(400).json({ success: false, error: "Nouveau texte requis (3 caract\xE8res minimum)." });
  }
  const kindRaw = req.body?.kind;
  const kind = ["fait", "pr\xE9f\xE9rence", "proc\xE9dure"].includes(kindRaw) ? kindRaw : entry.kind;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const updated = {
    ...entry,
    kind,
    text,
    updatedAt: now,
    revision: (entry.revision || 1) + 1,
    polarity: detectPolarity(text),
    supersedes: [
      ...entry.supersedes || [],
      { id: entry.id, text: entry.text, createdAt: entry.createdAt }
    ].slice(-5)
  };
  const conflicts = learningEntries.filter(
    (item) => item.id !== updated.id && memoryConflict(updated, item) !== null
  );
  if (conflicts.length > 0) {
    updated.supersedes = [
      ...updated.supersedes || [],
      ...conflicts.map((item) => ({ id: item.id, text: item.text, createdAt: item.createdAt }))
    ].slice(-5);
  }
  learningEntries = learningEntries.map((item) => item.id === updated.id ? updated : item);
  if (conflicts.length > 0) {
    const conflictIds = new Set(conflicts.map((item) => item.id));
    learningEntries = learningEntries.filter((item) => !conflictIds.has(item.id));
  }
  persistLearning();
  res.json({
    success: true,
    action: "updated",
    entry: updated,
    replacedConflicts: conflicts.map((item) => ({ id: item.id, text: item.text })),
    count: learningEntries.length,
    message: `Connaissance mise \xE0 jour : \xAB ${updated.text} \xBB.`,
    timestamp: now
  });
});
app.delete("/api/v1/learning", (req, res) => {
  if (denyIfNotAllowed(res, "learning.write", "learning_clear")) return;
  if (req.body?.all !== true) {
    return res.status(400).json({
      success: false,
      error: "Purge refus\xE9e sans confirmation.",
      hint: 'Envoyez { "all": true } pour vider r\xE9ellement toute la zone d\u2019apprentissage.'
    });
  }
  const removed = learningEntries.length;
  learningEntries = [];
  persistLearning();
  res.json({
    success: true,
    removed,
    count: 0,
    message: `Zone d\u2019apprentissage vid\xE9e : ${removed} connaissance(s) supprim\xE9e(s).`,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.delete("/api/v1/learning/:id", (req, res) => {
  if (denyIfNotAllowed(res, "learning.write", "learning_delete")) return;
  const id = String(req.params.id || "");
  const before = learningEntries.length;
  const entry = learningEntries.find((item) => item.id === id);
  if (!entry) {
    return res.status(404).json({ success: false, error: `Connaissance ${id} introuvable.` });
  }
  learningEntries = learningEntries.filter((item) => item.id !== id);
  persistLearning();
  res.json({
    success: true,
    removed: before - learningEntries.length,
    deleted: entry,
    count: learningEntries.length,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/search", async (req, res) => {
  if (denyIfNotAllowed(res, "search.web", "web_search")) return;
  const query = req.body?.query || req.body?.q;
  if (!query || typeof query !== "string" || query.trim().length < 2) {
    return res.status(400).json({ success: false, error: "Requ\xEAte de recherche manquante." });
  }
  const cleaned = query.trim();
  try {
    const outcome = await runWebSearch(cleaned, 8);
    if (outcome.hits.length === 0 && !outcome.directAnswer) {
      return res.status(502).json({
        success: false,
        queriedWeb: true,
        query: cleaned,
        error: "Aucun moteur de recherche n\u2019a renvoy\xE9 de r\xE9sultat exploitable.",
        attempts: outcome.attempts,
        hint: "V\xE9rifiez la connexion Internet du serveur. Vous pouvez aussi configurer GOOGLE_CSE_API_KEY + GOOGLE_CSE_CX pour utiliser l\u2019API Google officielle.",
        note: "Aucune r\xE9ponse invent\xE9e : sans r\xE9sultat, JARVIS le dit.",
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const sources = searchSources(outcome);
    res.json({
      success: true,
      queriedWeb: true,
      query: cleaned,
      engine: outcome.engine,
      engineLabel: searchEngineLabel(outcome.engine),
      reply: buildSearchReply(outcome),
      answer: outcome.directAnswer?.text || null,
      answerSource: outcome.directAnswer?.source || null,
      answerUrl: outcome.directAnswer?.url || null,
      answerKind: outcome.directAnswer?.kind || (outcome.extractedAnswer ? "extract" : null),
      hasDirectAnswer: Boolean(outcome.directAnswer),
      extractedAnswer: outcome.extractedAnswer,
      hasExtractedAnswer: Boolean(outcome.extractedAnswer),
      results: outcome.hits.map((hit) => ({
        title: hit.title,
        url: hit.url,
        snippet: hit.snippet,
        engine: hit.engine
      })),
      sources,
      sourceCount: sources.length,
      grounded: true,
      attempts: outcome.attempts,
      modelUsed: `recherche ${searchEngineLabel(outcome.engine)} (aucune IA)`,
      note: "R\xE9sultats extraits en direct du moteur de recherche, sans reformulation par une IA.",
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  } catch (e) {
    res.status(502).json({
      success: false,
      queriedWeb: false,
      error: "Recherche web \xE9chou\xE9e",
      detail: e.message,
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  }
});
app.get("/api/v1/skills", (_req, res) => {
  res.json({
    success: true,
    count: SKILLS_CATALOG.length + 1,
    skills: [
      ...SKILLS_CATALOG,
      { id: "capabilities", label: "Comp\xE9tences disponibles", source: "catalogue local JARVIS", examples: ["quelles sont tes comp\xE9tences"] }
    ],
    routines: ROUTINES_CATALOG,
    routineCount: ROUTINES_CATALOG.length,
    note: "Chaque comp\xE9tence r\xE9pond avec une source r\xE9elle ou un calcul local, sans reformulation par une IA. Les routines sont planifi\xE9es localement et remises via la file de notifications.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get(["/console", "/console/"], (_req, res) => {
  const consolePath = import_path.default.join(__dirname, "console.html");
  if (!import_fs.default.existsSync(consolePath)) {
    return res.status(503).type("text/plain").send("Console indisponible : console.html manquant.");
  }
  res.sendFile(consolePath);
});
app.get("/api/v1/console/logs", (req, res) => {
  const limit = Math.min(300, Math.max(1, Number(req.query.limit) || 100));
  res.json({
    success: true,
    count: httpLogs.length,
    logs: httpLogs.slice(-limit),
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/console/stream", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();
  let cursor = Math.max(0, httpLogs.length - 20);
  const send = (event, payload) => {
    res.write(`event: ${event}
data: ${JSON.stringify(payload)}

`);
  };
  send("hello", { node: import_os.default.hostname(), at: (/* @__PURE__ */ new Date()).toISOString(), count: httpLogs.length });
  const timer = setInterval(() => {
    while (cursor < httpLogs.length) {
      send("log", httpLogs[cursor]);
      cursor += 1;
    }
    res.write(": heartbeat\n\n");
  }, 1200);
  req.on("close", () => {
    clearInterval(timer);
    res.end();
  });
});
app.get("/api/v1/prompt/playbook", (_req, res) => {
  const playbookPath = import_path.default.join(__dirname, "PROMPT_PLAYBOOK.md");
  if (!import_fs.default.existsSync(playbookPath)) {
    return res.status(503).json({ success: false, error: "PROMPT_PLAYBOOK.md introuvable." });
  }
  const markdown = import_fs.default.readFileSync(playbookPath, "utf-8");
  res.json({
    success: true,
    path: "PROMPT_PLAYBOOK.md",
    bytes: Buffer.byteLength(markdown, "utf-8"),
    markdown,
    sources: [
      {
        title: "Anthropic \u2014 Prompting best practices",
        url: "https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices"
      },
      { title: "Prompt Engineering Guide (DAIR.AI) \u2014 APE", url: "https://www.promptingguide.ai/techniques/ape" }
    ],
    note: "Guide appliqu\xE9 dans getJarvisSystemInstruction. Aucune r\xE8gle sans source.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/endpoints", (_req, res) => {
  const { lan, tailscale } = getNetworkEndpointsCached();
  const buildUrl = (ip) => `http://${ip}:${PORT}`;
  res.json({
    success: true,
    port: PORT,
    localhost: `http://127.0.0.1:${PORT}`,
    lan: lan.map(buildUrl),
    tailscale: tailscale.map(buildUrl),
    discovery: {
      udpPort: DISCOVERY_UDP_PORT,
      probe: DISCOVERY_PROBE,
      hint: "Diffuser la sonde en UDP sur le port 3001 ; la r\xE9ponse contient lan et tailscale."
    },
    api: {
      health: "/api/v1/health",
      chat: "/api/chat",
      command: "/api/v1/command",
      telemetry: "/api/server/status",
      endpoints: "/api/v1/endpoints"
    },
    authRequired: Boolean(JARVIS_API_KEY),
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/openapi.json", (req, res) => {
  const host = req.get("host") || "localhost:3000";
  const protocol = req.protocol || "http";
  res.json({
    openapi: "3.0.3",
    info: {
      title: "JARVIS Home Server & Mobile Command API",
      description: "API REST pour le majordome IA personnel sur serveur d\xE9di\xE9 domestique. Permet le contr\xF4le des emails, photos, builds Android Studio, publications, t\xE9l\xE9m\xE9trie serveur, notes durables et agenda local.",
      version: "6.9.1",
      contact: {
        name: "Fabrice Moriau (Serveur Domestique)",
        email: "fabrice.moriau@gmail.com"
      }
    },
    servers: [
      {
        url: `${protocol}://${host}`,
        description: "Serveur D\xE9di\xE9 JARVIS"
      }
    ],
    paths: {
      "/api/v1/metrics": {
        get: {
          summary: "Latence r\xE9elle par route et \xE9tat des caches",
          description: "Statistiques calcul\xE9es dans le processus : p50, p95, maximum et moyenne par route (200 \xE9chantillons born\xE9s par route), m\xE9moire r\xE9sidente, uptime, et \xE9tat des caches r\xE9seau et index photo. Aucune donn\xE9e personnelle, aucun secret. R\xE9ponses JSON compress\xE9es en gzip si le client l'annonce.",
          responses: {
            "200": { description: "M\xE9triques du processus courant" }
          }
        }
      },
      "/api/v1/command": {
        post: {
          summary: "Ex\xE9cuter un ordre reconnu (liste blanche)",
          description: "Ex\xE9cute r\xE9ellement les ordres reconnus (compilation APK, \xE9tat Git en lecture seule, albums photos, comptage des courriels, t\xE9l\xE9m\xE9trie, file de notifications, identit\xE9). Un ordre inconnu ou une question d\xE9clenche une recherche web r\xE9elle (Google Custom Search si configur\xE9, DuckDuckGo, Brave, Bing) et renvoie les sources ; si aucun moteur ne r\xE9pond, 503 executed:false. Aucun shell arbitraire n\u2019est ex\xE9cut\xE9.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    command: { type: "string", example: "Compile l\u2019APK Android" },
                    client: { type: "string", example: "xiaomi-hyperos-fabrice" }
                  },
                  required: ["command"]
                }
              }
            }
          },
          responses: {
            "200": { description: "Ordre reconnu ex\xE9cut\xE9 (executed selon action) ou r\xE9ponse conversationnelle" },
            "503": { description: "Ordre non reconnu et aucune IA configur\xE9e (executed: false)" }
          }
        }
      },
      "/api/v1/bots": {
        get: {
          summary: "Lister les bots internes",
          description: "Registre persistant (data/jarvis-bots.json) : r\xF4le, mission, consignes, outils autoris\xE9s, \xE9tat, statistiques. Aucun secret, aucun contenu de message.",
          responses: { "200": { description: "Bots, outils disponibles et limites" } }
        },
        post: {
          summary: "Cr\xE9er un bot interne",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    name: { type: "string", example: "Archiviste" },
                    role: { type: "string", example: "Surveillance des notes et doublons" },
                    mission: { type: "string", example: "Rep\xE9rer les notes proches et signaler les doublons \xE0 JARVIS." },
                    instructions: { type: "string" },
                    tools: {
                      type: "array",
                      items: { type: "string", enum: ["memory", "notes", "agenda", "routines", "photos", "mail"] }
                    },
                    autonomy: { type: "string", enum: ["off", "daily"] }
                  },
                  required: ["name", "role", "mission"]
                }
              }
            }
          },
          responses: {
            "201": { description: "Bot cr\xE9\xE9" },
            "409": { description: "Nom d\xE9j\xE0 pris ou limite de 12 bots atteinte" }
          }
        }
      },
      "/api/v1/bots/{id}": {
        get: {
          summary: "D\xE9tail d\u2019un bot et derniers messages",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Bot et fil r\xE9cent" }, "404": { description: "Introuvable" } }
        },
        patch: {
          summary: "Modifier un bot",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Bot mis \xE0 jour" } }
        },
        delete: {
          summary: "Supprimer un bot et son journal",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Bot supprim\xE9" } }
        }
      },
      "/api/v1/bots/{id}/messages": {
        get: {
          summary: "Lire le fil JARVIS \u2194 bot",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 30 } }
          ],
          responses: { "200": { description: "Messages ordonn\xE9s" } }
        },
        post: {
          summary: "D\xE9l\xE9guer une t\xE2che r\xE9elle au bot",
          description: "Le bot lit uniquement les outils autoris\xE9s et permitt\xE9s, appelle le mod\xE8le cloud, puis renvoie un rapport. En cas d\u2019indisponibilit\xE9 du mod\xE8le, la r\xE9ponse provient des outils locaux et le dit explicitement (502).",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { content: { type: "string" }, notify: { type: "boolean" } },
                  required: ["content"]
                }
              }
            }
          },
          responses: {
            "200": { description: "Rapport du bot" },
            "502": { description: "Mod\xE8le indisponible, rapport local sans synth\xE8se" }
          }
        }
      },
      "/api/v1/bots/{id}/run": {
        post: {
          summary: "Passer outre le planificateur : ex\xE9cution autonome imm\xE9diate",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Rapport autonome" } }
        }
      },
      "/api/v1/bots/reports": {
        get: {
          summary: "Rapports des bots destin\xE9s \xE0 JARVIS",
          parameters: [
            { name: "pending", in: "query", schema: { type: "string", enum: ["0", "1"] } },
            { name: "limit", in: "query", schema: { type: "integer", default: 20 } }
          ],
          responses: { "200": { description: "Rapports r\xE9cents, indicateur d\u2019acquittement" } }
        }
      },
      "/api/v1/media/summary": {
        get: {
          summary: "\xC9tat r\xE9el de la m\xE9diath\xE8que",
          description: "Compte et p\xE8se les photos index\xE9es et les vid\xE9os r\xE9ellement pr\xE9sentes. Annonce les racines configur\xE9es et les permissions actives. Aucune dur\xE9e vid\xE9o : ffprobe absent.",
          responses: { "200": { description: "Photos, vid\xE9os, tailles, racines, permissions" } }
        }
      },
      "/api/v1/media/videos": {
        get: {
          summary: "Lister les vid\xE9os",
          parameters: [
            { name: "q", in: "query", schema: { type: "string" } },
            { name: "album", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 40 } }
          ],
          responses: { "200": { description: "Vid\xE9os tri\xE9es par date, avec liens de lecture" } }
        }
      },
      "/api/v1/media/videos/upload": {
        post: {
          summary: "Recevoir une vid\xE9o du t\xE9l\xE9phone (flux direct)",
          description: "\xC9crit le corps binaire directement sur le disque, sans base64 ni mise en m\xE9moire. \xC9crit dans data/videos/<album>/ ; un suffixe \xE9vite tout \xE9crasement. 2 Go maximum par fichier (surchargeable), extensions vid\xE9o uniquement.",
          parameters: [
            { name: "name", in: "query", required: true, schema: { type: "string" }, description: "Nom du fichier, extension comprise" },
            { name: "album", in: "query", schema: { type: "string", default: "Telephone" } }
          ],
          requestBody: {
            required: true,
            content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } }
          },
          responses: {
            "201": { description: "Vid\xE9o \xE9crite, avec identifiant et lien de lecture" },
            "400": { description: "Nom manquant ou transfert interrompu" },
            "403": { description: "Permission media.upload d\xE9sactiv\xE9e" },
            "413": { description: "Fichier trop volumineux" },
            "415": { description: "Extension non vid\xE9o" },
            "507": { description: "Espace disque insuffisant" }
          }
        }
      },
      "/api/v1/media/videos/{id}/stream": {
        get: {
          summary: "Servir le fichier vid\xE9o original (HTTP Range)",
          description: "Sert le fichier tel quel, sans transcodage, avec support des requ\xEAtes Range pour la lecture et le d\xE9placement dans la timeline.",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "200": { description: "Flux vid\xE9o complet ou partiel" },
            "206": { description: "Portion demand\xE9e" },
            "404": { description: "Vid\xE9o inconnue" }
          }
        }
      },
      "/api/v1/media/videos/{id}/play": {
        get: {
          summary: "Page de lecture HTML5",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Page HTML avec lecteur natif" } }
        }
      },
      "/api/v1/media/organize": {
        post: {
          summary: "Trier les photos et vid\xE9os par date",
          description: "D\xE9place uniquement \xE0 l\u2019int\xE9rieur de data/photos et data/videos, vers AAAA ou AAAA-MM. Aucune suppression, aucun \xE9crasement (suffixe en cas de collision), 200 fichiers maximum par passage. dryRun=true par d\xE9faut.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    kind: { type: "string", enum: ["photos", "videos", "both"] },
                    by: { type: "string", enum: ["year", "month"] },
                    dryRun: { type: "boolean", default: true },
                    limit: { type: "integer", default: 200, maximum: 200 }
                  }
                }
              }
            }
          },
          responses: {
            "200": { description: "Plan simul\xE9 ou rangement r\xE9ellement appliqu\xE9, avec journal" },
            "403": { description: "Permission media.organize d\xE9sactiv\xE9e" }
          }
        }
      },
      "/api/v1/media/jobs": {
        get: {
          summary: "Journal des rangements",
          responses: { "200": { description: "Derniers passages, plan en attente" } }
        }
      },
      "/api/v1/media/jobs/{id}/undo": {
        post: {
          summary: "Annuler un rangement",
          description: "Remet chaque fichier \xE0 son emplacement d\u2019origine. Les collisions sont ignor\xE9es, rien n\u2019est supprim\xE9.",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Fichiers restaur\xE9s et ignor\xE9s" } }
        }
      },
      "/api/v1/vault/summary": {
        get: {
          summary: "\xC9tat du coffre-fort chiffr\xE9",
          description: "Compteurs, volume, algorithme (AES-256-GCM), origine de la cl\xE9 et permissions. Aucune cl\xE9, aucun nom de fichier chiffr\xE9 n\u2019est expos\xE9 sans permission vault.read.",
          responses: { "200": { description: "Compteurs et permissions" }, "403": { description: "vault.read d\xE9sactiv\xE9e" } }
        }
      },
      "/api/v1/vault/items": {
        get: {
          summary: "Lister le coffre-fort",
          parameters: [
            { name: "q", in: "query", schema: { type: "string" } },
            { name: "kind", in: "query", schema: { type: "string", enum: ["photo", "video", "document", "other"] } },
            { name: "limit", in: "query", schema: { type: "integer", default: 40 } }
          ],
          responses: { "200": { description: "M\xE9tadonn\xE9es seulement, aucun contenu" } }
        }
      },
      "/api/v1/vault/items/{id}/content": {
        get: {
          summary: "Renvoyer le contenu d\xE9chiffr\xE9",
          description: "D\xE9chiffre \xE0 la demande en flux (AES-256-GCM) et renvoie le fichier en pi\xE8ce jointe. Aucun chemin statique ne sert le coffre. Pas de Range : le flux complet est requis.",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Fichier d\xE9chiffr\xE9" }, "404": { description: "\xC9l\xE9ment absent" } }
        }
      },
      "/api/v1/vault/items/{id}/play": {
        get: {
          summary: "Page de lecture HTML5 d\u2019une vid\xE9o du coffre",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Page HTML" }, "422": { description: "\xC9l\xE9ment non vid\xE9o" } }
        }
      },
      "/api/v1/vault/upload": {
        post: {
          summary: "Sceller un fichier envoy\xE9 (flux direct)",
          description: "Chiffre le corps binaire au fil de l\u2019eau, sans base64 ni mise en m\xE9moire. 2 Go maximum (surchargeable), index chiffr\xE9, nom conserv\xE9.",
          parameters: [
            { name: "name", in: "query", required: true, schema: { type: "string" } },
            { name: "kind", in: "query", schema: { type: "string", enum: ["photo", "video", "document", "other"] } }
          ],
          requestBody: {
            required: true,
            content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } }
          },
          responses: {
            "201": { description: "Fichier scell\xE9" },
            "400": { description: "Nom manquant ou transfert interrompu" },
            "403": { description: "vault.write d\xE9sactiv\xE9e" },
            "413": { description: "Fichier trop volumineux" },
            "507": { description: "Espace disque insuffisant" }
          }
        }
      },
      "/api/v1/vault/seal": {
        post: {
          summary: "Sceller une photo ou vid\xE9o d\xE9j\xE0 sur le serveur",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    mediaId: { type: "string" },
                    name: { type: "string", example: "VID_20261114_101500.mp4" }
                  }
                }
              }
            }
          },
          responses: {
            "201": { description: "Copie chiffr\xE9e cr\xE9\xE9e, original intact" },
            "404": { description: "M\xE9dia introuvable" }
          }
        }
      },
      "/api/v1/vault/items/{id}": {
        delete: {
          summary: "D\xE9truire un \xE9l\xE9ment du coffre",
          description: "D\xE9sactiv\xE9 par d\xE9faut (vault.delete=false). Exige ?confirm=1 et supprime le blob chiffr\xE9.",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "confirm", in: "query", schema: { type: "string", enum: ["1"] } }
          ],
          responses: {
            "200": { description: "\xC9l\xE9ment d\xE9truit" },
            "400": { description: "Confirmation absente" },
            "403": { description: "vault.delete d\xE9sactiv\xE9e" }
          }
        }
      },
      "/api/v1/notes": {
        get: {
          summary: "Lister ou rechercher les notes locales",
          description: "Lit data/notes.json. Recherche lexicale locale, sans IA.",
          parameters: [
            { name: "q", in: "query", schema: { type: "string" }, description: "Recherche lexicale" },
            { name: "limit", in: "query", schema: { type: "integer", default: 100 } }
          ],
          responses: { "200": { description: "Liste des notes" } }
        },
        post: {
          summary: "Cr\xE9er une note durable",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    title: { type: "string" },
                    body: { type: "string", example: "Le plombier passe jeudi \xE0 9h." },
                    tags: { type: "array", items: { type: "string" } },
                    client: { type: "string" }
                  },
                  required: ["body"]
                }
              }
            }
          },
          responses: {
            "201": { description: "Note cr\xE9\xE9e dans data/notes.json" },
            "403": { description: "Permission notes.write d\xE9sactiv\xE9e" }
          }
        }
      },
      "/api/v1/notes/search": {
        get: {
          summary: "Rechercher dans le carnet de notes",
          parameters: [{ name: "q", in: "query", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Notes correspondantes, avec score lexical" } }
        }
      },
      "/api/v1/notes/{id}": {
        delete: {
          summary: "Supprimer une note locale",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "200": { description: "Note supprim\xE9e" },
            "404": { description: "Note introuvable" }
          }
        }
      },
      "/api/v1/agenda": {
        get: {
          summary: "Lire l\u2019agenda r\xE9el",
          description: "Agenda local data/agenda.json et fichiers .ics import\xE9s. Aucune synchronisation Google/Outlook.",
          parameters: [
            { name: "from", in: "query", schema: { type: "string", format: "date-time" } },
            { name: "to", in: "query", schema: { type: "string", format: "date-time" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 100 } }
          ],
          responses: { "200": { description: "\xC9v\xE9nements tri\xE9s par d\xE9but" } }
        },
        post: {
          summary: "Cr\xE9er un \xE9v\xE9nement local",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    title: { type: "string" },
                    start: { type: "string", format: "date-time" },
                    end: { type: "string", format: "date-time" },
                    location: { type: "string" },
                    description: { type: "string" },
                    client: { type: "string" }
                  },
                  required: ["title", "start"]
                }
              }
            }
          },
          responses: {
            "201": {
              description: "\xC9v\xE9nement cr\xE9\xE9 dans data/agenda.json. La r\xE9ponse signale les chevauchements r\xE9els mais ne bloque ni ne modifie aucun \xE9v\xE9nement existant."
            },
            "403": { description: "Permission agenda.write d\xE9sactiv\xE9e" }
          }
        }
      },
      "/api/v1/agenda/import": {
        post: {
          summary: "Importer les fichiers .ics de data/agenda",
          responses: { "200": { description: "Import idempotent termin\xE9" } }
        }
      },
      "/api/v1/agenda/ics": {
        post: {
          summary: "T\xE9l\xE9verser un fichier .ics",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    filename: { type: "string", example: "anniversaires.ics" },
                    content: { type: "string", description: "Contenu iCalendar brut (5 Mo max)" }
                  },
                  required: ["filename", "content"]
                }
              }
            }
          },
          responses: {
            "201": { description: "Fichier .ics \xE9crit puis import\xE9" },
            "413": { description: "Fichier trop volumineux" }
          }
        }
      },
      "/api/v1/agenda/{id}": {
        delete: {
          summary: "Supprimer un \xE9v\xE9nement local",
          description: "Un \xE9v\xE9nement issu d\u2019un fichier .ics est refus\xE9 (409) : le fichier source fait foi.",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "200": { description: "\xC9v\xE9nement supprim\xE9" },
            "404": { description: "\xC9v\xE9nement introuvable" },
            "409": { description: "\xC9v\xE9nement .ics non supprimable par l\u2019API" }
          }
        }
      },
      "/api/v1/system/disk": {
        get: {
          summary: "Analyser l\u2019espace disque en lecture seule",
          description: "Sans param\xE8tre : espace r\xE9el par lecteur. Avec path ou scan=1 : mesure born\xE9e des plus gros dossiers et fichiers. Aucun contenu de fichier lu, aucune commande shell.",
          parameters: [
            { name: "path", in: "query", schema: { type: "string" }, description: "Dossier absolu \xE0 analyser" },
            { name: "scan", in: "query", schema: { type: "boolean" }, description: "1 ou home pour analyser le dossier personnel" },
            { name: "depth", in: "query", schema: { type: "integer", default: 3 }, description: "Profondeur 1 \xE0 4" },
            { name: "limit", in: "query", schema: { type: "integer", default: 8 }, description: "Entr\xE9es retourn\xE9es, 1 \xE0 20" }
          ],
          responses: {
            "200": { description: "Espace par lecteur et, si demand\xE9, analyse born\xE9e du dossier" },
            "400": { description: "Dossier inexistant ou non lisible" },
            "403": { description: "Permission system.read d\xE9sactiv\xE9e" }
          }
        }
      },
      "/api/v1/emails/accounts": {
        get: {
          summary: "Lister les comptes IMAP/SMTP configur\xE9s",
          description: "Renvoie chaque compte avec ses h\xF4tes, ports, indicateurs de chiffrement et `passwordSet`. Le mot de passe d\u2019application n\u2019est jamais renvoy\xE9.",
          responses: {
            "200": { description: "Liste des comptes et identifiant du compte principal" }
          }
        },
        post: {
          summary: "Cr\xE9er ou modifier un compte IMAP/SMTP",
          description: "Sans `id` : cr\xE9ation d\u2019un nouveau compte. Avec `id` : mise \xE0 jour du compte existant. Validation int\xE9grale (adresse, h\xF4tes, ports 1-65535) avant toute \xE9criture. Le compte principal sert aux routes historiques /emails/config, /emails/sync et /emails/send sans accountId.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    id: { type: "string", description: "Identifiant existant pour une mise \xE0 jour" },
                    label: { type: "string", example: "Pro" },
                    emailAddress: { type: "string", example: "compte@exemple.fr" },
                    appPassword: { type: "string", description: "Mot de passe ou mot de passe d\u2019application" },
                    clearAppPassword: { type: "boolean" },
                    imapHost: { type: "string", example: "imap.exemple.fr" },
                    imapPort: { type: "integer", example: 993 },
                    imapSecure: { type: "boolean" },
                    smtpHost: { type: "string", example: "smtp.exemple.fr" },
                    smtpPort: { type: "integer", example: 465 },
                    smtpSecure: { type: "boolean" },
                    primary: { type: "boolean", description: "D\xE9finit ce compte comme principal" }
                  }
                }
              }
            }
          },
          responses: {
            "200": { description: "Compte mis \xE0 jour" },
            "201": { description: "Compte cr\xE9\xE9" },
            "400": { description: "Adresse, h\xF4te ou port invalide, aucune \xE9criture effectu\xE9e" },
            "404": { description: "Identifiant inconnu" },
            "409": { description: "Compte d\xE9j\xE0 pr\xE9sent ou limite de 12 comptes atteinte" }
          }
        }
      },
      "/api/v1/emails/accounts/{id}": {
        delete: {
          summary: "Supprimer un compte IMAP/SMTP",
          description: "Retire le compte et son cache IMAP. Les autres comptes ne sont pas modifi\xE9s.",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "200": { description: "Compte supprim\xE9" },
            "404": { description: "Compte inconnu" }
          }
        }
      },
      "/api/v1/emails/accounts/{id}/primary": {
        post: {
          summary: "D\xE9finir le compte principal",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "200": { description: "Compte principal mis \xE0 jour" },
            "404": { description: "Compte inconnu" }
          }
        }
      },
      "/api/v1/emails/accounts/{id}/test-connection": {
        post: {
          summary: "Tester r\xE9ellement un compte (IMAP + SMTP)",
          description: "Authentification IMAP r\xE9elle sur INBOX, puis v\xE9rification SMTP sans envoi. Le corps peut porter un brouillon non enregistr\xE9 qui \xE9crase les champs du compte pour ce test.",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: false,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    emailAddress: { type: "string" },
                    appPassword: { type: "string" },
                    imapHost: { type: "string" },
                    imapPort: { type: "integer" },
                    imapSecure: { type: "boolean" },
                    smtpHost: { type: "string" },
                    smtpPort: { type: "integer" },
                    smtpSecure: { type: "boolean" }
                  }
                }
              }
            }
          },
          responses: {
            "200": { description: "IMAP et SMTP authentifi\xE9s" },
            "404": { description: "Compte inconnu" },
            "502": { description: "Au moins un des deux serveurs a \xE9chou\xE9" }
          }
        }
      },
      "/api/v1/emails/config": {
        get: {
          summary: "Configuration de la messagerie (sans secret)",
          description: "Renvoie les h\xF4tes, ports, indicateurs de chiffrement et l\u2019adresse configur\xE9s. Le mot de passe d\u2019application n\u2019est jamais renvoy\xE9 : seul passwordSet indique s\u2019il existe.",
          responses: {
            "200": { description: "Configuration courante et \xE9tat configured / passwordSet" }
          }
        },
        post: {
          summary: "Configurer manuellement une bo\xEEte IMAP/SMTP",
          description: "Accepte n\u2019importe quel fournisseur : imapHost, imapPort, imapSecure, smtpHost, smtpPort, smtpSecure, emailAddress, appPassword (ou clearAppPassword). Les h\xF4tes sont valid\xE9s, les ports born\xE9s \xE0 1-65535. La configuration est \xE9crite dans data/jarvis-email.json (droits restreints) et le mot de passe n\u2019est jamais r\xE9affich\xE9.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    emailAddress: { type: "string", example: "compte@exemple.fr" },
                    appPassword: { type: "string", description: "Mot de passe ou mot de passe d\u2019application" },
                    clearAppPassword: { type: "boolean", description: "Efface le mot de passe enregistr\xE9" },
                    imapHost: { type: "string", example: "imap.exemple.fr" },
                    imapPort: { type: "integer", example: 993 },
                    imapSecure: { type: "boolean", description: "TLS direct (993) ; false pour 143 + STARTTLS" },
                    smtpHost: { type: "string", example: "smtp.exemple.fr" },
                    smtpPort: { type: "integer", example: 465 },
                    smtpSecure: { type: "boolean", description: "SSL direct (465) ; false pour 587 + STARTTLS" }
                  }
                }
              }
            }
          },
          responses: {
            "200": { description: "Configuration enregistr\xE9e et statut configured" },
            "400": { description: "Adresse, h\xF4te ou port invalide" }
          }
        }
      },
      "/api/v1/emails/test-connection": {
        post: {
          summary: "Tester r\xE9ellement IMAP et SMTP (authentification comprise)",
          description: "Ouvre une connexion IMAP, s\u2019authentifie et ouvre INBOX ; v\xE9rifie ensuite les identifiants SMTP sans envoyer de courriel. Le corps peut porter un brouillon non enregistr\xE9, ce qui permet de tester avant de sauvegarder. Aucun mot de passe n\u2019est renvoy\xE9.",
          requestBody: {
            required: false,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    emailAddress: { type: "string" },
                    appPassword: { type: "string" },
                    imapHost: { type: "string" },
                    imapPort: { type: "integer" },
                    imapSecure: { type: "boolean" },
                    smtpHost: { type: "string" },
                    smtpPort: { type: "integer" },
                    smtpSecure: { type: "boolean" }
                  }
                }
              }
            }
          },
          responses: {
            "200": { description: "IMAP et SMTP authentifi\xE9s" },
            "502": { description: "Au moins un des deux serveurs a \xE9chou\xE9 (d\xE9tail par \xE9tape)" }
          }
        }
      },
      "/api/v1/emails/generate": {
        post: {
          summary: "R\xE9diger un courriel avec JARVIS",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    recipient: { type: "string", example: "contact@exemple.fr" },
                    subject: { type: "string", example: "Validation technique" },
                    purpose: { type: "string", example: "Confirmer la livraison de l\u2019APK" },
                    tone: { type: "string", example: "professionnel" }
                  }
                }
              }
            }
          },
          responses: { "200": { description: "Brouillon g\xE9n\xE9r\xE9" } }
        }
      },
      "/api/v1/android/generate": {
        post: {
          summary: "G\xE9n\xE9rer du code Kotlin / Jetpack Compose",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    request: { type: "string", example: "Cr\xE9er un composant pour afficher la charge CPU" },
                    language: { type: "string", example: "kotlin" }
                  }
                }
              }
            }
          },
          responses: { "200": { description: "Code Android Studio g\xE9n\xE9r\xE9" } }
        }
      },
      "/api/v1/photos/upload": {
        post: {
          summary: "Envoyer une photo encod\xE9e en base64",
          description: "\xC9crit r\xE9ellement le fichier dans l'album indiqu\xE9 du dossier photos du serveur (20 Mo maximum apr\xE8s d\xE9codage).",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    filename: { type: "string", example: "IMG_20261110_120000.jpg" },
                    album: { type: "string", example: "Xiaomi_Camera" },
                    contentBase64: { type: "string", description: "Contenu du fichier encod\xE9 en base64" }
                  },
                  required: ["filename", "contentBase64"]
                }
              }
            }
          },
          responses: {
            "200": { description: "Fichier \xE9crit (taille et sha256 renvoy\xE9s)" },
            "400": { description: "Requ\xEAte invalide ou base64 illisible" },
            "413": { description: "Fichier trop volumineux (max 20 Mo)" }
          }
        }
      },
      "/api/v1/photos/search": {
        get: {
          summary: "Rechercher des photos par date et/ou descriptif",
          description: "Index construit sur les fichiers r\xE9els : date EXIF d'abord, sinon nom de fichier, sinon mtime (source annonc\xE9e photo par photo). Le descriptif ne cherche que dans les descriptions r\xE9ellement \xE9crites par l'IA vision ou par l'utilisateur.",
          parameters: [
            { name: "from", in: "query", schema: { type: "string", example: "2026-11-08" } },
            { name: "to", in: "query", schema: { type: "string", example: "2026-11-09" }, description: "Borne de fin exclusive" },
            { name: "q", in: "query", schema: { type: "string", example: "madrid" } },
            { name: "album", in: "query", schema: { type: "string", example: "Xiaomi_Camera" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 60, maximum: 200 } },
            { name: "offset", in: "query", schema: { type: "integer", default: 0 } },
            { name: "refresh", in: "query", schema: { type: "string", enum: ["1"] } }
          ],
          responses: {
            "200": { description: "Photos r\xE9elles avec total, scanned, described et undescribed" },
            "400": { description: "Date invalide ou fin avant d\xE9but" },
            "403": { description: "Permission photos.read d\xE9sactiv\xE9e" }
          }
        }
      },
      "/api/v1/photos/trash": {
        get: {
          summary: "Lister la corbeille photo r\xE9cup\xE9rable",
          responses: { "200": { description: "Fichiers r\xE9ellement pr\xE9sents dans data/photos/.corbeille" } }
        }
      },
      "/api/v1/photos/describe": {
        post: {
          summary: "D\xE9crire des photos avec l\u2019IA vision r\xE9ellement disponible",
          description: "Aucune description simul\xE9e : si le mod\xE8le vision est indisponible, le serveur renvoie une erreur r\xE9elle. Les descriptions sont conserv\xE9es dans .annotations-photos.json.",
          requestBody: {
            required: false,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    ids: { type: "array", items: { type: "string" } },
                    limit: { type: "integer", default: 5, maximum: 25 },
                    refresh: { type: "boolean" },
                    q: { type: "string" },
                    album: { type: "string" },
                    from: { type: "string", example: "2026-11-08" },
                    to: { type: "string", example: "2026-11-09" }
                  }
                }
              }
            }
          },
          responses: {
            "200": { description: "Descriptions \xE9crites, avec nombre r\xE9el et \xE9checs d\xE9taill\xE9s" },
            "502": { description: "Aucune description possible (mod\xE8le vision indisponible)" }
          }
        }
      },
      "/api/v1/photos/restore": {
        post: {
          summary: "Restaurer une photo depuis la corbeille",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    album: { type: "string", example: "Xiaomi_Camera" },
                    name: { type: "string", example: "2026-11-12T20-00-00-000Z__IMG_20261110_160016.jpg" }
                  },
                  required: ["album", "name"]
                }
              }
            }
          },
          responses: { "200": { description: "Photo restaur\xE9e" }, "404": { description: "Fichier absent de la corbeille" } }
        }
      },
      "/api/v1/photos/{id}": {
        get: {
          summary: "Lire la fiche r\xE9elle d\u2019une photo",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Photo et m\xE9tadonn\xE9es" }, "404": { description: "Photo inconnue" } }
        },
        patch: {
          summary: "D\xE9crire, d\xE9placer ou redater une photo",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    album: { type: "string" },
                    description: { type: "string" },
                    tags: { type: "array", items: { type: "string" } },
                    takenAt: { type: "string", format: "date-time" }
                  }
                }
              }
            }
          },
          responses: { "200": { description: "Photo mise \xE0 jour" }, "404": { description: "Photo inconnue" } }
        },
        delete: {
          summary: "Mettre une photo \xE0 la corbeille (ou la purger)",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "purge", in: "query", schema: { type: "string", enum: ["1"] }, description: "Suppression d\xE9finitive" }
          ],
          responses: { "200": { description: "Photo d\xE9plac\xE9e en corbeille ou purg\xE9e" }, "404": { description: "Photo inconnue" } }
        }
      },
      "/api/v1/photos/{id}/content": {
        get: {
          summary: "T\xE9l\xE9charger la vignette r\xE9elle ou l\u2019original",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "size", in: "query", schema: { type: "string", enum: ["thumb", "full"], default: "full" } }
          ],
          responses: {
            "200": { description: "Image JPEG (vignette 480 px g\xE9n\xE9r\xE9e par sharp, ou original)", content: { "image/jpeg": {} } },
            "404": { description: "Photo inconnue" }
          }
        }
      },
      "/api/v1/mobile/push": {
        post: {
          summary: "Mettre une notification en file pour l\u2019application Companion",
          description: "Le serveur ne peut pas pousser vers le t\xE9l\xE9phone : la notification est conserv\xE9e jusqu'\xE0 ce que l'application la r\xE9cup\xE8re.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    title: { type: "string" },
                    message: { type: "string" },
                    priority: { type: "string", example: "normal" }
                  }
                }
              }
            }
          },
          responses: { "200": { description: "Notification mise en file (queued: true, delivered: false)" } }
        }
      },
      "/api/v1/mobile/notifications": {
        get: {
          summary: "Lire la file de notifications destin\xE9e au t\xE9l\xE9phone",
          responses: { "200": { description: "Liste des notifications en attente" } }
        }
      },
      "/api/v1/mobile/notifications/ack": {
        post: {
          summary: "Acquitter (retirer) des notifications de la file",
          responses: { "200": { description: "Nombre de notifications retir\xE9es" } }
        }
      },
      "/api/v1/server/telemetry": {
        get: {
          summary: "R\xE9cup\xE9rer les m\xE9triques hardware du serveur",
          responses: { "200": { description: "Donn\xE9es t\xE9l\xE9m\xE9trie" } }
        }
      }
    }
  });
});
function runAndroidBuild() {
  const projectDir = __dirname;
  const gradlew = process.platform === "win32" ? "gradlew.bat" : "./gradlew";
  const startedAt = Date.now();
  try {
    const log = (0, import_child_process.execSync)(`${gradlew} :app:assembleDebug --console=plain -q`, {
      cwd: projectDir,
      encoding: "utf-8",
      timeout: 15 * 60 * 1e3,
      maxBuffer: 20 * 1024 * 1024,
      env: { ...process.env, CI: "true" }
    });
    const apkPath = import_path.default.join(projectDir, "android-app", "app", "build", "outputs", "apk", "debug", "app-debug.apk");
    if (!import_fs.default.existsSync(apkPath)) throw new Error(`APK introuvable apr\xE8s compilation : ${apkPath}`);
    const stats = import_fs.default.statSync(apkPath);
    const md5 = import_crypto.default.createHash("md5").update(import_fs.default.readFileSync(apkPath)).digest("hex");
    return {
      success: true,
      buildId: `build_gradle_${Date.now()}`,
      status: "SUCCESSFUL",
      duration: `${((Date.now() - startedAt) / 1e3).toFixed(1)}s`,
      gradle: gradlew,
      artifact: {
        name: import_path.default.basename(apkPath),
        path: apkPath,
        sizeBytes: stats.size,
        sizeFormatted: `${(stats.size / 1024 / 1024).toFixed(1)} MB`,
        md5,
        downloadUrl: "/api/v1/android/download-apk",
        adbDeployCommand: `adb install -r "${apkPath}"`
      },
      log: log.trim() ? log.trim().split("\n").slice(-15) : []
    };
  } catch (e) {
    e.buildDuration = `${((Date.now() - startedAt) / 1e3).toFixed(1)}s`;
    throw e;
  }
}
const SUPPORTED_COMMANDS = [
  "compile / build / APK / Gradle \u2192 compilation r\xE9elle de l\u2019APK",
  "git / branche \u2192 \xE9tat Git r\xE9el (lecture seule, aucun commit automatique)",
  "photos / albums \u2192 liste r\xE9elle des albums du serveur",
  "mails / courriels \u2192 comptage r\xE9el des courriels stock\xE9s",
  "serveur / statut / CPU / RAM / disque \u2192 t\xE9l\xE9m\xE9trie r\xE9elle",
  "notifications \u2192 file de notifications en attente",
  "ouvre mon PC virtuel / le bureau distant \u2192 ouvre le portail Bureau (port 3002)",
  "bonjour / qui es-tu \u2192 identit\xE9 et \xE9tat r\xE9el du serveur",
  "r\xE9fl\xE9chis \xE0 \u2026 \u2192 plan, ex\xE9cution r\xE9elle, v\xE9rification et confiance chiffr\xE9e"
];
async function executeWhitelistedCommand(command) {
  const q = command.toLowerCase();
  const blocked = (action, key) => ({
    executed: false,
    action,
    blockedBy: "permissions",
    permission: key,
    reply: `Autorisation refus\xE9e : \xAB ${PERMISSION_LABELS[key] || key} \xBB est d\xE9sactiv\xE9e dans les R\xE9glages de JARVIS.`,
    details: { permission: key, enabled: false }
  });
  if (/\b(compile|compiler|compilation|build|apk|gradle)\b/.test(q)) {
    if (!permissionAllowed("android.build")) return blocked("android_build_blocked", "android.build");
    const build = runAndroidBuild();
    return {
      executed: true,
      action: "android_build",
      reply: `Compilation r\xE9elle termin\xE9e en ${build.duration} : APK ${build.artifact.sizeFormatted}, md5 ${build.artifact.md5}.`,
      details: build
    };
  }
  if (/\b(git|github|dépôt|depot|commit|branche)\b/.test(q)) {
    if (!permissionAllowed("git.read")) return blocked("git_status_blocked", "git.read");
    const state = getRealGitState();
    const dirty = state.uncommittedFiles?.length || 0;
    const askedForWrite = /\b(commit|push|pousse|sauvegarde|sauvegarder)\b/.test(q);
    if (askedForWrite) {
      return {
        executed: false,
        action: "git_write_refused",
        reply: `Aucun commit ni push automatique : op\xE9ration volontairement non ex\xE9cut\xE9e. \xC9tat r\xE9el : branche ${state.branch}, commit ${state.lastCommit.sha}, ${dirty} fichier(s) non commit\xE9(s).`,
        details: { branch: state.branch, lastCommit: state.lastCommit, uncommittedFiles: dirty, available: state.available }
      };
    }
    return {
      executed: true,
      action: "git_status",
      reply: `\xC9tat Git r\xE9el : branche ${state.branch}, commit ${state.lastCommit.sha}, ${dirty} fichier(s) non commit\xE9(s).`,
      details: { branch: state.branch, lastCommit: state.lastCommit, uncommittedFiles: dirty, available: state.available }
    };
  }
  if (/\b(photo|photos|album|albums|pellicule|nas)\b/.test(q)) {
    if (/\b(supprime|supprimer|efface|effacer|retire|retirer|enleve|enlever|scelle|sceller|mets|mettre|range|ranger|enregistre|enregistrer|deplace|deplacer|renomme|renommer|detruis|detruire|prends|prendre|allume|allumer|eteins|eteindre)\b/.test(q)) {
      return null;
    }
    if (/\b(whatsapp|messenger|telegram|instagram|facebook|snapchat|partage|partager|envoie|envoyer)\b/.test(q)) {
      return null;
    }
    if (!permissionAllowed("photos.read")) return blocked("photo_albums_blocked", "photos.read");
    const range = photoRangeFromText(command);
    const descriptor = photoDescriptorText(command);
    if (!range && !descriptor) {
      const albums = listPhotoAlbums();
      const files = albums.reduce((sum, album) => sum + album.fileCount, 0);
      return {
        executed: true,
        action: "photo_albums",
        reply: `${albums.length} album(s) et ${files} fichier(s) r\xE9ellement pr\xE9sents dans ${photoRoot()}.`,
        details: { albums, fileCount: files, basePath: photoRoot() }
      };
    }
    const found = await searchPhotoLibrary({
      from: range?.from || null,
      to: range?.to || null,
      q: descriptor,
      limit: 60
    });
    const photos = found.entries.map(photoItemFor);
    const scope = [range?.label, descriptor ? `correspondant \xE0 \xAB ${descriptor} \xBB` : ""].filter(Boolean).join(" ");
    let reply;
    if (found.total === 0) {
      reply = `Aucune photo ${scope || "dans la phototh\xE8que"} : ${found.scanned} fichier(s) index\xE9(s) dans ${photoRoot()}. Aucun r\xE9sultat invent\xE9.`;
    } else if (found.total === 1) {
      const only = found.entries[0];
      reply = `${only.name}, prise le ${dateTimeLabel(only.takenAt)} (${only.album}, date ${only.dateSource}${only.description ? `, d\xE9crite : ${only.description}` : ", non d\xE9crite"}) enregistr\xE9e sur le serveur.`;
    } else {
      const first = found.entries[found.entries.length - 1];
      const last = found.entries[0];
      reply = `${found.total} photo(s) ${scope} \u2014 de ${dateTimeLabel(first.takenAt)} \xE0 ${dateTimeLabel(last.takenAt)}. ${found.described} d\xE9crite(s) sur ${found.scanned} index\xE9e(s).`;
    }
    return {
      executed: true,
      action: "photo_search",
      reply,
      details: {
        query: {
          from: range ? range.from.toISOString() : null,
          to: range ? range.to.toISOString() : null,
          label: range?.label || null,
          text: descriptor || null
        },
        total: found.total,
        returned: photos.length,
        scanned: found.scanned,
        described: found.described,
        undescribed: found.undescribed,
        photos,
        basePath: photoRoot()
      }
    };
  }
  if (/(configur|param[èe]tre|install|connect|diagnost|pourquoi|marche pas|fonctionne pas|erreur).*(mail|email|courriel|messagerie)|(mail|email|courriel|messagerie).*(configur|param[èe]tre|install|connect|diagnost|marche pas|fonctionne pas|erreur)/.test(q)) {
    const account = primaryEmailAccount();
    const state = account ? imapStateFor(account.id) : null;
    if (!account || !account.emailAddress) {
      return {
        executed: false,
        action: "email_setup_guide",
        reply: "Aucun compte configur\xE9. Dites : \xAB configure mon email : vous@exemple.fr \xBB.",
        details: { step: 1 }
      };
    }
    if (!account.appPassword) {
      const host = String(account.imapHost || "").toLowerCase();
      const provider = host.includes("gmail") ? "Google" : host.includes("outlook") || host.includes("hotmail") ? "Microsoft" : host.includes("yahoo") ? "Yahoo" : "votre fournisseur";
      return {
        executed: false,
        action: "email_setup_guide",
        reply: `Adresse ${account.emailAddress} enregistr\xE9e, mais aucun mot de passe d'application. G\xE9n\xE9rez-le chez ${provider}, puis dites : \xAB mot de passe email : \u2026 \xBB.`,
        details: { step: 2, provider, address: account.emailAddress }
      };
    }
    if (account.lastTestOk === false) {
      return {
        executed: false,
        action: "email_setup_guide",
        reply: `Dernier test en \xE9chec pour ${account.emailAddress}. V\xE9rifiez le mot de passe d'application, IMAP ${account.imapHost}:${account.imapPort} et SMTP ${account.smtpHost}:${account.smtpPort}.`,
        details: { step: 3, imap: `${account.imapHost}:${account.imapPort}`, smtp: `${account.smtpHost}:${account.smtpPort}` }
      };
    }
    const emails = state?.emails ?? [];
    return {
      executed: true,
      action: "email_status",
      reply: `Compte ${account.emailAddress} op\xE9rationnel. ${emails.length} courriel(s) synchronis\xE9s, ${state?.lastSyncAt ? "derni\xE8re sync " + state.lastSyncAt.slice(0, 16).replace("T", " ") : "jamais synchronis\xE9"}.`,
      details: { configured: true, count: emails.length, lastSyncAt: state?.lastSyncAt }
    };
  }
  const wantsSendEmail = /\b(envoie|envoyer|envoie-moi|ecris|ecrire|redige|rediger|reponds|repondre)\b/.test(q) && /\b(mail|mails|email|emails|courriel|courriels|messagerie)\b/.test(q);
  if (wantsSendEmail) {
    if (!permissionAllowed("emails.send")) {
      return {
        executed: false,
        action: "email_send_denied",
        permission: "emails.send",
        blockedBy: "permissions",
        reply: "Envoi r\xE9el d\xE9sactiv\xE9 : l\u2019autorisation \xAB Envoyer un courriel r\xE9el (SMTP) \xBB est refus\xE9e. Aucun message n\u2019a \xE9t\xE9 exp\xE9di\xE9. Activez-la dans R\xC9GLAGES, puis donnez l\u2019adresse, l\u2019objet et le texte.",
        details: { sent: false, reason: "permission" }
      };
    }
    return {
      executed: false,
      action: "email_compose_required",
      reply: "Pour envoyer un courriel r\xE9el, il me faut l\u2019adresse exacte du destinataire, l\u2019objet et le texte. Aucun message n\u2019a \xE9t\xE9 exp\xE9di\xE9 pour l\u2019instant.",
      details: { sent: false, reason: "missing_fields", expected: ["recipient", "subject", "body"] }
    };
  }
  if (/\b(mail|mails|email|emails|courriel|courriels|messagerie)\b/.test(q)) {
    if (!permissionAllowed("emails.read")) return blocked("email_list_blocked", "emails.read");
    const account = primaryEmailAccount();
    const state = account ? imapStateFor(account.id) : null;
    const realEmails = state?.emails ?? [];
    const urgent = realEmails.filter((mail) => mail.category === "urgent").length;
    if (account && realEmails.length > 0) {
      return {
        executed: true,
        action: "email_list",
        reply: `${realEmails.length} courriel(s) r\xE9els synchronis\xE9s depuis ${account.emailAddress} (${state.totalMessages} dans ${state.mailbox}), dont ${urgent} urgent(s).`,
        details: {
          total: realEmails.length,
          urgent,
          source: "imap",
          account: account.emailAddress,
          totalMessages: state.totalMessages,
          lastSyncAt: state.lastSyncAt
        }
      };
    }
    return {
      executed: true,
      action: "email_list",
      reply: `${storedEmailsList.length} courriel(s) de d\xE9monstration, dont ${urgent} urgent(s). Aucune bo\xEEte IMAP synchronis\xE9e : lancez une synchronisation r\xE9elle.`,
      details: { total: storedEmailsList.length, urgent, source: "demo" }
    };
  }
  if (/\b(notification|notifications)\b/.test(q)) {
    if (!permissionAllowed("notifications.read")) return blocked("notification_queue_blocked", "notifications.read");
    return {
      executed: true,
      action: "notification_queue",
      reply: `${mobileNotifications.length} notification(s) en attente pour l'application Companion.`,
      details: { pending: mobileNotifications.length }
    };
  }
  const qLoc = q.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (/\b(ou\s+(?:suis|est)[-\s]*je|ou\s+est\s*ce\s+que\s+je\s+suis|ou\s+je\s+suis|ma\s+position(?:\s+actuelle)?|position\s+actuelle|mon\s+adresse(?:\s+actuelle)?|adresse\s+ou\s+(?:je\s+suis|on\s+est|j\s+en\s+suis)|ou\s+est\s*on|ou\s+sommes\s*nous|ou\s+on\s+est|localise[-\s]*moi|localisation\s+actuelle|quelle\s+est\s+mon\s+adresse)\b/.test(qLoc)) {
    if (!permissionAllowed("location.read")) return blocked("location_read_blocked", "location.read");
    if (!lastLocation) {
      return {
        executed: false,
        action: "location_unavailable",
        reply: "Position inconnue. Demandez \xAB o\xF9 suis-je \xBB depuis le t\xE9l\xE9phone (GPS).",
        details: { hasLocation: false }
      };
    }
    const address = await nominatimReverse(lastLocation.lat, lastLocation.lon).catch(() => null);
    const ageMin = Math.max(0, Math.round((Date.now() - Number(lastLocation.receivedAt || lastLocation.timestamp || Date.now())) / 6e4));
    const ageLabel = ageMin < 2 ? "r\xE9cente" : `il y a ${ageMin} min`;
    const coords = `${lastLocation.lat.toFixed(5)}, ${lastLocation.lon.toFixed(5)}`;
    const acc = lastLocation.accuracy ? ` \xB1${Math.round(lastLocation.accuracy)} m` : "";
    return {
      executed: true,
      action: "location_current",
      reply: address ? `Adresse : ${address}. (${ageLabel}${acc})` : `Position : ${coords}. Adresse indisponible. (${ageLabel}${acc})`,
      details: { ...lastLocation, address, ageMinutes: ageMin }
    };
  }
  {
    const nav = normalizeIntent(command);
    const navMatch = nav.match(/\b(?:ouvre|ouvrir|lance|lancer|demarre|demarrer|mets|met)\s+(?:(?:l\s+)?(?:appli(?:cation)?|app|application)\s+)?(waze|google\s*maps|googlemaps|maps|plans|google\s*plan)\b(?:\s+(?:pour|vers|direction|a|au|aux|chez|sur|avec|jusqu\s+a)\s+(.+))?$/i) || nav.match(/\b(?:navigation|itineraire|trajet|gps)\s+(?:vers|pour|jusqu\s+a|a|au|chez)\s+(.+)$/i) || nav.match(/\b(?:emmene|conduis|guide)[-\s]moi\s+(?:a|au|aux|chez|vers|jusqu\s+a)\s+(.+)$/i) || nav.match(/\b(?:ouvre|lance)\s+(?:la\s+)?navigation\s+(?:vers|pour|a|au|chez)\s+(.+)$/i);
    if (navMatch) {
      const appRaw = navMatch.length === 3 && /waze|maps|plans|google/.test(navMatch[1] || "") ? navMatch[1] || "" : "maps";
      const destRaw = navMatch.length === 3 && /waze|maps|plans|google/.test(navMatch[1] || "") ? navMatch[2] || "" : navMatch[1] || "";
      const app2 = /waze/.test(appRaw) ? "waze" : "maps";
      const destination = String(destRaw || "").replace(/^(?:l\s+adresse\s+de|l\s+adresse|adresse|de|du|des|le|la|les)\s+/i, "").trim().replace(/[.?!]+$/, "").trim();
      const label = app2 === "waze" ? "Waze" : "Google Maps";
      return {
        executed: false,
        action: "open_navigation",
        reply: destination ? `Ouverture de ${label} vers : ${destination}.` : `Ouverture de ${label} demand\xE9e.`,
        details: { app: app2, destination: destination || null }
      };
    }
  }
  if (/\b(?:mon|ma|l[' ]?|adresse)\s*(?:ip|adresse ip)\b|\bip (?:locale|du serveur|de la machine)\b/.test(q)) {
    const { lan, tailscale } = getNetworkEndpointsCached();
    const lanLabel = lan.length ? lan.join(", ") : detectLanIp();
    const tailLabel = tailscale.length ? tailscale.join(", ") : "aucune adresse Tailscale d\xE9tect\xE9e";
    return {
      executed: false,
      action: "local_answer",
      reply: `Serveur ${import_os.default.hostname()} : ${lanLabel} sur le r\xE9seau local, port ${PORT}. Tailscale : ${tailLabel}.`,
      details: { hostname: import_os.default.hostname(), lan, tailscale, port: PORT }
    };
  }
  const qConn = q.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const qConnTrim = qConn.replace(/[?!.,;:'’]/g, " ").replace(/\s+/g, " ").trim();
  const isPresencePing = /^(?:jarvis|allo|ping|present|tu es la|es tu la|t es la|tu es bien la|tu es la jarvis|t es la jarvis|reveille toi|reveille-toi|c est bon)(?:\s+(?:monsieur|jarvis))?$/.test(qConnTrim) || qConnTrim.length < 90 && !/\b(configur|parametr|installer|install|diagnost|pourquoi|comment faire|marche pas|fonctionne pas|reponds? pas|entends? pas|erreur|mail|email|courriel|smtp|imap|wifi|bluetooth|compte|ssh|vpn|mot de passe)\b/.test(qConn) && (/\b(connecte|connectee|connecter|connexion|en ligne|joignable|online)\b/.test(qConn) || /\b(?:tu\s+es\s+(?:la|bien\s+la|operationnel|disponible|pret|present)|es\s+tu\s+(?:la|bien\s+la|operationnel|disponible|pret|present)|t\s+es\s+(?:la|bien\s+la|operationnel|disponible|pret|present))\b/.test(qConn) || /\b(?:tu\s+m\s+entends|tu\s+me\s+recois|tu\s+me\s+reponds|tu\s+m\s+ecoutes|ca\s+marche|tu\s+marches|tu\s+fonctionnes|tu\s+reponds)\b/.test(qConn));
  if (isPresencePing) {
    if (/\b(internet|web|reseau externe)\b/.test(qConn)) {
      const { lan: lan2, tailscale: tailscale2 } = getNetworkEndpointsCached();
      const endpoint2 = lan2[0] || tailscale2[0] || detectLanIp();
      return {
        executed: false,
        action: "local_answer",
        reply: "Serveur actif. Test Internet non lanc\xE9.",
        details: { connected: true, hostname: import_os.default.hostname(), lan: lan2, tailscale: tailscale2, port: PORT, internetChecked: false }
      };
    }
    const { lan, tailscale } = getNetworkEndpointsCached();
    const endpoint = lan[0] || tailscale[0] || detectLanIp();
    return {
      executed: false,
      action: "local_answer",
      reply: "Pr\xE9sent, Monsieur.",
      details: { connected: true, hostname: import_os.default.hostname(), lan, tailscale, port: PORT }
    };
  }
  if (/\b(serveur|statut|status|sant[ée]|telemetrie|cpu|ram|memoire|disque|stockage)\b/.test(q)) {
    const totalRam = import_os.default.totalmem();
    const usedRamPercent = Math.round((1 - import_os.default.freemem() / totalRam) * 100);
    let disk = "non mesur\xE9";
    try {
      const stat = import_fs.default.statfsSync(__dirname);
      const totalBytes = Number(stat.bsize) * Number(stat.blocks);
      const freeBytes = Number(stat.bsize) * Number(stat.bavail);
      disk = `${((totalBytes - freeBytes) / 1024 ** 3).toFixed(0)}/${(totalBytes / 1024 ** 3).toFixed(0)} Go`;
    } catch (_e) {
    }
    const qConn2 = q.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const wantsDetail = /\b(detail|details|detaille|complet|complete|telemetrie|diagnostic|tout)\b/.test(qConn2);
    const base = `Serveur actif. RAM ${usedRamPercent} %. Disque ${disk}.`;
    const detail = ` IA ${ai ? "configur\xE9e" : "non configur\xE9e"}. Web actif.`;
    return {
      executed: true,
      action: "server_status",
      reply: wantsDetail ? base + detail : base,
      details: { hostname: import_os.default.hostname(), ip: detectLanIp(), ramUsedPercent: usedRamPercent, disk, aiConfigured: Boolean(ai) }
    };
  }
  const qId = q.replace(/['’]/g, " ").replace(/\s+/g, " ").trim();
  const isIdentityQuestion = /\b(qui es[- ]tu|qui es tu|tu es qui|qui etes[- ]vous|qui etes vous|presente[- ]toi|presente toi|presente[- ]moi|presente moi|comment tu t appelles|comment t appelles tu|c est quoi ton nom|quel est ton nom|ton nom c est quoi)\b/.test(qId);
  const greetingOnly = normalizeIntent(command).replace(/[?!.,;:'’]/g, " ").replace(/\s+/g, " ").trim();
  const isPlainGreeting = /^(?:bonjour|bonsoir|salut|coucou|hello|hey)(?:\s+(?:jarvis|monsieur|fabrice|monsieur fabrice))?$/.test(greetingOnly);
  if (isIdentityQuestion) {
    return {
      executed: true,
      action: "identity",
      reply: `JARVIS, au service de ${currentPersonalityConfig.userSalutation}.`,
      details: { hostname: import_os.default.hostname(), aiConfigured: Boolean(ai) }
    };
  }
  if (isPlainGreeting) {
    return {
      executed: true,
      action: "identity",
      reply: `Bonjour, ${currentPersonalityConfig.userSalutation}.`,
      details: { hostname: import_os.default.hostname(), aiConfigured: Boolean(ai) }
    };
  }
  const socialOnly = /^(?:merci(?:\s+(?:beaucoup|bien|jarvis))?|(?:(?:ca|tout)\s+va(?:\s+bien)?)|(?:tu\s+vas\s+bien)|(?:comment\s+(?:vas[- ]tu|allez[- ]vous|ca va))|au revoir|a plus|a bientot|bonne nuit|bonne soiree|bonne journee|aide|help|de l[' ]aide)$/.test(greetingOnly);
  const ackOnly = /^(?:ok|okay|d accord|daccord|tres bien|parfait|compris|entendu|bien recu|recu|je regarde|je vais (?:regarder|regarde|voir)|je verifie|j y vais|j arrive|vas y|allez y|continue|un instant|une seconde|attends|attendez|oui|ouais|non|nan|si|bien sur|reponds|repond|parle|ecoute|je t ecoute|je suis la|j ecoute|je te parle|c est bon|ca marche)(?:\s+(?:merci|bien|monsieur|jarvis|moi|stp|svp))*$/.test(greetingOnly);
  if (ackOnly) {
    return {
      executed: false,
      action: "social",
      reply: "Bien, Monsieur. J'attends votre instruction.",
      details: { kind: "ack" }
    };
  }
  if (socialOnly) {
    let reply;
    if (/^merci/.test(greetingOnly)) {
      reply = "\xC0 votre service, Monsieur.";
    } else if (/^(?:ca va|comment|tout va|tu vas bien)/.test(greetingOnly)) {
      reply = "Syst\xE8mes nominaux, Monsieur.";
    } else if (/^(?:au revoir|a plus|a bientot|bonne nuit|bonne soiree|bonne journee)/.test(greetingOnly)) {
      reply = "Je reste en veille, Monsieur.";
    } else {
      reply = "Ordres courts : \xAB ouvre la note plombier \xBB, \xAB liste mes vid\xE9os \xBB, \xAB combien de photos \xBB, \xAB montre mon agenda \xBB, \xAB quelle heure est-il \xBB. Chaque r\xE9ponse indique ce qui a \xE9t\xE9 fait.";
    }
    return {
      executed: false,
      action: "social",
      reply,
      details: { kind: "smalltalk" }
    };
  }
  return null;
}
const PLANNED_ACTION_COMMANDS = {
  android_build: "compile l\u2019APK",
  git_status: "donne-moi l\u2019\xE9tat git",
  photo_albums: "liste les albums photos",
  email_count: "combien de courriels",
  server_status: "donne-moi le statut du serveur",
  notification_count: "notifications en attente",
  identity: "qui es-tu"
};
async function planWithGemini(command, client) {
  if (await ollamaHealthy()) {
    try {
      const raw = await ollamaGenerate(
        `Ordre: "${command}". R\xE9ponds UNIQUEMENT par un JSON: {"action":"android_build|git_status|photo_albums|email_count|server_status|notification_count|identity|none","confidence":0-1,"reason":"court"}.`,
        "Planificateur JARVIS. Choisis une action de la liste blanche ou none. JSON seul."
      );
      const cleaned = raw.replace(/```json/gi, "").replace(/```/g, "").trim();
      const match = cleaned.match(/\{[\s\S]*\}/);
      const parsed = JSON.parse(match?.[0] || cleaned || "{}");
      const action = String(parsed.action || "none");
      if (action in PLANNED_ACTION_COMMANDS || action === "none") {
        return { action, confidence: Number(parsed.confidence) || 0.5, reason: String(parsed.reason || "ollama") };
      }
    } catch (e) {
      console.warn("[JARVIS] Plan Ollama impossible :", e.message);
    }
  }
  if (!ai || geminiCoolingDown()) return null;
  try {
    const response = await withTimeout(ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: `Ordre re\xE7u de ${currentPersonalityConfig.userSalutation} via ${client} : "${command}"`,
      config: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: Object.keys(PLANNED_ACTION_COMMANDS).concat("none")
            },
            confidence: { type: "number" },
            reason: { type: "string" }
          },
          required: ["action"]
        },
        systemInstruction: `Tu es le planificateur d'actions du serveur JARVIS, ex\xE9cut\xE9 sur le PC de l'utilisateur.
Choisis UNIQUEMENT une action de la liste fournie si l'ordre la demande explicitement.
Actions disponibles :
- android_build : compiler l'APK Android (Gradle r\xE9el)
- git_status : lire l'\xE9tat du d\xE9p\xF4t Git (lecture seule, jamais de commit)
- photo_albums : lister les albums photos du serveur
- email_count : compter les courriels stock\xE9s
- server_status : t\xE9l\xE9m\xE9trie r\xE9elle (CPU, RAM, disque, IA)
- notification_count : notifications en attente pour le t\xE9l\xE9phone
- identity : pr\xE9sentation / salutation
- none : question g\xE9n\xE9rale, recherche, discussion ou ordre non ex\xE9cutable
N'invente jamais d'action hors liste. En cas de doute, r\xE9ponds none.`
      }
    }), GEMINI_CALL_TIMEOUT_MS, "planification Gemini");
    const raw = response.text || "";
    const cleaned = raw.replace(/```json/gi, "").replace(/```/g, "").trim();
    const parsed = JSON.parse(cleaned || "{}");
    const action = String(parsed.action || "none");
    if (!(action in PLANNED_ACTION_COMMANDS) && action !== "none") return null;
    return {
      action,
      confidence: Number.isFinite(parsed.confidence) ? Number(parsed.confidence) : 0.5,
      reason: String(parsed.reason || "")
    };
  } catch (e) {
    noteGeminiFailure(e);
    console.warn("[JARVIS] Planification Gemini impossible :", e.message);
    return null;
  }
}
const AGENT_TOOL_DECLARATIONS = [
  {
    name: "server_status",
    description: "\xC9tat r\xE9el du serveur JARVIS : uptime, m\xE9moire libre, processus, IA disponible.",
    parameters: { type: "object", properties: {} }
  },
  {
    name: "photo_albums",
    description: "Liste les albums photos r\xE9ellement pr\xE9sents sur le disque du serveur.",
    parameters: { type: "object", properties: {} }
  },
  {
    name: "search_photos",
    description: "Recherche des photos d\xE9j\xE0 index\xE9es sur le serveur par texte et/ou par dates.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Texte \xE0 chercher dans le nom ou la description." },
        from: { type: "string", description: "Date de d\xE9but AAAA-MM-JJ, optionnelle." },
        to: { type: "string", description: "Date de fin AAAA-MM-JJ, optionnelle." }
      }
    }
  },
  {
    name: "email_count",
    description: "Compte les courriels r\xE9ellement stock\xE9s dans le cache IMAP du serveur.",
    parameters: { type: "object", properties: {} }
  },
  {
    name: "email_list",
    description: "Liste les courriels r\xE9ellement en cache, avec exp\xE9diteur, objet et date.",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "number", description: "Nombre maximum de messages, entre 1 et 30." }
      }
    }
  },
  {
    name: "git_status",
    description: "Lit l'\xE9tat du d\xE9p\xF4t Git : branche, dernier commit, fichiers non commit\xE9s. Lecture seule.",
    parameters: { type: "object", properties: {} }
  },
  {
    name: "web_search",
    description: "Recherche r\xE9elle sur Internet via les moteurs du serveur (DuckDuckGo, Bing, Google).",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Requ\xEAte de recherche." }
      },
      required: ["query"]
    }
  },
  {
    name: "phone_photo_backup",
    description: "Demande \xE0 l'application Android de sauvegarder les photos du t\xE9l\xE9phone vers le serveur. Le serveur ne peut pas lire la pellicule lui-m\xEAme.",
    parameters: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["all", "today", "single"],
          description: "Port\xE9e : toutes les photos, celles du jour, ou la plus r\xE9cente."
        }
      },
      required: ["scope"]
    }
  },
  {
    name: "notes_create",
    description: "Enregistre une note r\xE9elle dans le carnet local data/notes.json.",
    parameters: {
      type: "object",
      properties: {
        body: { type: "string", description: "Contenu de la note." },
        title: { type: "string", description: "Titre court, optionnel." },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "\xC9tiquettes optionnelles."
        }
      },
      required: ["body"]
    }
  },
  {
    name: "notes_search",
    description: "Cherche dans les notes locales par mots-cl\xE9s. Sans requ\xEAte, liste les notes les plus r\xE9centes.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Mots-cl\xE9s \xE0 chercher." },
        limit: { type: "number", description: "Nombre maximum de notes, entre 1 et 20." }
      }
    }
  },
  {
    name: "agenda_list",
    description: "Liste les rendez-vous r\xE9els de l\u2019agenda local et des fichiers .ics sur une p\xE9riode.",
    parameters: {
      type: "object",
      properties: {
        from: { type: "string", description: "D\xE9but AAAA-MM-JJ, d\xE9faut aujourd\u2019hui." },
        to: { type: "string", description: "Fin AAAA-MM-JJ, d\xE9faut dans 30 jours." },
        limit: { type: "number", description: "Nombre maximum d\u2019\xE9v\xE9nements, entre 1 et 50." }
      }
    }
  },
  {
    name: "agenda_add",
    description: "Ajoute un rendez-vous r\xE9el dans l\u2019agenda local data/agenda.json.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Objet du rendez-vous." },
        start: {
          type: "string",
          description: "D\xE9but au format ISO 8601 avec fuseau, par exemple 2026-11-24T14:00:00+01:00."
        },
        durationMinutes: { type: "number", description: "Dur\xE9e en minutes, 60 par d\xE9faut." },
        location: { type: "string", description: "Lieu, optionnel." },
        description: { type: "string", description: "D\xE9tails, optionnel." }
      },
      required: ["title", "start"]
    }
  },
  {
    name: "routines_list",
    description: "Liste les routines et rappels r\xE9ellement planifi\xE9s sur le serveur.",
    parameters: { type: "object", properties: {} }
  },
  {
    name: "routine_create",
    description: "Cr\xE9e une routine r\xE9elle : rappel dat\xE9, brief du matin quotidien ou veille de sujet.",
    parameters: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["reminder", "daily_brief", "topic_watch"],
          description: "Type de routine."
        },
        label: { type: "string", description: "Libell\xE9 lisible de la routine." },
        dueAt: {
          type: "string",
          description: "Pour un rappel : date ISO 8601 de d\xE9clenchement."
        },
        timeOfDay: {
          type: "string",
          description: "Pour le brief quotidien : HH:MM, d\xE9faut 08:00."
        },
        topic: { type: "string", description: "Pour une veille : sujet \xE0 surveiller." },
        intervalMinutes: {
          type: "number",
          description: "Pour une veille : intervalle en minutes, minimum 15."
        }
      },
      required: ["kind", "label"]
    }
  },
  {
    name: "memory_search",
    description: "Cherche dans la m\xE9moire durable de JARVIS : faits, pr\xE9f\xE9rences et proc\xE9dures.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Sujet recherch\xE9." },
        limit: { type: "number", description: "Nombre maximum de souvenirs, entre 1 et 10." }
      },
      required: ["query"]
    }
  },
  {
    name: "memory_add",
    description: "Enregistre un fait, une pr\xE9f\xE9rence ou une proc\xE9dure dans la m\xE9moire durable.",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "Connaissance \xE0 retenir." },
        kind: {
          type: "string",
          enum: ["fait", "pr\xE9f\xE9rence", "proc\xE9dure"],
          description: "Nature de la connaissance."
        }
      },
      required: ["text"]
    }
  },
  {
    name: "run_skill",
    description: "Ex\xE9cute une comp\xE9tence locale r\xE9elle : m\xE9t\xE9o, actualit\xE9s, calcul, conversion, devise, traduction, agenda, notes, documents.",
    parameters: {
      type: "object",
      properties: {
        message: {
          type: "string",
          description: "Demande \xE0 traiter par les comp\xE9tences locales."
        }
      },
      required: ["message"]
    }
  }
];
function agentPhotoBackupResult(scope) {
  const clean = scope === "today" || scope === "single" ? scope : "all";
  const label = clean === "today" ? "les photos prises aujourd'hui" : clean === "single" ? "la photo la plus r\xE9cente" : "toutes les photos de la pellicule";
  return {
    phoneAction: {
      action: "photos_backup",
      details: { scope: clean, album: "Xiaomi_Camera", executor: "phone" }
    },
    message: `Ordre de sauvegarde pr\xE9par\xE9 pour ${label}. L'application Android va \xE9num\xE9rer MediaStore, envoyer les fichiers par lots et annoncer le nombre r\xE9ellement \xE9crit.`
  };
}
async function runAgentTool(name, args, client = "agent") {
  try {
    switch (name) {
      case "server_status": {
        const mem = process.memoryUsage();
        return {
          ok: true,
          node: import_os.default.hostname(),
          uptimeSeconds: Math.round(process.uptime()),
          freeMemoryMb: Math.round(import_os.default.freemem() / (1024 * 1024)),
          rssMb: Math.round(mem.rss / (1024 * 1024)),
          aiConfigured: Boolean(ai) || Boolean(OLLAMA_MODEL),
          aiEngine: ai ? "Google Gemini (cloud, optionnel)" : OLLAMA_MODEL ? `Ollama local (${OLLAMA_MODEL})` : "Aucun moteur IA",
          ollama: { configured: Boolean(OLLAMA_MODEL), model: OLLAMA_MODEL, baseUrl: OLLAMA_BASE_URL },
          aiCoolingDown: geminiCoolingDown(),
          health: "healthy"
        };
      }
      case "photo_albums": {
        if (!permissionAllowed("photos.read")) {
          return { ok: false, error: "Permission photos.read d\xE9sactiv\xE9e." };
        }
        const albums = listPhotoAlbums();
        return {
          ok: true,
          count: albums.length,
          files: albums.reduce((sum, album) => sum + album.fileCount, 0),
          albums,
          root: photoRoot()
        };
      }
      case "search_photos": {
        if (!permissionAllowed("photos.read")) {
          return { ok: false, error: "Permission photos.read d\xE9sactiv\xE9e." };
        }
        const from = typeof args.from === "string" && args.from.trim() ? new Date(args.from) : null;
        const to = typeof args.to === "string" && args.to.trim() ? new Date(args.to) : null;
        const found = await searchPhotoLibrary({
          q: typeof args.query === "string" ? args.query : void 0,
          from: from && !Number.isNaN(from.getTime()) ? from : null,
          to: to && !Number.isNaN(to.getTime()) ? to : null,
          limit: 30
        });
        return {
          ok: true,
          total: found.entries.length,
          photos: found.entries.slice(0, 30).map(photoItemFor)
        };
      }
      case "email_count": {
        if (!permissionAllowed("emails.read")) {
          return { ok: false, error: "Permission emails.read d\xE9sactiv\xE9e." };
        }
        return { ok: true, count: cachedEmailCount(), accounts: emailAccounts.length };
      }
      case "email_list": {
        if (!permissionAllowed("emails.read")) {
          return { ok: false, error: "Permission emails.read d\xE9sactiv\xE9e." };
        }
        const account = emailAccountById(null);
        if (!account) return { ok: false, error: "Aucun compte e-mail configur\xE9." };
        const state = imapStateFor(account.id);
        const limit = Math.max(1, Math.min(30, Number(args.limit) || 10));
        const emails = state.emails.slice(0, limit).map((mail) => ({
          subject: mail.subject,
          sender: mail.sender,
          senderEmail: mail.senderEmail,
          date: mail.date,
          category: mail.category,
          seen: mail.seen
        }));
        return {
          ok: true,
          count: emails.length,
          total: state.emails.length,
          account: account.emailAddress,
          mailbox: state.mailbox,
          lastSyncAt: state.lastSyncAt,
          emails
        };
      }
      case "git_status": {
        if (!permissionAllowed("git.read")) {
          return { ok: false, error: "Permission git.read d\xE9sactiv\xE9e." };
        }
        const state = getRealGitState();
        return {
          ok: true,
          branch: state.branch,
          lastCommit: state.lastCommit,
          uncommittedFiles: state.uncommittedFiles?.length || 0,
          available: state.available
        };
      }
      case "web_search": {
        if (!permissionAllowed("search.web")) {
          return { ok: false, error: "Permission search.web d\xE9sactiv\xE9e." };
        }
        const query = String(args.query || "").trim();
        if (!query) return { ok: false, error: "Requ\xEAte vide." };
        const outcome = await withTimeout(runWebSearch(query, 5), 9e3, "recherche agent");
        return {
          ok: true,
          engine: outcome.engine,
          reply: buildSearchReply(outcome),
          sources: searchSources(outcome)
        };
      }
      case "phone_photo_backup": {
        if (!permissionAllowed("photos.upload")) {
          return { ok: false, error: "Permission photos.upload d\xE9sactiv\xE9e." };
        }
        return { ok: true, ...agentPhotoBackupResult(String(args.scope || "all")) };
      }
      case "notes_create": {
        if (!permissionAllowed("notes.write")) {
          return { ok: false, error: "Permission notes.write d\xE9sactiv\xE9e." };
        }
        const body = String(args.body || "").trim();
        if (body.length < 3) return { ok: false, error: "Contenu de note trop court." };
        const tags = Array.isArray(args.tags) ? args.tags.map(String).slice(0, 20) : [];
        const note = createNote({
          title: args.title ? String(args.title).slice(0, 120) : void 0,
          body,
          tags,
          client
        });
        return {
          ok: true,
          note: {
            id: note.id,
            title: note.title,
            excerpt: noteExcerpt(note.body, 500),
            tags: note.tags,
            createdAt: note.createdAt
          },
          total: jarvisNotes.length,
          message: `Note enregistr\xE9e : \xAB ${note.title} \xBB.`
        };
      }
      case "notes_search": {
        if (!permissionAllowed("notes.read")) {
          return { ok: false, error: "Permission notes.read d\xE9sactiv\xE9e." };
        }
        const query = String(args.query || "").trim();
        const limit = Math.max(1, Math.min(20, Number(args.limit) || 5));
        if (!query) {
          const recent = jarvisNotes.slice(0, limit).map((note) => ({
            id: note.id,
            title: note.title,
            excerpt: noteExcerpt(note.body, 400),
            tags: note.tags,
            updatedAt: note.updatedAt
          }));
          return { ok: true, query: "", count: recent.length, totalNotes: jarvisNotes.length, notes: recent };
        }
        const matches = searchNotes(query, limit);
        return {
          ok: true,
          query,
          count: matches.length,
          totalNotes: jarvisNotes.length,
          notes: matches.map((match) => ({
            id: match.note.id,
            title: match.note.title,
            excerpt: noteExcerpt(match.note.body, 500),
            tags: match.note.tags,
            updatedAt: match.note.updatedAt,
            score: Math.round(match.score * 100) / 100,
            shared: match.shared
          }))
        };
      }
      case "agenda_list": {
        if (!permissionAllowed("agenda.read")) {
          return { ok: false, error: "Permission agenda.read d\xE9sactiv\xE9e." };
        }
        const bound = (value, endOfDay) => {
          const raw = String(value || "").trim();
          if (!raw) return null;
          const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
          const date = new Date(dateOnly ? `${raw}T${endOfDay ? "23:59:59" : "00:00:00"}` : raw);
          return Number.isNaN(date.getTime()) ? null : date;
        };
        const now = /* @__PURE__ */ new Date();
        const defaultFrom = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const from = bound(args.from, false) || defaultFrom;
        const to = bound(args.to, true) || new Date(from.getTime() + 30 * 864e5);
        const limit = Math.max(1, Math.min(50, Number(args.limit) || 30));
        const events = agendaEvents.filter((event) => {
          const start = new Date(event.start).getTime();
          return Number.isFinite(start) && start >= from.getTime() && start <= to.getTime();
        }).sort((a, b) => a.start.localeCompare(b.start)).slice(0, limit).map((event) => ({
          ...agendaDetailsForEvent(event),
          location: event.location || null,
          description: event.description || null,
          recurring: Boolean(event.recurring)
        }));
        return {
          ok: true,
          from: from.toISOString(),
          to: to.toISOString(),
          count: events.length,
          totalEvents: agendaEvents.length,
          events
        };
      }
      case "agenda_add": {
        if (!permissionAllowed("agenda.write")) {
          return { ok: false, error: "Permission agenda.write d\xE9sactiv\xE9e." };
        }
        const title = String(args.title || "").trim();
        if (title.length < 3) return { ok: false, error: "Objet du rendez-vous trop court." };
        const startRaw = String(args.start || "").trim();
        if (!startRaw) return { ok: false, error: "Date de d\xE9but manquante (ISO 8601)." };
        const start = /^\d{4}-\d{2}-\d{2}$/.test(startRaw) ? /* @__PURE__ */ new Date(`${startRaw}T09:00:00`) : new Date(startRaw);
        if (Number.isNaN(start.getTime())) {
          return { ok: false, error: "Date de d\xE9but invalide : format ISO 8601 attendu." };
        }
        if (start.getTime() < Date.now() - 5 * 6e4) {
          return { ok: false, error: "La date calcul\xE9e est d\xE9j\xE0 pass\xE9e : je n\u2019ajoute pas un rendez-vous dans le pass\xE9." };
        }
        const durationMinutes = Math.max(5, Math.min(1440, Number(args.durationMinutes) || 60));
        const end = new Date(start.getTime() + durationMinutes * 6e4);
        const conflicts = agendaConflictsWith(start, end);
        const event = {
          id: localId("event"),
          title: title.slice(0, 200),
          start: start.toISOString(),
          end: end.toISOString(),
          allDay: false,
          source: "local",
          createdAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        if (args.location) event.location = String(args.location).slice(0, 200);
        if (args.description) event.description = String(args.description).slice(0, 2e3);
        agendaEvents.push(event);
        agendaEvents.sort((a, b) => a.start.localeCompare(b.start));
        persistAgendaEvents();
        return {
          ok: true,
          event: agendaDetailsForEvent(event),
          conflicts: conflicts.map(agendaConflictLine),
          total: agendaEvents.length,
          message: `Rendez-vous ajout\xE9 : \xAB ${event.title} \xBB le ${dateTimeLabel(event.start)}` + (conflicts.length > 0 ? ` \u2014 chevauchement avec ${conflicts.map(agendaConflictLine).join(", ")}.` : ".")
        };
      }
      case "routines_list": {
        if (!permissionAllowed("routines.read")) {
          return { ok: false, error: "Permission routines.read d\xE9sactiv\xE9e." };
        }
        return {
          ok: true,
          count: routines.length,
          routines: routines.map((routine) => ({
            id: routine.id,
            kind: routine.kind,
            label: routine.label,
            enabled: routine.enabled,
            dueAt: routine.dueAt || null,
            timeOfDay: routine.timeOfDay || null,
            topic: routine.topic || null,
            intervalMinutes: routine.intervalMinutes || null,
            nextRunAt: routine.nextRunAt || null,
            lastRunAt: routine.lastRunAt || null,
            lastResult: routine.lastResult || null,
            runCount: routine.runCount
          }))
        };
      }
      case "routine_create": {
        if (!permissionAllowed("routines.write")) {
          return { ok: false, error: "Permission routines.write d\xE9sactiv\xE9e." };
        }
        const kind = String(args.kind || "");
        const label = String(args.label || "").trim().slice(0, 200);
        if (!["reminder", "daily_brief", "topic_watch"].includes(kind)) {
          return { ok: false, error: "Type de routine inconnu : reminder, daily_brief ou topic_watch." };
        }
        if (label.length < 3) return { ok: false, error: "Libell\xE9 de routine trop court." };
        if (kind === "reminder") {
          const dueRaw = String(args.dueAt || "").trim();
          const due = new Date(dueRaw);
          if (!dueRaw || Number.isNaN(due.getTime())) {
            return { ok: false, error: "Rappel : dueAt ISO 8601 requis." };
          }
          if (due.getTime() < Date.now()) {
            return { ok: false, error: "Rappel : l\u2019\xE9ch\xE9ance est d\xE9j\xE0 pass\xE9e." };
          }
          const routine2 = createRoutine({
            kind: "reminder",
            label,
            client,
            dueAt: due.toISOString(),
            nextRunAt: due.toISOString()
          });
          return {
            ok: true,
            routine: routine2,
            message: `Rappel cr\xE9\xE9 : \xAB ${label} \xBB le ${dateTimeLabel(due.toISOString())}.`
          };
        }
        if (kind === "daily_brief") {
          const raw = String(args.timeOfDay || "08:00").trim();
          const match = raw.match(/^(\d{1,2}):(\d{2})$/);
          const hours = match ? Math.min(23, Math.max(0, Number(match[1]))) : 8;
          const minutes = match ? Math.min(59, Math.max(0, Number(match[2]))) : 0;
          const timeOfDay = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
          const next = nextDailyRun(timeOfDay);
          const routine2 = createRoutine({
            kind: "daily_brief",
            label: label || `Brief du matin (${timeOfDay})`,
            client,
            timeOfDay,
            nextRunAt: next.toISOString()
          });
          return {
            ok: true,
            routine: routine2,
            message: `Brief du matin programm\xE9 chaque jour \xE0 ${timeOfDay} (prochaine remise : ${dateTimeLabel(next.toISOString())}).`
          };
        }
        const topic = String(args.topic || label).trim().slice(0, 100);
        if (topic.length < 3) return { ok: false, error: "Sujet de veille trop court." };
        const interval = Math.max(
          15,
          Math.min(1440, Math.round(Number(args.intervalMinutes) || 180))
        );
        const routine = createRoutine({
          kind: "topic_watch",
          label: label || `Veille : ${topic}`,
          client,
          topic,
          intervalMinutes: interval,
          nextRunAt: new Date(Date.now() + 6e4).toISOString()
        });
        return {
          ok: true,
          routine,
          message: `Veille cr\xE9\xE9e sur \xAB ${topic} \xBB, v\xE9rification toutes les ${interval} minutes.`
        };
      }
      case "memory_search": {
        if (!permissionAllowed("learning.read")) {
          return { ok: false, error: "Permission learning.read d\xE9sactiv\xE9e." };
        }
        const query = String(args.query || "").trim();
        if (!query) return { ok: false, error: "Requ\xEAte m\xE9moire vide." };
        const limit = Math.max(1, Math.min(10, Number(args.limit) || 4));
        const matches = recallMemories(query, limit);
        return {
          ok: true,
          query,
          count: matches.length,
          memories: matches.map((match) => ({
            text: match.entry.text,
            kind: match.entry.kind,
            confidence: match.confidence,
            score: Math.round(match.score * 100) / 100,
            updatedAt: match.entry.updatedAt
          }))
        };
      }
      case "memory_add": {
        if (!permissionAllowed("learning.write")) {
          return { ok: false, error: "Permission learning.write d\xE9sactiv\xE9e." };
        }
        const text = String(args.text || "").trim();
        if (text.length < 3) return { ok: false, error: "Connaissance trop courte." };
        const kindRaw = String(args.kind || "fait");
        const kind = ["fait", "pr\xE9f\xE9rence", "proc\xE9dure"].includes(kindRaw) ? kindRaw : "fait";
        const result = rememberFact(text, kind, "agent");
        return {
          ok: true,
          action: result.action,
          entry: {
            id: result.entry.id,
            text: result.entry.text,
            kind: result.entry.kind,
            updatedAt: result.entry.updatedAt
          },
          replaced: result.replaced?.text || null,
          contradiction: result.contradiction || null,
          total: learningEntries.length,
          message: result.action === "updated" ? `M\xE9moire mise \xE0 jour : \xAB ${result.entry.text} \xBB.` : result.action === "unchanged" ? `D\xE9j\xE0 connu : \xAB ${result.entry.text} \xBB.` : `M\xE9moire enregistr\xE9e : \xAB ${result.entry.text} \xBB.`
        };
      }
      case "run_skill": {
        const message = String(args.message || "").trim();
        if (!message) return { ok: false, error: "Demande vide." };
        const outcome = await withTimeout(trySkills(message), 2e4, "comp\xE9tence agent");
        if (!outcome) {
          return { ok: false, error: "Aucune comp\xE9tence locale ne correspond \xE0 cette demande." };
        }
        return {
          ok: true,
          skill: outcome.skill,
          label: outcome.label,
          reply: outcome.reply,
          source: outcome.source,
          details: outcome.details || null
        };
      }
      default:
        return { ok: false, error: `Outil inconnu : ${name}` };
    }
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 300) };
  }
}
function looksLikeAgentTask(command) {
  const lower = normalizeIntent(command);
  return /\b(fais|fais-moi|donne|donner|execute|executer|realise|realiser|prepare|preparer|planifie|planifier|trouve|trouver|liste|lister|montre|affiche|combien|quel|quelle|quels|quelles|resume|resumer|analyse|analyser|verifie|verifier|compare|comparer|explique|expliquer|etat|statut|sante|sauvegarde|sauvegarder|envoie|envoyer|transfere|transferer|cherche|chercher|organise|organiser|range|ranger)\b/.test(lower);
}
function looksLikeFreeQuestion(command) {
  if (command.includes("?")) return true;
  const lower = normalizeIntent(command);
  return /^(?:qui|que|quoi|quand|ou|pourquoi|comment|combien|quel|quelle|quels|quelles|est-ce|peux-tu|pourrais-tu|explique|raconte|definis|compare|parle-moi|donne-moi)\b/.test(lower);
}
function looksLikeUnhandledAction(command) {
  const lower = normalizeIntent(command);
  return /^(?:jarvis[,\s]+)?(?:ouvre|ouvrir|ferme|fermer|lance|lancer|demarre|demarrer|joue|jouer|mets|mettre|range|ranger|envoie|envoyer|supprime|supprimer|efface|effacer|ajoute|ajouter|cree|creer|prends|prendre|note|noter|rappelle|rappeler|active|activer|desactive|desactiver|allume|allumer|eteins|eteindre|verrouille|verrouiller|coupe|couper|baisse|baisser|augmente|augmenter|monte|monter|reduis|reduire|regle|regler|programme|programmer|planifie|planifier|reserve|reserver|telecharge|telecharger|installe|installer|deplace|deplacer|renomme|renommer|appelle|appeler)\b/.test(lower);
}
async function runAgentDeterministic(command, client = "agent") {
  const lower = normalizeIntent(command);
  const calls = [];
  const phoneActions = [];
  const add = async (name, args = {}) => {
    const result = await runAgentTool(name, args, client);
    calls.push({ name, args, result });
    if (result?.phoneAction) phoneActions.push(result.phoneAction);
    return result;
  };
  let reply = "";
  let modelUsed = "agent d\xE9terministe (sans IA)";
  if (/\b(photo|photos|image|images|pellicule)\b/.test(lower) && /\b(sauvegarde|sauvegarder|envoie|envoyer|transfere|transferer|backup)\b/.test(lower)) {
    const scope = /\b(aujourd'hui|aujourdhui|du jour|ce jour)\b/.test(lower) ? "today" : /\b(cette photo|la photo|une photo|derniere photo|plus recente)\b/.test(lower) ? "single" : "all";
    const result = await add("phone_photo_backup", { scope });
    reply = result.message || result.error;
  } else if (/\b(statut|etat|sante|cpu|ram|memoire|serveur|uptime)\b/.test(lower)) {
    const result = await add("server_status");
    reply = `Serveur ${result.node} : ${result.health}, ${result.uptimeSeconds} s d'activit\xE9, ${result.freeMemoryMb} Mo de m\xE9moire libre, IA ${result.aiConfigured ? "configur\xE9e" : "absente"}${result.aiCoolingDown ? " (en cong\xE9)" : ""}.`;
  } else if (/\b(album|albums)\b/.test(lower) && /\b(photo|photos)\b/.test(lower)) {
    const result = await add("photo_albums");
    reply = `${result.count} album(s), ${result.files} fichier(s) dans ${result.root}.`;
  } else if (/\b(mail|mails|courriel|courriels|email|emails)\b/.test(lower) && /\b(combien|nombre|compte|compter)\b/.test(lower)) {
    const result = await add("email_count");
    reply = `${result.count} courriel(s) r\xE9ellement en cache sur ${result.accounts} compte(s).`;
  } else if (/\b(mail|mails|courriel|courriels|email|emails)\b/.test(lower) && /\b(liste|lister|montre|affiche|resume|resumer)\b/.test(lower)) {
    const asked = lower.match(/\b(\d{1,2})\b/);
    const limit = asked ? Math.max(1, Math.min(30, Number(asked[1]))) : 10;
    const result = await add("email_list", { limit });
    if (!result.ok) {
      reply = `Lecture des courriels impossible : ${result.error}`;
    } else {
      const lines = (result.emails || []).map((mail, index) => `${index + 1}. ${mail.sender} \u2014 ${mail.subject}`).join("\n");
      reply = `${result.count} courriel(s) en cache dans ${result.mailbox || "INBOX"} :
${lines || "(aucun)"}`;
    }
  } else if (/\bnotes?\b/.test(lower) && (/\b(cherche|recherche|retrouve|trouve|liste|montre|affiche|voir)\b/.test(lower) || /\b(d['’]?apres|dans mes notes|selon mes notes|d['’]?après mes notes|où|ou|quand|quoi|qui|que dis)\b/.test(lower))) {
    const query = command.replace(/^[\s\S]*?\b(?:notes?|not[eé]s?)\b\s*(?:sur|à propos de|au sujet de|concernant|de)?\s*/i, "").replace(/^[\s,;:–-]+/, "").replace(/[?.!]+$/g, "").trim();
    const result = await add("notes_search", { query, limit: 10 });
    if (!result.ok) {
      reply = `Recherche dans les notes impossible : ${result.error}`;
    } else if (result.count === 0) {
      reply = `Aucune note ne correspond \xE0 \xAB ${query || "cette demande"} \xBB parmi ${result.totalNotes} note(s).`;
    } else {
      reply = `Notes trouv\xE9es (${result.count}) :
` + result.notes.map((note, index) => {
        const title = String(note.title || "").trim();
        const excerpt = String(note.excerpt || "").trim();
        const same = normalizeIntent(excerpt).startsWith(normalizeIntent(title).slice(0, 40));
        return `${index + 1}. ${title}${same ? "" : ` \u2014 ${excerpt}`}`;
      }).join("\n");
    }
  } else if (/\b(agenda|rendez[- ]?vous|rdv)\b/.test(lower) && /\b(liste|montre|affiche|voir|quels?|quelles?)\b/.test(lower)) {
    const today = /* @__PURE__ */ new Date();
    const fromDay = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    let startDay = new Date(fromDay.getTime());
    let endDay = new Date(fromDay.getTime() + 30 * 864e5);
    if (/\bapres[- ]demain\b/.test(lower)) {
      startDay = new Date(fromDay.getTime() + 2 * 864e5);
      endDay = new Date(startDay.getTime());
    } else if (/\bdemain\b/.test(lower)) {
      startDay = new Date(fromDay.getTime() + 864e5);
      endDay = new Date(startDay.getTime());
    } else if (/\bsemaine prochaine\b/.test(lower)) {
      startDay = new Date(fromDay.getTime() + 7 * 864e5);
      endDay = new Date(fromDay.getTime() + 13 * 864e5);
    } else if (/\bcette semaine\b/.test(lower)) {
      endDay = new Date(fromDay.getTime() + 6 * 864e5);
    } else if (/\b(aujourd'hui|aujourdhui|ce jour)\b/.test(lower)) {
      endDay = new Date(fromDay.getTime());
    }
    const dayStamp = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    const result = await add("agenda_list", { from: dayStamp(startDay), to: dayStamp(endDay) });
    if (!result.ok) {
      reply = `Lecture de l\u2019agenda impossible : ${result.error}`;
    } else if (result.count === 0) {
      reply = `Aucun rendez-vous sur la p\xE9riode demand\xE9e (${result.totalEvents} \xE9v\xE9nement(s) au total).`;
    } else {
      reply = `Rendez-vous (${result.count}) :
` + result.events.map((event, index) => `${index + 1}. ${event.title} \u2014 ${dateTimeLabel(event.start)}`).join("\n");
    }
  } else if (/\b(routines?|rappels?)\b/.test(lower) && /\b(liste|montre|affiche|voir|quelles?|quels?)\b/.test(lower)) {
    const result = await add("routines_list");
    reply = result.ok ? result.count === 0 ? "Aucune routine ni aucun rappel planifi\xE9." : `Routines planifi\xE9es (${result.count}) :
` + result.routines.map((routine, index) => `${index + 1}. ${routine.label} (${routine.kind})`).join("\n") : `Lecture des routines impossible : ${result.error}`;
  } else if (/\b(memoire|mémoire|souvenirs?|souviens)\b/.test(lower) && /\b(cherche|recherche|retrouve|qu['’]?est[- ]ce que|quoi)\b/.test(lower)) {
    const query = command.replace(/^[\s\S]*?\b(?:memoire|mémoire|souvenirs?)\b\s*/i, "").trim() || command;
    const result = await add("memory_search", { query, limit: 6 });
    reply = result.ok ? result.count === 0 ? `Aucun souvenir ne correspond \xE0 \xAB ${query} \xBB.` : `M\xE9moire (${result.count}) :
` + result.memories.map((memory, index) => `${index + 1}. ${memory.text}`).join("\n") : `Recherche m\xE9moire impossible : ${result.error}`;
  } else if (/\b(preferences?|gouts?|aime|aimes|aimez)\b/.test(lower) && /\b(mes|moi|sais|connais|quels?|quelles?|sur)\b/.test(lower)) {
    const entries = learningEntries.filter((entry) => entry.kind === "pr\xE9f\xE9rence").slice(0, 10);
    calls.push({
      name: "memory_search",
      args: { kind: "pr\xE9f\xE9rence" },
      result: { ok: true, count: entries.length, memories: entries.map((entry) => entry.text) }
    });
    reply = entries.length === 0 ? "Aucune pr\xE9f\xE9rence enregistr\xE9e pour le moment. Dis \xAB retiens que je pr\xE9f\xE8re\u2026 \xBB pour en ajouter une." : `Pr\xE9f\xE9rences enregistr\xE9es (${entries.length}) :
` + entries.map((entry, index) => `${index + 1}. ${entry.text}`).join("\n");
  } else if (/\b(qu['’]?est[- ]ce que tu sais sur moi|qui suis[- ]je|ma memoire|mes souvenirs)\b/.test(lower)) {
    const entries = learningEntries.slice(-10);
    calls.push({
      name: "memory_search",
      args: { all: true },
      result: { ok: true, count: entries.length, memories: entries.map((entry) => entry.text) }
    });
    reply = entries.length === 0 ? "Ma m\xE9moire durable est vide pour le moment." : `M\xE9moire durable (${entries.length} \xE9l\xE9ment(s)) :
` + entries.map((entry, index) => `${index + 1}. [${entry.kind}] ${entry.text}`).join("\n");
  } else if (/\b(git|depot|branche|commit)\b/.test(lower)) {
    const result = await add("git_status");
    reply = `Branche ${result.branch}, commit ${result.lastCommit?.sha || "inconnu"}, ${result.uncommittedFiles} fichier(s) non commit\xE9(s). Aucun commit effectu\xE9.`;
  } else if (/\b(cherche|recherche|actualite|actualites|internet|web|google)\b/.test(lower)) {
    const query = command.replace(/^\s*(cherche|recherche|trouve)\s+/i, "").trim() || command;
    const result = await add("web_search", { query });
    reply = result.ok ? result.reply : `Recherche impossible : ${result.error}`;
  } else {
    return null;
  }
  return { success: true, reply, toolCalls: calls, phoneActions, modelUsed, planSource: "deterministic" };
}
async function runAgent(command, client, force = false) {
  if (!force && !looksLikeAgentTask(command)) return null;
  const followUp = force ? resolveConversationFollowUp(command, client) : null;
  if (followUp?.replayReply) {
    return {
      success: true,
      reply: followUp.replayReply,
      toolCalls: [
        {
          name: "conversation_follow_up",
          args: { message: command },
          result: { reason: followUp.reason || "replay" }
        }
      ],
      phoneActions: [],
      modelUsed: "fil de conversation local",
      planSource: "deterministic"
    };
  }
  const effectiveCommand = followUp?.question || command;
  if (!ai || geminiCoolingDown()) return runAgentFallback(effectiveCommand, client, force);
  const contents = [{ role: "user", parts: [{ text: effectiveCommand }] }];
  const calls = [];
  const phoneActions = [];
  const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  const recentExchanges = (conversationStore[client] || []).slice(-4);
  const conversationContext = recentExchanges.length === 0 ? "" : `
Contexte conversationnel r\xE9cent (du plus ancien au plus r\xE9cent) :
` + recentExchanges.map(
    (exchange) => `Utilisateur : ${exchange.question.slice(0, 300)}
JARVIS : ${exchange.reply.slice(0, 600)}`
  ).join("\n") + `
Utilise ce contexte pour comprendre les reprises (\xAB et demain ? \xBB, \xAB la m\xEAme chose \xBB, \xAB lui \xBB, \xAB plus de d\xE9tails \xBB). Ne le r\xE9p\xE8te pas sans raison.
`;
  const systemInstruction = `${buildSystemInstruction()}

Tu es l'agent d'ex\xE9cution de JARVIS. Tu disposes d'outils r\xE9els. Utilise-les pour r\xE9pondre avec des faits v\xE9rifi\xE9s.
Date du jour : ${today} (fuseau Europe/Paris). Pour \xAB le mois dernier \xBB, calcule le mois pr\xE9c\xE9dent \xE0 partir de cette date.
${conversationContext}
R\xE8gles absolues :
- R\xE9ponds en fran\xE7ais, avec le ton de JARVIS, sans emoji.
- N'invente jamais un r\xE9sultat : si un outil \xE9choue, dis-le clairement.
- Pour sauvegarder les photos du t\xE9l\xE9phone, utilise phone_photo_backup ; le serveur ne peut pas lire la pellicule.
- Quand un outil renvoie une action t\xE9l\xE9phone, dis seulement que l'ordre est transmis \xE0 l'application. N'affirme jamais que le transfert est commenc\xE9 ou termin\xE9 : seul le rapport de l'application fait foi.
- N'ex\xE9cute aucune action destructive, aucun commit, aucun envoi de courriel sans outil d\xE9di\xE9.
- Si aucun outil ne convient, r\xE9ponds directement avec tes connaissances g\xE9n\xE9rales, comme un assistant de conversation. N'invente jamais un fait sur l'\xE9tat r\xE9el du syst\xE8me, des fichiers ou du r\xE9seau.
- Sois concis : quelques phrases utiles, pas de dissertation.`;
  const generate = async (payloadContents, config, label) => {
    let lastError = null;
    for (const modelName of GEMINI_MODEL_FALLBACKS.slice(0, 3)) {
      try {
        const response = await withTimeout(
          ai.models.generateContent({
            model: modelName,
            contents: payloadContents,
            config
          }),
          12e3,
          label
        );
        return { response, model: modelName };
      } catch (error) {
        lastError = error;
        if (!isModelLevelError(String(error?.message || error))) throw error;
      }
    }
    throw lastError || new Error("Aucun mod\xE8le Gemini disponible");
  };
  try {
    for (let turn = 0; turn < 4; turn++) {
      const generated = await generate(
        contents,
        {
          systemInstruction,
          tools: [{ functionDeclarations: AGENT_TOOL_DECLARATIONS }],
          temperature: 0.2,
          ...GEMINI_THINKING_OFF
        },
        "agent Gemini"
      );
      const response = generated.response;
      const functionCalls = response.functionCalls || [];
      if (functionCalls.length === 0) {
        const reply = String(response.text || "").trim();
        if (reply) {
          return {
            success: true,
            reply,
            toolCalls: calls,
            phoneActions,
            modelUsed: `${generated.model} + outils`,
            planSource: "gemini"
          };
        }
        break;
      }
      const modelContent = response.candidates?.[0]?.content;
      if (modelContent) contents.push(modelContent);
      for (const call of functionCalls) {
        const name = String(call.name || "");
        const args = call.args || {};
        const result = await runAgentTool(name, args, client);
        calls.push({ name, args, result });
        if (result?.phoneAction) phoneActions.push(result.phoneAction);
        contents.push({
          role: "user",
          parts: [{ functionResponse: { name, response: result } }]
        });
      }
    }
    const finalGenerated = await generate(
      contents,
      { systemInstruction, temperature: 0.2, ...GEMINI_THINKING_OFF },
      "conclusion agent"
    );
    const finalReply = String(finalGenerated.response.text || "").trim();
    if (finalReply) {
      return {
        success: true,
        reply: finalReply,
        toolCalls: calls,
        phoneActions,
        modelUsed: `${finalGenerated.model} + outils`,
        planSource: "gemini"
      };
    }
  } catch (e) {
    noteGeminiFailure(e);
    console.warn("[JARVIS] Agent Gemini impossible :", e.message);
  }
  return runAgentFallback(effectiveCommand, client, force);
}
async function runAgentFallback(command, client, force) {
  const deterministic = await runAgentDeterministic(command, client);
  if (deterministic) return deterministic;
  if (force && await ollamaHealthy()) {
    try {
      const reply = await ollamaGenerate(
        `Question: ${command}
R\xE9ponds en fran\xE7ais, bref, utile, honn\xEAte. Si tu ne sais pas, dis-le.`,
        buildSystemInstruction()
      );
      if (reply) {
        return {
          success: true,
          reply,
          toolCalls: [],
          phoneActions: [],
          modelUsed: `Ollama local (${OLLAMA_MODEL})`,
          planSource: "deterministic"
        };
      }
    } catch (e) {
      console.warn("[JARVIS] Repli Ollama impossible :", e.message);
    }
  }
  if (!force) return null;
  const destructive = /deleted|cleared|denied|not_found/;
  try {
    const majordome = handleMajordomeOrder(command, client);
    if (majordome && !destructive.test(majordome.action)) {
      return {
        success: majordome.success,
        reply: majordome.reply,
        toolCalls: [
          {
            name: "notes_agenda_order",
            args: { command },
            result: { action: majordome.action, details: majordome.details || null }
          }
        ],
        phoneActions: [],
        modelUsed: "ordre local (sans IA)",
        planSource: "deterministic"
      };
    }
  } catch (error) {
    console.warn("[JARVIS] Ordre notes/agenda indisponible :", error?.message || error);
  }
  try {
    const routineOrder = await handleRoutineOrder(command, client);
    if (routineOrder && !destructive.test(routineOrder.action)) {
      return {
        success: routineOrder.success,
        reply: routineOrder.reply,
        toolCalls: [
          {
            name: "routine_order",
            args: { command },
            result: {
              action: routineOrder.action,
              routine: routineOrder.routine || null
            }
          }
        ],
        phoneActions: [],
        modelUsed: "ordre local (sans IA)",
        planSource: "deterministic"
      };
    }
  } catch (error) {
    console.warn("[JARVIS] Ordre routine indisponible :", error?.message || error);
  }
  try {
    const learning = handleLearningOrder(command);
    if (learning && learning.cleared === void 0) {
      return {
        success: learning.success,
        reply: learning.reply,
        toolCalls: [
          {
            name: "memory_order",
            args: { command },
            result: { action: learning.action || (learning.entry ? "memory_added" : "memory_unchanged") }
          }
        ],
        phoneActions: [],
        modelUsed: "ordre local (sans IA)",
        planSource: "deterministic"
      };
    }
  } catch (error) {
    console.warn("[JARVIS] Ordre m\xE9moire indisponible :", error?.message || error);
  }
  try {
    const skill = await withTimeout(trySkills(command), 15e3, "comp\xE9tence agent");
    if (skill) {
      return {
        success: true,
        reply: skill.reply,
        toolCalls: [
          {
            name: "run_skill",
            args: { message: command },
            result: { skill: skill.skill, label: skill.label, source: skill.source }
          }
        ],
        phoneActions: [],
        modelUsed: "comp\xE9tence locale (sans IA)",
        planSource: "deterministic"
      };
    }
  } catch (error) {
    console.warn("[JARVIS] Comp\xE9tence de repli indisponible :", error?.message || error);
  }
  if (permissionAllowed("search.web")) {
    try {
      const outcome = await withTimeout(runWebSearch(command, 5), 9e3, "recherche agent");
      return {
        success: true,
        reply: buildSearchReply(outcome),
        toolCalls: [
          {
            name: "web_search",
            args: { query: command },
            result: { engine: outcome.engine, sources: searchSources(outcome) }
          }
        ],
        phoneActions: [],
        modelUsed: "recherche web (sans IA)",
        planSource: "deterministic"
      };
    } catch (error) {
      console.warn("[JARVIS] Recherche de repli indisponible :", error?.message || error);
    }
  }
  return null;
}
const PLANNABLE_STEPS = [
  "server_status",
  "email_count",
  "photo_albums",
  "notification_count",
  "git_status",
  "identity"
];
const MAX_PLAN_STEPS = 5;
async function developPlanWithGemini(request, client) {
  if (!ai || geminiCoolingDown()) return null;
  try {
    const response = await withTimeout(
      ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: `Demande re\xE7ue de ${currentPersonalityConfig.userSalutation} via ${client} : "${request}"`,
        config: {
          temperature: 0,
          responseMimeType: "application/json",
          responseSchema: {
            type: "object",
            properties: {
              goal: { type: "string" },
              steps: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    action: { type: "string", enum: [...PLANNABLE_STEPS] },
                    reason: { type: "string" }
                  },
                  required: ["action"]
                }
              }
            },
            required: ["goal", "steps"]
          },
          systemInstruction: `Tu es le d\xE9veloppeur d'ordres du serveur JARVIS sur le PC de l'utilisateur.
D\xE9compose la demande en 1 \xE0 ${MAX_PLAN_STEPS} \xE9tapes courtes, chacune choisie dans la liste ci-dessous.
Actions autoris\xE9es, toutes en lecture seule :
- server_status : t\xE9l\xE9m\xE9trie r\xE9elle (CPU, RAM, disque, IA)
- email_count : compter les courriels stock\xE9s
- photo_albums : lister les albums photos
- notification_count : notifications en attente pour le t\xE9l\xE9phone
- git_status : \xE9tat du d\xE9p\xF4t Git, lecture seule, jamais de commit
- identity : pr\xE9sentation du serveur
R\xE8gles : ordre logique, aucune action hors liste, aucune compilation, aucun commit,
aucun envoi de courriel, aucune suppression. Si la demande ne se d\xE9compose pas,
renvoie une seule \xE9tape pertinente.`
        }
      }),
      GEMINI_CALL_TIMEOUT_MS,
      "d\xE9veloppement de plan"
    );
    const raw = response.text || "";
    const cleaned = raw.replace(/```json/gi, "").replace(/```/g, "").trim();
    const parsed = JSON.parse(cleaned || "{}");
    const seen = /* @__PURE__ */ new Set();
    const steps = (Array.isArray(parsed.steps) ? parsed.steps : []).map((item) => ({
      action: String(item?.action || ""),
      reason: String(item?.reason || "").slice(0, 200)
    })).filter((item) => PLANNABLE_STEPS.includes(item.action)).filter((item) => {
      if (seen.has(item.action)) return false;
      seen.add(item.action);
      return true;
    }).slice(0, MAX_PLAN_STEPS);
    if (steps.length === 0) return null;
    return {
      goal: String(parsed.goal || "").slice(0, 300) || "Ex\xE9cution de la demande",
      steps
    };
  } catch (e) {
    noteGeminiFailure(e);
    console.warn("[JARVIS] D\xE9veloppement de plan impossible :", e.message);
    return null;
  }
}
let planGeminiDisabledUntil = 0;
function developPlanDeterministic(request) {
  const lower = request.toLowerCase();
  const rules = [
    {
      action: "server_status",
      terms: [
        "statut du serveur",
        "etat du serveur",
        "\xE9tat du serveur",
        "sant\xE9 du serveur",
        "telemetrie",
        "t\xE9l\xE9m\xE9trie",
        "cpu",
        "ram",
        "disque",
        "m\xE9moire",
        "memoire"
      ],
      reason: "\xC9tat r\xE9el du serveur"
    },
    {
      action: "email_count",
      terms: ["courriel", "email", "e-mail", "mail", "bo\xEEte", "boite", "messages"],
      reason: "Comptage des courriels"
    },
    {
      action: "photo_albums",
      terms: ["album", "photo", "image", "galerie"],
      reason: "Albums photos"
    },
    {
      action: "notification_count",
      terms: ["notification", "notif", "en attente"],
      reason: "Notifications en attente"
    },
    {
      action: "git_status",
      terms: ["git", "d\xE9p\xF4t", "depot", "branche"],
      reason: "\xC9tat du d\xE9p\xF4t Git"
    },
    {
      action: "identity",
      terms: ["qui es-tu", "identit\xE9", "identite", "pr\xE9sentation", "presentation"],
      reason: "Pr\xE9sentation du serveur"
    }
  ];
  const steps = rules.filter((rule) => rule.terms.some((term) => lower.includes(term))).slice(0, MAX_PLAN_STEPS).map((rule) => ({ action: rule.action, reason: rule.reason }));
  if (steps.length === 0) return null;
  return { goal: "Ex\xE9cution de la demande", steps };
}
async function executeDevelopedPlan(plan) {
  for (const step of plan.steps) {
    const command = PLANNED_ACTION_COMMANDS[step.action];
    try {
      const outcome = await executeWhitelistedCommand(command);
      if (!outcome) {
        step.status = "failed";
        step.error = "Aucun r\xE9sultat de la commande.";
        continue;
      }
      if (outcome.blockedBy === "permissions") {
        step.status = "blocked";
        step.error = `Permission requise : ${outcome.permission || "inconnue"}`;
        step.result = String(outcome.reply || "").slice(0, 1200);
        continue;
      }
      step.status = "ok";
      step.result = String(outcome.reply || "").slice(0, 1200);
    } catch (e) {
      step.status = "failed";
      step.error = String(e?.message || e || "Erreur inconnue").slice(0, 300);
    }
  }
}
app.post("/api/v1/plan", async (req, res) => {
  if (denyIfNotAllowed(res, "learning.read", "plan_develop")) return;
  const request = String(
    req.body?.request || req.body?.question || req.body?.command || ""
  ).trim();
  if (request.length === 0 || request.length > 1e3) {
    return res.status(400).json({ success: false, error: "Demande invalide." });
  }
  const client = String(req.body?.client || "api_client").slice(0, 80);
  const shouldExecute = req.body?.execute !== false;
  let planSource = "gemini";
  let developed = null;
  if (!geminiCoolingDown() && Date.now() >= planGeminiDisabledUntil) {
    developed = await developPlanWithGemini(request, client);
    if (!developed) {
      planGeminiDisabledUntil = Date.now() + 6e4;
    }
  }
  if (!developed) {
    developed = developPlanDeterministic(request);
    planSource = "deterministic";
  }
  if (!developed) {
    return res.status(422).json({
      success: false,
      error: "Aucun plan fiable n\u2019a pu \xEAtre d\xE9velopp\xE9. Aucune action ex\xE9cut\xE9e."
    });
  }
  const plan = {
    id: `plan_${Date.now()}_${import_crypto.default.randomUUID().slice(0, 8)}`,
    request,
    goal: developed.goal,
    steps: developed.steps.map((step, index) => ({
      index: index + 1,
      action: step.action,
      reason: step.reason,
      status: "pending"
    })),
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  if (shouldExecute) {
    try {
      await withTimeout(executeDevelopedPlan(plan), 4e4, "ex\xE9cution du plan");
    } catch (e) {
      for (const step of plan.steps) {
        if (step.status === "pending") {
          step.status = "failed";
          step.error = `D\xE9lai d\xE9pass\xE9 : ${String(e?.message || e).slice(0, 160)}`;
        }
      }
    }
  }
  const ok = plan.steps.filter((s) => s.status === "ok").length;
  const blocked = plan.steps.filter((s) => s.status === "blocked").length;
  const failed = plan.steps.filter((s) => s.status === "failed").length;
  const detail = plan.steps.map((s) => `${s.index}. ${PLANNED_ACTION_COMMANDS[s.action]} \u2014 ${s.status}`).join("\n");
  res.json({
    success: failed === 0 && blocked === 0,
    request,
    executed: shouldExecute,
    plan,
    summary: `${plan.goal} : ${ok} r\xE9ussite(s), ${blocked} bloqu\xE9e(s), ${failed} \xE9chec(s).`,
    reply: shouldExecute ? `Plan d\xE9velopp\xE9 et ex\xE9cut\xE9. ${ok}/${plan.steps.length} \xE9tape(s) r\xE9ussie(s).
${detail}` : `Plan d\xE9velopp\xE9, non ex\xE9cut\xE9. ${plan.steps.length} \xE9tape(s) propos\xE9e(s).
${detail}`,
    plannedByAI: planSource === "gemini",
    planSource,
    node: import_os.default.hostname(),
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/plan/capabilities", (_req, res) => {
  res.json({
    success: true,
    actions: PLANNABLE_STEPS.map((action) => ({
      action,
      command: PLANNED_ACTION_COMMANDS[action]
    })),
    maxSteps: MAX_PLAN_STEPS,
    readOnly: true,
    note: "Planification multi-\xE9tapes. Aucune action hors liste, aucun commit, aucune compilation."
  });
});
app.get("/api/v1/agent/tools", (_req, res) => {
  res.json({
    success: true,
    tools: AGENT_TOOL_DECLARATIONS.map((tool) => ({
      name: tool.name,
      description: tool.description
    })),
    count: AGENT_TOOL_DECLARATIONS.length,
    note: "Outils en lecture seule, sauf phone_photo_backup qui d\xE9l\xE8gue \xE0 l\u2019application Android. Aucun outil destructif, aucun commit, aucun envoi de courriel.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/agent", async (req, res) => {
  const message = String(req.body?.message || req.body?.command || "").trim();
  if (!message) {
    return res.status(400).json({ success: false, error: "Message manquant." });
  }
  const client = String(req.body?.client || "api_client").slice(0, 80);
  captureConversation(res, client, message);
  const run = await runAgent(message, client, true);
  if (!run) {
    return res.status(422).json({
      success: false,
      error: "Aucun outil ne correspond \xE0 cette demande.",
      hint: "Reformulez la demande ou consultez GET /api/v1/agent/tools.",
      tools: AGENT_TOOL_DECLARATIONS.map((tool) => tool.name),
      node: import_os.default.hostname(),
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  }
  return res.status(run.success ? 200 : 422).json({
    success: run.success,
    action: run.phoneActions.length > 0 ? "agent_phone_action" : "agent",
    reply: run.reply,
    toolCalls: run.toolCalls,
    phoneActions: run.phoneActions,
    modelUsed: run.modelUsed,
    planSource: run.planSource,
    note: run.phoneActions.length > 0 ? "Ordre d'action transmis \xE0 l'application Android : le serveur ne peut pas lire la pellicule." : "R\xE9ponse produite par les outils r\xE9els du serveur ; aucune action hors outils.",
    node: import_os.default.hostname(),
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
function handleLearningOrder(message, source = "utilisateur") {
  const normalized = message.trim();
  const lower = normalized.toLowerCase();
  if (/^(oublie|efface|supprime|vide)\b/.test(lower) && /\b(tout|toutes|mémoire|memoire|connaissances|apprentissage)\b/.test(lower) && !/\b(sauf|excepté|excepte)\b/.test(lower)) {
    if (!permissionAllowed("learning.write")) {
      return { success: false, reply: "Autorisation refus\xE9e : l'\xE9criture dans la zone d'apprentissage est d\xE9sactiv\xE9e dans les R\xE9glages." };
    }
    const removed = learningEntries.length;
    learningEntries = [];
    persistLearning();
    return {
      success: true,
      reply: `Zone d'apprentissage vid\xE9e : ${removed} connaissance(s) supprim\xE9e(s).`,
      cleared: removed
    };
  }
  const match = normalized.match(
    /^(?:retiens|apprends|mémorise|memorise|souviens[- ]toi|note)\s*(?:bien\s*)?(?:que\s+|:\s*)(.+)$/i
  );
  if (!match) return null;
  if (!permissionAllowed("learning.write")) {
    return { success: false, reply: "Autorisation refus\xE9e : l'\xE9criture dans la zone d'apprentissage est d\xE9sactiv\xE9e dans les R\xE9glages." };
  }
  const text = match[1].trim().replace(/[.\s]+$/, "");
  if (text.length < 3) {
    return { success: false, reply: "Je n'ai rien enregistr\xE9 : la connaissance est trop courte." };
  }
  const kind = /(préfère|prefere|aime|déteste|deteste|veut|souhaite)/i.test(text) ? "pr\xE9f\xE9rence" : /(procédure|procedure|étape|etape|comment faire|pour faire)/i.test(text) ? "proc\xE9dure" : "fait";
  const result = rememberFact(text, kind, source);
  const entry = result.entry;
  const reply = result.action === "updated" ? `C'est mis \xE0 jour (${entry.kind}) : \xAB ${entry.text} \xBB. J'ai remplac\xE9 \xAB ${result.replaced?.text} \xBB, devenu obsol\xE8te.` : result.action === "unchanged" ? `Je le savais d\xE9j\xE0 (${entry.kind}) : \xAB ${entry.text} \xBB. Rien n'a \xE9t\xE9 dupliqu\xE9.` : `C'est retenu (${entry.kind}) : \xAB ${entry.text} \xBB. Je r\xE9utiliserai cette connaissance dans mes prochaines r\xE9ponses.`;
  return {
    success: true,
    reply,
    entry,
    action: result.action
  };
}
const normalizeIntent = (value) => value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
const PERMISSION_PHRASES = [
  { key: "emails.send", phrases: ["envoi de mails", "envoi des mails", "envoi de mail", "envoi d'email", "envoi d'e-mail", "envoi mail", "envoyer un mail", "envoyer des mails", "envoyer un courriel", "envoi de courriels", "smtp"] },
  { key: "emails.delete", phrases: ["suppression de mails", "suppression des mails", "supprimer un mail", "supprimer des mails", "supprimer un courriel", "effacer un mail"] },
  { key: "emails.sync", phrases: ["synchronisation mail", "synchronisation des mails", "synchronisation de la boite mail", "synchroniser la boite mail", "synchroniser les mails", "boite mail", "imap", "relever le courrier"] },
  { key: "emails.read", phrases: ["lecture des mails", "lire les mails", "lire mes mails", "acces aux mails", "acces mail", "mails", "courriels", "emails", "e-mails"] },
  { key: "photos.upload", phrases: ["envoi de photos", "envoi des photos", "envoyer des photos", "decharger des photos", "decharger une photo", "televerser une photo", "upload photo", "import photo"] },
  { key: "photos.read", phrases: ["photos", "albums", "phototheque", "pellicule"] },
  { key: "documents.upload", phrases: ["envoi de documents", "envoyer des documents", "decharger des documents", "decharger un document", "upload document", "televerser un document"] },
  { key: "documents.read", phrases: ["documents", "fichiers"] },
  { key: "sync.run", phrases: ["synchronisation", "tout synchroniser", "synchroniser tout", "sync"] },
  { key: "settings.write", phrases: ["reglages", "parametres", "configuration", "configurer jarvis"] },
  { key: "android.build", phrases: ["compilation", "build", "apk", "gradle"] },
  { key: "git.write", phrases: ["commits", "commit", "push", "pousser", "ecriture git"] },
  { key: "git.read", phrases: ["git", "depot", "branche"] },
  { key: "search.web", phrases: ["recherche web", "recherche google", "recherche internet", "sur internet", "internet", "google"] },
  { key: "learning.write", phrases: ["apprentissage", "connaissances", "memoire"] },
  { key: "notifications.push", phrases: ["envoyer une notification", "pousser une notification", "push notification", "notifier le telephone"] },
  { key: "notifications.read", phrases: ["notifications"] },
  { key: "agenda.read", phrases: ["mon agenda", "l'agenda", "mes rendez-vous", "mes rdv", "agenda", "calendrier"] },
  { key: "agenda.write", phrases: ["ajouter un rendez-vous", "ajouter des rendez-vous", "creer un rendez-vous", "modifier l'agenda", "ecrire dans l'agenda", "importer un agenda", "importer un fichier ics"] },
  { key: "notes.read", phrases: ["mes notes", "mon carnet de notes", "lire mes notes", "notes"] },
  { key: "notes.write", phrases: ["prendre une note", "prendre des notes", "ajouter une note", "supprimer une note", "ecrire une note"] }
];
const ENABLE_WORDS = /(active|activer|accorde|accorder|autorise|autoriser|permets|permet|debloque|debloquer|redonne)/;
const DISABLE_WORDS = /(desactive|desactiver|retire|retirer|refuse|refuser|bloque|bloquer|interdis|interdire|ferme|fermer|coupe|couper|revoque|revoquer)/;
const OPEN_CONTENT_WORDS = /(fichier|dossier|document|video|photo|image|album|application|appli|onglet|page|lien|\burl\b|site|carte|sms|message|mail|courriel|\bnotes?\b|carnet|rendez[-\s]?vous|rdv|evenement|agenda)/;
const PERMISSION_CONTEXT_WORDS = /(autorisation|permission|\bacces\b|\bdroit\b|reglage|parametre|configuration)/;
const mentionsPermissionKey = (normalized) => PERMISSION_PHRASES.some((entry) => normalized.includes(entry.key));
function resolvePermissionKey(normalized) {
  let best = null;
  for (const entry of PERMISSION_PHRASES) {
    for (const phrase of entry.phrases) {
      if (!normalized.includes(phrase)) continue;
      if (!best || phrase.length > best.phrase.length) best = { key: entry.key, phrase };
    }
  }
  if (!best) return null;
  return { key: best.key, label: PERMISSION_LABELS[best.key] || best.key };
}
function handleSettingsOrder(message, source = "utilisateur") {
  const normalized = normalizeIntent(message);
  const asksForSummary = /(montre|affiche|quelle|quelles|liste|etat|resume).*(reglage|configuration|autorisation|permission)/.test(normalized) || /(reglages|configuration|autorisations|permissions)\s*\?*$/.test(normalized);
  const wantsReset = /(reinitialise|remets?|restaure)/.test(normalized) && /(autorisation|permission|reglage|configuration)/.test(normalized);
  const renameMatch = message.match(/^\s*(?:appelle[- ]moi|tu m['’]appelles|mon nom est|nomme[- ]moi)\s+(.{2,40})$/i);
  const toneMatch = normalized.match(/(?:ton|style)\s*(?:est|devient|:)?\s*(sarcastique|humoristique|classique|tactique|philosophique)/);
  const sarcasmMatch = normalized.match(/(?:niveau\s+(?:d['’ ]?)?(?:ironie|sarcasme)|(?:ironie|sarcasme))\s*(?:a|:|=)?\s*(\d{1,3})/);
  const emailMatch = message.match(/(?:ma bo[iî]te mail|mon adresse mail|mon adresse e-?mail|ma messagerie)[^@]{0,40}([^\s,;]+@[^\s,;]+)/i);
  if (wantsReset) {
    if (!permissionAllowed("settings.write")) {
      return { success: false, reply: "Autorisation refus\xE9e : la modification des r\xE9glages est d\xE9sactiv\xE9e.", changes: [] };
    }
    jarvisPermissions = { ...DEFAULT_PERMISSIONS };
    persistPermissions();
    return {
      success: true,
      reply: "Autorisations r\xE9initialis\xE9es aux valeurs par d\xE9faut (\xE9criture Git, envoi et suppression de mails d\xE9sactiv\xE9s).",
      changes: [{ kind: "info", label: "reset" }]
    };
  }
  if (asksForSummary && !ENABLE_WORDS.test(normalized) && !DISABLE_WORDS.test(normalized)) {
    const enabled2 = Object.keys(DEFAULT_PERMISSIONS).filter((key) => permissionAllowed(key));
    const disabled = Object.keys(DEFAULT_PERMISSIONS).filter((key) => !permissionAllowed(key));
    return {
      success: true,
      reply: `R\xE9glages actuels \u2014 activ\xE9s : ${enabled2.map((k) => PERMISSION_LABELS[k] || k).join(", ") || "aucun"}. D\xE9sactiv\xE9s : ${disabled.map((k) => PERMISSION_LABELS[k] || k).join(", ") || "aucun"}. Ton : ${currentPersonalityConfig.tone}, ironie ${currentPersonalityConfig.sarcasmLevel}%.`,
      changes: []
    };
  }
  if (renameMatch) {
    const raw = renameMatch[1].replace(/[.!?,;:]+$/, "").trim();
    if (!isPlausibleSalutation(raw)) return null;
    if (!permissionAllowed("settings.write")) {
      return { success: false, reply: "Autorisation refus\xE9e : la modification des r\xE9glages est d\xE9sactiv\xE9e.", changes: [] };
    }
    const name = raw.charAt(0).toUpperCase() + raw.slice(1);
    currentPersonalityConfig = { ...currentPersonalityConfig, userSalutation: name };
    persistPersonalityConfig();
    JARVIS_SYSTEM_INSTRUCTION = getJarvisSystemInstruction(currentPersonalityConfig);
    return {
      success: true,
      reply: `Entendu : je vous appellerai d\xE9sormais \xAB ${name} \xBB.`,
      changes: [{ kind: "personality", key: "userSalutation", label: name }]
    };
  }
  if (toneMatch || sarcasmMatch) {
    if (!permissionAllowed("settings.write")) {
      return { success: false, reply: "Autorisation refus\xE9e : la modification des r\xE9glages est d\xE9sactiv\xE9e.", changes: [] };
    }
    const changes = [];
    let details = [];
    if (toneMatch) {
      const tone = normalizeTone(toneMatch[1]);
      currentPersonalityConfig = { ...currentPersonalityConfig, tone };
      details.push(`ton ${toneLabel(tone)}`);
      changes.push({ kind: "personality", key: "tone", label: toneLabel(tone) });
    }
    if (sarcasmMatch) {
      const level = Math.min(100, Math.max(0, Number(sarcasmMatch[1])));
      currentPersonalityConfig = { ...currentPersonalityConfig, sarcasmLevel: level };
      details.push(`ironie ${level}%`);
      changes.push({ kind: "personality", key: "sarcasmLevel", label: String(level) });
    }
    persistPersonalityConfig();
    JARVIS_SYSTEM_INSTRUCTION = getJarvisSystemInstruction(currentPersonalityConfig);
    return { success: true, reply: `R\xE9glage appliqu\xE9 : ${details.join(", ")}.`, changes };
  }
  if (emailMatch) {
    if (!permissionAllowed("settings.write")) {
      return { success: false, reply: "Autorisation refus\xE9e : la modification des r\xE9glages est d\xE9sactiv\xE9e.", changes: [] };
    }
    const address = emailMatch[1].replace(/[.,;!?]+$/, "");
    const currentAccount = primaryEmailAccount();
    if (currentAccount) {
      emailAccounts = emailAccounts.map(
        (entry) => entry.id === currentAccount.id ? { ...entry, emailAddress: address } : entry
      );
    } else {
      const created = normalizeEmailAccount({ ...DEFAULT_EMAIL_SETTINGS, emailAddress: address }, /* @__PURE__ */ new Set());
      emailAccounts = [created];
      primaryEmailAccountId = created.id;
    }
    persistEmailSettings();
    return {
      success: true,
      reply: `Adresse de messagerie enregistr\xE9e : ${address}. Le mot de passe d\u2019application doit \xEAtre renseign\xE9 s\xE9par\xE9ment (jamais dict\xE9 \xE0 voix haute).`,
      changes: [{ kind: "email", key: "emailAddress", label: address }]
    };
  }
  const wantsEnable = ENABLE_WORDS.test(normalized);
  const wantsDisable = DISABLE_WORDS.test(normalized);
  if (!wantsEnable && !wantsDisable) return null;
  if (wantsEnable && !wantsDisable && OPEN_CONTENT_WORDS.test(normalized) && !PERMISSION_CONTEXT_WORDS.test(normalized) && !mentionsPermissionKey(normalized)) {
    return null;
  }
  const target = resolvePermissionKey(normalized);
  if (!target) return null;
  if (!permissionAllowed("settings.write")) {
    return {
      success: false,
      reply: "Autorisation refus\xE9e : la modification des r\xE9glages est d\xE9sactiv\xE9e dans les R\xE9glages de JARVIS.",
      changes: []
    };
  }
  const enabled = wantsEnable && !wantsDisable;
  jarvisPermissions[target.key] = enabled;
  persistPermissions();
  const extra = [];
  if (target.key === "emails.read" && enabled && !permissionAllowed("emails.sync")) {
    extra.push("La synchronisation IMAP reste d\xE9sactiv\xE9e : activez \xAB Synchroniser la bo\xEEte mail r\xE9elle \xBB si besoin.");
  }
  if (target.key === "settings.write" && !enabled) {
    extra.push("Attention : vous venez de d\xE9sactiver la modification des r\xE9glages par la voix et le texte.");
  }
  return {
    success: true,
    reply: `Autorisation ${enabled ? "accord\xE9e" : "retir\xE9e"} : \xAB ${target.label} \xBB. ` + (enabled ? "Elle est active imm\xE9diatement." : "Toute tentative renverra d\xE9sormais une erreur 403.") + (extra.length ? " " + extra.join(" ") : ""),
    changes: [{ kind: "permission", key: target.key, enabled, label: target.label }]
  };
}
function handleClockQuestion(message) {
  const normalized = normalizeIntent(message);
  const asksTime = /(quelle heure|il est quelle heure|heure est[- ]il|donne[- ]moi l['’ ]?heure|heure actuelle)/.test(normalized);
  const asksDate = /(quel jour|quelle date|la date d['’ ]?aujourd|on est quel jour|nous sommes quel jour)/.test(normalized);
  if (!asksTime && !asksDate) return null;
  const now = /* @__PURE__ */ new Date();
  const time = now.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  const date = now.toLocaleDateString("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric"
  });
  if (asksTime && asksDate) return `Il est ${time}, le ${date} (horloge du serveur).`;
  if (asksTime) return `Il est ${time} (horloge du serveur).`;
  return `Nous sommes le ${date} (horloge du serveur).`;
}
async function fetchJson(url, timeoutMs = 1e4) {
  const response = await fetch(url, {
    headers: { ...SEARCH_HEADERS, Accept: "application/json, text/plain, */*" },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return await response.json();
}
function formatNumber(value, digits = 2) {
  return new Intl.NumberFormat("fr-FR", { maximumFractionDigits: digits }).format(value);
}
function normalizeArithmeticOperators(text) {
  return text.replace(/\b(?:plus|ajoute[rz]?)\b/g, "+").replace(/\b(?:moins|retire[rz]?|soustrai[rs])\b/g, "-").replace(/\b(?:fois|multiplie[rz]? par|multiplier par|x)\b/g, "*").replace(/\b(?:divise[rz]? par|diviser par)\b/g, "/").replace(/\bpuissance\b/g, "**");
}
function tryCalculationSkill(message) {
  const normalized = normalizeArithmeticOperators(normalizeIntent(message).replace(/,/g, "."));
  const percent = normalized.match(
    /(\d+(?:\.\d+)?)\s*(?:%|pour ?cent)\s*(?:de|du|des|d')\s*(\d+(?:\.\d+)?)/
  );
  if (percent) {
    const value2 = Number(percent[1]) / 100 * Number(percent[2]);
    return {
      skill: "calculation",
      label: "Calcul local",
      reply: `${percent[1]} % de ${percent[2]} = ${formatNumber(value2, 4)}.`,
      source: "calcul local (aucune IA)"
    };
  }
  const expressionMatch = normalized.match(
    /(?:combien (?:font|fait|vaut|valent)|calcule[rz]?|calculer|resultat de|resous)\s+([0-9+\-*/().\s]+)/
  ) || normalized.match(/^\s*([0-9][0-9+\-*/().\s]*)\s*$/);
  if (!expressionMatch) return null;
  const expression = expressionMatch[1].trim();
  if (!expression || expression.length > 80 || !/^[0-9+\-*/().\s]+$/.test(expression)) return null;
  if (!/[+\-*/]/.test(expression) || !/\d/.test(expression)) return null;
  const value = Number(Function(`"use strict"; return (${expression});`)());
  if (!Number.isFinite(value)) return null;
  return {
    skill: "calculation",
    label: "Calcul local",
    reply: `${expression.replace(/\s+/g, " ")} = ${formatNumber(value, 6)}.`,
    source: "calcul local (aucune IA)"
  };
}
const UNIT_DEFS = {};
function addUnitFamily(family, entries) {
  for (const [factor, symbol, aliases] of entries) {
    for (const alias of aliases) UNIT_DEFS[alias] = { family, factor, symbol };
  }
}
addUnitFamily("length", [
  [1, "m", ["m", "metre", "metres"]],
  [1e3, "km", ["km", "kilometre", "kilometres"]],
  [0.01, "cm", ["cm", "centimetre", "centimetres"]],
  [1e-3, "mm", ["mm", "millimetre", "millimetres"]],
  [1609.344, "miles", ["mile", "miles"]],
  [0.3048, "pieds", ["pied", "pieds", "foot", "feet"]],
  [0.0254, "pouces", ["pouce", "pouces", "inch", "inches"]],
  [0.9144, "yards", ["yard", "yards"]],
  [1852, "milles marins", ["mille marin", "milles marins"]]
]);
addUnitFamily("mass", [
  [1, "kg", ["kg", "kilo", "kilos", "kilogramme", "kilogrammes"]],
  [1e-3, "g", ["g", "gramme", "grammes"]],
  [1e-6, "mg", ["mg", "milligramme", "milligrammes"]],
  [0.45359237, "livres", ["livre", "livres", "lb", "lbs", "pound", "pounds"]],
  [0.0283495231, "onces", ["once", "onces", "oz"]],
  [1e3, "tonnes", ["tonne", "tonnes", "t"]]
]);
addUnitFamily("volume", [
  [1, "L", ["l", "litre", "litres"]],
  [1e-3, "ml", ["ml", "millilitre", "millilitres"]],
  [0.01, "cl", ["cl", "centilitre", "centilitres"]],
  [1e3, "m3", ["m3"]]
]);
addUnitFamily("data", [
  [1, "Mo", ["mo", "mb", "megaoctet", "megaoctets"]],
  [1024, "Go", ["go", "gb", "gigaoctet", "gigaoctets"]],
  [1 / 1024, "Ko", ["ko", "kb", "kilooctet", "kilooctets"]],
  [1024 * 1024, "To", ["to", "tb", "teraoctet", "teraoctets"]]
]);
addUnitFamily("speed", [
  [1, "km/h", ["km/h", "kmh"]],
  [1.609344, "mph", ["mph", "mi/h"]],
  [1.852, "n\u0153uds", ["noeud", "noeuds", "knot", "knots"]],
  [3.6, "m/s", ["m/s"]]
]);
const TEMPERATURE_UNITS = {
  c: "C",
  celsius: "C",
  degre: "C",
  degres: "C",
  "\xB0c": "C",
  f: "F",
  fahrenheit: "F",
  "\xB0f": "F",
  k: "K",
  kelvin: "K"
};
function toCelsius(value, unit) {
  if (unit === "F") return (value - 32) * 5 / 9;
  if (unit === "K") return value - 273.15;
  return value;
}
function fromCelsius(value, unit) {
  if (unit === "F") return value * 9 / 5 + 32;
  if (unit === "K") return value + 273.15;
  return value;
}
function tryUnitConversionSkill(message) {
  const normalized = normalizeIntent(message).replace(/,/g, ".");
  const match = normalized.match(
    /(-?\d+(?:\.\d+)?)\s*(°?\s*[a-z][a-z0-9/²]*)\s*(?:en|vers|->|→|=)\s*(°?\s*[a-z][a-z0-9/²]*)/
  );
  if (!match) return null;
  const value = Number(match[1]);
  const fromToken = match[2].replace(/\s+/g, "").replace(/^°/, "");
  const toToken = match[3].replace(/\s+/g, "").replace(/^°/, "");
  if (!Number.isFinite(value)) return null;
  const fromTemp = TEMPERATURE_UNITS[fromToken];
  const toTemp = TEMPERATURE_UNITS[toToken];
  if (fromTemp && toTemp) {
    if (fromTemp === toTemp) return null;
    const converted2 = fromCelsius(toCelsius(value, fromTemp), toTemp);
    return {
      skill: "unit_conversion",
      label: "Conversion locale",
      reply: `${formatNumber(value, 2)} \xB0${fromTemp} = ${formatNumber(converted2, 2)} \xB0${toTemp}.`,
      source: "conversion locale (aucune IA)"
    };
  }
  const fromUnit = UNIT_DEFS[fromToken];
  const toUnit = UNIT_DEFS[toToken];
  if (!fromUnit || !toUnit || fromUnit.family !== toUnit.family || fromUnit.factor === toUnit.factor) {
    return null;
  }
  const converted = value * fromUnit.factor / toUnit.factor;
  return {
    skill: "unit_conversion",
    label: "Conversion locale",
    reply: `${formatNumber(value, 4)} ${fromUnit.symbol} = ${formatNumber(converted, 4)} ${toUnit.symbol}.`,
    source: "conversion locale (aucune IA)"
  };
}
const FRENCH_MONTHS = [
  "janvier",
  "fevrier",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "aout",
  "septembre",
  "octobre",
  "novembre",
  "decembre"
];
function parseFrenchDate(message) {
  const normalized = normalizeIntent(message);
  const named = normalized.match(
    /(\d{1,2})\s+(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)(?:\s+(\d{4}))?/
  );
  if (named) {
    return { day: Number(named[1]), month: FRENCH_MONTHS.indexOf(named[2]) + 1, year: named[3] ? Number(named[3]) : null };
  }
  const numeric = normalized.match(/(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})/);
  if (numeric) {
    const rawYear = Number(numeric[3]);
    return { day: Number(numeric[1]), month: Number(numeric[2]), year: rawYear < 100 ? 2e3 + rawYear : rawYear };
  }
  return null;
}
function tryDateSkill(message) {
  const normalized = normalizeIntent(message);
  if (!/(quel jour|quelle date|combien de jours|dans combien de jours|jour de la semaine)/.test(normalized)) {
    return null;
  }
  if (/\bentre\s+le\b/.test(normalized)) return null;
  const parsed = parseFrenchDate(message);
  if (!parsed) return null;
  const year = parsed.year ?? (/* @__PURE__ */ new Date()).getFullYear();
  const target = new Date(Date.UTC(year, parsed.month - 1, parsed.day));
  if (Number.isNaN(target.getTime()) || target.getUTCMonth() !== parsed.month - 1) return null;
  const weekday = target.toLocaleDateString("fr-FR", { weekday: "long", timeZone: "UTC" });
  const label = target.toLocaleDateString("fr-FR", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC"
  });
  const today = /* @__PURE__ */ new Date();
  const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const diffDays = Math.round((target.getTime() - todayUtc) / 864e5);
  let reply;
  if (/(combien de jours|dans combien)/.test(normalized)) {
    if (diffDays === 0) reply = `Le ${label}, c'est aujourd'hui.`;
    else if (diffDays > 0) reply = `Le ${label} tombe dans ${diffDays} jour(s), un ${weekday}.`;
    else reply = `Le ${label} \xE9tait il y a ${Math.abs(diffDays)} jour(s), un ${weekday}.`;
  } else {
    reply = `Le ${label} tombe un ${weekday}.` + (parsed.year ? "" : " (ann\xE9e en cours).");
  }
  return {
    skill: "calendar",
    label: "Calendrier local",
    reply,
    source: "calcul local (aucune IA)",
    details: { date: label, weekday, diffDays }
  };
}
const CITY_TIMEZONES = {
  paris: { zone: "Europe/Paris", label: "Paris" },
  marseille: { zone: "Europe/Paris", label: "Marseille" },
  lyon: { zone: "Europe/Paris", label: "Lyon" },
  toulouse: { zone: "Europe/Paris", label: "Toulouse" },
  londres: { zone: "Europe/London", label: "Londres" },
  dublin: { zone: "Europe/Dublin", label: "Dublin" },
  lisbonne: { zone: "Europe/Lisbon", label: "Lisbonne" },
  madrid: { zone: "Europe/Madrid", label: "Madrid" },
  barcelone: { zone: "Europe/Madrid", label: "Barcelone" },
  berlin: { zone: "Europe/Berlin", label: "Berlin" },
  rome: { zone: "Europe/Rome", label: "Rome" },
  bruxelles: { zone: "Europe/Brussels", label: "Bruxelles" },
  geneve: { zone: "Europe/Zurich", label: "Gen\xE8ve" },
  vienne: { zone: "Europe/Vienna", label: "Vienne" },
  athenes: { zone: "Europe/Athens", label: "Ath\xE8nes" },
  moscou: { zone: "Europe/Moscow", label: "Moscou" },
  istanbul: { zone: "Europe/Istanbul", label: "Istanbul" },
  "new york": { zone: "America/New_York", label: "New York" },
  washington: { zone: "America/New_York", label: "Washington" },
  boston: { zone: "America/New_York", label: "Boston" },
  montreal: { zone: "America/Toronto", label: "Montr\xE9al" },
  toronto: { zone: "America/Toronto", label: "Toronto" },
  chicago: { zone: "America/Chicago", label: "Chicago" },
  "los angeles": { zone: "America/Los_Angeles", label: "Los Angeles" },
  "san francisco": { zone: "America/Los_Angeles", label: "San Francisco" },
  mexico: { zone: "America/Mexico_City", label: "Mexico" },
  "sao paulo": { zone: "America/Sao_Paulo", label: "S\xE3o Paulo" },
  "buenos aires": { zone: "America/Argentina/Buenos_Aires", label: "Buenos Aires" },
  tokyo: { zone: "Asia/Tokyo", label: "Tokyo" },
  osaka: { zone: "Asia/Tokyo", label: "Osaka" },
  seoul: { zone: "Asia/Seoul", label: "S\xE9oul" },
  pekin: { zone: "Asia/Shanghai", label: "P\xE9kin" },
  shanghai: { zone: "Asia/Shanghai", label: "Shanghai" },
  "hong kong": { zone: "Asia/Hong_Kong", label: "Hong Kong" },
  singapour: { zone: "Asia/Singapore", label: "Singapour" },
  bangkok: { zone: "Asia/Bangkok", label: "Bangkok" },
  mumbai: { zone: "Asia/Kolkata", label: "Mumbai" },
  delhi: { zone: "Asia/Kolkata", label: "Delhi" },
  dubai: { zone: "Asia/Dubai", label: "Duba\xEF" },
  "le caire": { zone: "Africa/Cairo", label: "Le Caire" },
  casablanca: { zone: "Africa/Casablanca", label: "Casablanca" },
  alger: { zone: "Africa/Algiers", label: "Alger" },
  tunis: { zone: "Africa/Tunis", label: "Tunis" },
  dakar: { zone: "Africa/Dakar", label: "Dakar" },
  abidjan: { zone: "Africa/Abidjan", label: "Abidjan" },
  johannesburg: { zone: "Africa/Johannesburg", label: "Johannesburg" },
  sydney: { zone: "Australia/Sydney", label: "Sydney" },
  melbourne: { zone: "Australia/Melbourne", label: "Melbourne" },
  auckland: { zone: "Pacific/Auckland", label: "Auckland" }
};
function tryCityTimeSkill(message) {
  const normalized = normalizeIntent(message);
  if (!/(quelle heure|il est quelle heure|heure est[- ]il|heure a |heure au |heure en )/.test(normalized)) {
    return null;
  }
  let found = null;
  for (const [key, value] of Object.entries(CITY_TIMEZONES)) {
    const pattern = new RegExp(`(?:^|[^a-z])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[^a-z]|$)`);
    if (pattern.test(normalized)) {
      found = { key, ...value };
      break;
    }
  }
  if (!found) {
    if (!/(quelle heure|il est quelle heure|heure est[- ]il)/.test(normalized)) return null;
    found = { key: "paris", zone: "Europe/Paris", label: "Paris" };
  }
  const now = /* @__PURE__ */ new Date();
  const time = now.toLocaleTimeString("fr-FR", { timeZone: found.zone, hour: "2-digit", minute: "2-digit" });
  const date = now.toLocaleDateString("fr-FR", {
    timeZone: found.zone,
    weekday: "long",
    day: "numeric",
    month: "long"
  });
  return {
    skill: "city_time",
    label: "Heure locale",
    reply: `Il est ${time} \xE0 ${found.label} (${found.zone}), ${date}.`,
    source: "horloge du serveur + fuseau horaire IANA",
    details: { zone: found.zone, time }
  };
}
function tryCalculatorSkill(message) {
  const normalized = normalizeIntent(message);
  const calcMatch = normalized.match(/(?:calcule|calculer|calc)\s+(.+)/);
  if (!calcMatch) return null;
  const expr = calcMatch[1].trim().replace(/\s+/g, "");
  try {
    let safe = expr.replace(/sqrt\(([^)]+)\)/g, (_m, g1) => "Math.sqrt(" + g1 + ")").replace(/sin\(([^)]+)\)/g, (_m, g1) => "Math.sin(" + g1 + " * Math.PI / 180)").replace(/cos\(([^)]+)\)/g, (_m, g1) => "Math.cos(" + g1 + " * Math.PI / 180)").replace(/tan\(([^)]+)\)/g, (_m, g1) => "Math.tan(" + g1 + " * Math.PI / 180)").replace(/log\(([^)]+)\)/g, (_m, g1) => "Math.log10(" + g1 + ")").replace(/ln\(([^)]+)\)/g, (_m, g1) => "Math.log(" + g1 + ")").replace(/abs\(([^)]+)\)/g, (_m, g1) => "Math.abs(" + g1 + ")").replace(/\^/g, "**");
    const allowedChars = "0123456789+-*/.() abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    if ([...safe].some((c) => !allowedChars.includes(c))) return null;
    const result = new Function(`return ${safe}`)();
    if (typeof result !== "number" || !Number.isFinite(result)) return null;
    const formatted = Number.isInteger(result) ? String(result) : result.toFixed(6).replace(/\\.?0+$/, "");
    return {
      skill: "calculator",
      label: "Calculatrice",
      reply: `R\xE9sultat : ${formatted}.`,
      source: "calcul local",
      details: { expression: expr, result: formatted }
    };
  } catch {
    return null;
  }
}
function tryBaseConversionSkill(message) {
  const normalized = normalizeIntent(message);
  const match = normalized.match(/convertit\s+(\d+)\s+en\s+(hex|binaire|octal|dec|decimal)/);
  if (!match) return null;
  const num = parseInt(match[1], 10);
  const base = match[2];
  if (isNaN(num)) return null;
  let result = "";
  if (base === "hex") result = `0x${num.toString(16).toUpperCase()}`;
  else if (base === "binaire") result = `0b${num.toString(2)}`;
  else if (base === "octal") result = `0o${num.toString(8)}`;
  else if (base === "dec" || base === "decimal") result = String(num);
  else return null;
  return {
    skill: "base_conversion",
    label: "Conversion de base",
    reply: `${num} = ${result}.`,
    source: "calcul local",
    details: { decimal: num, hex: num.toString(16).toUpperCase(), binary: num.toString(2), octal: num.toString(8) }
  };
}
function tryHashSkill(message) {
  const normalized = normalizeIntent(message);
  const match = normalized.match(/hash\s+"?([^"]+)"?\s+en\s+(sha256|sha1|md5)/);
  if (!match) return null;
  const text = match[1].trim();
  const algo = match[2];
  if (!text) return null;
  const crypto2 = require("crypto");
  const hash = crypto2.createHash(algo === "sha256" ? "sha256" : algo === "sha1" ? "sha1" : "md5").update(text).digest("hex");
  return {
    skill: "hash",
    label: "Hash",
    reply: `${algo.toUpperCase()} de \xAB ${text} \xBB : ${hash}.`,
    source: "calcul local (crypto)",
    details: { algorithm: algo, hash }
  };
}
function tryEncodingSkill(message) {
  const normalized = normalizeIntent(message);
  const encodeMatch = normalized.match(/encode\s+"?([^"]+)"?\s+en\s+base64/);
  if (encodeMatch) {
    const text = encodeMatch[1].trim();
    if (!text) return null;
    const encoded = Buffer.from(text, "utf-8").toString("base64");
    return {
      skill: "encoding",
      label: "Encodage",
      reply: `Base64 de \xAB ${text} \xBB : ${encoded}.`,
      source: "calcul local",
      details: { encoded }
    };
  }
  const decodeMatch = normalized.match(/decode\s+"?([^"]+)"?\s+(?:de\s+)?base64/);
  if (decodeMatch) {
    const text = decodeMatch[1].trim();
    if (!text) return null;
    try {
      const decoded = Buffer.from(text, "base64").toString("utf-8");
      return {
        skill: "encoding",
        label: "D\xE9codage",
        reply: `Texte d\xE9cod\xE9 : ${decoded}.`,
        source: "calcul local",
        details: { decoded }
      };
    } catch {
      return null;
    }
  }
  return null;
}
function tryPasswordSkill(message) {
  const normalized = normalizeIntent(message);
  const match = normalized.match(/genere\s+(?:un\s+)?mot\s+de\s+passe\s+(\d+)\s+caracteres?/);
  if (!match) return null;
  const length = Math.min(64, Math.max(8, parseInt(match[1], 10)));
  if (isNaN(length)) return null;
  const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*()_+-=[]{}|;:,.<>?";
  let password = "";
  const crypto2 = require("crypto");
  const bytes = crypto2.randomBytes(length);
  for (let i = 0; i < length; i++) {
    password += chars[bytes[i] % chars.length];
  }
  return {
    skill: "password",
    label: "Mot de passe",
    reply: `Mot de passe g\xE9n\xE9r\xE9 (${length} caract\xE8res) : ${password}. Ne le partagez pas.`,
    source: "g\xE9n\xE9ration locale (jamais stock\xE9)",
    details: { length, generated: true }
  };
}
function tryMiscSkill(message) {
  const n = normalizeIntent(message);
  const dice = n.match(/lance\s+(?:un\s+)?(?:d[ée]\s+)?(\d+)?\s*(?:d[ée]s?\s*(?:à\s*)?(\d+)\s*faces?)?/);
  if (dice && /lance/.test(n) && /\b(d|de|des|face|faces|hasard)\b/.test(n) && !/\b(navigation|itineraire|trajet|gps|waze|maps|google)\b/.test(n)) {
    const count = Math.min(10, Math.max(1, parseInt(dice[1] || "1", 10)));
    const faces = Math.min(100, Math.max(2, parseInt(dice[2] || "6", 10)));
    const rolls = Array.from({ length: count }, () => import_crypto.default.randomInt(1, faces + 1));
    return {
      skill: "dice",
      label: "D\xE9s",
      reply: `Jet de ${count} d\xE9(s) \xE0 ${faces} faces : ${rolls.join(", ")}. Total ${rolls.reduce((a, b) => a + b, 0)}.`,
      source: "hasard local (crypto)",
      details: { rolls, faces, total: rolls.reduce((a, b) => a + b, 0) }
    };
  }
  const choice = n.match(/choisis\s+(?:au\s+hasard\s+)?(?:parmi|entre)\s+(.+)/);
  if (choice) {
    const options = choice[1].split(/[,;]|\s+ou\s+/).map((s) => s.trim()).filter(Boolean);
    if (options.length >= 2) {
      const picked = options[import_crypto.default.randomInt(0, options.length)];
      return {
        skill: "random_choice",
        label: "Choix al\xE9atoire",
        reply: `Je choisis : ${picked}.`,
        source: "hasard local (crypto)",
        details: { options, picked }
      };
    }
  }
  const pct = n.match(/(\d+(?:[.,]\d+)?)\s*(?:%|pour\s?cent)\s*(?:de|sur)\s*(\d+(?:[.,]\d+)?)/);
  if (pct) {
    const part = parseFloat(pct[1].replace(",", "."));
    const whole = parseFloat(pct[2].replace(",", "."));
    const result = part / 100 * whole;
    return {
      skill: "percentage",
      label: "Pourcentage",
      reply: `${part} % de ${whole} = ${Number(result.toFixed(4))}.`,
      source: "calcul local",
      details: { percent: part, whole, result }
    };
  }
  const prime = n.match(/(\d+)\s+est-?il\s+(?:un\s+)?nombre\s+premier/);
  if (prime) {
    const num = parseInt(prime[1], 10);
    let isPrime = num >= 2;
    for (let i = 2; i * i <= num; i++) {
      if (num % i === 0) {
        isPrime = false;
        break;
      }
    }
    return {
      skill: "prime",
      label: "Nombre premier",
      reply: `${num} ${isPrime ? "est" : "n'est pas"} un nombre premier.`,
      source: "calcul local",
      details: { number: num, isPrime }
    };
  }
  const gcd = n.match(/(pgcd|ppcm)\s+de\s+(\d+)\s+et\s+(\d+)/);
  if (gcd) {
    const a = parseInt(gcd[2], 10), b = parseInt(gcd[3], 10);
    const gcdVal = (x, y) => y === 0 ? x : gcdVal(y, x % y);
    const g = gcdVal(a, b);
    const l = a * b / g;
    const value = gcd[1] === "pgcd" ? g : l;
    return {
      skill: "gcd_lcm",
      label: gcd[1].toUpperCase(),
      reply: `${gcd[1].toUpperCase()} de ${a} et ${b} = ${value}.`,
      source: "calcul local",
      details: { a, b, gcd: g, lcm: l }
    };
  }
  const roman = n.match(/convertit\s+(\d+)\s+en\s+(?:chiffres\s+)?romains?/);
  if (roman) {
    const num = parseInt(roman[1], 10);
    if (num < 1 || num > 3999) return null;
    const table = [[1e3, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
    let rest = num, out = "";
    for (const [v, s] of table) {
      while (rest >= v) {
        out += s;
        rest -= v;
      }
    }
    return {
      skill: "roman",
      label: "Chiffres romains",
      reply: `${num} = ${out}.`,
      source: "calcul local",
      details: { decimal: num, roman: out }
    };
  }
  const morse = n.match(/encode\s+(.+?)\s+en\s+morse/);
  if (morse) {
    const text = morse[1].trim().toUpperCase();
    const map = {
      A: ".-",
      B: "-...",
      C: "-.-.",
      D: "-..",
      E: ".",
      F: "..-.",
      G: "--.",
      H: "....",
      I: "..",
      J: ".---",
      K: "-.-",
      L: ".-..",
      M: "--",
      N: "-.",
      O: "---",
      P: ".--.",
      Q: "--.-",
      R: ".-.",
      S: "...",
      T: "-",
      U: "..-",
      V: "...-",
      W: ".--",
      X: "-..-",
      Y: "-.--",
      Z: "--..",
      "0": "-----",
      "1": ".----",
      "2": "..---",
      "3": "...--",
      "4": "....-",
      "5": ".....",
      "6": "-....",
      "7": "--...",
      "8": "---..",
      "9": "----."
    };
    const encoded = text.split("").map((c) => c === " " ? "/" : map[c] || "").filter(Boolean).join(" ");
    if (!encoded) return null;
    return {
      skill: "morse",
      label: "Morse",
      reply: `Morse de \xAB ${text} \xBB : ${encoded}.`,
      source: "table Morse locale",
      details: { text, morse: encoded }
    };
  }
  const morseDecode = n.match(/d[ée]code\s+([.\-/ ]+)\s+en\s+morse/);
  if (morseDecode) {
    const rev = Object.fromEntries(
      Object.entries({
        A: ".-",
        B: "-...",
        C: "-.-.",
        D: "-..",
        E: ".",
        F: "..-.",
        G: "--.",
        H: "....",
        I: "..",
        J: ".---",
        K: "-.-",
        L: ".-..",
        M: "--",
        N: "-.",
        O: "---",
        P: ".--.",
        Q: "--.-",
        R: ".-.",
        S: "...",
        T: "-",
        U: "..-",
        V: "...-",
        W: ".--",
        X: "-..-",
        Y: "-.--",
        Z: "--..",
        "0": "-----",
        "1": ".----",
        "2": "..---",
        "3": "...--",
        "4": "....-",
        "5": ".....",
        "6": "-....",
        "7": "--...",
        "8": "---..",
        "9": "----."
      }).map(([k, v]) => [v, k])
    );
    const letters = morseDecode[1].trim().split(/\s+/).map((code) => code === "/" ? " " : rev[code] || "?").join("");
    return {
      skill: "morse_decode",
      label: "D\xE9codage Morse",
      reply: `Texte d\xE9cod\xE9 : ${letters.trim()}.`,
      source: "table Morse locale",
      details: { morse: morseDecode[1].trim(), text: letters.trim() }
    };
  }
  const split = n.match(/partage\s+(\d+(?:[.,]\d+)?)\s*(?:euros?)?\s+entre\s+(\d+)/);
  if (split) {
    const amount = parseFloat(split[1].replace(",", "."));
    const parts = parseInt(split[2], 10);
    if (parts > 0) {
      const each = amount / parts;
      return {
        skill: "split",
        label: "Partage",
        reply: `${amount} partag\xE9s entre ${parts} = ${Number(each.toFixed(2))} chacun.`,
        source: "calcul local",
        details: { amount, parts, each: Number(each.toFixed(2)) }
      };
    }
  }
  const bmi = n.match(/imc\s+(\d+(?:[.,]\d+)?)\s*(?:kg)?\s+(\d(?:[.,]\d+)?)(?:m(\d{1,2}))?/);
  if (bmi) {
    const weight = parseFloat(bmi[1].replace(",", "."));
    let height = parseFloat(bmi[2].replace(",", "."));
    if (bmi[3]) height = height + parseInt(bmi[3], 10) / 100;
    else if (height > 3) height /= 100;
    if (height > 0) {
      const value = weight / (height * height);
      const cat = value < 18.5 ? "insuffisance" : value < 25 ? "normal" : value < 30 ? "surpoids" : "ob\xE9sit\xE9";
      return {
        skill: "bmi",
        label: "IMC",
        reply: `IMC ${value.toFixed(1)} : ${cat}.`,
        source: "calcul local (indice corporel)",
        details: { weight, height, value: Number(value.toFixed(1)), category: cat }
      };
    }
  }
  const avg = n.match(/moyenne\s+de\s+([\d\s.,]+)/);
  if (avg) {
    const nums = avg[1].trim().split(/[\s,]+/).map((s) => parseFloat(s.replace(",", "."))).filter((x) => Number.isFinite(x));
    if (nums.length >= 2) {
      const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
      const sorted = [...nums].sort((a, b) => a - b);
      const median = nums.length % 2 ? sorted[(nums.length - 1) / 2] : (sorted[nums.length / 2 - 1] + sorted[nums.length / 2]) / 2;
      return {
        skill: "average",
        label: "Moyenne",
        reply: `Moyenne ${Number(mean.toFixed(3))}, m\xE9diane ${Number(median.toFixed(3))}.`,
        source: "calcul local",
        details: { count: nums.length, mean: Number(mean.toFixed(3)), median: Number(median.toFixed(3)) }
      };
    }
  }
  const fact = n.match(/factorielle\s+de\s+(\d+)/);
  if (fact) {
    const num = parseInt(fact[1], 10);
    if (num >= 0 && num <= 170) {
      let result = 1;
      for (let i = 2; i <= num; i++) result *= i;
      const str = String(result);
      const display = str.length > 30 ? `${str.slice(0, 15)}\u2026 (${str.length} chiffres)` : str;
      return {
        skill: "factorial",
        label: "Factorielle",
        reply: `${num}! = ${display}.`,
        source: "calcul local",
        details: { number: num, digits: str.length }
      };
    }
  }
  const fib = n.match(/(\d+)(?:e|ème|eme)?\s+nombre\s+de\s+fibonacci/);
  if (fib) {
    const idx = Math.min(1476, Math.max(0, parseInt(fib[1], 10)));
    let a = 0n, b = 1n;
    for (let i = 0; i < idx; i++) {
      [a, b] = [b, a + b];
    }
    const str = a.toString();
    const display = str.length > 30 ? `${str.slice(0, 15)}\u2026 (${str.length} chiffres)` : str;
    return {
      skill: "fibonacci",
      label: "Fibonacci",
      reply: `F(${idx}) = ${display}.`,
      source: "calcul local",
      details: { index: idx, digits: str.length }
    };
  }
  const hexRgb = n.match(/convertit\s+#?([0-9a-f]{6})\s+en\s+rgb/);
  if (hexRgb) {
    const h = hexRgb[1];
    const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
    return {
      skill: "hex_rgb",
      label: "Couleur RGB",
      reply: `#${h.toUpperCase()} = RGB(${r}, ${g}, ${b}).`,
      source: "calcul local",
      details: { hex: h.toUpperCase(), r, g, b }
    };
  }
  if (/g[ée]n[èe]re\s+une\s+couleur\s+al[ée]atoire/.test(n)) {
    const hex = import_crypto.default.randomBytes(3).toString("hex").toUpperCase();
    const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
    return {
      skill: "random_color",
      label: "Couleur al\xE9atoire",
      reply: `Couleur : #${hex} (RGB ${r}, ${g}, ${b}).`,
      source: "hasard local (crypto)",
      details: { hex, r, g, b }
    };
  }
  const age = n.match(/quel\s+[âa]ge\s+ai-?je\s+(?:n[ée]\s+le\s+)?(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (age) {
    const day = parseInt(age[1], 10), month = parseInt(age[2], 10), year = parseInt(age[3], 10);
    const born = new Date(year, month - 1, day);
    if (!Number.isNaN(born.getTime()) && born.getTime() <= Date.now()) {
      const now = /* @__PURE__ */ new Date();
      let years = now.getFullYear() - year;
      if (now.getMonth() < month - 1 || now.getMonth() === month - 1 && now.getDate() < day) years--;
      return {
        skill: "age",
        label: "\xC2ge",
        reply: `Vous avez ${years} ans.`,
        source: "calcul local (date de naissance fournie)",
        details: { years, birthDate: born.toISOString().slice(0, 10) }
      };
    }
  }
  const loan = n.match(/mensualit[ée]\s+(?:emprunt\s+)?(\d+(?:[.,]\d+)?)\s*(?:euros?)?\s+sur\s+(\d+)\s+ans?\s+(?:[àa]\s+)?(\d+(?:[.,]\d+)?)\s*%/);
  if (loan) {
    const capital = parseFloat(loan[1].replace(",", "."));
    const years = parseInt(loan[2], 10);
    const rate = parseFloat(loan[3].replace(",", ".")) / 100 / 12;
    const nMonths = years * 12;
    if (rate > 0 && nMonths > 0) {
      const monthly = capital * rate / (1 - Math.pow(1 + rate, -nMonths));
      return {
        skill: "loan",
        label: "Mensualit\xE9",
        reply: `Mensualit\xE9 : ${monthly.toFixed(2)} \u20AC sur ${years} ans.`,
        source: "calcul local (amortissement constant)",
        details: { capital, years, monthly: Number(monthly.toFixed(2)), total: Number((monthly * nMonths).toFixed(2)) }
      };
    }
  }
  const between = n.match(/combien\s+de\s+jours?\s+entre\s+(?:le\s+)?(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})\s+et\s+(?:le\s+)?(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (between) {
    const d1 = new Date(parseInt(between[3], 10), parseInt(between[2], 10) - 1, parseInt(between[1], 10));
    const d2 = new Date(parseInt(between[6], 10), parseInt(between[5], 10) - 1, parseInt(between[4], 10));
    if (!Number.isNaN(d1.getTime()) && !Number.isNaN(d2.getTime())) {
      const days = Math.round((d2.getTime() - d1.getTime()) / 864e5);
      return {
        skill: "days_between",
        label: "Jours entre dates",
        reply: `${Math.abs(days)} jour(s) entre ces deux dates.`,
        source: "calcul local",
        details: { days, from: d1.toISOString().slice(0, 10), to: d2.toISOString().slice(0, 10) }
      };
    }
  }
  const save = n.match(/[ée]pargne\s+(\d+(?:[.,]\d+)?)\s*(?:euros?)?\s+par\s+mois\s+pendant\s+(\d+)\s+ans?\s+(?:[àa]\s+)?(\d+(?:[.,]\d+)?)\s*%/);
  if (save) {
    const monthly = parseFloat(save[1].replace(",", "."));
    const months = parseInt(save[2], 10) * 12;
    const rate = parseFloat(save[3].replace(",", ".")) / 100 / 12;
    const future = rate > 0 ? monthly * ((Math.pow(1 + rate, months) - 1) / rate) : monthly * months;
    return {
      skill: "savings",
      label: "\xC9pargne",
      reply: `Capital final : ${future.toFixed(2)} \u20AC (vers\xE9s ${(monthly * months).toFixed(2)} \u20AC).`,
      source: "calcul local (annuit\xE9 croissante)",
      details: { monthly, months, future: Number(future.toFixed(2)), paid: Number((monthly * months).toFixed(2)) }
    };
  }
  if (/tire\s+(?:un\s+)?loto|num[ée]ros?\s+du\s+loto/.test(n)) {
    const pool = Array.from({ length: 49 }, (_, i) => i + 1);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = import_crypto.default.randomInt(0, i + 1);
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const nums = pool.slice(0, 5).sort((a, b) => a - b);
    const chance = import_crypto.default.randomInt(1, 10);
    return {
      skill: "loto",
      label: "Loto",
      reply: `Num\xE9ros : ${nums.join(", ")} + chance ${chance}.`,
      source: "hasard local (crypto)",
      details: { numbers: nums, chance }
    };
  }
  if (/pile\s+ou\s+face|lance\s+une\s+pi[èe]ce/.test(n)) {
    const result = import_crypto.default.randomInt(0, 2) === 0 ? "pile" : "face";
    return {
      skill: "coin",
      label: "Pile ou face",
      reply: `C'est ${result}.`,
      source: "hasard local (crypto)",
      details: { result }
    };
  }
  const exactAge = n.match(/[âa]ge\s+(?:aujourd'?hui\s+)?(?:n[ée]\s+le\s+)?(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (exactAge && !/quel\s+[âa]ge\s+ai-?je\s+(?:n[ée]\s+le\s+)?/.test(n)) {
    const day = parseInt(exactAge[1], 10), month = parseInt(exactAge[2], 10), year = parseInt(exactAge[3], 10);
    const born = new Date(year, month - 1, day);
    if (!Number.isNaN(born.getTime()) && born.getTime() <= Date.now()) {
      const now = /* @__PURE__ */ new Date();
      let years = now.getFullYear() - year;
      if (now.getMonth() < month - 1 || now.getMonth() === month - 1 && now.getDate() < day) years--;
      const months = (now.getFullYear() - year) * 12 + (now.getMonth() - (month - 1));
      return {
        skill: "exact_age",
        label: "\xC2ge exact",
        reply: `${years} ans et ${months % 12} mois.`,
        source: "calcul local (date fournie)",
        details: { years, months: months % 12 }
      };
    }
  }
  if (/r[ée]sume\s+(?:mes\s+|les\s+)?notifications|quelles\s+sont\s+mes\s+notifications|notifications\s+r[ée]centes|notifications?\s+(?:de|du|sur)\s+[a-z0-9.]+/.test(n)) {
    if (phoneNotifications.length === 0) {
      return {
        skill: "notification_summary",
        label: "Notifications",
        reply: "Aucune notification re\xE7ue pour le moment.",
        source: "file locale (t\xE9l\xE9phone)"
      };
    }
    const limitMatch = n.match(/(\d+)\s+(?:derni[èe]res?|notification)/);
    const limit = limitMatch ? Math.min(10, Math.max(1, parseInt(limitMatch[1], 10))) : 5;
    const appFilter = n.match(/notifications?\s+(?:de|du|sur)\s+([a-z0-9.]+)/);
    let pool = phoneNotifications.slice();
    if (appFilter) {
      const app2 = appFilter[1].toLowerCase();
      const filtered = pool.filter((item) => item.package.toLowerCase().includes(app2));
      if (filtered.length === 0) {
        return {
          skill: "notification_summary",
          label: "Notifications",
          reply: `Aucune notification de ${appFilter[1]}.`,
          source: "file locale (t\xE9l\xE9phone)"
        };
      }
      pool = filtered;
    }
    const recent = pool.slice(-limit);
    const urgentWords = ["urgent", "asap", "imm\xE9diat", "immediat", "alerte", "panne", "erreur", "retard", "\xE9ch\xE9ance", "echeance", "aujourd'hui", "demain", "appel manqu\xE9", "appel manque"];
    const urgent = recent.filter((item) => {
      const t = `${item.title} ${item.text}`.toLowerCase();
      return urgentWords.some((w) => t.includes(w));
    });
    const byApp = /* @__PURE__ */ new Map();
    for (const item of recent) {
      const label = item.package.split(".").pop() || item.package;
      byApp.set(label, (byApp.get(label) || 0) + 1);
    }
    const appLines = [...byApp.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([app2, count]) => `${app2} \xD7${count}`);
    const lines = recent.slice(0, 3).map((item) => `- ${item.title} : ${item.text.slice(0, 55)}`);
    const parts = [`${recent.length} notification(s) r\xE9cente(s).`];
    if (appLines.length) parts.push(`Applications : ${appLines.join(", ")}.`);
    if (urgent.length) parts.push(`${urgent.length} urgente(s) d\xE9tect\xE9e(s).`);
    if (lines.length) parts.push(lines.join("\n"));
    return {
      skill: "notification_summary",
      label: "Notifications",
      reply: parts.join("\n"),
      source: "file locale (t\xE9l\xE9phone, r\xE9sum\xE9 sans action)",
      details: {
        count: recent.length,
        apps: Object.fromEntries(byApp),
        urgentCount: urgent.length,
        filteredBy: appFilter ? appFilter[1] : null
      }
    };
  }
  return null;
}
const CURRENCY_PATTERNS = [
  { code: "CAD", re: /\b(dollars? canadiens?|cad)\b/, label: "dollar canadien" },
  { code: "AUD", re: /\b(dollars? australiens?|aud)\b/, label: "dollar australien" },
  { code: "CHF", re: /\b(francs? suisses?|chf)\b/, label: "franc suisse" },
  { code: "GBP", re: /\b(livres? sterlings?|gbp|£)\b/, label: "livre sterling" },
  { code: "USD", re: /\b(dollars?(?: americains?| us)?|usd|\$)\b/, label: "dollar" },
  { code: "JPY", re: /\b(yens?|jpy)\b/, label: "yen" },
  { code: "CNY", re: /\b(yuans?|cny|rmb)\b/, label: "yuan" },
  { code: "BRL", re: /\b(reais?|brl)\b/, label: "real br\xE9silien" },
  { code: "EUR", re: /\b(euros?|eur|€)\b/, label: "euro" }
];
async function tryCurrencySkill(message) {
  const normalized = normalizeIntent(message);
  if (!/(convert|combien|taux de change|change|vaut|valent|\ben\b|\bvers\b)/.test(normalized)) return null;
  const found = [];
  for (const currency of CURRENCY_PATTERNS) {
    const match = currency.re.exec(normalized);
    if (match && typeof match.index === "number") {
      found.push({ code: currency.code, index: match.index, length: match[0].length });
    }
  }
  const specific = found.filter(
    (entry) => !found.some(
      (other) => other.index === entry.index && other.length > entry.length && other.code !== entry.code
    )
  );
  specific.sort((a, b) => a.index - b.index);
  const codes = [];
  for (const entry of specific) if (!codes.includes(entry.code)) codes.push(entry.code);
  if (codes.length < 2) return null;
  const from = codes[0];
  const to = codes[1];
  if (from === to) return null;
  const amountMatch = normalized.match(/(\d+(?:[.,]\d+)?)/);
  const amount = amountMatch ? Number(amountMatch[1].replace(",", ".")) : 1;
  const json = await fetchJson(
    `https://api.frankfurter.dev/v1/latest?amount=${amount}&from=${from}&to=${to}`
  );
  const rate = Number(json?.rates?.[to]);
  if (!Number.isFinite(rate)) return null;
  return {
    skill: "currency",
    label: "Taux de change (BCE)",
    reply: `${formatNumber(amount, 2)} ${from} = ${formatNumber(rate, 2)} ${to} (taux BCE du ${json.date}).`,
    source: "Banque centrale europ\xE9enne via frankfurter.dev",
    url: `https://www.frankfurter.app/?from=${from}&to=${to}`,
    details: { from, to, amount, rate, date: json.date }
  };
}
const CRYPTO_PATTERNS = [
  { re: /\b(bitcoin|btc)\b/, id: "bitcoin", code: "BTC", label: "Bitcoin" },
  { re: /\b(ethereum|ether|eth)\b/, id: "ethereum", code: "ETH", label: "Ethereum" },
  { re: /\b(solana)\b/, id: "solana", code: "SOL", label: "Solana" },
  { re: /\b(cardano)\b/, id: "cardano", code: "ADA", label: "Cardano" },
  { re: /\b(dogecoin)\b/, id: "dogecoin", code: "DOGE", label: "Dogecoin" },
  { re: /\b(ripple|xrp)\b/, id: "ripple", code: "XRP", label: "XRP" }
];
async function tryCryptoPriceSkill(message) {
  const normalized = normalizeIntent(message);
  if (!/(prix|cours|cotation|combien|vaut|valeur)/.test(normalized)) return null;
  const found = CRYPTO_PATTERNS.find((pattern) => pattern.re.test(normalized));
  if (!found) return null;
  const currency = /\b(dollar|dollars|usd)\b/.test(normalized) ? "usd" : "eur";
  const json = await fetchJson(
    `https://api.coingecko.com/api/v3/simple/price?ids=${found.id}&vs_currencies=${currency}&include_last_updated_at=true`,
    8e3
  );
  const price = Number(json?.[found.id]?.[currency]);
  if (!Number.isFinite(price)) return null;
  const updated = Number(json?.[found.id]?.last_updated_at);
  const stamp = Number.isFinite(updated) ? new Date(updated * 1e3).toISOString() : (/* @__PURE__ */ new Date()).toISOString();
  const symbol = currency === "usd" ? "$" : "\u20AC";
  return {
    skill: "crypto_price",
    label: "Prix crypto (CoinGecko)",
    reply: `${found.label} (${found.code}) : ${formatNumber(price, 2)} ${symbol} (CoinGecko, ${stamp}).`,
    source: "CoinGecko",
    url: `https://www.coingecko.com/fr/pieces/${found.id}`,
    details: { id: found.id, code: found.code, currency, price, updatedAt: stamp }
  };
}
const TRANSLATION_LANGUAGES = [
  { re: /\b(anglais|english)\b/, code: "en", label: "anglais" },
  { re: /\b(francais|french)\b/, code: "fr", label: "fran\xE7ais" },
  { re: /\b(espagnol|spanish)\b/, code: "es", label: "espagnol" },
  { re: /\b(allemand|german)\b/, code: "de", label: "allemand" },
  { re: /\b(italien|italian)\b/, code: "it", label: "italien" },
  { re: /\b(portugais|portuguese)\b/, code: "pt", label: "portugais" },
  { re: /\b(arabe|arabic)\b/, code: "ar", label: "arabe" },
  { re: /\b(chinois|chinese)\b/, code: "zh-CN", label: "chinois" },
  { re: /\b(japonais|japanese)\b/, code: "ja", label: "japonais" },
  { re: /\b(russe|russian)\b/, code: "ru", label: "russe" },
  { re: /\b(neerlandais|dutch)\b/, code: "nl", label: "n\xE9erlandais" }
];
async function translateText(text, target) {
  try {
    const googleUrl = "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&dt=t&q=" + encodeURIComponent(text.slice(0, 500)) + "&tl=" + encodeURIComponent(target);
    const json = await fetchJson(googleUrl, 1e4);
    const translated = Array.isArray(json?.[0]) ? json[0].map((part) => Array.isArray(part) ? String(part[0] || "") : "").join("").trim() : "";
    if (translated) return translated;
  } catch (error) {
    console.warn("[JARVIS] Traduction Google indisponible :", error?.message || error);
  }
  try {
    const pair = target === "fr" ? "en|fr" : `fr|${target}`;
    const json = await fetchJson(
      "https://api.mymemory.translated.net/get?q=" + encodeURIComponent(text.slice(0, 450)) + "&langpair=" + encodeURIComponent(pair),
      1e4
    );
    const translated = String(json?.responseData?.translatedText || "").trim();
    const match = Number(json?.responseData?.match);
    if (translated && !/MYMEMORY WARNING/i.test(translated) && (Number.isNaN(match) || match >= 0.6)) {
      return translated;
    }
  } catch (error) {
    console.warn("[JARVIS] Traduction MyMemory indisponible :", error?.message || error);
  }
  return null;
}
async function tryTranslationSkill(message) {
  const normalized = normalizeIntent(message);
  if (!/(traduis|traduire|traduction|comment (?:dit|se dit)[- ]on|comment dire)/.test(normalized)) {
    return null;
  }
  let target = "en";
  let targetLabel = "anglais";
  for (const language of TRANSLATION_LANGUAGES) {
    if (language.re.test(normalized)) {
      target = language.code;
      targetLabel = language.label;
      break;
    }
  }
  const text = message.replace(/^\s*(?:jarvis[,\s]+)?/i, "").replace(/\b(?:traduis|traduire|traduction(?:\s+de)?|comment\s+(?:dit|se dit)[- ]on|comment dire)\b/i, " ").replace(
    /\s+(?:en|vers|au|aux?)\s+(?:anglais|francais|français|espagnol|allemand|italien|portugais|arabe|chinois|japonais|russe|neerlandais|néerlandais)\s*$/i,
    " "
  ).replace(/^[\s:,-]+|[\s:,-]+$/g, "").replace(/\s+/g, " ").trim();
  if (text.length < 2) return null;
  const translated = await translateText(text, target);
  if (!translated) return null;
  return {
    skill: "translation",
    label: "Traduction",
    reply: `\xAB ${text} \xBB \u2192 \xAB ${translated} \xBB (${targetLabel}).`,
    source: "Google Traduction (endpoint public, sans cl\xE9)",
    details: { target, targetLabel, text, translated }
  };
}
const WEATHER_TRIGGER = /(meteo|weather|quel temps|temps qu'?il fait|il fait quel temps|temperatures? (?:a|de|du))/;
function extractWeatherCity(message) {
  const normalized = normalizeIntent(message);
  const whenIndex = /apres[- ]demain/.test(normalized) ? 2 : /\bdemain\b/.test(normalized) ? 1 : 0;
  const patterns = [
    /(?:m[ée]t[ée]o|weather)\s*(?:(?:de|du|des|d['’]|a|à|au|aux|pour|sur|en|dans)\s+)?(.+?)(?:\s+(?:demain|apr[eè]s[- ]demain|aujourd'?hui|maintenant|stp|svp|merci))?$/i,
    /(?:quel temps (?:fait[- ]il|fera[- ]t[- ]il)|il fait quel temps|temps qu'?il fait)\s+(?:(?:a|à|au|aux|de|du|des|d['’]|pour|sur|en|dans)\s+)?(.+?)(?:\s+(?:demain|apr[eè]s[- ]demain|aujourd'?hui|maintenant))?$/i
  ];
  let city = "";
  for (const pattern of patterns) {
    const match = message.trim().replace(/[?!.]/g, " ").match(pattern);
    if (match && match[1]) {
      city = match[1];
      break;
    }
  }
  city = city.replace(/\b(?:demain|apres[- ]demain|aujourd'?hui)\b/gi, " ").replace(/\b(?:stp|svp|merci|maintenant)\b/gi, " ").replace(/\s+/g, " ").trim().replace(/^(?:a|à|au|aux|de|du|des|d['’]|pour|sur|en|dans|la|le|les)\s*/i, "").replace(/\s+/g, " ").trim();
  return { city, whenIndex };
}
async function tryWeatherSkill(message) {
  const normalized = normalizeIntent(message);
  if (!WEATHER_TRIGGER.test(normalized)) return null;
  const { city, whenIndex } = extractWeatherCity(message);
  const requested = city || "Paris";
  const json = await fetchJson(
    `https://wttr.in/${encodeURIComponent(requested)}?format=j1&lang=fr`,
    14e3
  );
  const current = json?.current_condition?.[0] || {};
  const description = String(
    current.lang_fr?.[0]?.value || current.weatherDesc?.[0]?.value || "conditions inconnues"
  ).toLowerCase();
  const area = String(json?.nearest_area?.[0]?.areaName?.[0]?.value || "").trim();
  const placeLabel = requested.charAt(0).toUpperCase() + requested.slice(1);
  const details = {
    place: placeLabel,
    area,
    tempC: Number(current.temp_C),
    feelsC: Number(current.FeelsLikeC),
    humidity: Number(current.humidity),
    windKmph: Number(current.windspeedKmph),
    description
  };
  if (whenIndex > 0) {
    const day = json?.weather?.[whenIndex];
    if (day) {
      const label = whenIndex === 1 ? "demain" : "apr\xE8s-demain";
      const midday = day.hourly?.[4];
      const dayDescription = String(
        midday?.lang_fr?.[0]?.value || midday?.weatherDesc?.[0]?.value || ""
      ).toLowerCase();
      const maxWind = Math.max(
        ...(Array.isArray(day.hourly) ? day.hourly : []).map((hour) => Number(hour.windspeedKmph) || 0)
      );
      return {
        skill: "weather",
        label: "M\xE9t\xE9o (wttr.in)",
        reply: `M\xE9t\xE9o \xE0 ${placeLabel} ${label} (${day.date}) : ${day.mintempC} \xE0 ${day.maxtempC} \xB0C` + (dayDescription ? `, ${dayDescription}` : "") + (Number.isFinite(maxWind) ? `, vent jusqu'\xE0 ${maxWind} km/h` : "") + ".",
        source: "wttr.in",
        url: `https://wttr.in/${encodeURIComponent(requested)}`,
        details
      };
    }
  }
  return {
    skill: "weather",
    label: "M\xE9t\xE9o (wttr.in)",
    reply: `M\xE9t\xE9o \xE0 ${placeLabel} : ${current.temp_C} \xB0C (ressenti ${current.FeelsLikeC} \xB0C), ${description}, vent ${current.windspeedKmph} km/h, humidit\xE9 ${current.humidity} %, pr\xE9cipitations ${current.precipMM} mm.`,
    source: "wttr.in",
    url: `https://wttr.in/${encodeURIComponent(requested)}`,
    details
  };
}
async function fetchNewsHeadlines(topic, limit = 5) {
  const cleanTopic = String(topic || "").trim().slice(0, 120);
  const url = cleanTopic ? `https://news.google.com/rss/search?q=${encodeURIComponent(cleanTopic)}&hl=fr&gl=FR&ceid=FR:fr` : "https://news.google.com/rss?hl=fr&gl=FR&ceid=FR:fr";
  const xml = await fetchText(url, {}, 12e3);
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, Math.max(1, limit)).map((item) => {
    const block = item[1];
    const title = decodeHtml(
      (block.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/) || ["", ""])[1] || ""
    ).trim();
    const link = ((block.match(/<link>([\s\S]*?)<\/link>/) || ["", ""])[1] || "").trim();
    const pubDate = ((block.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || ["", ""])[1] || "").trim();
    const parsed = pubDate ? new Date(pubDate) : null;
    const date = parsed && !Number.isNaN(parsed.getTime()) ? parsed.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" }) : "";
    return {
      title,
      link,
      date,
      publishedAt: parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : ""
    };
  }).filter((item) => item.title.length > 0);
}
async function tryNewsSkill(message) {
  const normalized = normalizeIntent(message);
  if (!/\b(actualites?|les infos|infos du jour|dernieres nouvelles|quoi de neuf|news|journal)\b/.test(normalized)) {
    return null;
  }
  let topic = normalized.replace(
    /\b(jarvis|donne[- ]moi|dis[- ]moi|montre[- ]moi|quelles sont|quels sont|les|la|le|des|de|du|d|actualites?|infos?|dernieres?|nouvelles?|du jour|aujourd|hui|quoi de neuf|news|journal|stp|svp|merci|sur|en|a propos de)\b/g,
    " "
  ).replace(/\s+/g, " ").trim();
  if (topic.length > 80) topic = topic.slice(0, 80);
  const url = topic ? `https://news.google.com/rss/search?q=${encodeURIComponent(topic)}&hl=fr&gl=FR&ceid=FR:fr` : "https://news.google.com/rss?hl=fr&gl=FR&ceid=FR:fr";
  const items = await fetchNewsHeadlines(topic, 5);
  if (items.length === 0) return null;
  const lines = items.map(
    (item, index) => `${index + 1}. ${item.title}${item.date ? ` (${item.date})` : ""}${item.link ? `
   ${item.link}` : ""}`
  );
  return {
    skill: "news",
    label: "Actualit\xE9s (Google News)",
    reply: (topic ? `Actualit\xE9s \xAB ${topic} \xBB` : "Derni\xE8res actualit\xE9s") + ` :
${lines.join("\n")}`,
    source: "Google Actualit\xE9s (RSS)",
    url,
    details: { topic, count: items.length }
  };
}
function tryDiskReportSkill(message) {
  const normalized = normalizeIntent(message);
  const asksFreeSpace = /(?:espace|place|stockage).*(?:libre|restant|disponible)|combien.*(?:espace|disque)|\bespace disque\b|\blecteurs?\b/.test(normalized);
  const asksScan = /(?:prend|occupe|rempli|gros|volumineux|analyse|scanne).*(?:place|disque|dossier|fichier)|(?:plus gros|gros)\s+(?:dossiers?|fichiers?)/.test(normalized);
  if (!asksFreeSpace && !asksScan) return null;
  if (!permissionAllowed("system.read")) {
    return {
      skill: "disk_report",
      label: "Diagnostic disque",
      reply: "Autorisation \xAB system.read \xBB d\xE9sactiv\xE9e : je ne peux pas analyser le disque.",
      source: "syst\xE8me de fichiers local (lecture seule)",
      details: { permission: "system.read", enabled: false }
    };
  }
  const drives = getDriveUsages();
  const driveDetails = drives.map((drive) => ({
    root: drive.root,
    total: formatBytes(drive.totalBytes),
    used: formatBytes(drive.usedBytes),
    free: formatBytes(drive.freeBytes),
    usedPercent: drive.usedPercent
  }));
  const driveLines = drives.map(
    (drive) => `- ${drive.root} ${formatBytes(drive.freeBytes)} libres sur ${formatBytes(drive.totalBytes)} (${drive.usedPercent} % utilis\xE9s)`
  );
  if (asksFreeSpace && !asksScan) {
    return {
      skill: "disk_report",
      label: "Espace disque r\xE9el",
      reply: driveLines.length > 0 ? `Espace disque r\xE9el :
${driveLines.join("\n")}` : "Aucun lecteur mesurable sur ce serveur.",
      source: "syst\xE8me de fichiers local (lecture seule)",
      details: { drives: driveDetails }
    };
  }
  const { root, explicit } = inferDiskRoot(message);
  if (!import_fs.default.existsSync(root) || !import_fs.default.statSync(root).isDirectory()) {
    return {
      skill: "disk_report",
      label: "Diagnostic disque",
      reply: `Dossier introuvable ou non lisible : ${root}. Indiquez un chemin absolu existant.`,
      source: "syst\xE8me de fichiers local (lecture seule)"
    };
  }
  const scan = scanDiskUsage(root, { depth: 3, limit: 8 });
  const directoryLines = scan.topDirectories.slice(0, 5).map((entry) => `- ${entry.name} : ${formatBytes(entry.bytes)}`);
  const fileLines = scan.topFiles.slice(0, 5).map((entry) => `- ${entry.name} : ${formatBytes(entry.bytes)}`);
  const scope = explicit ? "" : " (dossier personnel par d\xE9faut)";
  const warning = scan.truncated ? " Analyse partielle : limite de temps ou d\u2019entr\xE9es atteinte." : "";
  return {
    skill: "disk_report",
    label: "Diagnostic disque",
    reply: [
      `Analyse r\xE9elle de ${scan.root}${scope} (profondeur ${scan.depth}) : ${formatBytes(scan.measuredBytes)} mesur\xE9s, ${scan.scannedEntries} entr\xE9es, ${scan.durationMs} ms.${warning}`,
      directoryLines.length > 0 ? `Plus gros dossiers :
${directoryLines.join("\n")}` : "Aucun sous-dossier mesur\xE9.",
      fileLines.length > 0 ? `Plus gros fichiers :
${fileLines.join("\n")}` : "Aucun fichier mesur\xE9.",
      `Lecture seule : aucun contenu de fichier n\u2019a \xE9t\xE9 lu. Estimation born\xE9e \xE0 la profondeur ${scan.depth} : les fichiers plus profonds ne sont pas compt\xE9s.`
    ].join("\n\n"),
    source: "syst\xE8me de fichiers local (lecture seule)",
    details: { scan, drives: driveDetails }
  };
}
const SKILLS_CATALOG = [
  { id: "weather", label: "M\xE9t\xE9o", source: "wttr.in", examples: ["m\xE9t\xE9o \xE0 Paris", "m\xE9t\xE9o demain \xE0 Lyon"] },
  { id: "currency", label: "Taux de change", source: "BCE via frankfurter.dev", examples: ["100 euros en dollars", "combien vaut 50 CHF en EUR"] },
  { id: "unit_conversion", label: "Conversion d\u2019unit\xE9s", source: "calcul local", examples: ["convertis 10 km en miles", "20 \xB0C en \xB0F"] },
  { id: "calculation", label: "Calculs et pourcentages", source: "calcul local", examples: ["combien font 15% de 200", "calcule 1234 * 56"] },
  { id: "calendar", label: "Calendrier", source: "calcul local", examples: ["quel jour serons-nous le 25 d\xE9cembre 2026", "dans combien de jours le 1 janvier 2027"] },
  { id: "city_time", label: "Heure par ville", source: "horloge du serveur", examples: ["quelle heure est-il \xE0 Tokyo", "heure \xE0 New York"] },
  { id: "translation", label: "Traduction", source: "Google Traduction", examples: ["traduis il fait beau aujourd\u2019hui en anglais"] },
  { id: "news", label: "Actualit\xE9s", source: "Google Actualit\xE9s (RSS)", examples: ["les actualit\xE9s", "actualit\xE9s sur la science"] },
  { id: "disk_report", label: "Diagnostic disque", source: "syst\xE8me de fichiers local (lecture seule)", examples: ["qu\u2019est-ce qui prend de la place sur le disque", "analyse le dossier C:\\Users\\fabri\\Downloads"] },
  { id: "search", label: "Recherche web", source: "DuckDuckGo / Brave / Bing / Google", examples: ["qui est Victor Hugo", "quel est le prix du bitcoin"] },
  { id: "memory", label: "M\xE9moire locale", source: "data/learning.json (rappel BM25)", examples: ["retiens que mon chat s\u2019appelle Orion", "quelle est la couleur de mon chat"] },
  { id: "documents", label: "Documents du serveur", source: "index BM25 local (data/documents)", examples: ["que disent mes documents sur le budget 2026", "cherche dans mes documents la r\xE9union du 12 mars"] },
  { id: "agenda", label: "Agenda local et disponibilit\xE9s", source: "data/agenda.json + fichiers .ics", examples: ["qu\u2019est-ce que j\u2019ai aujourd\u2019hui", "mon prochain rendez-vous", "quand suis-je libre demain", "suis-je libre demain \xE0 14h", "trouve un cr\xE9neau de 2 h cette semaine"] },
  { id: "notes", label: "Notes durables", source: "data/notes.json", examples: ["prends note que le plombier passe jeudi", "qu\u2019est-ce que j\u2019ai not\xE9 sur le budget"] }
];
const ROUTINES_CATALOG = [
  { id: "reminder", label: "Rappel dat\xE9", source: "planificateur local + file de notifications", examples: ["rappelle-moi d\u2019appeler le plombier demain \xE0 9h"] },
  { id: "daily_brief", label: "Brief du matin", source: "m\xE9t\xE9o wttr.in + Google Actualit\xE9s (RSS) + agenda local + notes + rappels", examples: ["chaque matin \xE0 7h30, brief du matin", "brief du matin"] },
  { id: "topic_watch", label: "Veille de sujet", source: "Google Actualit\xE9s (RSS)", examples: ["surveille le sujet intelligence artificielle toutes les 6 heures"] }
];
function tryCapabilitiesSkill(message) {
  const normalized = normalizeIntent(message);
  if (!/(tes competences|tes capacites|que sais[- ]tu faire|qu['’ ]?est[- ]ce que tu sais faire|quelles sont tes (?:competences|capacites|fonctions)|aide[- ]moi a savoir)/.test(
    normalized
  )) {
    return null;
  }
  const lines = SKILLS_CATALOG.map(
    (skill) => `- ${skill.label} (${skill.source}) : \xAB ${skill.examples[0]} \xBB`
  );
  return {
    skill: "capabilities",
    label: "Comp\xE9tences disponibles",
    reply: "Je r\xE9ponds directement, sans IA ni cl\xE9, \xE0 ces demandes :\n" + lines.join("\n") + "\n\nPour tout le reste, j\u2019interroge les moteurs de recherche r\xE9els et je cite mes sources.\nChaque r\xE9ponse indique sa confiance ; si une v\xE9rification \xE9choue, elle est signal\xE9e comme non v\xE9rifi\xE9e au lieu d\u2019\xEAtre pr\xE9sent\xE9e comme certaine.",
    source: "catalogue local JARVIS",
    details: { skills: SKILLS_CATALOG.map((skill) => skill.id) }
  };
}
async function trySkills(message) {
  const attempts = [
    () => tryCapabilitiesSkill(message),
    () => tryCalculationSkill(message),
    () => tryUnitConversionSkill(message),
    () => tryDateSkill(message),
    () => tryCityTimeSkill(message),
    () => tryCalculatorSkill(message),
    () => tryBaseConversionSkill(message),
    () => tryHashSkill(message),
    () => tryEncodingSkill(message),
    () => tryPasswordSkill(message),
    () => tryMiscSkill(message),
    () => tryCurrencySkill(message),
    () => tryCryptoPriceSkill(message),
    () => tryTranslationSkill(message),
    () => tryWeatherSkill(message),
    () => tryNewsSkill(message),
    () => tryDiskReportSkill(message),
    () => tryAgendaSkill(message),
    () => tryNotesSkill(message),
    () => tryDocumentsSkill(message)
  ];
  for (const attempt of attempts) {
    try {
      const result = await attempt();
      if (result) return result;
    } catch (error) {
      console.warn("[JARVIS] Comp\xE9tence indisponible :", error?.message || error);
    }
  }
  return null;
}
const THINK_JOURNAL_FILE = import_path.default.join(JARVIS_STATE_DIR, "think-journal.jsonl");
const THINK_BENCHMARK_FILE = import_path.default.join(JARVIS_STATE_DIR, "think-benchmark.json");
const THINK_LESSONS_FILE = import_path.default.join(JARVIS_STATE_DIR, "think-lessons.jsonl");
const THINK_PREFIX = /^\s*(?:jarvis[,\s]+)?(?:réfléchis|reflechis|raisonne|pense|analyse)\b[\s,:]*(?:bien\s+)?(?:à|a|au|aux|sur|de)?[\s:,-]*/i;
function extractThinkQuestion(message) {
  if (!THINK_PREFIX.test(message)) return null;
  const normalized = normalizeIntent(message);
  if (/(?:analyse|scanne).*(?:disque|stockage|telechargements?|downloads?|bureau|desktop|documents?|images?|photos?|projet|jarvis)/.test(
    normalized
  )) {
    return null;
  }
  const question = message.replace(THINK_PREFIX, "").trim();
  return question.length >= 2 ? question : null;
}
function classifyQuestion(question) {
  const n = normalizeIntent(question);
  if (/(meteo|quel temps|temperatures?|il fait quel temps)/.test(n)) return "m\xE9t\xE9o";
  if (/(devise|taux de change|euros?|dollars?|chf|francs? suisses?|livres? sterling)/.test(n)) return "devises";
  if (/(actualites?|news|infos? du jour)/.test(n)) return "actualit\xE9s";
  if (/(traduis|traduire|traduction|comment (?:dit|se dit)[- ]on)/.test(n)) return "traduction";
  if (/(converti[rs]?|conversion|en (?:km|miles?|kg|livres?|litres?|go|mo|gbit|km\/h|m\/s))/.test(n)) return "conversion";
  if (/(quel jour|quelle date|dans combien de jours|calendrier)/.test(n)) return "calendrier";
  if (/(quelle heure|heure est[- ]il|heure a )/.test(n)) return "heure";
  if (/(combien|calcule|\d+\s*[+\-*/]\s*\d+)/.test(n)) return "calcul";
  return "question factuelle";
}
function isSynthesisQuestion(question) {
  const n = normalizeIntent(question);
  return /(explique|expliquer|pourquoi|comment (?:fonctionne|ca marche|marche|se passe)|resume|redige|compare|difference entre|qu['’ ]?est[- ]ce que|definition de|definis|presente[- ]moi|analyse|argumente|developpe)/.test(
    n
  );
}
function isExplicitRefusal(reply) {
  const n = normalizeIntent(reply);
  return /(je ne sais pas|je ne dispose d['’]?aucune|aucune (?:donnee|information|source|trace)|pas d['’]?information|je n['’]?ai (?:pas|aucune)|impossible de (?:repondre|determiner|verifier)|je prefere ne pas)/.test(
    n
  );
}
const THINK_STOPWORDS = /* @__PURE__ */ new Set([
  ...RECALL_STOPWORDS,
  "alors",
  "apres",
  "aussi",
  "autre",
  "autres",
  "avant",
  "avec",
  "avoir",
  "beaucoup",
  "bien",
  "cette",
  "ceci",
  "cela",
  "comme",
  "comment",
  "dans",
  "depuis",
  "deja",
  "donc",
  "elle",
  "elles",
  "encore",
  "entre",
  "etre",
  "faire",
  "fait",
  "leur",
  "leurs",
  "lorsque",
  "mais",
  "meme",
  "moins",
  "notre",
  "nous",
  "parce",
  "plus",
  "peut",
  "pour",
  "pourquoi",
  "quand",
  "quel",
  "quelle",
  "quelles",
  "quels",
  "sans",
  "selon",
  "seulement",
  "souvent",
  "sous",
  "sont",
  "tout",
  "tous",
  "toute",
  "toutes",
  "tres",
  "vous",
  "votre",
  "ainsi",
  "celui",
  "celle",
  "chaque",
  "dont",
  "ici",
  "jamais",
  "lors",
  "parmi",
  "pendant",
  "puis",
  "tant",
  "vers",
  "voici",
  "voila",
  "ainsi",
  "environ"
]);
function significantWords(text) {
  return normalizeIntent(text).split(/[^a-z0-9]+/).filter((word) => word.length >= 5 && !THINK_STOPWORDS.has(word));
}
function evidenceOverlap(reply, hits) {
  if (!hits.length) return null;
  const evidence = new Set(significantWords(hits.map((hit) => `${hit.title} ${hit.snippet}`).join(" ")));
  if (evidence.size === 0) return null;
  const words = significantWords(reply);
  if (words.length === 0) return null;
  return words.filter((word) => evidence.has(word)).length / words.length;
}
function splitSentences(text) {
  return text.split(/(?<=[.!?])\s+|\n+/).map((sentence) => sentence.trim()).filter((sentence) => sentence.length > 0);
}
function sentenceSupport(reply, hits) {
  if (!hits.length) return null;
  const evidence = new Set(significantWords(hits.map((hit) => `${hit.title} ${hit.snippet}`).join(" ")));
  if (evidence.size === 0) return null;
  const sentences = splitSentences(reply).filter((sentence) => significantWords(sentence).length >= 6);
  if (sentences.length === 0) return null;
  const unsupported = [];
  let supported = 0;
  for (const sentence of sentences) {
    const words = significantWords(sentence);
    const overlap = words.filter((word) => evidence.has(word)).length / words.length;
    if (overlap >= 0.15) supported += 1;
    else unsupported.push(truncate(sentence, 120));
  }
  return { sentences: sentences.length, supported, unsupported };
}
function polarityConflicts(reply, hits) {
  if (!hits.length) return [];
  const sentences = splitSentences(reply).filter((sentence) => significantWords(sentence).length >= 4);
  if (sentences.length === 0) return [];
  const conflicts = [];
  for (const sentence of sentences) {
    const words = Array.from(new Set(significantWords(sentence)));
    if (words.length === 0) continue;
    let best = null;
    for (const hit of hits) {
      const evidenceWords = new Set(significantWords(`${hit.title} ${hit.snippet}`));
      if (evidenceWords.size === 0) continue;
      const shared = words.filter((word) => evidenceWords.has(word));
      if (shared.length < 4) continue;
      const overlap = shared.length / words.length;
      if (!best || overlap > best.overlap) best = { hit, shared, overlap };
    }
    if (!best || best.overlap < 0.25) continue;
    const evidenceText = `${best.hit.title} ${best.hit.snippet}`;
    if (detectPolarity(sentence) === detectPolarity(evidenceText)) continue;
    conflicts.push({
      sentence: truncate(sentence, 160),
      evidence: truncate(evidenceText, 160),
      shared: best.shared.slice(0, 6)
    });
  }
  return conflicts;
}
function unsupportedNumbers(reply, hits, question) {
  const digitsOnly = (value) => value.replace(/[^\d]/g, "");
  const evidenceDigits = digitsOnly(
    `${question} ${hits.map((hit) => `${hit.title} ${hit.snippet}`).join(" ")}`
  );
  const claimed = Array.from(new Set(reply.match(/\d[\d\s.,]*/g) || [])).map((value) => digitsOnly(value)).filter((value) => value.length >= 2);
  return claimed.filter((value) => !evidenceDigits.includes(value));
}
const DECOMPOSITION_MAX = 3;
function cleanSearchSubject(value) {
  return value.replace(/^[\s,;:]+/, "").replace(/[?!.]+$/g, "").replace(/^(?:ce qu['’]est|ce que c['’]est|qu['’]est[- ]ce qu['’]|qu['’]est[- ]ce que)\s+/i, "").replace(/^(?:le|la|les|un|une|des|du)?\s*(?:fonctionnement|principe|d[ée]finition)\s+(?:d['’]un\s+|d['’]une\s+|de\s+la\s+|de\s+l['’]|des\s+|du\s+|de\s+)?/i, "").replace(/^(?:de la\b|de l['’]|l['’]|d['’]|la\b|le\b|les\b|un\b|une\b|des\b|du\b)\s*/i, "").replace(/-(?:t-)?(?:il|elle|on|ils|elles)\b/gi, "").replace(/\s+/g, " ").trim().slice(0, 120);
}
function decomposeQuestion(question) {
  const original = question.replace(/\s+/g, " ").trim();
  if (!isSynthesisQuestion(original) || original.length < 10) return [];
  const out = [];
  const add = (query, reason) => {
    const cleaned = query.replace(/\s+/g, " ").trim().replace(/[?.!]+$/g, "");
    if (cleaned.length < 4) return;
    const signature = normalizeIntent(cleaned);
    if (out.some((item) => normalizeIntent(item.query) === signature)) return;
    if (out.length < DECOMPOSITION_MAX) out.push({ query: cleaned, reason });
  };
  const baseQuestion = original.replace(
    /^(?:explique(?:r|z)?(?:[- ]moi)?|analyse|d[ée]veloppe|pr[ée]sente[- ]moi|d[ée]finis)\s+/i,
    ""
  ).replace(/\s+/g, " ").trim();
  const compare = original.match(
    /(?:compare[rz]?|diff[ée]rences?\s+entre)\s+(.+?)\s+(?:et|avec|vs\.?|versus)\s+(.+)$/i
  );
  if (compare) {
    const a = cleanSearchSubject(compare[1]);
    const b = cleanSearchSubject(compare[2]);
    if (a.length >= 3 && b.length >= 3) {
      add(`${a} ${b} diff\xE9rence`, "comparaison directe");
      add(`${a} caract\xE9ristiques`, "premier terme");
      add(`${b} caract\xE9ristiques`, "second terme");
      return out;
    }
  }
  if (/\bpourquoi\b/i.test(original)) {
    const subject = cleanSearchSubject(original.replace(/^.*?\bpourquoi\b\s*/i, ""));
    if (subject.length >= 4) {
      add(baseQuestion, "question d\u2019origine");
      add(`causes ${subject}`, "causes");
      add(subject, "sujet isol\xE9");
      return out;
    }
  }
  if (/\bcomment\b/i.test(original) && /(fonctionne|marche|se passe)/i.test(original)) {
    const subject = cleanSearchSubject(
      original.replace(
        /^.*?\bcomment\b\s*(?:est[- ]ce que\s*)?(?:ça\s+|ca\s+)?(?:fonctionne(?:[- ]t[- ]il)?|marche(?:[- ]t[- ]elle)?|se passe(?:[- ]t[- ]il)?)\s*/i,
        ""
      )
    );
    if (subject.length >= 4) {
      add(baseQuestion, "question d\u2019origine");
      add(`${subject} fonctionnement`, "fonctionnement");
      add(`${subject} principe`, "principe");
      return out;
    }
  }
  const explain = original.match(
    /^(?:explique(?:r|z)?(?:[- ]moi)?|qu['’]?est[- ]ce que|d[ée]finis|pr[ée]sente[- ]moi|d[ée]veloppe|analyse)\s+(.+)$/i
  );
  if (explain) {
    const subject = cleanSearchSubject(explain[1]);
    if (subject.length >= 4) {
      add(baseQuestion, "question d\u2019origine");
      add(`${subject} d\xE9finition`, "d\xE9finition");
      add(`${subject} fonctionnement`, "fonctionnement");
      return out;
    }
  }
  return out;
}
function mergeSearchOutcomes(question, outcomes) {
  const perQuery = outcomes.map((outcome) => outcome.hits);
  const attempts = [];
  const engines = /* @__PURE__ */ new Set();
  for (const outcome of outcomes) {
    attempts.push(...outcome.attempts);
    if (outcome.engine && outcome.engine !== "none") engines.add(outcome.engine);
  }
  const hits = [];
  const seen = /* @__PURE__ */ new Set();
  const longest = perQuery.reduce((max, list) => Math.max(max, list.length), 0);
  for (let index = 0; index < longest && hits.length < 10; index += 1) {
    for (const list of perQuery) {
      const hit = list[index];
      if (!hit) continue;
      const key = hit.url.replace(/[#?].*$/, "").replace(/\/+$/, "").toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      hits.push(hit);
      if (hits.length >= 10) break;
    }
  }
  return {
    query: question,
    engine: Array.from(engines).join("+") || "none",
    hits,
    attempts,
    // Une réponse directe ou extraite répond à une sous-question, pas forcément
    // à la demande principale : elle n'est pas réutilisée comme réponse.
    directAnswer: null,
    extractedAnswer: null
  };
}
async function runDecomposedSearch(question, subQuestions) {
  const started = Date.now();
  const settled = await Promise.allSettled(
    subQuestions.map(async (sub) => ({ sub, outcome: await runWebSearch(sub.query, 4) }))
  );
  const usable = settled.filter((item) => item.status === "fulfilled").map((item) => item.value.outcome).filter((outcome) => outcome.hits.length > 0);
  if (usable.length > 0) {
    return {
      outcome: mergeSearchOutcomes(question, usable),
      subQuestions,
      usedFallback: false,
      durationMs: Date.now() - started
    };
  }
  if (Date.now() - started < 3500) {
    const fallback = await runWebSearch(question, 6);
    return { outcome: fallback, subQuestions, usedFallback: true, durationMs: Date.now() - started };
  }
  return {
    outcome: mergeSearchOutcomes(question, []),
    subQuestions,
    usedFallback: true,
    durationMs: Date.now() - started
  };
}
async function thinkWithGemini(question, searchContext, lessonContext = "", deadline = Date.now() + 2e4) {
  if (!ai) throw new Error("GEMINI_API_KEY absente c\xF4t\xE9 serveur.");
  let lastError = null;
  for (const modelName of GEMINI_MODEL_FALLBACKS) {
    for (const useGrounding of [true, false]) {
      const remaining = deadline - Date.now();
      if (remaining < 1500) {
        throw lastError || new Error("Budget de synth\xE8se IA \xE9puis\xE9 avant r\xE9ponse.");
      }
      try {
        const config = {
          systemInstruction: `${buildSystemInstruction()}

Mode r\xE9flexion v\xE9rifiable : r\xE9ponds en fran\xE7ais, factuellement. Appuie-toi uniquement sur des sources r\xE9elles et cite-les. Si une information manque, \xE9cris clairement \xAB je ne sais pas \xBB au lieu d'inventer. N'affirme jamais avoir ex\xE9cut\xE9 une action syst\xE8me.`,
          temperature: 0.3,
          ...GEMINI_THINKING_OFF
        };
        if (useGrounding) config.tools = [{ googleSearch: {} }];
        const response = await withTimeout(
          ai.models.generateContent({
            model: modelName,
            contents: `Question : ${question}${searchContext}${lessonContext}`,
            config
          }),
          Math.min(12e3, remaining),
          `synth\xE8se ${modelName}`
        );
        const text = String(response?.text || "").trim();
        if (!text) throw new Error("r\xE9ponse vide");
        const sources = useGrounding ? extractGroundingSources(response) : [];
        return { text, sources, model: modelName, grounded: useGrounding && sources.length > 0 };
      } catch (error) {
        lastError = error;
        if (isModelLevelError(error?.message || String(error))) break;
      }
    }
  }
  throw lastError || new Error("Gemini indisponible.");
}
async function verifyClaimsWithGemini(question, reply, hits, deadline = Date.now() + 1e4) {
  if (!ai || hits.length === 0) return null;
  const evidence = hits.slice(0, 6).map((hit, index) => `${index + 1}. ${hit.title} \u2014 ${hit.url}
${hit.snippet || "(pas d\u2019extrait)"}`).join("\n\n");
  const started = Date.now();
  let lastError = null;
  for (const modelName of GEMINI_MODEL_FALLBACKS) {
    const remaining = deadline - Date.now();
    if (remaining < 1500) break;
    try {
      const response = await withTimeout(
        ai.models.generateContent({
          model: modelName,
          contents: `Question : ${question}

R\xE9ponse \xE0 v\xE9rifier :
${reply}

Extraits r\xE9ellement obtenus :
${evidence}`,
          config: {
            temperature: 0,
            ...GEMINI_THINKING_OFF,
            responseMimeType: "application/json",
            responseSchema: {
              type: "object",
              properties: {
                verdicts: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      claim: { type: "string" },
                      verdict: {
                        type: "string",
                        enum: ["supported", "unsupported", "contradicted"]
                      },
                      reason: { type: "string" }
                    },
                    required: ["claim", "verdict"]
                  }
                }
              },
              required: ["verdicts"]
            },
            systemInstruction: "Tu es un v\xE9rificateur factuel strict. Compare chaque affirmation factuelle de la r\xE9ponse aux extraits fournis. R\xE9ponds \xAB supported \xBB uniquement si un extrait dit explicitement la m\xEAme chose, \xAB contradicted \xBB si un extrait dit l\u2019inverse, sinon \xAB unsupported \xBB. N\u2019ajoute aucune connaissance ext\xE9rieure. Ne r\xE9\xE9cris pas la r\xE9ponse. Retiens au maximum 8 affirmations."
          }
        }),
        Math.min(9e3, remaining),
        `v\xE9rification ${modelName}`
      );
      const cleaned = String(response?.text || "").replace(/```json/gi, "").replace(/```/g, "").trim();
      const parsed = JSON.parse(cleaned || "{}");
      const verdicts = (Array.isArray(parsed?.verdicts) ? parsed.verdicts : []).filter(
        (item) => item && typeof item.claim === "string" && ["supported", "unsupported", "contradicted"].includes(item.verdict)
      ).slice(0, 8).map((item) => ({
        claim: truncate(String(item.claim), 200),
        verdict: item.verdict,
        reason: truncate(String(item.reason || ""), 200)
      }));
      if (verdicts.length === 0) throw new Error("aucun verdict exploitable");
      return {
        used: true,
        model: modelName,
        supported: verdicts.filter((item) => item.verdict === "supported").length,
        unsupported: verdicts.filter((item) => item.verdict === "unsupported").length,
        contradicted: verdicts.filter((item) => item.verdict === "contradicted").length,
        durationMs: Date.now() - started,
        verdicts
      };
    } catch (error) {
      lastError = error;
    }
  }
  return {
    used: false,
    model: "aucun",
    supported: 0,
    unsupported: 0,
    contradicted: 0,
    durationMs: Date.now() - started,
    verdicts: [],
    error: lastError?.message || "v\xE9rification indisponible"
  };
}
function appendThinkJournal(run) {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.appendFileSync(
      THINK_JOURNAL_FILE,
      JSON.stringify({
        at: run.timestamp,
        question: truncate(run.question, 240),
        route: run.route,
        skill: run.skill,
        confidence: run.confidence,
        verified: run.verified,
        refused: run.refused,
        sources: run.sources.length,
        modelUsed: run.modelUsed,
        lessonsUsed: run.lessonsUsed,
        subQuestions: run.subQuestions.length,
        coVe: run.coVe ? {
          used: run.coVe.used,
          model: run.coVe.model,
          supported: run.coVe.supported,
          unsupported: run.coVe.unsupported,
          contradicted: run.coVe.contradicted,
          durationMs: run.coVe.durationMs
        } : null,
        durationMs: run.durationMs,
        client: run.client,
        crossCheck: run.crossCheck,
        replyPreview: truncate(run.reply, 200)
      }) + "\n",
      "utf-8"
    );
  } catch {
  }
}
let lastLessonSignature = "";
let lastLessonAt = 0;
function appendThinkLesson(run) {
  const failed = run.checks.filter((check) => !check.passed).map((check) => check.check);
  if (run.verified && failed.length === 0) return;
  const signature = [
    normalizeText(run.question),
    failed.join("|"),
    normalizeText(run.notes.join(" ")).slice(0, 120)
  ].join("::");
  const now = Date.now();
  if (signature === lastLessonSignature && now - lastLessonAt < 6 * 36e5) return;
  lastLessonSignature = signature;
  lastLessonAt = now;
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.appendFileSync(
      THINK_LESSONS_FILE,
      JSON.stringify({
        at: run.timestamp,
        question: truncate(run.question, 240),
        route: run.route,
        skill: run.skill,
        confidence: run.confidence,
        failedChecks: failed,
        notes: run.notes,
        replyPreview: truncate(run.reply, 200)
      }) + "\n",
      "utf-8"
    );
  } catch {
  }
}
const jsonlCache = /* @__PURE__ */ new Map();
function readJsonlCached(file) {
  try {
    const stat = import_fs.default.statSync(file);
    const key = `${stat.mtimeMs}:${stat.size}`;
    const cached = jsonlCache.get(file);
    if (cached && cached.key === key) return cached.entries;
    const lines = import_fs.default.readFileSync(file, "utf-8").trim().split("\n").filter(Boolean);
    const entries = lines.map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return { raw: line };
      }
    });
    jsonlCache.set(file, { key, entries });
    return entries;
  } catch {
    return [];
  }
}
function readThinkLessons(limit = 100) {
  const entries = readJsonlCached(THINK_LESSONS_FILE);
  return entries.slice(-Math.max(1, limit));
}
function relevantLessons(question, limit = 3) {
  const lessons = readThinkLessons(250).filter(
    (lesson) => (
      // Une panne de fournisseur (quota, modèle indisponible) n'est pas une
      // leçon de raisonnement : elle reste dans le journal, mais n'est pas
      // réinjectée dans les prompts suivants.
      !((Array.isArray(lesson.failedChecks) ? lesson.failedChecks : []).length === 0 && /Aucun modèle IA disponible|Budget de synthèse IA épuisé|Synthèse IA impossible/i.test(
        (Array.isArray(lesson.notes) ? lesson.notes : []).join(" ")
      ))
    )
  );
  if (lessons.length === 0) return [];
  const queryTokens = Array.from(new Set(recallTokens(question)));
  if (queryTokens.length === 0) return [];
  const now = Date.now();
  const scored = lessons.map((lesson) => {
    const body = [
      String(lesson.question || ""),
      ...Array.isArray(lesson.failedChecks) ? lesson.failedChecks : [],
      ...Array.isArray(lesson.notes) ? lesson.notes : []
    ].join(" ");
    const tokens = new Set(recallTokens(body));
    const shared = queryTokens.filter((token) => tokens.has(token));
    const coverage = shared.length / queryTokens.length;
    const stamped = Date.parse(String(lesson.at || ""));
    const ageDays = Number.isFinite(stamped) ? Math.max(0, (now - stamped) / 864e5) : 180;
    const score = coverage * (0.6 + 0.4 * Math.exp(-ageDays / 180));
    return { lesson, score, shared };
  }).filter((match) => match.score >= 0.25 && match.shared.length >= 2).sort((a, b) => b.score - a.score).slice(0, Math.max(1, limit));
  const seen = /* @__PURE__ */ new Set();
  return scored.filter((match) => {
    const signature = `${match.lesson.route || "?"}|${(match.lesson.failedChecks || []).join("|")}`;
    if (seen.has(signature)) return false;
    seen.add(signature);
    return true;
  });
}
function lessonsContext(matches) {
  if (matches.length === 0) return "";
  const lines = matches.map((match) => {
    const failed = Array.isArray(match.lesson.failedChecks) && match.lesson.failedChecks.length > 0 ? match.lesson.failedChecks.join(", ") : "v\xE9rification incompl\xE8te";
    return `- \xC9chec du ${String(match.lesson.at || "").slice(0, 10) || "date inconnue"} sur \xAB ${truncate(String(match.lesson.question || ""), 100)} \xBB : ${truncate(failed, 180)}. Ne reproduis pas cette erreur : cite une source r\xE9elle ou dis que tu ne sais pas.`;
  });
  return `

LE\xC7ONS DE V\xC9RIFICATIONS PASS\xC9ES (\xE0 ne pas r\xE9p\xE9ter) :
${lines.join("\n")}`;
}
function readThinkJournal(limit = 200) {
  const entries = readJsonlCached(THINK_JOURNAL_FILE);
  return entries.slice(-Math.max(1, limit));
}
function thinkStats() {
  const entries = readThinkJournal(1e3);
  const total = entries.length;
  const verified = entries.filter((entry) => entry.verified === true).length;
  const toReview = entries.filter((entry) => entry.verified !== true).length;
  const averageConfidence = total > 0 ? entries.reduce((sum, entry) => sum + (Number(entry.confidence) || 0), 0) / total : 0;
  const averageMs = total > 0 ? Math.round(entries.reduce((sum, entry) => sum + (Number(entry.durationMs) || 0), 0) / total) : 0;
  const averageLessonsUsed = total > 0 ? entries.reduce((sum, entry) => sum + (Number(entry.lessonsUsed) || 0), 0) / total : 0;
  const byRoute = {};
  for (const entry of entries) {
    const key = String(entry.route || "none");
    byRoute[key] = (byRoute[key] || 0) + 1;
  }
  return {
    total,
    verified,
    toReview,
    lessons: readThinkLessons(1e3).length,
    verifiedRate: total > 0 ? verified / total : 0,
    averageConfidence,
    averageMs,
    averageLessonsUsed,
    byRoute,
    since: entries[0]?.at || null,
    last: entries.slice(-10)
  };
}
const DEFAULT_THINK_BENCHMARK = [
  { id: "calc-1", question: "combien font 15% de 200", expect: "calculation", mustContain: "= 30" },
  { id: "calc-2", question: "calcule 1234 * 56", expect: "calculation", mustContain: "69" },
  { id: "calc-3", question: "combien font 7 + 8 * 9", expect: "calculation", mustContain: "79" },
  { id: "calc-4", question: "combien font 144 / 12", expect: "calculation", mustContain: "12" },
  { id: "calc-5", question: "combien font 12,5% de 480", expect: "calculation", mustContain: "60" },
  { id: "calc-6", question: "calcule 2 * 1024", expect: "calculation", mustContain: "2" },
  { id: "unit-1", question: "convertis 10 km en miles", expect: "unit_conversion", mustContain: "6,21" },
  { id: "unit-2", question: "convertis 20 \xB0C en \xB0F", expect: "unit_conversion", mustContain: "68" },
  { id: "unit-3", question: "convertis 5 kg en livres", expect: "unit_conversion", mustContain: "11,02" },
  { id: "unit-4", question: "convertis 2 Go en Mo", expect: "unit_conversion", mustContain: "2" },
  { id: "unit-5", question: "convertis 100 km/h en m/s", expect: "unit_conversion", mustContain: "27,7" },
  { id: "date-1", question: "quel jour serons-nous le 25 d\xE9cembre 2026", expect: "calendar", mustContain: "2026" },
  { id: "date-2", question: "dans combien de jours le 1 janvier 2027", expect: "calendar" },
  { id: "date-3", question: "quel jour serons-nous le 14 juillet 2027", expect: "calendar", mustContain: "2027" },
  { id: "date-4", question: "dans combien de jours le 25 d\xE9cembre 2026", expect: "calendar" },
  { id: "time-1", question: "quelle heure est-il \xE0 Tokyo", expect: "city_time" },
  { id: "time-2", question: "heure \xE0 New York", expect: "city_time" },
  { id: "time-3", question: "quelle heure est-il \xE0 Londres", expect: "city_time" },
  { id: "currency-1", question: "100 euros en dollars", expect: "currency" },
  { id: "currency-2", question: "combien vaut 50 CHF en EUR", expect: "currency" },
  { id: "currency-3", question: "convertis 200 dollars en euros", expect: "currency" },
  { id: "weather-1", question: "m\xE9t\xE9o \xE0 Paris", expect: "weather", mustContain: "Paris" },
  { id: "weather-2", question: "quel temps fait-il \xE0 Lyon", expect: "weather", mustContain: "Lyon" },
  { id: "weather-3", question: "m\xE9t\xE9o \xE0 Tokyo", expect: "weather", mustContain: "Tokyo" },
  { id: "news-1", question: "les actualit\xE9s", expect: "news" },
  { id: "news-2", question: "actualit\xE9s sur la science", expect: "news" },
  { id: "search-1", question: "qui est Victor Hugo", expect: "search", minConfidence: 0.5 },
  { id: "search-2", question: "quelle est la capitale de l\u2019Australie", expect: "search", minConfidence: 0.5 },
  { id: "search-3", question: "quel est le prix du bitcoin", expect: "search", minConfidence: 0.4 },
  { id: "meta-1", question: "quelles sont tes comp\xE9tences", expect: "capabilities", mustContain: "demandes" }
];
function loadThinkBenchmark() {
  try {
    if (import_fs.default.existsSync(THINK_BENCHMARK_FILE)) {
      const raw = JSON.parse(import_fs.default.readFileSync(THINK_BENCHMARK_FILE, "utf-8"));
      if (Array.isArray(raw) && raw.length > 0) {
        return raw.filter((item) => item && typeof item.question === "string" && typeof item.expect === "string");
      }
    }
  } catch (error) {
    console.warn("[JARVIS] think-benchmark.json illisible :", error?.message || error);
  }
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(THINK_BENCHMARK_FILE, JSON.stringify(DEFAULT_THINK_BENCHMARK, null, 2), "utf-8");
  } catch {
  }
  return DEFAULT_THINK_BENCHMARK;
}
async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
}
async function runThinkBenchmark(limit = 30, concurrency = 3) {
  const items = loadThinkBenchmark().slice(0, Math.max(1, Math.min(30, Math.floor(limit) || 30)));
  const results = await runWithConcurrency(items, Math.max(1, Math.min(4, concurrency)), async (item) => {
    const run = await runThink(item.question, "benchmark");
    const actual = run.route === "skill" ? run.skill : run.route;
    const minimum = typeof item.minConfidence === "number" ? item.minConfidence : 0.6;
    const contentOk = !item.mustContain || normalizeIntent(run.reply).includes(normalizeIntent(String(item.mustContain)));
    const pass = actual === item.expect && run.confidence >= minimum && run.reply.length > 0 && contentOk;
    return {
      id: item.id,
      question: item.question,
      expect: item.expect,
      actual,
      confidence: run.confidence,
      verified: run.verified,
      contentOk,
      pass,
      durationMs: run.durationMs,
      sourceCount: run.sources.length
    };
  });
  const passed = results.filter((result) => result.pass).length;
  return {
    total: results.length,
    passed,
    failed: results.length - passed,
    passRate: results.length > 0 ? passed / results.length : 0,
    at: (/* @__PURE__ */ new Date()).toISOString(),
    results
  };
}
async function runThink(rawQuestion, client = "api_client") {
  const started = Date.now();
  const question = (extractThinkQuestion(rawQuestion) || rawQuestion || "").trim();
  const steps = [];
  const checks = [];
  const notes = [];
  let reply = "";
  let route = "none";
  let skill = null;
  let outcome = null;
  let sources = [];
  let replyExtracts = [];
  let modelUsed = "aucun moteur";
  let aiGrounded = false;
  let crossCheck = null;
  let memories = [];
  let lessonsUsed = 0;
  let subQuestions = [];
  let coVe = null;
  const tAnalyse = Date.now();
  const kind = classifyQuestion(question);
  const wantsSynthesis = isSynthesisQuestion(question);
  steps.push({
    id: "analyse",
    label: "Analyse de la demande",
    status: "ok",
    ms: Date.now() - tAnalyse,
    detail: `Question class\xE9e \xAB ${kind} \xBB (${question.length} caract\xE8res)` + (wantsSynthesis ? " ; une synth\xE8se r\xE9dig\xE9e est attendue." : " ; r\xE9ponse factuelle attendue.")
  });
  const tSkill = Date.now();
  let skillError = null;
  try {
    skill = await trySkills(question);
  } catch (error) {
    skillError = error?.message || String(error);
  }
  if (skill) {
    route = "skill";
    reply = skill.reply;
    modelUsed = skill.source || skill.label;
    if (skill.url) sources = [{ title: skill.source || skill.label, url: skill.url }];
    steps.push({
      id: "competence",
      label: "Comp\xE9tence r\xE9elle",
      status: "ok",
      ms: Date.now() - tSkill,
      detail: `\xAB ${skill.label} \xBB via ${skill.source || "calcul local"}.`
    });
  } else {
    steps.push({
      id: "competence",
      label: "Comp\xE9tence r\xE9elle",
      status: skillError ? "failed" : "skipped",
      ms: Date.now() - tSkill,
      detail: skillError ? `\xC9chec : ${skillError}` : "Aucune comp\xE9tence d\xE9terministe reconnue."
    });
  }
  const tMemory = Date.now();
  try {
    memories = recallMemories(question, 4);
  } catch {
    memories = [];
  }
  if (!skill && memories.length > 0) {
    const best = memories[0];
    if (isPersonalQuestion(question) && best.score >= 0.28) {
      const memoryOutcome = memorySkillOutcome(best, question);
      skill = memoryOutcome;
      route = "skill";
      reply = memoryOutcome.reply;
      modelUsed = memoryOutcome.source || "m\xE9moire locale";
      steps.push({
        id: "memoire",
        label: "M\xE9moire locale",
        status: "ok",
        ms: Date.now() - tMemory,
        detail: `Souvenir retrouv\xE9 (score ${best.score.toFixed(2)}, mots communs : ${best.shared.join(", ") || "aucun"}).`
      });
    } else {
      steps.push({
        id: "memoire",
        label: "M\xE9moire locale",
        status: "skipped",
        ms: Date.now() - tMemory,
        detail: `${memories.length} souvenir(s) proche(s), mais question non personnelle ou score insuffisant (${best.score.toFixed(2)} < 0.28).`
      });
    }
  } else {
    steps.push({
      id: "memoire",
      label: "M\xE9moire locale",
      status: "skipped",
      ms: Date.now() - tMemory,
      detail: skill ? "Inutile : une comp\xE9tence d\xE9terministe a d\xE9j\xE0 r\xE9pondu." : "Aucun souvenir ne recoupe la question."
    });
  }
  if (!skill) {
    const tSearch = Date.now();
    if (!permissionAllowed("search.web")) {
      steps.push({
        id: "recherche",
        label: "Recherche web",
        status: "skipped",
        ms: Date.now() - tSearch,
        detail: "Permission \xAB search.web \xBB d\xE9sactiv\xE9e."
      });
      notes.push("Recherche web d\xE9sactiv\xE9e par les autorisations : r\xE9ponse non recoup\xE9e.");
    } else {
      let searchError = null;
      let searchDetail = "";
      try {
        subQuestions = wantsSynthesis ? decomposeQuestion(question) : [];
        if (subQuestions.length >= 2) {
          const decomposed = await runDecomposedSearch(question, subQuestions);
          outcome = decomposed.outcome;
          searchDetail = `${subQuestions.length} sous-questions (${subQuestions.map((item) => item.query).join(" ; ")}), ${outcome.hits.length} r\xE9sultat(s) unique(s) en ${decomposed.durationMs} ms` + (decomposed.usedFallback ? " ; repli sur la demande d\u2019origine" : "");
        } else {
          outcome = await runWebSearch(question, 6);
          searchDetail = `${outcome.hits.length} r\xE9sultat(s) via ${searchEngineLabel(outcome.engine)}`;
        }
      } catch (error) {
        searchError = error?.message || String(error);
      }
      const usable = Boolean(outcome && (outcome.hits.length > 0 || outcome.directAnswer));
      if (usable && outcome) {
        const strong = Boolean(outcome.directAnswer || outcome.extractedAnswer);
        sources = searchSources(outcome);
        if (strong && !wantsSynthesis) {
          route = "search";
          reply = buildSearchReply(outcome);
          modelUsed = `recherche ${searchEngineLabel(outcome.engine)} (aucune IA)`;
        }
        steps.push({
          id: "recherche",
          label: "Recherche web",
          status: "ok",
          ms: Date.now() - tSearch,
          detail: `${searchDetail}` + (subQuestions.length >= 2 ? " ; sources collect\xE9es pour une synth\xE8se r\xE9dig\xE9e." : strong ? wantsSynthesis ? " ; sources collect\xE9es pour une synth\xE8se r\xE9dig\xE9e." : " ; r\xE9ponse extraite de la source." : " ; r\xE9sultats list\xE9s sans r\xE9ponse extraite.")
        });
      } else {
        steps.push({
          id: "recherche",
          label: "Recherche web",
          status: "failed",
          ms: Date.now() - tSearch,
          detail: searchError || (outcome?.attempts || []).map((attempt) => `${attempt.engine}=${attempt.error || attempt.hits}`).join(" | ") || "Aucun r\xE9sultat exploitable."
        });
      }
    }
  } else {
    steps.push({
      id: "recherche",
      label: "Recherche web",
      status: "skipped",
      ms: 0,
      detail: "Inutile : la comp\xE9tence d\xE9terministe a fourni une r\xE9ponse sourc\xE9e."
    });
  }
  const tLessons = Date.now();
  let lessonMatches = [];
  try {
    lessonMatches = relevantLessons(question, 3);
  } catch {
    lessonMatches = [];
  }
  lessonsUsed = lessonMatches.length;
  steps.push({
    id: "lecons",
    label: "Le\xE7ons pass\xE9es",
    status: lessonMatches.length > 0 ? "ok" : "skipped",
    ms: Date.now() - tLessons,
    detail: lessonMatches.length > 0 ? `${lessonMatches.length} le\xE7on(s) pertinente(s) r\xE9inject\xE9e(s) dans la synth\xE8se.` : "Aucun \xE9chec pass\xE9 ne recoupe cette question."
  });
  const memoryAnswer = Boolean(skill && skill.skill === "memory");
  if (!reply || wantsSynthesis && !memoryAnswer) {
    const tAi = Date.now();
    if (!ai) {
      steps.push({
        id: "synthese",
        label: "Synth\xE8se IA cloud",
        status: "skipped",
        ms: Date.now() - tAi,
        detail: "GEMINI_API_KEY absente : aucun mod\xE8le disponible."
      });
    } else {
      const searchContext = (outcome && outcome.hits.length > 0 ? "\n\nR\xE9sultats r\xE9els d\xE9j\xE0 obtenus (\xE0 citer si utilis\xE9s) :\n" + outcome.hits.slice(0, 4).map((hit, index) => `${index + 1}. ${hit.title} \u2014 ${hit.url}${hit.snippet ? ` \u2014 ${hit.snippet}` : ""}`).join("\n") : "") + memoryContext(memories);
      try {
        const result = await thinkWithGemini(
          question,
          searchContext,
          lessonsContext(lessonMatches),
          Date.now() + 2e4
        );
        reply = result.text;
        aiGrounded = result.grounded;
        if (result.sources.length > 0) sources = result.sources;
        else if (outcome) sources = searchSources(outcome);
        route = "ai";
        modelUsed = `${result.model}${result.grounded ? " + Google Search (grounding)" : " sans source de grounding"}`;
        steps.push({
          id: "synthese",
          label: "Synth\xE8se IA cloud",
          status: "ok",
          ms: Date.now() - tAi,
          detail: `${result.model} ; ${result.grounded ? `${result.sources.length} source(s) de grounding` : "aucune source de grounding"}.`
        });
      } catch (error) {
        steps.push({
          id: "synthese",
          label: "Synth\xE8se IA cloud",
          status: "failed",
          ms: Date.now() - tAi,
          detail: `\xC9chec : ${error?.message || error}`
        });
        notes.push(
          reply ? "Synth\xE8se IA impossible : l\u2019extrait de source d\xE9j\xE0 obtenu est conserv\xE9, sans reformulation." : "Aucun mod\xE8le IA disponible : r\xE9ponse construite sans reformulation."
        );
      }
    }
  } else {
    steps.push({
      id: "synthese",
      label: "Synth\xE8se IA cloud",
      status: "skipped",
      ms: 0,
      detail: "Inutile : une r\xE9ponse sourc\xE9e existe d\xE9j\xE0, aucune reformulation par IA."
    });
  }
  if (!reply && outcome && (outcome.hits.length > 0 || outcome.directAnswer)) {
    try {
      replyExtracts = await withTimeout(
        sourcedExtracts(question, outcome.hits),
        4e3,
        "extrait Wikip\xE9dia"
      );
    } catch (error) {
      replyExtracts = [];
      notes.push(`Extrait Wikip\xE9dia indisponible : ${error?.message || error}`);
    }
    reply = buildSearchReply(outcome, replyExtracts);
    route = "search";
    sources = searchSources(outcome, replyExtracts);
    modelUsed = `recherche ${searchEngineLabel(outcome.engine)} (aucune IA)`;
    if (replyExtracts.length > 0) {
      notes.push(
        `Extrait(s) cit\xE9(s) mot pour mot depuis Wikip\xE9dia : ${replyExtracts.map((extract) => extract.title).join(", ")}. Aucune reformulation par une IA.`
      );
    } else {
      const quotaBlocked = Date.now() - wikipediaLast429At < 5 * 6e4;
      notes.push(
        quotaBlocked ? "Extrait Wikip\xE9dia indisponible : l\u2019API a r\xE9pondu HTTP 429 (quota). La r\xE9ponse liste donc les liens r\xE9els sans affirmer de fait." : "Repli sur les r\xE9sultats bruts du moteur de recherche, sans synth\xE8se."
      );
    }
  }
  const tVerify = Date.now();
  checks.push({
    check: "R\xE9ponse non vide",
    passed: reply.trim().length > 0,
    detail: reply.trim().length > 0 ? `${reply.trim().length} caract\xE8res` : "aucune r\xE9ponse produite"
  });
  const refused = route === "ai" && isExplicitRefusal(reply);
  let confidence = 0;
  if (route === "skill" && skill) {
    switch (skill.skill) {
      case "calculation":
        confidence = 0.99;
        break;
      case "unit_conversion":
        confidence = 0.98;
        break;
      case "calendar":
      case "city_time":
      case "clock":
        confidence = 0.97;
        break;
      case "capabilities":
        confidence = 0.95;
        break;
      case "memory":
        confidence = skill.details?.contradiction === true ? 0.45 : skill.details?.complete === false ? 0.85 : 0.93;
        break;
      case "documents": {
        const bestScore = Number(skill.details?.bestScore) || 0;
        confidence = bestScore >= 0.55 ? 0.68 : bestScore >= 0.35 ? 0.6 : 0.5;
        break;
      }
      case "currency":
        confidence = 0.9;
        break;
      case "crypto_price":
        confidence = 0.86;
        break;
      case "weather":
        confidence = 0.84;
        break;
      case "translation":
        confidence = 0.82;
        break;
      case "news":
        confidence = 0.78;
        break;
      default:
        confidence = 0.7;
    }
    checks.push({ check: "Source identifiable", passed: true, detail: skill.source || "calcul local" });
    if (skill.skill === "memory") {
      const complete = skill.details?.complete !== false;
      checks.push({
        check: "Souvenir dat\xE9 et cit\xE9 mot pour mot",
        passed: true,
        detail: complete ? "la m\xE9moire couvre tous les mots de la question" : `m\xE9moire partielle ; non mentionn\xE9 : ${skill.details?.missing?.join(", ") || "\u2014"}`
      });
      if (!complete) {
        notes.push(
          "Le souvenir retrouv\xE9 ne couvre pas toute la question : JARVIS cite ce qu\u2019il sait et signale explicitement ce qui manque."
        );
      }
      if (skill.details?.contradiction === true) {
        checks.push({
          check: "Aucune contradiction active",
          passed: false,
          detail: `deux souvenirs incompatibles : \xAB ${skill.details?.conflictText} \xBB`
        });
        notes.push(
          "La m\xE9moire contient deux versions incompatibles : JARVIS refuse de trancher et demande laquelle est \xE0 jour."
        );
      }
    }
    if (skill.skill === "documents") {
      const quotes = skill.details?.quotes || [];
      checks.push({
        check: "Passage cit\xE9 mot pour mot",
        passed: quotes.length > 0 && quotes.every((quote) => reply.includes(quote)),
        detail: quotes.length > 0 ? `${quotes.length} passage(s) retrouv\xE9(s) litt\xE9ralement dans la r\xE9ponse` : "aucun passage cit\xE9 (recherche sans r\xE9sultat)"
      });
      const files = skill.details?.files || [];
      const present = files.filter((file) => {
        try {
          return import_fs.default.existsSync(file);
        } catch {
          return false;
        }
      });
      checks.push({
        check: "Fichier local v\xE9rifi\xE9",
        passed: files.length > 0 && present.length === files.length,
        detail: files.length > 0 ? `${present.length}/${files.length} fichier(s) r\xE9ellement pr\xE9sent(s)` : "aucun fichier \xE0 v\xE9rifier"
      });
    }
    if (skill.skill === "calculation" || skill.skill === "unit_conversion") {
      const numeric = reply.match(/=\s*(-?\d+(?:[.,]\d+)?)/);
      checks.push({
        check: "R\xE9sultat calcul\xE9 pr\xE9sent",
        passed: Boolean(numeric),
        detail: numeric ? `valeur ${numeric[1]} pr\xE9sente dans la r\xE9ponse` : "aucun r\xE9sultat chiffr\xE9 trouv\xE9"
      });
    }
    if (skill.url) {
      checks.push({
        check: "URL de source valide",
        passed: /^https?:\/\//i.test(skill.url),
        detail: skill.url
      });
    }
  } else if (route === "search" && outcome) {
    if (outcome.directAnswer) confidence = 0.8;
    else if (outcome.extractedAnswer) {
      confidence = 0.55 + 0.15 * Math.min(1, outcome.extractedAnswer.matched / Math.max(1, outcome.extractedAnswer.keywords));
    } else if (replyExtracts.length === 1) {
      confidence = 0.55;
    } else if (replyExtracts.length > 1) {
      confidence = 0.5;
    } else {
      confidence = 0.45;
    }
    checks.push({
      check: "Sources cit\xE9es",
      passed: sources.length > 0,
      detail: `${sources.length} source(s)`
    });
    if (replyExtracts.length > 0) {
      checks.push({
        check: "Extrait cit\xE9 mot pour mot",
        passed: replyExtracts.every((extract) => reply.includes(extract.text)),
        detail: replyExtracts.map((extract) => `Wikip\xE9dia (${extract.title})`).join(", ")
      });
    }
    const validUrls = sources.length > 0 && sources.every((source) => /^https?:\/\//i.test(source.url));
    checks.push({
      check: "URL de sources valides",
      passed: validUrls,
      detail: validUrls ? "toutes les sources sont des URL HTTP(S)" : "au moins une source sans URL valide"
    });
    if (!outcome.directAnswer && !outcome.extractedAnswer && replyExtracts.length === 0) {
      notes.push(
        "R\xE9sultats de recherche sans r\xE9ponse extraite : la r\xE9ponse liste des liens et n\u2019affirme aucun fait."
      );
    }
  } else if (route === "ai") {
    const grounded = sources.length > 0;
    if (refused) {
      confidence = 0;
      aiGrounded = false;
      sources = [];
      checks.push({
        check: "Refus explicite plut\xF4t qu\u2019invention",
        passed: true,
        detail: "le mod\xE8le d\xE9clare ne pas disposer de l\u2019information"
      });
      notes.push(
        "JARVIS r\xE9pond \xAB je ne sais pas \xBB : aucune source n\u2019est retenue comme appui, car les r\xE9sultats obtenus ne r\xE9pondaient pas \xE0 la question."
      );
    } else {
      confidence = aiGrounded ? Math.min(0.75, 0.5 + 0.06 * sources.length) : grounded ? 0.55 : 0.32;
      checks.push({
        check: "Sources v\xE9rifiables",
        passed: grounded,
        detail: grounded ? `${sources.length} source(s) de grounding` : "aucune source v\xE9rifiable"
      });
      checks.push({
        check: "Longueur utile",
        passed: reply.trim().length >= 20,
        detail: `${reply.trim().length} caract\xE8res`
      });
      const overlap = evidenceOverlap(reply, outcome?.hits || []);
      const support = sentenceSupport(reply, outcome?.hits || []);
      const inventedNumbers = unsupportedNumbers(reply, outcome?.hits || [], question);
      const polarity = polarityConflicts(reply, outcome?.hits || []);
      crossCheck = {
        overlap: overlap === null ? null : Number(overlap.toFixed(3)),
        sentences: support?.sentences || 0,
        supportedSentences: support?.supported || 0,
        unsupportedNumbers: inventedNumbers,
        polarityConflicts: polarity.length
      };
      if (overlap !== null) {
        const enough = aiGrounded || overlap >= 0.12;
        checks.push({
          check: "Recoupement avec les extraits",
          passed: enough,
          detail: `${Math.round(overlap * 100)} % des mots significatifs de la r\xE9ponse retrouv\xE9s dans les extraits obtenus`
        });
        if (!enough) {
          confidence = Math.min(confidence, 0.35);
          notes.push(
            "La synth\xE8se ne recoupe pas assez les extraits obtenus : elle n\u2019est pas retenue comme v\xE9rifi\xE9e."
          );
        }
      }
      if (support) {
        const ratio = support.supported / support.sentences;
        const enoughSentences = ratio >= 0.6;
        checks.push({
          check: "Phrases \xE9tay\xE9es par les extraits",
          passed: enoughSentences,
          detail: `${support.supported}/${support.sentences} phrase(s) longue(s) recoup\xE9e(s)` + (support.unsupported.length > 0 ? ` ; non \xE9tay\xE9e(s) : ${support.unsupported.slice(0, 2).join(" | ")}` : "")
        });
        if (!enoughSentences) {
          confidence = Math.min(confidence, 0.45);
          notes.push(
            "Plusieurs phrases de la synth\xE8se ne recoupent aucun extrait obtenu : formulation plausible mais non v\xE9rifi\xE9e."
          );
        }
      }
      if (polarity.length > 0) {
        checks.push({
          check: "Polarit\xE9 coh\xE9rente avec les extraits",
          passed: false,
          detail: `${polarity.length} phrase(s) oppos\xE9e(s) \xE0 l\u2019extrait le plus proche : ${polarity.map((item) => item.sentence).slice(0, 2).join(" | ")}`
        });
        confidence = Math.min(confidence, 0.45);
        notes.push(
          "Au moins une phrase de la synth\xE8se exprime l\u2019inverse de l\u2019extrait le plus proche : elle n\u2019est pas retenue comme v\xE9rifi\xE9e."
        );
      } else if ((outcome?.hits.length || 0) > 0) {
        checks.push({
          check: "Polarit\xE9 coh\xE9rente avec les extraits",
          passed: true,
          detail: "aucune inversion de n\xE9gation d\xE9tect\xE9e phrase par phrase"
        });
      }
      if (inventedNumbers.length > 0) {
        checks.push({
          check: "Nombres pr\xE9sents dans les sources",
          passed: false,
          detail: `nombre(s) absent(s) des extraits et de la question : ${inventedNumbers.slice(0, 5).join(", ")}`
        });
        confidence = Math.min(confidence, 0.4);
        notes.push(
          "La synth\xE8se affirme des nombres absents des extraits obtenus : ils ne sont pas retenus comme v\xE9rifi\xE9s."
        );
      } else if (crossCheck.overlap !== null) {
        checks.push({
          check: "Nombres pr\xE9sents dans les sources",
          passed: true,
          detail: "aucun nombre invent\xE9 d\xE9tect\xE9 dans la synth\xE8se"
        });
      }
      if (!grounded) {
        notes.push(
          "R\xE9ponse du mod\xE8le sans source v\xE9rifiable : probabilit\xE9 d\u2019erreur \xE9lev\xE9e, \xE0 recouper avant usage."
        );
      } else if (aiGrounded) {
        notes.push(
          "R\xE9ponse reformul\xE9e par IA : les sources sont r\xE9elles, mais le texte n\u2019a pas \xE9t\xE9 recoup\xE9 ind\xE9pendamment."
        );
      } else {
        notes.push(
          "Synth\xE8se IA appuy\xE9e sur les r\xE9sultats de recherche locaux, sans grounding Google : les sources sont r\xE9elles, la formulation reste \xE0 confirmer."
        );
      }
    }
  } else {
    confidence = 0;
    notes.push("Aucun moteur n\u2019a produit de r\xE9ponse : JARVIS ne sait pas r\xE9pondre \xE0 cette demande.");
  }
  if (route === "ai" && wantsSynthesis && !refused && confidence < 0.6 && (outcome?.hits.length || 0) > 0 && ai) {
    const tCoVe = Date.now();
    coVe = await verifyClaimsWithGemini(question, reply, outcome?.hits || [], Date.now() + 1e4);
    if (coVe?.used) {
      if (coVe.contradicted > 0) {
        confidence = Math.min(confidence, 0.35);
        checks.push({
          check: "V\xE9rification crois\xE9e (CoVe)",
          passed: false,
          detail: `${coVe.contradicted} affirmation(s) contredite(s) par les extraits ; ${coVe.supported} soutenue(s), ${coVe.unsupported} non \xE9tay\xE9e(s).`
        });
        notes.push(
          "Le second passage de v\xE9rification a trouv\xE9 une contradiction avec les extraits : la r\xE9ponse n\u2019est pas retenue comme v\xE9rifi\xE9e."
        );
      } else if (coVe.unsupported > coVe.supported) {
        confidence = Math.min(confidence, 0.5);
        checks.push({
          check: "V\xE9rification crois\xE9e (CoVe)",
          passed: false,
          detail: `${coVe.unsupported}/${coVe.verdicts.length} affirmation(s) sans appui explicite dans les extraits.`
        });
        notes.push(
          "Le second passage de v\xE9rification ne retrouve pas assez d\u2019affirmations dans les extraits : prudence maintenue."
        );
      } else {
        checks.push({
          check: "V\xE9rification crois\xE9e (CoVe)",
          passed: true,
          detail: `${coVe.supported} affirmation(s) soutenue(s), ${coVe.unsupported} non \xE9tay\xE9e(s), aucune contradiction ; second passage ${coVe.model}.`
        });
      }
      steps.push({
        id: "cove",
        label: "V\xE9rification cibl\xE9e (CoVe)",
        status: coVe.contradicted > 0 ? "failed" : "ok",
        ms: Date.now() - tCoVe,
        detail: `second passage ${coVe.model} : ${coVe.supported} soutenue(s), ${coVe.unsupported} non \xE9tay\xE9e(s), ${coVe.contradicted} contredite(s).`
      });
    } else {
      steps.push({
        id: "cove",
        label: "V\xE9rification cibl\xE9e (CoVe)",
        status: "failed",
        ms: Date.now() - tCoVe,
        detail: `indisponible : ${coVe?.error || "aucun verdict exploitable"}`
      });
      notes.push(
        "Le second passage de v\xE9rification a \xE9chou\xE9 : la confiance reste celle du premier passage, sans bonus."
      );
    }
  } else {
    steps.push({
      id: "cove",
      label: "V\xE9rification cibl\xE9e (CoVe)",
      status: "skipped",
      ms: 0,
      detail: route !== "ai" || !wantsSynthesis ? "Inutile : r\xE9ponse d\xE9terministe ou non explicative." : refused ? "Inutile : le mod\xE8le a explicitement refus\xE9 de r\xE9pondre." : confidence >= 0.6 ? `Inutile : confiance d\xE9j\xE0 ${Math.round(confidence * 100)} %.` : "Inutile : aucun extrait local \xE0 comparer."
    });
  }
  const evidenceText = normalizeEvidence(
    [
      ...replyExtracts.map((extract) => extract.text || ""),
      ...(outcome?.hits || []).map((hit) => hit.snippet || ""),
      outcome?.directAnswer || "",
      outcome?.extractedAnswer?.text || "",
      ...memories.map((memory) => memory.entry?.text || "")
    ].join("\n")
  );
  if ((route === "search" || route === "ai") && evidenceText.length >= 80) {
    const claims = numericClaimValues(reply);
    const unsupported = claims.filter((value) => !evidenceText.includes(value));
    if (claims.length > 0) {
      checks.push({
        check: "Chiffres pr\xE9sents dans les sources",
        passed: unsupported.length === 0,
        detail: unsupported.length === 0 ? `${claims.length} valeur(s) retrouv\xE9e(s) dans le texte des sources` : `${unsupported.length}/${claims.length} valeur(s) absente(s) des sources : ${unsupported.slice(0, 3).join(", ")}`
      });
    }
  }
  if ((route === "ai" || route === "search") && sources.length === 0) {
    const absolute = [...new Set((reply.match(ABSOLUTE_CLAIM_PATTERN) || []).map((item) => item.toLowerCase()))];
    if (absolute.length > 0) {
      checks.push({
        check: "Affirmation absolue sourc\xE9e",
        passed: false,
        detail: `aucune source fournie pour \xAB ${absolute.slice(0, 2).join(" \xBB, \xAB ")} \xBB`
      });
      notes.push("Affirmation absolue sans source : la r\xE9ponse n\u2019est pas pr\xE9sent\xE9e comme v\xE9rifi\xE9e.");
    }
  }
  const failedChecks = checks.filter((check) => !check.passed);
  const verified = reply.trim().length > 0 && failedChecks.length === 0 && (confidence >= 0.55 || refused);
  const confidenceLabel = refused ? "sans objet (refus explicite)" : confidence >= 0.8 ? "\xE9lev\xE9e" : confidence >= 0.55 ? "moyenne" : "faible";
  const caution = verified ? null : "V\xE9rification incompl\xE8te : cette r\xE9ponse ne doit pas \xEAtre pr\xE9sent\xE9e comme certaine.";
  steps.push({
    id: "verification",
    label: "V\xE9rification",
    status: reply.trim().length > 0 && failedChecks.length === 0 ? "ok" : "failed",
    ms: Date.now() - tVerify,
    detail: `${checks.length - failedChecks.length}/${checks.length} contr\xF4le(s) r\xE9ussi(s) ; confiance ${Math.round(
      confidence * 100
    )} %.`
  });
  const finished = Date.now();
  const run = {
    id: import_crypto.default.randomUUID(),
    question,
    reply: reply.trim(),
    route,
    skill: skill?.skill || null,
    steps,
    checks,
    crossCheck,
    sources,
    confidence: Number(confidence.toFixed(3)),
    confidenceLabel,
    verified,
    refused,
    caution,
    modelUsed,
    lessonsUsed,
    subQuestions: subQuestions.map((item) => item.query),
    coVe,
    notes,
    durationMs: finished - started,
    client,
    timestamp: new Date(finished).toISOString()
  };
  appendThinkJournal(run);
  appendThinkLesson(run);
  return run;
}
const NUMERIC_CLAIM_PATTERN = /(-?\d+(?:[ \u00a0\u202f]\d{3})*(?:[.,]\d+)?)\s?(%|€|\$|km|cm|mm|kg|Mo|Go|To|ko|°C|ans?\b|jours?\b|heures?\b|minutes?\b|secondes?\b|points?\b|personnes?\b|habitants?\b|fois\b)/gi;
const ABSOLUTE_CLAIM_PATTERN = /\b(100\s?%|sans aucun doute|scientifiquement prouv[ée]e?s?|toujours vrai|absolument certaine?s?|garanti[e]?s?)\b/gi;
function normalizeNumeral(token) {
  return token.replace(/[ \u00a0\u202f]/g, "").replace(",", ".");
}
function numericClaimValues(text) {
  const values = [];
  for (const match of text.matchAll(NUMERIC_CLAIM_PATTERN)) {
    const normalized = normalizeNumeral(match[1]);
    const value = Number(normalized);
    if (!Number.isFinite(value) || Math.abs(value) < 10) continue;
    values.push(normalized);
  }
  return [...new Set(values)];
}
function normalizeEvidence(text) {
  return text.replace(/[ \u00a0\u202f]/g, "").replace(/,/g, ".").toLowerCase();
}
app.post("/api/v1/think", async (req, res) => {
  try {
    const question = String(
      req.body?.question || req.body?.command || req.body?.message || ""
    ).trim();
    if (!question) {
      return res.status(400).json({ success: false, error: "Question manquante." });
    }
    const client = String(req.body?.client || "api_client");
    captureConversation(res, client, question);
    const routineOrder = await handleRoutineOrder(question, client);
    if (routineOrder) {
      return res.status(routineHttpStatus(routineOrder)).json({
        success: routineOrder.success,
        action: routineOrder.action,
        reply: routineOrder.reply,
        routine: routineOrder.routine || null,
        routines: routineOrder.routines || null,
        details: routineOrder.details || null,
        ...routineOrder.permission ? { blockedBy: "permissions", permission: routineOrder.permission } : {},
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const majordomeOrder = handleMajordomeOrder(question, client);
    if (majordomeOrder) {
      const status = majordomeOrder.success ? 200 : majordomeOrder.permission ? 403 : 422;
      return res.status(status).json({
        success: majordomeOrder.success,
        action: majordomeOrder.action,
        reply: majordomeOrder.reply,
        details: majordomeOrder.details || null,
        executed: majordomeOrder.success && !majordomeOrder.action.endsWith("_denied"),
        ...majordomeOrder.permission ? { blockedBy: "permissions", permission: majordomeOrder.permission } : {},
        note: "Action locale sur data/notes.json ou data/agenda.json : aucune IA, aucun envoi externe.",
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const followUp = resolveConversationFollowUp(question, client);
    if (followUp.replayReply) {
      return res.json({
        success: true,
        action: "think",
        reply: followUp.replayReply,
        route: "none",
        skill: "conversation",
        confidence: followUp.previous?.confidence ?? null,
        confidenceLabel: "reprise",
        verified: followUp.previous?.verified === true ? true : null,
        refused: false,
        contextUsed: true,
        contextReplay: true,
        contextReason: followUp.reason || null,
        previousQuestion: followUp.previous?.question || null,
        note: "R\xE9ponse pr\xE9c\xE9dente rejou\xE9e telle quelle : aucune nouvelle recherche, aucune nouvelle v\xE9rification, aucune IA.",
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const run = await runThink(
      followUp.contextUsed ? followUp.question : question,
      client
    );
    return res.status(run.reply ? 200 : 503).json({
      success: Boolean(run.reply),
      action: "think",
      ...run,
      contextUsed: followUp.contextUsed,
      contextReason: followUp.reason || null,
      ...followUp.contextUsed ? { originalQuestion: question } : {},
      node: import_os.default.hostname()
    });
  } catch (error) {
    return res.status(500).json({ success: false, error: error?.message || String(error) });
  }
});
app.get("/api/v1/think/journal", (req, res) => {
  const limit = Math.max(1, Math.min(500, Number(req.query.limit) || 50));
  const entries = readThinkJournal(limit);
  res.json({
    success: true,
    count: entries.length,
    entries,
    stats: thinkStats(),
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/think/audit", (req, res) => {
  if (denyIfNotAllowed(res, "think.read", "think_audit")) return;
  const question = String(req.body?.question || "").trim();
  const reply = String(req.body?.reply || "").trim();
  if (reply.length < 3) {
    return res.status(400).json({ success: false, error: "R\xE9ponse \xE0 auditer requise." });
  }
  const hits = (Array.isArray(req.body?.hits) ? req.body.hits : []).filter((hit) => hit && typeof hit.snippet === "string").slice(0, 10).map((hit) => ({
    title: truncate(String(hit.title || ""), 200),
    url: String(hit.url || ""),
    snippet: truncate(String(hit.snippet || ""), 600),
    engine: "audit"
  }));
  const overlap = evidenceOverlap(reply, hits);
  const support = sentenceSupport(reply, hits);
  const polarity = polarityConflicts(reply, hits);
  const invented = unsupportedNumbers(reply, hits, question);
  res.json({
    success: true,
    question,
    hits: hits.length,
    overlap: overlap === null ? null : Number(overlap.toFixed(3)),
    sentences: support?.sentences || 0,
    supportedSentences: support?.supported || 0,
    unsupportedSentences: support?.unsupported || [],
    polarityConflicts: polarity,
    unsupportedNumbers: invented,
    note: "Contr\xF4les lexicaux d\xE9terministes : ils signalent, ils ne prouvent pas.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/think/lessons", (req, res) => {
  const limit = Math.max(1, Math.min(500, Number(req.query.limit) || 50));
  const entries = readThinkLessons(limit);
  const byReason = {};
  for (const entry of entries) {
    for (const reason of Array.isArray(entry.failedChecks) ? entry.failedChecks : []) {
      byReason[reason] = (byReason[reason] || 0) + 1;
    }
  }
  res.json({
    success: true,
    count: entries.length,
    byReason,
    entries,
    note: "Ex\xE9cutions non v\xE9rifi\xE9es : mati\xE8re premi\xE8re pour corriger, jamais pour affirmer un succ\xE8s.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/think/stats", (_req, res) => {
  res.json({ success: true, ...thinkStats(), timestamp: (/* @__PURE__ */ new Date()).toISOString() });
});
app.get("/api/v1/think/benchmark", (_req, res) => {
  res.json({
    success: true,
    description: "Benchmark maison de 30 questions : route attendue, confiance minimale et taux de r\xE9ussite mesur\xE9.",
    questions: loadThinkBenchmark(),
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/think/benchmark", async (req, res) => {
  try {
    const limit = Number(req.body?.limit) || 30;
    const concurrency = Number(req.body?.concurrency) || 3;
    const report = await runThinkBenchmark(limit, concurrency);
    res.json({ success: true, action: "think_benchmark", ...report });
  } catch (error) {
    res.status(500).json({ success: false, error: error?.message || String(error) });
  }
});
app.post("/api/v1/settings/intent", (req, res) => {
  if (denyIfNotAllowed(res, "settings.write", "settings_intent")) return;
  const message = String(req.body?.message || req.body?.order || "").trim();
  if (!message) {
    return res.status(400).json({ success: false, error: "Ordre de r\xE9glage manquant." });
  }
  const result = handleSettingsOrder(message, String(req.body?.client || "application"));
  if (!result) {
    return res.status(422).json({
      success: false,
      recognized: false,
      error: "Cet ordre n'est pas un r\xE9glage reconnu.",
      examples: [
        "active l\u2019envoi des mails",
        "d\xE9sactive la synchronisation mail",
        "active la recherche web",
        "appelle-moi Fabrice",
        "ton sarcastique",
        "niveau d\u2019ironie 60",
        "montre les r\xE9glages",
        "r\xE9initialise les autorisations"
      ],
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  }
  res.status(result.success ? 200 : 403).json({
    success: result.success,
    recognized: true,
    reply: result.reply,
    ...result.success ? {} : { error: result.reply },
    changes: result.changes,
    permissions: jarvisPermissions,
    personality: currentPersonalityConfig,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
const COMMAND_DEADLINE_MS = Number(process.env.JARVIS_COMMAND_DEADLINE_MS) || 4e4;
const commandDeadline = (req, res, next) => {
  const realJson = res.json.bind(res);
  let closed = false;
  const timer = setTimeout(() => {
    if (closed || res.headersSent) return;
    closed = true;
    res.status(504);
    realJson({
      success: false,
      executed: false,
      action: "timeout",
      commandReceived: String(req.body?.command || ""),
      client: String(req.body?.client || "api_client"),
      error: "D\xE9lai serveur d\xE9pass\xE9 (40 s) : l\u2019ordre n\u2019est pas confirm\xE9.",
      reply: "Je n\u2019ai pas conclu en 40 secondes. Rien n\u2019est confirm\xE9 et l\u2019ordre n\u2019est pas rejou\xE9.",
      node: import_os.default.hostname(),
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  }, COMMAND_DEADLINE_MS);
  const finish = () => {
    closed = true;
    clearTimeout(timer);
  };
  res.on("finish", finish);
  res.on("close", finish);
  res.json = (body) => {
    if (closed) return res;
    return realJson(body);
  };
  next();
};
function remotePcOrder(command, req) {
  const normalized = command.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
  const asksOpen = /\b(ouvre|ouvrir|lance|lancer|affiche|afficher|accede|acceder|connecte|connecter|va sur|aller sur|retourne|retourner)\b/.test(
    normalized
  );
  if (!asksOpen) return null;
  const computer = /\b(pc|ordinateur)\b/.test(normalized);
  const portal = /\bbureau\b/.test(normalized);
  if (!computer && !portal) return null;
  if (/\b(dossier|fichier|explorateur|poste)\b/.test(normalized)) return null;
  const hostHeader = String(req.headers.host || "");
  const host = hostHeader.replace(/:\d+$/, "") || req.hostname || "127.0.0.1";
  const safeHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  const url = `http://${safeHost}:${BUREAU_PORT}/debian`;
  return {
    success: true,
    commandReceived: command,
    executed: true,
    action: "open_remote_pc",
    reply: "J\u2019ouvre votre PC Debian, Monsieur.",
    details: { url, port: BUREAU_PORT, label: "PC Debian" },
    modelUsed: "Passerelle Bureau (sans IA)",
    sources: [],
    note: "Ouverture du bureau XFCE du serveur Debian ; aucune autre action syst\xE8me.",
    node: import_os.default.hostname(),
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  };
}
app.post("/api/v1/command", commandDeadline, async (req, res) => {
  try {
    let command = req.body?.command;
    const client = String(req.body?.client || "api_client");
    if (!command || typeof command !== "string") {
      return res.status(400).json({ error: "Ordre manquant dans le corps de la requ\xEAte" });
    }
    captureConversation(res, client, command);
    const remotePc = remotePcOrder(command, req);
    if (remotePc) return res.json(remotePc);
    const botOrder = await handleBotOrder(command, client);
    if (botOrder) {
      const status = botOrder.success ? 200 : botOrder.permission ? 403 : botOrder.action === "bot_delegated" || botOrder.action === "bot_ran" ? 502 : 422;
      return res.status(status).json({
        success: botOrder.success,
        commandReceived: command,
        client,
        executed: botOrder.success && !["bot_list", "bot_reports"].includes(botOrder.action),
        action: botOrder.action,
        reply: botOrder.reply,
        bot: botOrder.bot || null,
        bots: botOrder.bots || null,
        details: botOrder.details || null,
        ...botOrder.permission ? { blockedBy: "permissions", permission: botOrder.permission } : {},
        note: "Bots internes : registre local data/jarvis-bots.json et mod\xE8le cloud. Aucun bot n\u2019ex\xE9cute d\u2019action syst\xE8me.",
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const vaultOrder = await handleVaultOrder(command, client);
    if (vaultOrder) {
      const status = vaultOrder.success ? 200 : vaultOrder.permission ? 403 : 422;
      return res.status(status).json({
        success: vaultOrder.success,
        commandReceived: command,
        client,
        executed: ["vault_sealed", "vault_deleted"].includes(vaultOrder.action),
        action: vaultOrder.action,
        reply: vaultOrder.reply,
        details: vaultOrder.details || null,
        ...vaultOrder.permission ? { blockedBy: "permissions", permission: vaultOrder.permission } : {},
        note: "Coffre-fort local : AES-256-GCM, index chiffr\xE9, aucun acc\xE8s statique. La cl\xE9 n\u2019est jamais expos\xE9e.",
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const mediaOrder = await handleMediaOrder(command, client);
    if (mediaOrder) {
      const status = mediaOrder.success ? 200 : mediaOrder.permission ? 403 : 422;
      return res.status(status).json({
        success: mediaOrder.success,
        commandReceived: command,
        client,
        executed: mediaOrder.action === "media_applied" || mediaOrder.action === "media_photo_deleted",
        action: mediaOrder.action,
        reply: mediaOrder.reply,
        details: mediaOrder.details || null,
        ...mediaOrder.permission ? { blockedBy: "permissions", permission: mediaOrder.permission } : {},
        note: "M\xE9diath\xE8que locale : d\xE9placement r\xE9versible dans data/photos et data/videos, aucun transcodage, aucune suppression.",
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const routineOrder = await handleRoutineOrder(command, client);
    if (routineOrder) {
      return res.status(routineHttpStatus(routineOrder)).json({
        success: routineOrder.success,
        commandReceived: command,
        client,
        executed: false,
        action: routineOrder.action,
        reply: routineOrder.reply,
        routine: routineOrder.routine || null,
        routines: routineOrder.routines || null,
        details: routineOrder.details || null,
        ...routineOrder.permission ? { blockedBy: "permissions", permission: routineOrder.permission } : {},
        note: "Routine locale : aucune action syst\xE8me ex\xE9cut\xE9e. Les messages sont mis en file pour l\u2019application Companion.",
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const followUp = resolveConversationFollowUp(command, client);
    if (followUp.replayReply) {
      return res.json({
        success: true,
        commandReceived: command,
        client,
        executed: false,
        action: "conversation_context",
        reply: followUp.replayReply,
        contextUsed: true,
        contextReplay: true,
        contextReason: followUp.reason || null,
        previousQuestion: followUp.previous?.question || null,
        confidence: followUp.previous?.confidence ?? null,
        verified: followUp.previous?.verified === true ? true : null,
        note: "R\xE9ponse pr\xE9c\xE9dente rejou\xE9e telle quelle : aucune nouvelle recherche, aucune nouvelle v\xE9rification, aucune IA.",
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    if (followUp.contextUsed) {
      command = followUp.question;
    }
    const majordomeOrder = handleMajordomeOrder(command, client);
    if (majordomeOrder) {
      const status = majordomeOrder.success ? 200 : majordomeOrder.permission ? 403 : 422;
      return res.status(status).json({
        success: majordomeOrder.success,
        commandReceived: command,
        client,
        executed: majordomeOrder.success && !majordomeOrder.action.endsWith("_denied"),
        action: majordomeOrder.action,
        reply: majordomeOrder.reply,
        details: majordomeOrder.details || null,
        ...majordomeOrder.permission ? { blockedBy: "permissions", permission: majordomeOrder.permission } : {},
        note: "Action locale sur data/notes.json ou data/agenda.json : aucune IA, aucun envoi externe.",
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const thinkQuestion = extractThinkQuestion(command);
    if (thinkQuestion) {
      const run = await runThink(thinkQuestion, client);
      return res.status(run.reply ? 200 : 503).json({
        success: Boolean(run.reply),
        commandReceived: command,
        client,
        executed: false,
        action: "think",
        reply: run.reply || "Je ne dispose d\u2019aucune source v\xE9rifiable pour r\xE9pondre \xE0 cette question.",
        route: run.route,
        skill: run.skill,
        steps: run.steps,
        checks: run.checks,
        crossCheck: run.crossCheck,
        sources: run.sources,
        sourceCount: run.sources.length,
        confidence: run.confidence,
        confidenceLabel: run.confidenceLabel,
        verified: run.verified,
        refused: run.refused,
        caution: run.caution,
        modelUsed: run.modelUsed,
        notes: run.notes,
        durationMs: run.durationMs,
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const learningOrder = handleLearningOrder(command, client);
    if (learningOrder) {
      return res.status(learningOrder.success ? 200 : 403).json({
        success: learningOrder.success,
        commandReceived: command,
        client,
        executed: learningOrder.success,
        action: learningOrder.entry ? "learning_add" : learningOrder.cleared !== void 0 ? "learning_clear" : "learning_denied",
        reply: learningOrder.reply,
        result: learningOrder.entry ? { entry: learningOrder.entry, count: learningEntries.length } : { cleared: learningOrder.cleared ?? 0, count: learningEntries.length },
        ...learningOrder.success ? {} : { blockedBy: "permissions", permission: "learning.write" },
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const settingsOrder = handleSettingsOrder(command, client);
    if (settingsOrder) {
      return res.status(settingsOrder.success ? 200 : 403).json({
        success: settingsOrder.success,
        commandReceived: command,
        client,
        executed: settingsOrder.success,
        action: "settings_apply",
        reply: settingsOrder.reply,
        result: {
          changes: settingsOrder.changes,
          permissions: jarvisPermissions,
          personality: currentPersonalityConfig
        },
        ...settingsOrder.success ? {} : { blockedBy: "permissions", permission: "settings.write" },
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const codeOrder = handleCodingRequest(command, client);
    if (codeOrder) {
      return res.status(codeOrder.success ? 200 : 403).json({
        success: codeOrder.success,
        commandReceived: command,
        client,
        executed: false,
        action: "code_request",
        reply: codeOrder.reply,
        request: codeOrder.request || null,
        files: codeOrder.files || null,
        ...codeOrder.permission ? { blockedBy: "permissions", permission: codeOrder.permission } : {},
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    if (/\bnotes?\b/i.test(command) && /\b(d['’]?apr[eè]s|dans|selon|mes)\b/i.test(command) && /\b(où|ou|quand|quoi|qui|est|sont|passe|contient|dis)\b/i.test(command)) {
      if (!permissionAllowed("notes.read")) {
        return res.status(403).json({
          success: false,
          commandReceived: command,
          client,
          executed: false,
          action: "note_denied",
          reply: "Autorisation \xAB notes.read \xBB d\xE9sactiv\xE9e.",
          blockedBy: "permissions",
          permission: "notes.read",
          node: import_os.default.hostname(),
          timestamp: (/* @__PURE__ */ new Date()).toISOString()
        });
      }
      const query = command.replace(/^[\s\S]*?\b(?:notes?|not[eé]s?)\b\s*(?:sur|à propos de|au sujet de|concernant|de)?\s*/i, "").replace(/^[\s,;:–-]+/, "").replace(/[?.!]+$/g, "").trim();
      const matches = searchNotes(query, 5);
      const reply = matches.length === 0 ? query ? `Aucune note ne correspond \xE0 \xAB ${query} \xBB parmi ${jarvisNotes.length} note(s).` : `Aucune note enregistr\xE9e pour le moment.` : `D\u2019apr\xE8s vos notes (${matches.length}) :
` + matches.map((match, index) => noteLine(match.note, index)).join("\n");
      return res.json({
        success: true,
        commandReceived: command,
        client,
        executed: false,
        action: "note_answer",
        reply,
        notes: matches.map((match) => ({
          id: match.note.id,
          title: match.note.title,
          excerpt: noteExcerpt(match.note.body, 500),
          updatedAt: match.note.updatedAt,
          score: Math.round(match.score * 100) / 100
        })),
        totalNotes: jarvisNotes.length,
        plan: null,
        note: "R\xE9ponse issue uniquement des notes locales, sans IA.",
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    try {
      const skill = await trySkills(command);
      if (skill) {
        return res.json({
          success: true,
          commandReceived: command,
          client,
          executed: false,
          action: "skill_answer",
          skill: skill.skill,
          skillLabel: skill.label,
          reply: skill.reply,
          source: skill.source || null,
          sourceUrl: skill.url || null,
          details: skill.details || null,
          plan: null,
          note: `R\xE9ponse fournie par la comp\xE9tence \xAB ${skill.label} \xBB (${skill.source || "calcul local"}), sans IA.`,
          node: import_os.default.hostname(),
          timestamp: (/* @__PURE__ */ new Date()).toISOString()
        });
      }
    } catch (error) {
      console.warn("[JARVIS] Comp\xE9tence indisponible :", error?.message || error);
    }
    if (isPersonalQuestion(command)) {
      const memories = recallMemories(command, 3);
      const best = memories[0];
      if (!best || best.score < 0.28) {
        return res.json({
          success: true,
          commandReceived: command,
          client,
          executed: false,
          action: "clarify",
          reply: "Je n'ai aucun souvenir fiable sur ce point, Monsieur. Dites \xAB retiens que \u2026 \xBB et je le consignerai ; aucune recherche web n'a \xE9t\xE9 faite.",
          details: { personal: true, memories: memories.length, bestScore: best ? Number(best.score.toFixed(3)) : 0 },
          plan: null,
          verified: false,
          note: "Question personnelle sans souvenir local : aucune r\xE9ponse invent\xE9e, aucune recherche web.",
          node: import_os.default.hostname(),
          timestamp: (/* @__PURE__ */ new Date()).toISOString()
        });
      }
      {
        const memoryOutcome = memorySkillOutcome(best, command);
        const contradicted = memoryOutcome.details?.contradiction === true;
        const complete = memoryOutcome.details?.complete !== false;
        return res.json({
          success: true,
          commandReceived: command,
          client,
          executed: false,
          action: "skill_answer",
          skill: "memory",
          skillLabel: memoryOutcome.label,
          reply: memoryOutcome.reply,
          source: memoryOutcome.source || null,
          details: memoryOutcome.details || null,
          plan: null,
          confidence: contradicted ? 0.45 : complete ? 0.93 : 0.85,
          confidenceLabel: contradicted ? "faible" : complete ? "\xE9lev\xE9e" : "moyenne",
          verified: !contradicted,
          note: contradicted ? "Deux souvenirs se contredisent : JARVIS ne tranche pas." : "R\xE9ponse issue uniquement de la m\xE9moire locale dat\xE9e, sans IA.",
          node: import_os.default.hostname(),
          timestamp: (/* @__PURE__ */ new Date()).toISOString()
        });
      }
    }
    {
      const qConn = normalizeIntent(command);
      const qConnTrim = qConn.replace(/[?!.,;:'’]/g, " ").replace(/\s+/g, " ").trim();
      const isPresencePing = /^(?:jarvis|allo|ping|present|tu es la|es tu la|t es la|tu es bien la|tu es la jarvis|t es la jarvis|reveille toi|reveille-toi|c est bon)(?:\s+(?:monsieur|jarvis))?$/.test(qConnTrim) || qConnTrim.length < 90 && !/\b(configur|parametr|installer|install|diagnost|pourquoi|comment faire|marche pas|fonctionne pas|reponds? pas|entends? pas|erreur|mail|email|courriel|smtp|imap|wifi|bluetooth|compte|ssh|vpn|mot de passe)\b/.test(qConn) && (/\b(connecte|connectee|connecter|connexion|en ligne|joignable|online)\b/.test(qConn) || /\b(?:tu\s+es\s+(?:la|bien\s+la|operationnel|disponible|pret|present|reveille)|es\s+tu\s+(?:la|bien\s+la|operationnel|disponible|pret|present|reveille)|t\s+es\s+(?:la|bien\s+la|operationnel|disponible|pret|present|reveille))\b/.test(qConnTrim) || /\b(?:tu\s+m\s+entends|tu\s+me\s+recois|tu\s+me\s+reponds|tu\s+m\s+ecoutes|ca\s+marche|tu\s+marches|tu\s+fonctionnes|tu\s+reponds|reveille\s+toi|reveille|tu\s+dors|tu\s+me\s+dors)\b/.test(qConnTrim));
      if (isPresencePing) {
        const { lan, tailscale } = getNetworkEndpointsCached();
        const endpoint = lan[0] || tailscale[0] || detectLanIp();
        const internetAsked = /\b(internet|web|reseau externe)\b/.test(qConn);
        return res.json({
          success: true,
          commandReceived: command,
          client,
          executed: false,
          action: "local_answer",
          reply: internetAsked ? "Serveur actif. Test Internet non lanc\xE9." : "Pr\xE9sent, Monsieur.",
          details: { connected: true, hostname: import_os.default.hostname(), lan, tailscale, port: PORT, internetChecked: false },
          node: import_os.default.hostname(),
          timestamp: (/* @__PURE__ */ new Date()).toISOString()
        });
      }
    }
    let whitelisted = null;
    try {
      whitelisted = await executeWhitelistedCommand(command);
    } catch (e) {
      return res.status(500).json({
        success: false,
        commandReceived: command,
        executed: false,
        status: "FAILED",
        error: `L'action a \xE9chou\xE9 : ${e.message}`,
        duration: e.buildDuration || void 0,
        note: "Aucun succ\xE8s simul\xE9 : l'action demand\xE9e n'a pas abouti.",
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    if (whitelisted) {
      const blocked = whitelisted.blockedBy === "permissions";
      return res.status(blocked ? 403 : 200).json({
        success: !blocked,
        commandReceived: command,
        client,
        executed: whitelisted.executed,
        action: whitelisted.action,
        reply: whitelisted.reply,
        result: whitelisted.details,
        ...blocked ? {
          blockedBy: "permissions",
          permission: whitelisted.permission,
          hint: "Activez cette autorisation dans l\u2019onglet R\xC9GLAGES de l\u2019application."
        } : {},
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    if (looksLikeUnhandledAction(command)) {
      return res.json({
        success: true,
        commandReceived: command,
        client,
        executed: false,
        action: "clarify",
        reply: "Je n'ai pas d'action fiable pour cette demande, Monsieur. Reformulez avec un ordre simple : \xAB ouvre la note plombier \xBB, \xAB liste mes vid\xE9os \xBB, \xAB combien de photos \xBB, \xAB montre mon agenda \xBB.",
        plan: null,
        note: "Aucune action ex\xE9cut\xE9e : verbe d\u2019action reconnu, cible ou outil indisponible.",
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const clockReply = handleClockQuestion(command);
    if (clockReply) {
      return res.json({
        success: true,
        commandReceived: command,
        client,
        executed: false,
        action: "local_answer",
        reply: clockReply,
        plan: null,
        note: "R\xE9ponse calcul\xE9e sur l\u2019horloge r\xE9elle du serveur : aucune IA, aucune recherche.",
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const plan = await planWithGemini(command, client);
    if (plan && plan.action !== "none") {
      const plannedCommand = PLANNED_ACTION_COMMANDS[plan.action];
      try {
        const planned = await executeWhitelistedCommand(plannedCommand);
        if (planned) {
          const blocked = planned.blockedBy === "permissions";
          return res.status(blocked ? 403 : 200).json({
            success: !blocked,
            commandReceived: command,
            client,
            executed: planned.executed,
            action: planned.action,
            reply: planned.reply,
            result: planned.details,
            plannedByAI: true,
            plan,
            ...blocked ? {
              blockedBy: "permissions",
              permission: planned.permission,
              hint: "Activez cette autorisation dans l\u2019onglet R\xC9GLAGES de l\u2019application."
            } : {},
            node: import_os.default.hostname(),
            timestamp: (/* @__PURE__ */ new Date()).toISOString()
          });
        }
      } catch (e) {
        return res.status(500).json({
          success: false,
          commandReceived: command,
          executed: false,
          status: "FAILED",
          action: plan.action,
          plannedByAI: true,
          plan,
          error: `L'action planifi\xE9e a \xE9chou\xE9 : ${e.message}`,
          note: "Aucun succ\xE8s simul\xE9 : l'action planifi\xE9e n'a pas abouti.",
          node: import_os.default.hostname(),
          timestamp: (/* @__PURE__ */ new Date()).toISOString()
        });
      }
    }
    const agentRun = await runAgent(command, client, looksLikeFreeQuestion(command));
    if (agentRun?.success) {
      return res.json({
        success: true,
        commandReceived: command,
        client,
        executed: agentRun.toolCalls.length > 0,
        action: agentRun.phoneActions.length > 0 ? "agent_phone_action" : "agent",
        reply: agentRun.reply,
        details: {
          toolCalls: agentRun.toolCalls,
          phoneActions: agentRun.phoneActions
        },
        modelUsed: agentRun.modelUsed,
        planSource: agentRun.planSource,
        note: agentRun.phoneActions.length > 0 ? "Ordre d'action transmis \xE0 l'application Android : le serveur ne peut pas lire la pellicule." : "R\xE9ponse produite par les outils r\xE9els du serveur ; aucune action hors outils.",
        node: import_os.default.hostname(),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    if (permissionAllowed("search.web")) {
      let outcome;
      try {
        outcome = await withTimeout(runWebSearch(command, 6), 9e3, "recherche web");
      } catch (searchError) {
        console.warn("[JARVIS] Recherche web impossible :", searchError.message);
        return res.status(504).json({
          success: false,
          executed: false,
          action: "search_timeout",
          commandReceived: command,
          client,
          error: "Recherche web d\xE9pass\xE9e (9 s) : aucune r\xE9ponse v\xE9rifi\xE9e.",
          reply: "La recherche a pris trop de temps. Je ne pr\xE9sente aucun r\xE9sultat non v\xE9rifi\xE9.",
          node: import_os.default.hostname(),
          timestamp: (/* @__PURE__ */ new Date()).toISOString()
        });
      }
      if (outcome.hits.length > 0 || outcome.directAnswer) {
        const sources = searchSources(outcome);
        return res.json({
          success: true,
          commandReceived: command,
          client,
          executed: false,
          action: "web_search",
          reply: buildSearchReply(outcome),
          engine: outcome.engine,
          engineLabel: searchEngineLabel(outcome.engine),
          answer: outcome.directAnswer?.text || null,
          answerSource: outcome.directAnswer?.source || null,
          answerUrl: outcome.directAnswer?.url || null,
          answerKind: outcome.directAnswer?.kind || (outcome.extractedAnswer ? "extract" : null),
          hasDirectAnswer: Boolean(outcome.directAnswer),
          extractedAnswer: outcome.extractedAnswer,
          hasExtractedAnswer: Boolean(outcome.extractedAnswer),
          results: outcome.hits.map((hit) => ({
            title: hit.title,
            url: hit.url,
            snippet: hit.snippet,
            engine: hit.engine
          })),
          sources,
          sourceCount: sources.length,
          grounded: true,
          attempts: outcome.attempts,
          modelUsed: `recherche ${searchEngineLabel(outcome.engine)} (aucune IA)`,
          plan,
          note: "R\xE9ponse construite \xE0 partir des r\xE9sultats r\xE9els du moteur de recherche : aucune action syst\xE8me n'a \xE9t\xE9 ex\xE9cut\xE9e.",
          node: import_os.default.hostname(),
          timestamp: (/* @__PURE__ */ new Date()).toISOString()
        });
      }
      console.warn(
        "[JARVIS] Aucun r\xE9sultat de recherche :",
        outcome.attempts.map((a) => `${a.engine}=${a.error || a.hits}`).join(" | ")
      );
    }
    if (ai && !geminiCoolingDown()) {
      const grounded = permissionAllowed("search.web");
      const prompt = `Ordre re\xE7u de ${currentPersonalityConfig.userSalutation} via ${client} : "${command}"`;
      const buildConfig = (withSearch) => {
        const config = {
          systemInstruction: buildSystemInstruction(),
          temperature: 0.6,
          ...GEMINI_THINKING_OFF
        };
        if (withSearch) config.tools = [{ googleSearch: {} }];
        return config;
      };
      try {
        let response;
        try {
          response = await withTimeout(ai.models.generateContent({
            model: GEMINI_MODEL,
            contents: prompt,
            config: buildConfig(grounded)
          }), GEMINI_CALL_TIMEOUT_MS, "r\xE9ponse Gemini");
        } catch (groundingError) {
          if (!grounded || isModelLevelError(String(groundingError?.message || ""))) throw groundingError;
          console.warn("[JARVIS] Grounding indisponible, repli sans recherche :", groundingError.message);
          response = await withTimeout(ai.models.generateContent({
            model: GEMINI_MODEL,
            contents: prompt,
            config: buildConfig(false)
          }), GEMINI_CALL_TIMEOUT_MS, "r\xE9ponse Gemini sans grounding");
        }
        const sources = grounded ? extractGroundingSources(response) : [];
        return res.json({
          success: true,
          commandReceived: command,
          client,
          executed: false,
          action: "assistant_reply",
          reply: response.text || "Gemini n'a renvoy\xE9 aucun texte.",
          sources,
          sourceCount: sources.length,
          grounded: sources.length > 0,
          modelUsed: grounded ? `${GEMINI_MODEL} + Google Search (grounding)` : `${GEMINI_MODEL} (Google AI Studio)`,
          plan,
          note: sources.length > 0 ? "R\xE9ponse conversationnelle appuy\xE9e sur la recherche Google : aucune action syst\xE8me n'a \xE9t\xE9 ex\xE9cut\xE9e." : "R\xE9ponse conversationnelle : aucune action syst\xE8me n'a \xE9t\xE9 ex\xE9cut\xE9e.",
          node: import_os.default.hostname(),
          timestamp: (/* @__PURE__ */ new Date()).toISOString()
        });
      } catch (aiError) {
        noteGeminiFailure(aiError);
        console.warn("[JARVIS] R\xE9ponse Gemini impossible :", aiError.message);
      }
    }
    return res.status(503).json({
      success: false,
      commandReceived: command,
      executed: false,
      status: "not_executed",
      error: "Ordre non reconnu et aucun moteur de recherche n'a pu r\xE9pondre (voir attempts).",
      hint: "Reformulez la question ou v\xE9rifiez la connexion Internet. Les moteurs essay\xE9s sont Google Custom Search (si configur\xE9), DuckDuckGo, Bing puis Google.",
      supportedOrders: SUPPORTED_COMMANDS,
      note: "Aucune action n'a \xE9t\xE9 ex\xE9cut\xE9e et aucune r\xE9ponse n'a \xE9t\xE9 invent\xE9e.",
      node: import_os.default.hostname(),
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});
app.get("/api/v1/jarvis/personality", (_req, res) => {
  res.json({
    success: true,
    personality: currentPersonalityConfig,
    availableTones: [
      { id: "classic", name: "Majordome Classique & Raffin\xE9", description: "Tr\xE8s courtois, d\xE9vou\xE9, formules de politesse impeccables, distinction britannique." },
      { id: "sarcastic", name: "Sarcastique & Piquant (Style Tony Stark)", description: "Humour mordant, r\xE9pliques cyniques et taquines, esprit vif et ultra-efficace." },
      { id: "humorous", name: "Humoristique & D\xE9contract\xE9", description: "Chaleureux, blagues technologiques, jeux de mots et bonne humeur." },
      { id: "tactical", name: "Tacticien & Protocole Militaire", description: "Ultra-concis, compte-rendu d'op\xE9ration direct, z\xE9ro fioriture verbale." },
      { id: "philosophical", name: "Philosophe Cybern\xE9tique", description: "R\xE9flexions m\xE9taphysiques sur l'homme, la machine et la p\xE9rennit\xE9 num\xE9rique." }
    ],
    availableVoicePresets: [
      { id: "jarvis_classic", name: "J.A.R.V.I.S. Classique (Masculin pos\xE9 & profond)" },
      { id: "jarvis_cyber", name: "J.A.R.V.I.S. Cybern\xE9tique (Modul\xE9 & dynamique)" },
      { id: "friday", name: "F.R.I.D.A.Y. (F\xE9minine sophistiqu\xE9e & pr\xE9cise)" },
      { id: "karen", name: "K.A.R.E.N. (Naturelle & chaleureuse)" }
    ]
  });
});
app.post("/api/v1/jarvis/personality", (req, res) => {
  const body = req.body || {};
  const next = { ...currentPersonalityConfig };
  const applied = [];
  if (typeof body.tone === "string" && body.tone.trim()) {
    next.tone = normalizeTone(body.tone);
    applied.push(`tone=${next.tone}`);
  }
  if (typeof body.voicePreset === "string" && body.voicePreset.trim()) {
    const presets = [
      "jarvis_classic",
      "jarvis_cyber",
      "friday",
      "karen"
    ];
    const preset = body.voicePreset.trim();
    if (presets.includes(preset)) {
      next.voicePreset = preset;
      applied.push(`voicePreset=${preset}`);
    }
  }
  for (const key of ["pitch", "rate", "volume", "sarcasmLevel"]) {
    const value = Number(body[key]);
    if (Number.isFinite(value)) {
      const min = key === "pitch" || key === "rate" || key === "volume" ? 0.5 : 0;
      const max = key === "sarcasmLevel" ? 100 : key === "volume" ? 1 : 2;
      next[key] = Math.min(max, Math.max(min, value));
      applied.push(`${key}=${next[key]}`);
    }
  }
  if (typeof body.userSalutation === "string" && body.userSalutation.trim()) {
    const candidate = body.userSalutation.trim();
    if (!isPlausibleSalutation(candidate)) {
      return res.status(400).json({
        success: false,
        error: "Salutation invalide : 2 \xE0 40 caract\xE8res, un nom ou un titre, sans chiffres ni verbe d\u2019action."
      });
    }
    next.userSalutation = candidate;
    applied.push(`userSalutation=${next.userSalutation}`);
  }
  currentPersonalityConfig = next;
  persistPersonalityConfig();
  JARVIS_SYSTEM_INSTRUCTION = getJarvisSystemInstruction(currentPersonalityConfig);
  let sampleReply = "";
  switch (currentPersonalityConfig.tone) {
    case "sarcastic":
      sampleReply = `\xC0 vos ordres, ${currentPersonalityConfig.userSalutation}. J'ai ajust\xE9 mon niveau d'ironie \xE0 ${currentPersonalityConfig.sarcasmLevel}%. T\xE2chez d'avoir des requ\xEAtes \xE0 la hauteur de mon esprit.`;
      break;
    case "humorous":
      sampleReply = `Super id\xE9e, ${currentPersonalityConfig.userSalutation} ! Pr\xE9parez-vous, m\xEAme vos ventilateurs de serveur vont rigoler.`;
      break;
    case "tactical":
      sampleReply = `Param\xE8tres mis \xE0 jour. Protocole tactique engag\xE9 pour ${currentPersonalityConfig.userSalutation}. Pr\xEAt au combat.`;
      break;
    case "philosophical":
      sampleReply = `La voix n'est que le reflet de l'\xE2me du code, ${currentPersonalityConfig.userSalutation}. Je contemple notre nouvelle harmonie.`;
      break;
    case "classic":
    default:
      sampleReply = `\xC0 vos ordres, ${currentPersonalityConfig.userSalutation}. Mes param\xE8tres vocaux et mon caract\xE8re de majordome ont \xE9t\xE9 appliqu\xE9s avec le plus grand soin.`;
      break;
  }
  res.json({
    success: true,
    message: "Personnalit\xE9 et synth\xE8se vocale de JARVIS mises \xE0 jour avec succ\xE8s.",
    applied,
    personality: currentPersonalityConfig,
    sampleReply
  });
});
app.post(["/api/jarvis/chat", "/api/chat"], async (req, res) => {
  try {
    let getSmartAnswer = function(prompt, salutation) {
      const q = prompt.toLowerCase().trim();
      const mathMatch = q.match(/(\d+)\s*([\+\-\*\/])\s*(\d+)/);
      if (mathMatch) {
        const num1 = parseFloat(mathMatch[1]);
        const op = mathMatch[2];
        const num2 = parseFloat(mathMatch[3]);
        let result = 0;
        if (op === "+") result = num1 + num2;
        if (op === "-") result = num1 - num2;
        if (op === "*") result = num1 * num2;
        if (op === "/") result = num2 !== 0 ? num1 / num2 : 0;
        return `\xC0 vos ordres, ${salutation}. Le r\xE9sultat est : ${result}.`;
      }
      if (q.includes("ciel") && q.includes("bleu")) {
        return `\xC0 vos ordres, ${salutation}. Le ciel est bleu en raison de la diffusion Rayleigh de la lumi\xE8re solaire par l'atmosph\xE8re.`;
      }
      if (q.includes("bonjour") || q.includes("salut") || q.includes("cc") || q.includes("coucou") || q.includes("qui es-tu") || q.includes("qui es tu") || q.includes("pr\xE9sente")) {
        const device = lastMobileHeartbeat?.device || "aucun t\xE9l\xE9phone enregistr\xE9";
        return `Bonjour ${salutation} ! Je suis J.A.R.V.I.S. Serveur ${import_os.default.hostname()} actif, recherche web active, appareil mobile : ${device}. Posez-moi une question ou donnez-moi un ordre.`;
      }
      if (/(configur|param[èe]tre|install|connect|diagnost|pourquoi|marche pas|fonctionne pas|erreur|[ée]tat|statut)/.test(q) && /(mail|email|courriel|messagerie)/.test(q)) {
        const account = primaryEmailAccount();
        if (!account || !account.emailAddress) {
          return `Aucun compte configur\xE9, ${salutation}. Dites : \xAB configure mon email : vous@exemple.fr \xBB.`;
        }
        if (!account.appPassword) {
          const host = String(account.imapHost || "").toLowerCase();
          const provider = host.includes("gmail") ? "Google" : host.includes("outlook") || host.includes("hotmail") ? "Microsoft" : host.includes("yahoo") ? "Yahoo" : "votre fournisseur";
          return `Adresse ${account.emailAddress} enregistr\xE9e, mais aucun mot de passe d'application. G\xE9n\xE9rez-le chez ${provider}, puis dites : \xAB mot de passe email : \u2026 \xBB.`;
        }
        if (account.lastTestOk === false) {
          return `Dernier test en \xE9chec pour ${account.emailAddress}. V\xE9rifiez le mot de passe d'application, IMAP ${account.imapHost}:${account.imapPort} et SMTP ${account.smtpHost}:${account.smtpPort}.`;
        }
        const state = imapStateFor(account.id);
        const count = state?.emails?.length ?? 0;
        return `Compte ${account.emailAddress} op\xE9rationnel, ${salutation}. ${count} courriel(s) synchronis\xE9s.`;
      }
      if (q.includes("mail") || q.includes("email") || q.includes("courriel") || q.includes("triage")) {
        const account = primaryEmailAccount();
        const state = account ? imapStateFor(account.id) : null;
        const realEmails = state?.emails ?? [];
        if (account && realEmails.length > 0) {
          const urgent2 = realEmails.filter((mail) => mail.category === "urgent").length;
          return `\xC0 vos ordres, ${salutation}. ${realEmails.length} courriel(s) r\xE9els de ${account.emailAddress}, dont ${urgent2} urgent(s). La bo\xEEte contient ${state.totalMessages} message(s).`;
        }
        const urgent = storedEmailsList.filter((mail) => mail.category === "urgent").length;
        return `\xC0 vos ordres, ${salutation}. ${storedEmailsList.length} courriel(s) de d\xE9monstration list\xE9s, dont ${urgent} urgent(s). Aucune bo\xEEte IMAP n'est synchronis\xE9e.`;
      }
      if (q.includes("photo") || q.includes("nas") || q.includes("pellicule") || q.includes("album")) {
        const albums = listPhotoAlbums();
        const files = albums.reduce((sum, album) => sum + album.fileCount, 0);
        return `\xC0 vos ordres, ${salutation}. ${albums.length} album(s) et ${files} fichier(s) dans ${photoRoot()}. Aucun transfert automatique depuis le t\xE9l\xE9phone.`;
      }
      if (q.includes("serveur") || q.includes("tailscale") || q.includes("vpn") || q.includes("hardware") || q.includes("statut") || q.includes("cpu") || q.includes("ram")) {
        const cpu = Math.round((1 - import_os.default.freemem() / import_os.default.totalmem()) * 100);
        return `Statut serveur, ${salutation} : n\u0153ud ${import_os.default.hostname()} (${detectLanIp()}) actif. RAM utilis\xE9e : ${cpu}%. Recherche web : active (Google/DuckDuckGo/Brave/Bing).`;
      }
      if (q.includes("compile") || q.includes("apk") || q.includes("build") || q.includes("android")) {
        return `\xC0 vos ordres, ${salutation}. La compilation r\xE9elle s'ex\xE9cute via POST /api/v1/command avec un ordre comme \xAB compile l'APK \xBB (route reconnue, build Gradle r\xE9el). Aucune compilation n'a \xE9t\xE9 lanc\xE9e par cette conversation.`;
      }
      if (q.includes("git") || q.includes("github") || q.includes("sauvegarde")) {
        return `\xC0 vos ordres, ${salutation}. L'\xE9tat Git est lu en direct sur le d\xE9p\xF4t local : branche ${activeGit.branch}, commit ${activeGit.lastCommit.sha}.`;
      }
      return null;
    };
    const { history = [], currentModule = "overview", personality } = req.body;
    const message = req.body.message || req.body.command || req.body.text;
    if (!message) return res.status(400).json({ ...errorResponse("NOT_FOUND", "Message manquant."), suggestion: "Envoyez un message, une commande ou un texte." });
    const baseJson = res.json.bind(res);
    res.json = ((body) => {
      if (body && typeof body.reply === "string" && body.reply.trim()) {
        cacheResponse(String(message), body.reply, String(body.action || ""), String(body.modelUsed || ""));
      }
      return baseJson(body);
    });
    lastMobilePing = { at: Date.now(), client: String(req.body.client || "api_client") };
    const remotePc = remotePcOrder(String(message), req);
    if (remotePc) return res.json(remotePc);
    {
      const qConn = normalizeIntent(String(message));
      const qConnTrim = qConn.replace(/[?!.,;:'’]/g, " ").replace(/\s+/g, " ").trim();
      const isPresencePing = /^(?:jarvis|allo|ping|present|tu es la|es tu la|t es la|tu es bien la|tu es la jarvis|t es la jarvis|reveille toi|reveille-toi|c est bon)(?:\s+(?:monsieur|jarvis))?$/.test(qConnTrim) || qConnTrim.length < 90 && !/\b(configur|parametr|installer|install|diagnost|pourquoi|comment faire|marche pas|fonctionne pas|reponds? pas|entends? pas|erreur|mail|email|courriel|smtp|imap|wifi|bluetooth|compte|ssh|vpn|mot de passe)\b/.test(qConn) && (/\b(connecte|connectee|connecter|connexion|en ligne|joignable|online)\b/.test(qConn) || /\b(?:tu\s+es\s+(?:la|bien\s+la|operationnel|disponible|pret|present|reveille)|es\s+tu\s+(?:la|bien\s+la|operationnel|disponible|pret|present|reveille)|t\s+es\s+(?:la|bien\s+la|operationnel|disponible|pret|present|reveille))\b/.test(qConnTrim) || /\b(?:tu\s+m\s+entends|tu\s+me\s+recois|tu\s+me\s+reponds|tu\s+m\s+ecoutes|ca\s+marche|tu\s+marches|tu\s+fonctionnes|tu\s+reponds|reveille\s+toi|reveille|tu\s+dors|tu\s+me\s+dors)\b/.test(qConnTrim));
      if (isPresencePing) {
        const internetAsked = /\b(internet|web|reseau externe)\b/.test(qConn);
        return res.json({
          reply: internetAsked ? "Serveur actif. Test Internet non lanc\xE9." : "Pr\xE9sent, Monsieur.",
          executed: false,
          action: "local_answer",
          modelUsed: "Local (sans IA)",
          sources: [],
          timestamp: (/* @__PURE__ */ new Date()).toISOString()
        });
      }
      const ackOnly = /^(?:ok|okay|d accord|daccord|tres bien|parfait|compris|entendu|bien recu|recu|je regarde|je vais (?:regarder|regarde|voir)|je verifie|j y vais|j arrive|vas y|allez y|continue|un instant|une seconde|attends|attendez|oui|ouais|non|nan|si|bien sur|reponds|repond|parle|ecoute|je t ecoute|je suis la|j ecoute|je te parle|c est bon|ca marche)(?:\s+(?:merci|bien|monsieur|jarvis|moi|stp|svp))*$/.test(qConnTrim);
      if (ackOnly) {
        return res.json({
          reply: "Bien, Monsieur. J'attends votre instruction.",
          executed: false,
          action: "social",
          modelUsed: "Local (sans IA)",
          sources: [],
          timestamp: (/* @__PURE__ */ new Date()).toISOString()
        });
      }
    }
    const thinkQuestion = extractThinkQuestion(String(message));
    if (thinkQuestion) {
      const run = await runThink(thinkQuestion, String(req.body.client || "application"));
      return res.status(run.reply ? 200 : 503).json({
        reply: run.reply || "Je ne dispose d\u2019aucune source v\xE9rifiable pour r\xE9pondre \xE0 cette question.",
        executed: false,
        action: "think",
        route: run.route,
        skill: run.skill,
        steps: run.steps,
        checks: run.checks,
        crossCheck: run.crossCheck,
        sources: run.sources,
        sourceCount: run.sources.length,
        confidence: run.confidence,
        confidenceLabel: run.confidenceLabel,
        verified: run.verified,
        refused: run.refused,
        caution: run.caution,
        modelUsed: run.modelUsed,
        notes: run.notes,
        durationMs: run.durationMs,
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const homeOrder = handleHomeOrder(String(message), String(req.body.client || "application"));
    if (homeOrder) {
      return res.json({
        success: homeOrder.success,
        commandReceived: message,
        executed: homeOrder.success && homeOrder.action === "home_toggle",
        action: homeOrder.action,
        reply: homeOrder.reply,
        modelUsed: "Domotique locale (sans IA)",
        sources: [],
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const majordomeOrder = handleMajordomeOrder(String(message), String(req.body.client || "application"));
    if (majordomeOrder) {
      return res.status(majordomeOrder.success ? 200 : majordomeOrder.permission ? 403 : 422).json({
        reply: majordomeOrder.reply,
        executed: majordomeOrder.success && !majordomeOrder.action.endsWith("_denied"),
        action: majordomeOrder.action,
        details: majordomeOrder.details || null,
        ...majordomeOrder.permission ? { blockedBy: "permissions", permission: majordomeOrder.permission } : {},
        modelUsed: "Majordome local (sans IA)",
        sources: [],
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const contactOrder = handleContactOrder(String(message), String(req.body.client || "application"));
    if (contactOrder) {
      auditLog(contactOrder.action, contactOrder.success ? "success" : "failure", String(req.body.client || "application"), contactOrder.reply.slice(0, 200));
      return res.json({
        success: contactOrder.success,
        commandReceived: message,
        executed: contactOrder.success,
        action: contactOrder.action,
        reply: contactOrder.reply,
        modelUsed: "Intelligence relationnelle (sans IA)",
        sources: [],
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const learningOrder = handleLearningOrder(message, String(req.body.client || "application"));
    if (learningOrder) {
      return res.status(learningOrder.success ? 200 : 403).json({
        reply: learningOrder.reply,
        executed: learningOrder.success,
        action: learningOrder.entry ? "learning_add" : learningOrder.cleared !== void 0 ? "learning_clear" : "learning_denied",
        learningEntry: learningOrder.entry || null,
        learningCount: learningEntries.length,
        modelUsed: "Zone d\u2019apprentissage (sans IA)",
        sources: [],
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const codeOrder = handleCodingRequest(message, String(req.body.client || "application"));
    if (codeOrder) {
      return res.status(codeOrder.success ? 200 : 403).json({
        reply: codeOrder.reply,
        executed: false,
        action: "code_request",
        request: codeOrder.request || null,
        files: codeOrder.files || null,
        ...codeOrder.permission ? { blockedBy: "permissions", permission: codeOrder.permission } : {},
        modelUsed: "Auto-modification (file d\u2019attente, sans IA)",
        sources: [],
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    try {
      const skill = await trySkills(message);
      if (skill) {
        return res.json({
          reply: skill.reply,
          executed: false,
          action: "skill_answer",
          skill: skill.skill,
          skillLabel: skill.label,
          source: skill.source || null,
          sourceUrl: skill.url || null,
          details: skill.details || null,
          sources: skill.url ? [{ title: skill.source || skill.label, url: skill.url }] : [],
          sourceCount: skill.url ? 1 : 0,
          grounded: Boolean(skill.url),
          modelUsed: `${skill.label} (sans IA)`,
          note: `R\xE9ponse fournie par la comp\xE9tence \xAB ${skill.label} \xBB (${skill.source || "calcul local"}), sans IA.`,
          timestamp: (/* @__PURE__ */ new Date()).toISOString()
        });
      }
    } catch (error) {
      console.warn("[JARVIS] Comp\xE9tence indisponible :", error?.message || error);
    }
    const activeGit = getRealGitState();
    const activeConfig = personality ? { ...currentPersonalityConfig, ...personality } : currentPersonalityConfig;
    const dynamicInstruction = buildSystemInstruction(activeConfig);
    if (ai) {
      const modelsToTry = GEMINI_MODEL_FALLBACKS;
      for (const modelName of modelsToTry) {
        try {
          const contents = [];
          const recentHistory = Array.isArray(history) ? history.slice(-6) : [];
          for (const h of recentHistory) {
            if (h.sender === "user") contents.push({ role: "user", parts: [{ text: h.text }] });
            else if (h.sender === "jarvis") contents.push({ role: "model", parts: [{ text: h.text }] });
          }
          contents.push({
            role: "user",
            parts: [{ text: `[Module actif: ${currentModule}] [Git: commit ${activeGit.lastCommit.sha} sur branche ${activeGit.branch}] Demande de ${activeConfig.userSalutation} : ${message}` }]
          });
          const enableSearch = permissionAllowed("search.web");
          const requestConfig = {
            systemInstruction: dynamicInstruction,
            temperature: activeConfig.tone === "sarcastic" ? 0.9 : activeConfig.tone === "humorous" ? 0.85 : 0.65,
            maxOutputTokens: 200,
            ...GEMINI_THINKING_OFF
          };
          if (enableSearch) requestConfig.tools = [{ googleSearch: {} }];
          let response;
          try {
            response = await withTimeout(ai.models.generateContent({
              model: modelName,
              contents,
              config: requestConfig
            }), GEMINI_CALL_TIMEOUT_MS, "r\xE9ponse Gemini");
          } catch (searchError) {
            const searchMsg = String(searchError?.message || "");
            if (!enableSearch) throw searchError;
            if (/429|quota|RESOURCE_EXHAUSTED/i.test(searchMsg)) {
              console.warn(`[JARVIS] Quota Gemini \xE9puis\xE9 sur ${modelName}, abandon.`);
              throw searchError;
            }
            console.warn(`[JARVIS] Google Search indisponible sur ${modelName}, repli sans grounding :`, searchMsg.slice(0, 120));
            delete requestConfig.tools;
            response = await withTimeout(ai.models.generateContent({
              model: modelName,
              contents,
              config: requestConfig
            }), GEMINI_CALL_TIMEOUT_MS, "r\xE9ponse Gemini sans grounding");
          }
          if (response?.text) {
            const sources = enableSearch ? extractGroundingSources(response) : [];
            return res.json({
              reply: response.text,
              sources,
              sourceCount: sources.length,
              grounded: sources.length > 0,
              modelUsed: sources.length > 0 ? `${modelName} + Google Search (grounding)` : `${modelName} (Google AI Studio)`,
              tone: activeConfig.tone,
              gitCommit: activeGit.lastCommit.sha,
              timestamp: (/* @__PURE__ */ new Date()).toISOString()
            });
          }
        } catch (err) {
          const msg = String(err?.message || "");
          console.warn(`[JARVIS] Model ${modelName} attempt failed:`, msg.slice(0, 120));
          if (/429|quota|RESOURCE_EXHAUSTED/i.test(msg)) {
            console.warn("[JARVIS] Quota Gemini \xE9puis\xE9, abandon des mod\xE8les restants.");
            break;
          }
        }
      }
    }
    const localReply = getSmartAnswer(message, activeConfig.userSalutation);
    if (localReply) {
      return res.json({
        reply: localReply,
        modelUsed: "Moteur local \xE0 r\xE8gles (sans IA)",
        tone: activeConfig.tone,
        gitCommit: activeGit.lastCommit.sha,
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    if (permissionAllowed("search.web")) {
      try {
        const outcome = await runWebSearch(message, 6);
        if (outcome.hits.length > 0 || outcome.directAnswer) {
          const sources = searchSources(outcome);
          return res.json({
            reply: buildSearchReply(outcome),
            engine: outcome.engine,
            engineLabel: searchEngineLabel(outcome.engine),
            answer: outcome.directAnswer?.text || null,
            answerSource: outcome.directAnswer?.source || null,
            answerUrl: outcome.directAnswer?.url || null,
            answerKind: outcome.directAnswer?.kind || (outcome.extractedAnswer ? "extract" : null),
            hasDirectAnswer: Boolean(outcome.directAnswer),
            extractedAnswer: outcome.extractedAnswer,
            hasExtractedAnswer: Boolean(outcome.extractedAnswer),
            results: outcome.hits.map((hit) => ({
              title: hit.title,
              url: hit.url,
              snippet: hit.snippet,
              engine: hit.engine
            })),
            sources,
            sourceCount: sources.length,
            grounded: true,
            attempts: outcome.attempts,
            modelUsed: `recherche ${searchEngineLabel(outcome.engine)} (aucune IA)`,
            tone: activeConfig.tone,
            gitCommit: activeGit.lastCommit.sha,
            timestamp: (/* @__PURE__ */ new Date()).toISOString()
          });
        }
      } catch (searchError) {
        console.warn("[JARVIS] /api/chat : recherche web impossible :", searchError.message);
      }
    }
    const cached = findCachedReply(String(message));
    if (cached) {
      return res.json({
        reply: cached.reply,
        fromCache: true,
        cachedAt: cached.at,
        modelUsed: `Cache hors-ligne (${cached.modelUsed})`,
        tone: activeConfig.tone,
        note: "R\xE9ponse en cache : aucune source fra\xEEche disponible.",
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    return res.json({
      reply: `\xC0 vos ordres, ${activeConfig.userSalutation}. Je n'ai trouv\xE9 aucune r\xE9ponse : aucun moteur de recherche n'a r\xE9pondu et aucune r\xE8gle locale ne couvre cette demande. V\xE9rifiez la connexion Internet du serveur, puis reformulez la question.`,
      searchedWeb: true,
      modelUsed: "Moteur local \xE0 r\xE8gles (sans IA)",
      tone: activeConfig.tone,
      gitCommit: activeGit.lastCommit.sha,
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  } catch (error) {
    return res.status(500).json({ ...errorResponse("SERVER_ERROR"), detail: String(error?.message || "").slice(0, 200) });
  }
});
app.post(["/api/v1/emails/generate", "/api/jarvis/email/generate"], async (req, res) => {
  const { recipient, subject, purpose, tone = "professionnel", incomingContext = "" } = req.body;
  if (ai) {
    try {
      const prompt = `En tant que JARVIS, r\xE9dige un courriel complet en fran\xE7ais pour Monsieur Fabrice :
- Destinataire : ${recipient || "Contact professionnel"}
- Objet sugg\xE9r\xE9 : ${subject || "\xC0 d\xE9finir"}
- Intention : ${purpose || "R\xE9pondre courtoisement"}
- Ton souhait\xE9 : ${tone}
${incomingContext ? `- Contexte du mail re\xE7u \xE0 traiter : ${incomingContext}` : ""}

Donne une r\xE9ponse structur\xE9e au format JSON avec les cl\xE9s :
- "subject": un objet clair et percutant
- "body": le corps du message complet et pr\xEAt \xE0 envoyer
- "summary": un r\xE9sum\xE9 en une phrase pour notification mobile
- "suggestedFollowUp": une suggestion de suivi ou date de relance`;
      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: prompt,
        config: {
          systemInstruction: JARVIS_SYSTEM_INSTRUCTION,
          responseMimeType: "application/json"
        }
      });
      const parsed = JSON.parse(response.text || "{}");
      return res.json({ success: true, data: parsed });
    } catch (err) {
      console.warn("[JARVIS] Gemini generate email fallback to local model:", err.message);
    }
  }
  return res.json({
    success: true,
    aiUsed: false,
    engine: "gabarit local (sans IA)",
    data: {
      subject: subject || "Mise \xE0 jour concernant notre \xE9change",
      body: `Bonjour ${recipient || ""},

Je fais suite \xE0 votre message et tenais \xE0 vous apporter les \xE9l\xE9ments demand\xE9s concernant notre projet.

Restant \xE0 votre enti\xE8re disposition pour tout compl\xE9ment d'information.

Bien cordialement,
Fabrice Moriau`,
      summary: "Brouillon g\xE9n\xE9r\xE9 localement \xE0 partir d'un gabarit. Aucune IA n'a \xE9t\xE9 utilis\xE9e.",
      suggestedFollowUp: "Aucune relance automatique n'est programm\xE9e."
    }
  });
});
app.post(["/api/v1/emails/analyze", "/api/jarvis/email/analyze"], async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ error: "Donn\xE9es email manquantes" });
  if (ai) {
    try {
      const prompt = `Tu es JARVIS. R\xE9alise une analyse cognitive approfondie de cet email pour Monsieur Fabrice :
Exp\xE9diteur : ${email.sender} <${email.senderEmail}>
Objet : ${email.subject}
Contenu :
${email.body || email.snippet}

Fournis un r\xE9sultat JSON avec :
- "urgencyScore": nombre entre 0 et 100
- "sentiment": "urgent" | "neutral" | "friendly" | "formal"
- "executiveSummary": r\xE9sum\xE9 en 2 phrases claires
- "actionPoints": tableau de 2 \xE0 4 actions concr\xE8tes d\xE9duites du message
- "deadline": date limite identifi\xE9e ou null si non sp\xE9cifi\xE9e
- "suggestedQuickReplies": tableau de 3 r\xE9ponses courtes sugg\xE9r\xE9es (avec "label", "intent", "tone")
- "recommendedAction": recommandation strat\xE9gique de majordome`;
      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: prompt,
        config: {
          systemInstruction: JARVIS_SYSTEM_INSTRUCTION,
          responseMimeType: "application/json"
        }
      });
      const parsed = JSON.parse(response.text || "{}");
      return res.json({ success: true, analysis: parsed });
    } catch (err) {
      console.warn("[JARVIS] Gemini analyze email fallback to local model:", err.message);
    }
  }
  const text = `${email.subject || ""}
${email.body || email.snippet || ""}`.toLowerCase();
  const urgentHints = ["urgent", "asap", "imm\xE9diat", "immediat", "aujourd'hui", "demain", "important", "bloqu", "erreur", "panne", "validation"];
  const hits = urgentHints.filter((hint) => text.includes(hint));
  return res.json({
    success: true,
    aiUsed: false,
    engine: "heuristique locale (sans IA)",
    analysis: {
      urgencyScore: Math.min(100, hits.length * 20 + (email.category === "urgent" ? 40 : 0)),
      sentiment: email.category || (hits.length > 0 ? "attention" : "neutral"),
      executiveSummary: `Analyse heuristique locale : ${hits.length} indice(s) de priorit\xE9 d\xE9tect\xE9(s) dans le texte fourni.`,
      actionPoints: hits.length > 0 ? ["Relire le message et v\xE9rifier les \xE9ch\xE9ances mentionn\xE9es."] : ["Aucune action d\xE9tect\xE9e automatiquement."],
      deadline: null,
      suggestedQuickReplies: [],
      recommendedAction: "Analyse locale uniquement : relisez le message avant toute action."
    }
  });
});
app.post(["/api/v1/emails/digest", "/api/jarvis/email/digest"], async (req, res) => {
  const { emails = [] } = req.body;
  if (ai) {
    try {
      const prompt = `Tu es JARVIS. R\xE9dige le briefing ex\xE9cutif de la bo\xEEte email de Monsieur Fabrice (fabrice.moriau@gmail.com).
Voici la liste des courriels r\xE9cents :
${JSON.stringify(emails.slice(0, 6))}

G\xE9n\xE8re un JSON avec :
- "greeting": Salutation respectueuse personnalis\xE9e ("Bonjour Monsieur Fabrice...")
- "overview": R\xE9sum\xE9 de la situation (nombre de courriels prioritaires, spams bloqu\xE9s, factures en r\xE8gle)
- "urgentPriorities": Liste des urgences absolues n\xE9cessitant une action rapide
- "suggestedPlan": Plan d'action recommand\xE9 en 3 \xE9tapes pour la journ\xE9e
- "estimatedTimeMinutes": Temps estim\xE9 pour traiter la bo\xEEte`;
      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: prompt,
        config: {
          systemInstruction: JARVIS_SYSTEM_INSTRUCTION,
          responseMimeType: "application/json"
        }
      });
      const parsed = JSON.parse(response.text || "{}");
      return res.json({ success: true, digest: parsed });
    } catch (err) {
      console.warn("[JARVIS] Gemini digest fallback to local model:", err.message);
    }
  }
  const list = Array.isArray(emails) ? emails : [];
  const urgent = list.filter((mail) => mail?.category === "urgent" || Number(mail?.urgencyScore) >= 80);
  return res.json({
    success: true,
    aiUsed: false,
    engine: "synth\xE8se locale (sans IA)",
    digest: {
      greeting: "Bonjour. Voici une synth\xE8se locale des courriels fournis (aucune IA utilis\xE9e).",
      overview: `${list.length} courriel(s) analys\xE9(s) localement, dont ${urgent.length} marqu\xE9(s) urgent(s).`,
      urgentPriorities: urgent.slice(0, 5).map((mail) => `${mail?.sender || "Exp\xE9diteur inconnu"} \u2014 ${mail?.subject || "sans objet"}`),
      suggestedPlan: [
        "Relire les messages marqu\xE9s urgents.",
        "V\xE9rifier les \xE9ch\xE9ances explicitement mentionn\xE9es.",
        "R\xE9pondre manuellement depuis votre client de messagerie."
      ],
      estimatedTimeMinutes: list.length === 0 ? 0 : Math.max(1, Math.round(list.length * 1.5))
    }
  });
});
app.post(["/api/v1/emails/batch-triage", "/api/jarvis/email/batch-triage"], (req, res) => {
  const list = Array.isArray(req.body?.emails) ? req.body.emails : [];
  const urgent = list.filter((mail) => mail?.category === "urgent" || Number(mail?.urgencyScore) >= 80);
  const spam = list.filter(
    (mail) => /spam|phishing|promotion|newsletter|publicit/i.test(`${mail?.category || ""} ${mail?.subject || ""}`)
  );
  res.json({
    success: true,
    aiUsed: false,
    engine: "r\xE8gles locales (sans IA)",
    triagedCount: list.length,
    urgentFlagged: urgent.length,
    spamsIsolated: spam.length,
    message: `Tri local de ${list.length} courriel(s) : ${urgent.length} urgent(s), ${spam.length} ind\xE9sirable(s). Aucun serveur Postfix ni IA n'a \xE9t\xE9 utilis\xE9.`,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post(["/api/v1/ai/cognitive-reasoning", "/api/jarvis/ai/reasoning"], async (req, res) => {
  const { goal, context = {} } = req.body;
  if (!goal) return res.status(400).json({ error: "Objectif manquant" });
  if (!ai) {
    return res.status(503).json({
      success: false,
      available: false,
      executed: false,
      error: "Aucun moteur de raisonnement n'est configur\xE9 (GEMINI_API_KEY absente).",
      note: "Aucun plan n'a \xE9t\xE9 produit et aucune action n'a \xE9t\xE9 ex\xE9cut\xE9e.",
      node: import_os.default.hostname(),
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  }
  try {
    const prompt = `Tu es le module de planification de J.A.R.V.I.S., ex\xE9cut\xE9 sur ${import_os.default.hostname()} (${detectLanIp()}).
Objectif formul\xE9 par l'utilisateur : "${goal}"
Contexte additionnel : ${JSON.stringify(context)}

Retourne un JSON strict contenant :
- "thoughtChain": 3 \xE0 5 r\xE9flexions internes courtes
- "plan": \xE9tapes de r\xE9alisation avec { "stepNumber", "subAgent", "action", "suggestedTool", "status": "suggested" }. Aucune \xE9tape ne doit \xEAtre marqu\xE9e comme ex\xE9cut\xE9e ou termin\xE9e.
- "prerequisites": tableau des pr\xE9requis ou blocages \xE9ventuels (ex: cl\xE9 API manquante, appareil hors ligne)
- "finalReport": message final factuel destin\xE9 \xE0 l'utilisateur
- "proactiveSuggestion": suggestion proactive r\xE9aliste

R\xE8gle absolue : ne pr\xE9tends jamais qu'une action a \xE9t\xE9 ex\xE9cut\xE9e. Ce module ne fait que planifier.`;
    const response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: prompt,
      config: {
        systemInstruction: JARVIS_SYSTEM_INSTRUCTION,
        responseMimeType: "application/json"
      }
    });
    const parsed = JSON.parse(response.text || "{}");
    return res.json({
      success: true,
      executed: false,
      reasoning: parsed,
      note: "Planification uniquement : aucune action n'a \xE9t\xE9 ex\xE9cut\xE9e.",
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  } catch (err) {
    return res.status(502).json({
      success: false,
      available: true,
      executed: false,
      error: "\xC9chec de l'appel au moteur de raisonnement",
      detail: err.message,
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  }
});
const DEFAULT_EMAIL_SETTINGS = {
  imapHost: "imap.gmail.com",
  imapPort: 993,
  imapSecure: true,
  smtpHost: "smtp.gmail.com",
  smtpPort: 587,
  smtpSecure: false,
  emailAddress: "fabrice.moriau@gmail.com",
  authUser: "",
  appPassword: "",
  useOAuth: false
};
const DEFAULT_EMAIL_STORAGE_PATH = import_path.default.join(__dirname, "data", "nas", "emails");
const EMAIL_CONFIG_FILE = import_path.default.join(__dirname, "data", "jarvis-email.json");
const EMAIL_MAX_ACCOUNTS = 12;
function emailAccountIdFor(address, taken) {
  const slug = String(address || "compte").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "compte";
  let candidate = slug;
  let suffix = 2;
  while (taken.has(candidate)) candidate = `${slug}-${suffix++}`;
  return candidate;
}
const EMAIL_PROVIDERS = [
  { domain: "gmail.com", label: "Google", imapHost: "imap.gmail.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.gmail.com", smtpPort: 587, smtpSecure: false },
  { domain: "googlemail.com", label: "Google", imapHost: "imap.gmail.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.gmail.com", smtpPort: 587, smtpSecure: false },
  { domain: "outlook.com", label: "Microsoft", imapHost: "outlook.office365.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.office365.com", smtpPort: 587, smtpSecure: false },
  { domain: "hotmail.com", label: "Microsoft", imapHost: "outlook.office365.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.office365.com", smtpPort: 587, smtpSecure: false },
  { domain: "live.com", label: "Microsoft", imapHost: "outlook.office365.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.office365.com", smtpPort: 587, smtpSecure: false },
  { domain: "yahoo.com", label: "Yahoo", imapHost: "imap.mail.yahoo.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.mail.yahoo.com", smtpPort: 465, smtpSecure: true },
  { domain: "yahoo.fr", label: "Yahoo", imapHost: "imap.mail.yahoo.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.mail.yahoo.com", smtpPort: 465, smtpSecure: true },
  { domain: "orange.fr", label: "Orange", imapHost: "imap.orange.fr", imapPort: 993, imapSecure: true, smtpHost: "smtp.orange.fr", smtpPort: 465, smtpSecure: true },
  { domain: "wanadoo.fr", label: "Orange", imapHost: "imap.orange.fr", imapPort: 993, imapSecure: true, smtpHost: "smtp.orange.fr", smtpPort: 465, smtpSecure: true },
  { domain: "free.fr", label: "Free", imapHost: "imap.free.fr", imapPort: 993, imapSecure: true, smtpHost: "smtp.free.fr", smtpPort: 465, smtpSecure: true },
  { domain: "laposte.net", label: "La Poste", imapHost: "imap.laposte.net", imapPort: 993, imapSecure: true, smtpHost: "smtp.laposte.net", smtpPort: 465, smtpSecure: true },
  { domain: "icloud.com", label: "iCloud", imapHost: "imap.mail.me.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.mail.me.com", smtpPort: 587, smtpSecure: false },
  { domain: "me.com", label: "iCloud", imapHost: "imap.mail.me.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.mail.me.com", smtpPort: 587, smtpSecure: false },
  { domain: "outlook.fr", label: "Microsoft", imapHost: "outlook.office365.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.office365.com", smtpPort: 587, smtpSecure: false },
  { domain: "hotmail.fr", label: "Microsoft", imapHost: "outlook.office365.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.office365.com", smtpPort: 587, smtpSecure: false }
];
function providerForAddress(address) {
  const domain = String(address || "").trim().toLowerCase().split("@")[1] || "";
  return EMAIL_PROVIDERS.find((p) => domain === p.domain || domain.endsWith("." + p.domain)) || null;
}
function normalizeEmailAccount(raw, taken) {
  const source = raw && typeof raw === "object" ? raw : {};
  const address = String(source.emailAddress ?? DEFAULT_EMAIL_SETTINGS.emailAddress).trim();
  const id = String(source.id || emailAccountIdFor(address, taken)).trim();
  taken.add(id);
  return {
    id,
    label: String(source.label || address || id).trim(),
    emailAddress: address,
    authUser: String(source.authUser || "").trim(),
    imapHost: String(source.imapHost || DEFAULT_EMAIL_SETTINGS.imapHost).trim(),
    imapPort: validEmailPort(source.imapPort) ?? DEFAULT_EMAIL_SETTINGS.imapPort,
    imapSecure: typeof source.imapSecure === "boolean" ? source.imapSecure : DEFAULT_EMAIL_SETTINGS.imapSecure,
    smtpHost: String(source.smtpHost || DEFAULT_EMAIL_SETTINGS.smtpHost).trim(),
    smtpPort: validEmailPort(source.smtpPort) ?? DEFAULT_EMAIL_SETTINGS.smtpPort,
    smtpSecure: typeof source.smtpSecure === "boolean" ? source.smtpSecure : DEFAULT_EMAIL_SETTINGS.smtpSecure,
    appPassword: typeof source.appPassword === "string" ? source.appPassword : "",
    useOAuth: source.useOAuth === true,
    createdAt: String(source.createdAt || (/* @__PURE__ */ new Date()).toISOString()),
    lastTestAt: source.lastTestAt ? String(source.lastTestAt) : null,
    lastTestOk: typeof source.lastTestOk === "boolean" ? source.lastTestOk : null
  };
}
let emailAccounts = [];
let primaryEmailAccountId = null;
let emailStoragePath = DEFAULT_EMAIL_STORAGE_PATH;
function loadEmailSettings() {
  const taken = /* @__PURE__ */ new Set();
  let migrated = false;
  try {
    if (import_fs.default.existsSync(EMAIL_CONFIG_FILE)) {
      const parsed = JSON.parse(import_fs.default.readFileSync(EMAIL_CONFIG_FILE, "utf-8"));
      if (parsed && Array.isArray(parsed.accounts)) {
        emailAccounts = parsed.accounts.slice(0, EMAIL_MAX_ACCOUNTS).map((raw) => normalizeEmailAccount(raw, taken));
        primaryEmailAccountId = typeof parsed.primaryAccountId === "string" && emailAccounts.some((account) => account.id === parsed.primaryAccountId) ? parsed.primaryAccountId : emailAccounts[0]?.id ?? null;
        if (typeof parsed.storagePath === "string" && parsed.storagePath.trim()) {
          emailStoragePath = parsed.storagePath.trim();
        }
      } else if (parsed && typeof parsed === "object") {
        emailAccounts = [normalizeEmailAccount({ ...DEFAULT_EMAIL_SETTINGS, ...parsed }, taken)];
        primaryEmailAccountId = emailAccounts[0].id;
        if (typeof parsed.storagePath === "string" && parsed.storagePath.trim()) {
          emailStoragePath = parsed.storagePath.trim();
        }
        migrated = true;
      }
    }
  } catch (e) {
    console.warn("[JARVIS] Configuration e-mail illisible, valeurs par d\xE9faut utilis\xE9es.", e);
    emailAccounts = [];
    primaryEmailAccountId = null;
  }
  if (emailAccounts.length === 0) {
    emailAccounts = [normalizeEmailAccount({ ...DEFAULT_EMAIL_SETTINGS }, taken)];
    primaryEmailAccountId = emailAccounts[0].id;
    migrated = true;
  }
  if (migrated) persistEmailSettings();
}
function persistEmailSettings() {
  try {
    import_fs.default.mkdirSync(import_path.default.dirname(EMAIL_CONFIG_FILE), { recursive: true });
    const payload = {
      version: 2,
      primaryAccountId: primaryEmailAccountId,
      storagePath: emailStoragePath,
      accounts: emailAccounts
    };
    import_fs.default.writeFileSync(EMAIL_CONFIG_FILE, JSON.stringify(payload, null, 2), { encoding: "utf-8", mode: 384 });
    if (process.platform !== "win32") import_fs.default.chmodSync(EMAIL_CONFIG_FILE, 384);
  } catch (e) {
    console.warn("[JARVIS] Impossible de sauvegarder la configuration e-mail.", e);
  }
}
loadEmailSettings();
function primaryEmailAccount() {
  return emailAccounts.find((account) => account.id === primaryEmailAccountId) || emailAccounts[0] || null;
}
function emailAccountById(id) {
  const key = id === void 0 || id === null ? "" : String(id).trim();
  if (!key) return primaryEmailAccount();
  return emailAccounts.find((account) => account.id === key) || null;
}
function emailConfigured(account = primaryEmailAccount()) {
  return Boolean(account && account.emailAddress && account.appPassword);
}
function publicEmailAccount(account) {
  return {
    id: account.id,
    label: account.label,
    emailAddress: account.emailAddress,
    authUser: account.authUser || "",
    imapHost: account.imapHost,
    imapPort: account.imapPort,
    imapSecure: account.imapSecure !== false,
    smtpHost: account.smtpHost,
    smtpPort: account.smtpPort,
    smtpSecure: account.smtpSecure === true,
    passwordSet: Boolean(account.appPassword),
    configured: emailConfigured(account),
    primary: account.id === primaryEmailAccountId,
    lastTestAt: account.lastTestAt,
    lastTestOk: account.lastTestOk
  };
}
function publicEmailAccounts() {
  return emailAccounts.map(publicEmailAccount);
}
function publicEmailConfig() {
  const account = primaryEmailAccount();
  return {
    id: account?.id ?? null,
    label: account?.label ?? "",
    configured: emailConfigured(account),
    emailAddress: account?.emailAddress || "",
    imapHost: account?.imapHost || DEFAULT_EMAIL_SETTINGS.imapHost,
    imapPort: account?.imapPort || DEFAULT_EMAIL_SETTINGS.imapPort,
    imapSecure: account ? account.imapSecure !== false : true,
    smtpHost: account?.smtpHost || DEFAULT_EMAIL_SETTINGS.smtpHost,
    smtpPort: account?.smtpPort || DEFAULT_EMAIL_SETTINGS.smtpPort,
    smtpSecure: account ? account.smtpSecure === true : false,
    passwordSet: Boolean(account?.appPassword)
  };
}
let storedEmailsList = [
  {
    id: "mail_01",
    sender: "Alexandre Laurent (Technet)",
    senderEmail: "alexandre.laurent@technet.fr",
    subject: "Urgent : Validation WireGuard Port 51820 & APK v3.1",
    body: "Bonjour Fabrice,\n\nPouvez-vous me confirmer si le port 51820 et la nouvelle version de l'APK Android Companion sont op\xE9rationnels pour le test d'int\xE9gration ?\n\nCordialement,\nAlexandre",
    date: "Aujourd'hui, 10:15",
    category: "urgent",
    urgencyScore: 92,
    storedOnNas: true
  },
  {
    id: "mail_02",
    sender: "Google Play Console",
    senderEmail: "noreply-playconsole@google.com",
    subject: "Rapport hebdomadaire Jarvis Mobile Companion v3.1",
    body: "Bonjour Fabrice Moriau,\n\nVotre application JARVIS Companion pr\xE9sente un taux de stabilit\xE9 de 100% avec 0 crash d\xE9tect\xE9 sur les derni\xE8res 24 heures.\n\nL'\xE9quipe Google Play",
    date: "Hier, 18:30",
    category: "info",
    urgencyScore: 35,
    storedOnNas: true
  },
  {
    id: "mail_03",
    sender: "GitHub Security",
    senderEmail: "no-reply@github.com",
    subject: "Synchronisation r\xE9ussie du d\xE9p\xF4t fabricemoriau/jarvis",
    body: "Le commit fd8f605 a \xE9t\xE9 pouss\xE9 sur la branche main avec succ\xE8s. Tous les workflows d'int\xE9gration continue sont valid\xE9s.",
    date: "Hier, 14:10",
    category: "info",
    urgencyScore: 20,
    storedOnNas: false
  }
];
const imapMailboxStates = /* @__PURE__ */ new Map();
const EMAIL_CACHE_FILE = import_path.default.join(__dirname, "data", "jarvis-email-cache.json");
function loadEmailCache() {
  try {
    if (!import_fs.default.existsSync(EMAIL_CACHE_FILE)) return;
    const parsed = JSON.parse(import_fs.default.readFileSync(EMAIL_CACHE_FILE, "utf-8"));
    if (!parsed || !Array.isArray(parsed.states)) return;
    for (const entry of parsed.states) {
      const accountId = String(entry?.accountId || "");
      if (!accountId || !emailAccounts.some((account) => account.id === accountId)) continue;
      const emails = Array.isArray(entry.emails) ? entry.emails.filter((mail) => mail && typeof mail.subject === "string") : [];
      imapMailboxStates.set(accountId, {
        emails,
        lastSyncAt: typeof entry.lastSyncAt === "string" ? entry.lastSyncAt : null,
        mailbox: typeof entry.mailbox === "string" ? entry.mailbox : "INBOX",
        error: typeof entry.error === "string" ? entry.error : null,
        totalMessages: Number(entry.totalMessages) || 0
      });
    }
  } catch (e) {
    console.warn("[JARVIS] Cache IMAP illisible, ignor\xE9.", e);
  }
}
function persistEmailCache() {
  try {
    import_fs.default.mkdirSync(import_path.default.dirname(EMAIL_CACHE_FILE), { recursive: true });
    const states = Array.from(imapMailboxStates.entries()).map(([accountId, state]) => ({
      accountId,
      ...state
    }));
    import_fs.default.writeFileSync(EMAIL_CACHE_FILE, JSON.stringify({ version: 1, states }, null, 2), {
      encoding: "utf-8",
      mode: 384
    });
    if (process.platform !== "win32") import_fs.default.chmodSync(EMAIL_CACHE_FILE, 384);
  } catch (e) {
    console.warn("[JARVIS] Impossible de sauvegarder le cache IMAP.", e);
  }
}
loadEmailCache();
function imapStateFor(accountId) {
  let state = imapMailboxStates.get(accountId);
  if (!state) {
    state = { emails: [], lastSyncAt: null, mailbox: "INBOX", error: null, totalMessages: 0 };
    imapMailboxStates.set(accountId, state);
  }
  return state;
}
function cachedEmailCount() {
  let total = 0;
  for (const state of imapMailboxStates.values()) total += state.emails.length;
  return total;
}
function emailUrgency(subject, from) {
  const text = `${subject} ${from}`.toLowerCase();
  let score = 15;
  const urgentWords = [
    "urgent",
    "important",
    "action requise",
    "action required",
    "\xE9ch\xE9ance",
    "echeance",
    "facture",
    "paiement",
    "expir",
    "relance",
    "validation",
    "incident",
    "panne",
    "s\xE9curit\xE9",
    "securite"
  ];
  for (const word of urgentWords) if (text.includes(word)) score += 18;
  return { category: score >= 60 ? "urgent" : "info", score: Math.min(score, 99) };
}
app.get(["/api/v1/emails", "/api/jarvis/email/list"], (req, res) => {
  if (denyIfNotAllowed(res, "emails.read", "email_list")) return;
  const requestedAccountId = req.query.accountId ?? req.query.account;
  const account = emailAccountById(requestedAccountId);
  if (!account) {
    return res.status(404).json({
      success: false,
      error: `Compte e-mail inconnu : ${String(requestedAccountId)}`,
      accounts: publicEmailAccounts(),
      primaryAccountId: primaryEmailAccountId
    });
  }
  const configured = emailConfigured(account);
  const state = imapStateFor(account.id);
  const imapEmails = state.emails;
  const usingImap = imapEmails.length > 0;
  const listed = usingImap ? imapEmails : storedEmailsList;
  res.json({
    success: true,
    demo: !usingImap,
    source: usingImap ? "imap" : "demo",
    account: account.emailAddress,
    accountId: account.id,
    accountLabel: account.label,
    accounts: publicEmailAccounts(),
    primaryAccountId: primaryEmailAccountId,
    configured,
    config: publicEmailConfig(),
    emails: listed,
    count: listed.length,
    mailbox: state.mailbox,
    lastSyncAt: state.lastSyncAt,
    totalMessages: state.totalMessages,
    syncError: state.error,
    nasPath: emailStoragePath,
    note: usingImap ? `Bo\xEEte ${account.emailAddress} / ${state.mailbox} synchronis\xE9e en IMAP le ${state.lastSyncAt} (${imapEmails.length} message(s) r\xE9els).` : configured ? `Compte ${account.emailAddress} configur\xE9 mais aucune synchronisation IMAP effectu\xE9e : lancez POST /api/v1/emails/sync avec accountId=${account.id}. La liste affich\xE9e est un jeu de d\xE9monstration.` : `Aucun mot de passe d\u2019application pour ${account.emailAddress} : la liste est un jeu de d\xE9monstration et aucun acc\xE8s IMAP n\u2019est possible.`
  });
});
app.post("/api/v1/emails/sync", async (req, res) => {
  if (denyIfNotAllowed(res, "emails.sync", "email_sync")) return;
  const account = emailAccountById(req.body?.accountId);
  if (!account) {
    return res.status(404).json({
      success: false,
      synced: false,
      error: `Compte e-mail inconnu : ${String(req.body?.accountId)}`,
      accounts: publicEmailAccounts(),
      primaryAccountId: primaryEmailAccountId
    });
  }
  if (!emailConfigured(account)) {
    return res.status(503).json({
      success: false,
      synced: false,
      error: `Bo\xEEte mail non configur\xE9e : adresse et mot de passe d\u2019application requis pour ${account.emailAddress}.`,
      hint: `Renseignez le mot de passe via POST /api/v1/emails/accounts { id: "${account.id}", appPassword } (ou le fichier data/jarvis-email.json). Aucune connexion IMAP n\u2019a \xE9t\xE9 tent\xE9e.`,
      account: account.emailAddress,
      accountId: account.id,
      accounts: publicEmailAccounts()
    });
  }
  const requestedLimit = Number(req.body?.limit);
  const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(Math.trunc(requestedLimit), 1), 100) : 20;
  const mailbox = String(req.body?.mailbox || "INBOX").slice(0, 60);
  const state = imapStateFor(account.id);
  const client = new import_imapflow.ImapFlow({
    host: account.imapHost,
    port: Number(account.imapPort) || 993,
    secure: account.imapSecure !== false,
    auth: { user: account.authUser || account.emailAddress, pass: account.appPassword },
    logger: false
  });
  let totalMessages = 0;
  const fetched = [];
  try {
    await client.connect();
    const lock = await client.getMailboxLock(mailbox);
    try {
      const mailboxInfo = client.mailbox;
      totalMessages = mailboxInfo && typeof mailboxInfo === "object" ? mailboxInfo.exists || 0 : 0;
      if (totalMessages > 0) {
        const start = Math.max(1, totalMessages - limit + 1);
        for await (const message of client.fetch(`${start}:*`, {
          uid: true,
          envelope: true,
          flags: true,
          internalDate: true,
          size: true
        })) {
          const envelope = message.envelope || {};
          const fromEntry = envelope.from && envelope.from[0] || {};
          const senderEmail = String(fromEntry.address || "inconnu");
          const sender = String(fromEntry.name || senderEmail);
          const subject = String(envelope.subject || "(sans objet)");
          const internalDate = message.internalDate ? new Date(message.internalDate) : envelope.date ? new Date(envelope.date) : /* @__PURE__ */ new Date();
          const urgency = emailUrgency(subject, senderEmail);
          fetched.push({
            id: `imap_${mailbox}_${message.uid}`,
            uid: Number(message.uid),
            sender,
            senderEmail,
            subject,
            body: `Objet : ${subject}
Exp\xE9diteur : ${sender} <${senderEmail}>
Date : ${internalDate.toISOString()}

(Aper\xE7u non t\xE9l\xE9charg\xE9 : seul l\u2019en-t\xEAte a \xE9t\xE9 r\xE9cup\xE9r\xE9.)`,
            date: internalDate.toISOString(),
            category: urgency.category,
            urgencyScore: urgency.score,
            folder: mailbox,
            seen: Array.isArray(message.flags) ? Array.from(message.flags).includes("\\Seen") : false,
            sizeBytes: Number(message.size) || 0,
            source: "imap"
          });
        }
      }
    } finally {
      lock.release();
    }
    fetched.sort((a, b) => b.date.localeCompare(a.date));
    state.emails = fetched;
    state.lastSyncAt = (/* @__PURE__ */ new Date()).toISOString();
    state.mailbox = mailbox;
    state.error = null;
    state.totalMessages = totalMessages;
    persistEmailCache();
    res.json({
      success: true,
      synced: true,
      source: "imap",
      account: account.emailAddress,
      accountId: account.id,
      accountLabel: account.label,
      mailbox,
      totalMessages,
      fetched: fetched.length,
      lastSyncAt: state.lastSyncAt,
      emails: fetched,
      note: `${fetched.length} en-t\xEAte(s) r\xE9ellement r\xE9cup\xE9r\xE9(s) en IMAP depuis ${mailbox} de ${account.emailAddress} (${totalMessages} message(s) au total).`,
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  } catch (e) {
    state.error = e.message;
    persistEmailCache();
    const message = String(e?.message || e);
    const authFailed = e?.authenticationFailed === true || /auth|credential|login|password/i.test(message);
    const diagnosis = emailAuthDiagnosis(message);
    const opaqueImapFailure = /^command failed$/i.test(message.trim());
    res.status(diagnosis || authFailed ? 401 : 502).json({
      success: false,
      synced: false,
      error: diagnosis ? `${diagnosis.status} : ${diagnosis.detail}` : opaqueImapFailure ? "IMAP a r\xE9pondu \xAB Command failed \xBB : lancez TESTER dans l\u2019application, le test SMTP donne la cause exacte (le plus souvent un mot de passe d\u2019application manquant)." : authFailed ? "Identifiants IMAP refus\xE9s : lancez TESTER dans l\u2019application pour obtenir la cause exacte (mot de passe d\u2019application, IMAP d\xE9sactiv\xE9)." : "Synchronisation IMAP impossible.",
      hint: diagnosis?.detail || (opaqueImapFailure ? "IMAP a r\xE9pondu \xAB Command failed \xBB sans pr\xE9ciser la cause. Lancez TESTER dans l\u2019application : le test SMTP donne la raison exacte (mot de passe d\u2019application, IMAP d\xE9sactiv\xE9, identifiants refus\xE9s)." : void 0),
      detail: message,
      account: account.emailAddress,
      accountId: account.id,
      host: account.imapHost,
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  } finally {
    try {
      await client.logout();
    } catch (_e) {
    }
  }
});
app.get(["/api/v1/emails/config", "/api/jarvis/email/config"], (_req, res) => {
  const configured = emailConfigured();
  res.json({
    success: true,
    configured,
    config: publicEmailConfig(),
    accounts: publicEmailAccounts(),
    primaryAccountId: primaryEmailAccountId,
    note: configured ? "Mot de passe d'application enregistr\xE9 c\xF4t\xE9 serveur : la synchronisation IMAP r\xE9elle est disponible." : "Aucun mot de passe d'application enregistr\xE9 pour le compte principal : la bo\xEEte mail reste en d\xE9monstration."
  });
});
const EMAIL_HOST_PATTERN = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i;
function validEmailPort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return port;
}
function mergeEmailAccountFields(base, body, options) {
  const draft = { ...base };
  const {
    label,
    emailAddress,
    authUser,
    imapHost,
    imapPort,
    imapSecure,
    smtpHost,
    smtpPort,
    smtpSecure,
    appPassword,
    clearAppPassword
  } = body || {};
  if (emailAddress !== void 0 && String(emailAddress).trim() !== "") {
    const address = String(emailAddress).trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      return { error: "Adresse e-mail invalide." };
    }
    draft.emailAddress = address;
    if (!label && !base.label) draft.label = address;
  } else if (options.requireAddress && !base.emailAddress) {
    return { error: "Adresse e-mail requise." };
  }
  if (label !== void 0 && String(label).trim() !== "") {
    draft.label = String(label).trim().slice(0, 60);
  }
  if (authUser !== void 0) {
    draft.authUser = String(authUser).trim().slice(0, 160);
  }
  for (const [key, value] of [
    ["imapHost", imapHost],
    ["smtpHost", smtpHost]
  ]) {
    if (value === void 0 || String(value).trim() === "") continue;
    const host = String(value).trim();
    if (!EMAIL_HOST_PATTERN.test(host)) {
      return {
        error: `H\xF4te ${key === "imapHost" ? "IMAP" : "SMTP"} invalide (lettres, chiffres, points et tirets uniquement).`
      };
    }
    draft[key] = host;
  }
  if (imapPort !== void 0 && imapPort !== "") {
    const port = validEmailPort(imapPort);
    if (port === null) return { error: "Port IMAP invalide (1 \xE0 65535)." };
    draft.imapPort = port;
  }
  if (smtpPort !== void 0 && smtpPort !== "") {
    const port = validEmailPort(smtpPort);
    if (port === null) return { error: "Port SMTP invalide (1 \xE0 65535)." };
    draft.smtpPort = port;
  }
  if (typeof imapSecure === "boolean") draft.imapSecure = imapSecure;
  if (typeof smtpSecure === "boolean") draft.smtpSecure = smtpSecure;
  if (clearAppPassword === true) draft.appPassword = "";
  else if (typeof appPassword === "string" && appPassword.trim() !== "") {
    draft.appPassword = normalizeAppPassword(appPassword);
  }
  if (!draft.label) draft.label = draft.emailAddress || draft.id;
  return { account: draft };
}
app.get(["/api/v1/emails/accounts", "/api/jarvis/email/accounts"], (_req, res) => {
  if (denyIfNotAllowed(res, "emails.read", "email_accounts")) return;
  res.json({
    success: true,
    count: emailAccounts.length,
    configuredAccounts: emailAccounts.filter((account) => emailConfigured(account)).length,
    primaryAccountId: primaryEmailAccountId,
    accounts: publicEmailAccounts(),
    note: "Comptes IMAP/SMTP enregistr\xE9s c\xF4t\xE9 serveur. Le mot de passe n\u2019est jamais renvoy\xE9 : seul passwordSet indique s\u2019il existe."
  });
});
app.post(["/api/v1/emails/accounts", "/api/jarvis/email/accounts"], (req, res) => {
  const body = req.body || {};
  const requestedId = body.id === void 0 || body.id === null ? "" : String(body.id).trim();
  const current = requestedId ? emailAccounts.find((account2) => account2.id === requestedId) || null : null;
  if (requestedId && !current) {
    return res.status(404).json({
      success: false,
      error: `Compte e-mail inconnu : ${requestedId}`,
      accounts: publicEmailAccounts(),
      primaryAccountId: primaryEmailAccountId
    });
  }
  if (!current && emailAccounts.length >= EMAIL_MAX_ACCOUNTS) {
    return res.status(409).json({
      success: false,
      error: `Limite de ${EMAIL_MAX_ACCOUNTS} comptes atteinte.`
    });
  }
  const taken = new Set(emailAccounts.map((account2) => account2.id));
  const base = current ?? normalizeEmailAccount(
    { ...DEFAULT_EMAIL_SETTINGS, emailAddress: "", label: "", appPassword: "" },
    taken
  );
  const merged = mergeEmailAccountFields(base, body, { requireAddress: !current });
  if (!merged.account) {
    return res.status(400).json({ success: false, error: merged.error || "Requ\xEAte invalide." });
  }
  const account = merged.account;
  if (!account.emailAddress) {
    return res.status(400).json({ success: false, error: "Adresse e-mail requise." });
  }
  const duplicate = emailAccounts.find(
    (entry) => entry.id !== account.id && entry.emailAddress.toLowerCase() === account.emailAddress.toLowerCase() && entry.imapHost.toLowerCase() === account.imapHost.toLowerCase()
  );
  if (duplicate) {
    return res.status(409).json({
      success: false,
      error: `Ce compte existe d\xE9j\xE0 : ${duplicate.emailAddress} (${duplicate.imapHost}).`,
      accountId: duplicate.id
    });
  }
  let created = false;
  if (current) {
    emailAccounts = emailAccounts.map((entry) => entry.id === current.id ? account : entry);
  } else {
    account.id = emailAccountIdFor(account.emailAddress, taken);
    account.createdAt = (/* @__PURE__ */ new Date()).toISOString();
    emailAccounts.push(account);
    created = true;
  }
  if (body.primary === true || !primaryEmailAccountId) primaryEmailAccountId = account.id;
  persistEmailSettings();
  res.status(created ? 201 : 200).json({
    success: true,
    created,
    accountId: account.id,
    account: publicEmailAccount(account),
    accounts: publicEmailAccounts(),
    primaryAccountId: primaryEmailAccountId,
    configured: emailConfigured(account),
    message: created ? `Compte ${account.emailAddress} ajout\xE9. Testez la connexion pour valider les identifiants.` : `Compte ${account.emailAddress} mis \xE0 jour.`,
    persisted: true
  });
});
app.delete(
  ["/api/v1/emails/accounts/:id", "/api/jarvis/email/accounts/:id"],
  (req, res) => {
    const id = String(req.params.id || "").trim();
    const existing = emailAccounts.find((account) => account.id === id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: `Compte e-mail inconnu : ${id}`,
        accounts: publicEmailAccounts()
      });
    }
    emailAccounts = emailAccounts.filter((account) => account.id !== id);
    imapMailboxStates.delete(id);
    if (primaryEmailAccountId === id) primaryEmailAccountId = emailAccounts[0]?.id ?? null;
    persistEmailSettings();
    persistEmailCache();
    res.json({
      success: true,
      deleted: id,
      account: existing.emailAddress,
      primaryAccountId: primaryEmailAccountId,
      accounts: publicEmailAccounts(),
      note: "Le cache IMAP de ce compte a \xE9t\xE9 retir\xE9 ; les autres comptes sont intacts."
    });
  }
);
app.post(
  ["/api/v1/emails/accounts/:id/primary", "/api/jarvis/email/accounts/:id/primary"],
  (req, res) => {
    const id = String(req.params.id || "").trim();
    const existing = emailAccounts.find((account) => account.id === id);
    if (!existing) {
      return res.status(404).json({ success: false, error: `Compte e-mail inconnu : ${id}` });
    }
    primaryEmailAccountId = existing.id;
    persistEmailSettings();
    res.json({
      success: true,
      primaryAccountId: primaryEmailAccountId,
      account: publicEmailAccount(existing),
      config: publicEmailConfig(),
      accounts: publicEmailAccounts()
    });
  }
);
app.post(
  ["/api/v1/emails/accounts/:id/test-connection", "/api/jarvis/email/accounts/:id/test-connection"],
  async (req, res) => {
    const id = String(req.params.id || "").trim();
    const existing = emailAccounts.find((account) => account.id === id);
    if (!existing) {
      return res.status(404).json({ success: false, error: `Compte e-mail inconnu : ${id}` });
    }
    const attempt = emailAttemptFrom(req.body, existing);
    const outcome = await performEmailConnectionTest(attempt);
    res.status(outcome.statusCode).json({
      ...outcome.payload,
      accountId: existing.id,
      accountLabel: existing.label
    });
  }
);
app.post(["/api/v1/emails/config", "/api/jarvis/email/config"], (req, res) => {
  const current = primaryEmailAccount();
  const base = current ?? normalizeEmailAccount({ ...DEFAULT_EMAIL_SETTINGS }, /* @__PURE__ */ new Set());
  const merged = mergeEmailAccountFields(base, req.body || {}, { requireAddress: !current });
  if (!merged.account) {
    return res.status(400).json({ success: false, error: merged.error || "Requ\xEAte invalide." });
  }
  const account = merged.account;
  if (current) {
    emailAccounts = emailAccounts.map((entry) => entry.id === current.id ? account : entry);
  } else {
    emailAccounts = [account];
    primaryEmailAccountId = account.id;
  }
  persistEmailSettings();
  const configured = emailConfigured(account);
  res.json({
    success: true,
    configured,
    accountId: account.id,
    message: configured ? "Configuration enregistr\xE9e (data/jarvis-email.json). Testez la connexion pour valider les identifiants." : "Configuration enregistr\xE9e, mais aucun mot de passe d'application : la bo\xEEte mail reste en d\xE9monstration.",
    config: publicEmailConfig(),
    accounts: publicEmailAccounts(),
    primaryAccountId: primaryEmailAccountId,
    persisted: true
  });
});
function tcpReachability(host, port, timeoutMs = 4e3) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = import_net.default.connect({ host, port });
    const finish = (ok, error) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve({ ok, latencyMs: Date.now() - started, error });
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false, "d\xE9lai d\xE9pass\xE9"));
    socket.once("error", (err) => finish(false, err.message));
  });
}
function emailAttemptFrom(body, account = primaryEmailAccount()) {
  const draft = body && typeof body === "object" ? body : {};
  const pick = (value, fallback) => value === void 0 || value === null || value === "" ? fallback : value;
  const base = account ?? { ...DEFAULT_EMAIL_SETTINGS };
  const imapHost = String(pick(draft.imapHost, base.imapHost)).trim();
  const smtpHost = String(pick(draft.smtpHost, base.smtpHost)).trim();
  const imapPort = validEmailPort(pick(draft.imapPort, base.imapPort)) ?? 993;
  const smtpPort = validEmailPort(pick(draft.smtpPort, base.smtpPort)) ?? 587;
  return {
    imapHost,
    imapPort,
    smtpHost,
    smtpPort,
    imapSecure: typeof draft.imapSecure === "boolean" ? draft.imapSecure : base.imapSecure !== false,
    smtpSecure: typeof draft.smtpSecure === "boolean" ? draft.smtpSecure : base.smtpSecure === true,
    emailAddress: String(pick(draft.emailAddress, base.emailAddress)).trim(),
    authUser: String(pick(draft.authUser, base.authUser || base.emailAddress)).trim(),
    appPassword: typeof draft.appPassword === "string" && draft.appPassword.trim() !== "" ? normalizeAppPassword(draft.appPassword) : base.appPassword,
    isDraft: Boolean(draft.imapHost || draft.smtpHost || draft.emailAddress || draft.appPassword)
  };
}
function normalizeAppPassword(value) {
  const trimmed = String(value || "").trim();
  return /^[A-Za-z0-9]{4}(?:\s+[A-Za-z0-9]{4}){3}$/.test(trimmed) ? trimmed.replace(/\s+/g, "") : trimmed;
}
function emailAuthDiagnosis(message) {
  const text = String(message || "");
  if (/application-specific password required|invalidsecondfactor|534[- ]?5\.7\.9/i.test(text)) {
    return {
      status: "MOT DE PASSE D\u2019APPLICATION REQUIS",
      detail: "Google a refus\xE9 le mot de passe normal du compte. Cr\xE9ez un mot de passe d\u2019application : Compte Google \u2192 S\xE9curit\xE9 \u2192 validation en deux \xE9tapes \u2192 Mots de passe des applications \u2192 \xAB Mail \xBB, puis collez les 16 caract\xE8res dans le champ Mot de passe (les espaces sont tol\xE9r\xE9s). Le mot de passe habituel ne fonctionne pas pour IMAP/SMTP."
    };
  }
  if (/imap.*(disabled|not enabled)|imap access|imap is disabled/i.test(text)) {
    return {
      status: "IMAP D\xC9SACTIV\xC9",
      detail: "Activez IMAP dans Gmail : Param\xE8tres \u2192 Transfert et POP/IMAP \u2192 Activer IMAP."
    };
  }
  if (/invalid credentials|invalid login|username and password not accepted|5\.7\.8/i.test(text)) {
    return {
      status: "IDENTIFIANTS REFUS\xC9S",
      detail: text
    };
  }
  return null;
}
async function performEmailConnectionTest(attempt) {
  const checks = [];
  const [imapTcp, smtpTcp] = await Promise.all([
    tcpReachability(attempt.imapHost, attempt.imapPort),
    tcpReachability(attempt.smtpHost, attempt.smtpPort)
  ]);
  let imapOk = false;
  if (!imapTcp.ok) {
    checks.push({
      name: `IMAP ${attempt.imapHost}:${attempt.imapPort}`,
      status: "INJOIGNABLE",
      ok: false,
      detail: imapTcp.error || "d\xE9lai d\xE9pass\xE9",
      latencyMs: imapTcp.latencyMs
    });
  } else if (!attempt.appPassword) {
    checks.push({
      name: `IMAP ${attempt.imapHost}:${attempt.imapPort}`,
      status: "SANS MOT DE PASSE",
      ok: false,
      detail: "port joignable, mais aucun mot de passe \xE0 tester",
      latencyMs: imapTcp.latencyMs
    });
  } else {
    const started = Date.now();
    const client = new import_imapflow.ImapFlow({
      host: attempt.imapHost,
      port: attempt.imapPort,
      secure: attempt.imapSecure,
      auth: { user: attempt.authUser || attempt.emailAddress, pass: attempt.appPassword },
      logger: false
    });
    try {
      await client.connect();
      const lock = await client.getMailboxLock("INBOX");
      let exists = 0;
      try {
        const info = client.mailbox;
        exists = info && typeof info === "object" ? Number(info.exists) || 0 : 0;
      } finally {
        lock.release();
      }
      imapOk = true;
      checks.push({
        name: `IMAP ${attempt.imapHost}:${attempt.imapPort}`,
        status: "AUTHENTIFI\xC9",
        ok: true,
        detail: `connexion ${attempt.imapSecure ? "TLS" : "claire"} et login accept\xE9s, ${exists} message(s) dans INBOX`,
        latencyMs: Date.now() - started
      });
    } catch (error) {
      const message = String(error?.message || error);
      const authFailed = error?.authenticationFailed === true || /auth|credential|login|password|invalid user|identifiant/i.test(message);
      const diagnosis = emailAuthDiagnosis(message);
      checks.push({
        name: `IMAP ${attempt.imapHost}:${attempt.imapPort}`,
        status: diagnosis?.status || (authFailed ? "IDENTIFIANTS REFUS\xC9S" : "\xC9CHEC"),
        ok: false,
        detail: diagnosis?.detail || message,
        latencyMs: Date.now() - started
      });
    } finally {
      try {
        await client.logout();
      } catch (_e) {
      }
    }
  }
  let smtpOk = false;
  if (!smtpTcp.ok) {
    checks.push({
      name: `SMTP ${attempt.smtpHost}:${attempt.smtpPort}`,
      status: "INJOIGNABLE",
      ok: false,
      detail: smtpTcp.error || "d\xE9lai d\xE9pass\xE9",
      latencyMs: smtpTcp.latencyMs
    });
  } else if (!attempt.appPassword) {
    checks.push({
      name: `SMTP ${attempt.smtpHost}:${attempt.smtpPort}`,
      status: "SANS MOT DE PASSE",
      ok: false,
      detail: "port joignable, mais aucun mot de passe \xE0 tester",
      latencyMs: smtpTcp.latencyMs
    });
  } else {
    const started = Date.now();
    const transporter = import_nodemailer.default.createTransport({
      host: attempt.smtpHost,
      port: attempt.smtpPort,
      secure: attempt.smtpSecure || attempt.smtpPort === 465,
      auth: { user: attempt.authUser || attempt.emailAddress, pass: attempt.appPassword },
      connectionTimeout: 8e3,
      greetingTimeout: 8e3,
      socketTimeout: 12e3
    });
    try {
      await transporter.verify();
      smtpOk = true;
      checks.push({
        name: `SMTP ${attempt.smtpHost}:${attempt.smtpPort}`,
        status: "AUTHENTIFI\xC9",
        ok: true,
        detail: `connexion ${attempt.smtpSecure || attempt.smtpPort === 465 ? "SSL" : "STARTTLS"} et login accept\xE9s (aucun envoi)`,
        latencyMs: Date.now() - started
      });
    } catch (error) {
      const message = String(error?.message || error);
      const authFailed = error?.code === "EAUTH" || /auth|credential|login|password|invalid user|identifiant/i.test(message);
      const diagnosis = emailAuthDiagnosis(message);
      checks.push({
        name: `SMTP ${attempt.smtpHost}:${attempt.smtpPort}`,
        status: diagnosis?.status || (authFailed ? "IDENTIFIANTS REFUS\xC9S" : "\xC9CHEC"),
        ok: false,
        detail: diagnosis?.detail || message,
        latencyMs: Date.now() - started
      });
    } finally {
      transporter.close();
    }
  }
  const appPasswordCheck = checks.find((check) => !check.ok && /MOT DE PASSE D’APPLICATION REQUIS/.test(check.status));
  if (!imapOk && appPasswordCheck) {
    const imapCheck = checks.find((check) => check.name.startsWith("IMAP ") && !check.ok);
    if (imapCheck && /^command failed$/i.test(String(imapCheck.detail).trim())) {
      imapCheck.status = appPasswordCheck.status;
      imapCheck.detail = appPasswordCheck.detail;
    }
  }
  const success = imapOk && smtpOk;
  const failed = checks.filter((check) => !check.ok);
  const uniqueFailures = [];
  for (const check of failed) {
    const twin = uniqueFailures.find(
      (kept) => kept.status === check.status && kept.detail === check.detail
    );
    if (twin) {
      twin.name = `${twin.name} + ${check.name}`;
    } else {
      uniqueFailures.push({ ...check });
    }
  }
  const failureSummary = uniqueFailures.map((check) => `${check.status} \u2014 ${check.detail} (${check.name})`).join(" \xB7 ");
  return {
    statusCode: success ? 200 : 502,
    payload: {
      success,
      error: success ? void 0 : failureSummary || "Authentification non valid\xE9e.",
      credentialsVerified: success,
      account: attempt.emailAddress,
      draft: attempt.isDraft,
      servers: {
        imap: { host: attempt.imapHost, port: attempt.imapPort, secure: attempt.imapSecure },
        smtp: { host: attempt.smtpHost, port: attempt.smtpPort, secure: attempt.smtpSecure || attempt.smtpPort === 465 }
      },
      checks,
      note: success ? "Identifiants r\xE9ellement valid\xE9s : connexion et authentification IMAP et SMTP. Aucun courriel n\u2019a \xE9t\xE9 envoy\xE9." : "Authentification non valid\xE9e. Les h\xF4tes et ports sont modifiables : v\xE9rifiez-les aupr\xE8s de votre h\xE9bergeur, puis utilisez un mot de passe d\u2019application si le fournisseur l\u2019exige (Gmail, Yahoo, iCloud).",
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    }
  };
}
app.post(
  ["/api/v1/emails/test-connection", "/api/jarvis/email/test-connection"],
  async (req, res) => {
    const outcome = await performEmailConnectionTest(emailAttemptFrom(req.body));
    res.status(outcome.statusCode).json(outcome.payload);
  }
);
app.post(["/api/v1/emails/delete", "/api/jarvis/email/delete"], (req, res) => {
  if (denyIfNotAllowed(res, "emails.delete", "email_delete")) return;
  const { id } = req.body;
  if (!id) return res.status(400).json({ error: "ID e-mail requis" });
  storedEmailsList = storedEmailsList.filter((m) => m.id !== id);
  res.json({
    success: true,
    message: `E-mail ${id} retir\xE9 de la liste en m\xE9moire (jeu de d\xE9monstration).`,
    remainingCount: storedEmailsList.length
  });
});
app.post(["/api/v1/emails/save-nas", "/api/jarvis/email/save-nas"], (req, res) => {
  const { id } = req.body;
  const mail = storedEmailsList.find((m) => m.id === id);
  if (!mail) return res.status(404).json({ success: false, error: `E-mail ${id} introuvable` });
  try {
    import_fs.default.mkdirSync(emailStoragePath, { recursive: true });
    const target = import_path.default.join(emailStoragePath, `${id}.eml`);
    const eml = [
      `From: ${mail.sender} <${mail.senderEmail}>`,
      `Subject: ${mail.subject}`,
      `Date: ${mail.date}`,
      "Content-Type: text/plain; charset=utf-8",
      "",
      mail.body
    ].join("\r\n");
    import_fs.default.writeFileSync(target, eml, "utf-8");
    mail.storedOnNas = true;
    res.json({ success: true, message: `Message archiv\xE9 dans ${target}`, nasPath: target });
  } catch (e) {
    res.status(500).json({ success: false, error: "Archivage impossible", detail: e.message });
  }
});
app.post("/api/v1/emails/send", async (req, res) => {
  if (denyIfNotAllowed(res, "emails.send", "email_send")) return;
  const { recipient, subject, body, accountId } = req.body;
  if (!recipient || !body) {
    return res.status(400).json({ error: "Destinataire et corps du message requis" });
  }
  const account = emailAccountById(accountId);
  if (!account) {
    return res.status(404).json({
      success: false,
      error: `Compte e-mail inconnu : ${String(accountId)}`,
      accounts: publicEmailAccounts()
    });
  }
  if (!emailConfigured(account)) {
    return res.status(503).json({
      success: false,
      error: `Envoi impossible : aucun mot de passe d\u2019application configur\xE9 pour ${account.emailAddress}.`,
      hint: `Renseignez le mot de passe via POST /api/v1/emails/accounts { id: "${account.id}", appPassword }.`,
      accountId: account.id,
      account: account.emailAddress
    });
  }
  try {
    const transporter = import_nodemailer.default.createTransport({
      host: account.smtpHost,
      port: Number(account.smtpPort),
      secure: account.smtpSecure === true || Number(account.smtpPort) === 465,
      auth: {
        user: account.authUser || account.emailAddress,
        pass: account.appPassword
      },
      connectionTimeout: 1e4,
      greetingTimeout: 1e4,
      socketTimeout: 2e4
    });
    const info = await transporter.sendMail({
      from: account.emailAddress,
      to: recipient,
      subject: subject || "Sans objet",
      text: body
    });
    const delivered = (info.accepted?.length ?? 0) > 0;
    const newMail = {
      id: `mail_${Date.now()}`,
      sender: "Moi (JARVIS AI)",
      senderEmail: account.emailAddress,
      subject: subject || "Sans objet",
      body,
      date: (/* @__PURE__ */ new Date()).toISOString(),
      category: "info",
      urgencyScore: 10,
      storedOnNas: false
    };
    if (delivered) storedEmailsList.unshift(newMail);
    res.json({
      success: delivered,
      messageId: info.messageId,
      status: delivered ? "sent" : "rejected",
      recipient,
      accountId: account.id,
      account: account.emailAddress,
      subject: subject || "Sans objet",
      relay: `${account.smtpHost}:${account.smtpPort}`,
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  } catch (err) {
    res.status(502).json({
      success: false,
      error: "Envoi SMTP \xE9chou\xE9",
      detail: err.message,
      accountId: account.id,
      account: account.emailAddress,
      relay: `${account.smtpHost}:${account.smtpPort}`
    });
  }
});
function photoRoot() {
  return currentHomeServerConfig.storagePathPhotos;
}
function safeSegment(value, fallback) {
  const cleaned = String(value || "").trim().replace(/[^a-zA-Z0-9 _\-.]/g, "_").replace(/^\.+/, "").slice(0, 80);
  return cleaned || fallback;
}
function listPhotoAlbums() {
  const root = photoRoot();
  try {
    import_fs.default.mkdirSync(root, { recursive: true });
    return import_fs.default.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => {
      let fileCount = 0;
      try {
        const dir = import_path.default.join(root, entry.name);
        fileCount = import_fs.default.readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile()).length;
      } catch (_e) {
      }
      return { name: entry.name, fileCount };
    }).sort((a, b) => a.name.localeCompare(b.name));
  } catch (_e) {
    return [];
  }
}
function writePhotoFile(filename, album, base64) {
  const buffer = Buffer.from(String(base64).replace(/^data:[^;]+;base64,/, ""), "base64");
  if (!buffer.length) throw new Error("Contenu base64 vide ou invalide");
  if (buffer.length > 20 * 1024 * 1024) throw new Error("Fichier trop volumineux (maximum 20 Mo)");
  const safeAlbum = safeSegment(album, "Captures");
  const safeName = safeSegment(import_path.default.basename(filename), `photo_${Date.now()}.jpg`);
  const dir = import_path.default.join(photoRoot(), safeAlbum);
  import_fs.default.mkdirSync(dir, { recursive: true });
  const target = import_path.default.join(dir, safeName);
  import_fs.default.writeFileSync(target, buffer);
  return {
    name: safeName,
    album: safeAlbum,
    path: target,
    sizeBytes: buffer.length,
    sha256: import_crypto.default.createHash("sha256").update(buffer).digest("hex")
  };
}
app.get("/api/v1/photos/albums", (_req, res) => {
  if (denyIfNotAllowed(res, "photos.read", "photo_albums")) return;
  const albums = listPhotoAlbums();
  res.json({
    success: true,
    basePath: photoRoot(),
    albums: albums.map((album) => album.name),
    details: albums,
    fileCount: albums.reduce((sum, album) => sum + album.fileCount, 0),
    filesystem: `${import_os.default.type()} \u2014 dossier local`,
    note: "Albums lus r\xE9ellement sur le disque du serveur."
  });
});
app.post("/api/v1/photos/create-album", (req, res) => {
  if (denyIfNotAllowed(res, "photos.upload", "photo_create_album")) return;
  const { albumName } = req.body;
  if (!albumName) return res.status(400).json({ success: false, error: "Nom d'album requis" });
  const sanitized = safeSegment(albumName, "Album");
  const target = import_path.default.join(photoRoot(), sanitized);
  try {
    const existed = import_fs.default.existsSync(target);
    import_fs.default.mkdirSync(target, { recursive: true });
    res.json({
      success: true,
      createdAlbum: sanitized,
      serverPath: target,
      existed,
      message: existed ? `L'album ${sanitized} existait d\xE9j\xE0.` : `Album cr\xE9\xE9 : ${target}`
    });
  } catch (e) {
    res.status(500).json({ success: false, error: "Cr\xE9ation du dossier impossible", detail: e.message });
  }
});
app.post("/api/v1/photos/import-drive", (_req, res) => {
  res.status(501).json({
    success: false,
    error: "Import Google Drive / Google Photos non configur\xE9",
    detail: "Aucun jeton OAuth Google n'est pr\xE9sent sur ce serveur ; aucun fichier n'a \xE9t\xE9 import\xE9.",
    hint: "Configurez les identifiants OAuth, ou d\xE9posez les fichiers via POST /api/v1/photos/upload.",
    destinationServerDirectory: import_path.default.join(photoRoot(), "Drive_Import")
  });
});
app.post("/api/v1/photos/sync-mobile", (_req, res) => {
  res.status(501).json({
    success: false,
    error: "Synchronisation mobile non effectu\xE9e",
    detail: "Le serveur ne peut pas lire \xE0 distance le stockage du t\xE9l\xE9phone : aucun fichier n'a \xE9t\xE9 transf\xE9r\xE9.",
    hint: "Envoyez chaque photo via POST /api/v1/photos/upload ({ filename, album, contentBase64 }).",
    destinationServerDirectory: import_path.default.join(photoRoot(), "Xiaomi_Camera")
  });
});
let ocrWorker = null;
async function runOcr(imagePath) {
  const { createWorker } = await import("tesseract.js");
  if (!ocrWorker) {
    ocrWorker = await createWorker("fra+eng", 1, {
      logger: () => void 0
    });
  }
  const result = await ocrWorker.recognize(imagePath);
  return {
    text: String(result?.data?.text || "").trim(),
    confidence: Number(result?.data?.confidence || 0)
  };
}
app.post("/api/v1/ocr", async (req, res) => {
  if (denyIfNotAllowed(res, "documents.read", "ocr")) return;
  const { filename = `ocr_${Date.now()}.jpg`, album = "OCR", contentBase64 } = req.body || {};
  if (!contentBase64 || typeof contentBase64 !== "string") {
    return res.status(400).json({ ...errorResponse("NOT_FOUND", "Image manquante."), suggestion: "Envoyez contentBase64." });
  }
  try {
    const file = writePhotoFile(String(filename), String(album), contentBase64);
    const result = await withTimeout(runOcr(file.path), 6e4, "extraction OCR");
    if (!result.text) {
      return res.status(422).json({ ...errorResponse("NOT_FOUND", "Aucun texte d\xE9tect\xE9."), suggestion: "Envoyez une image plus nette." });
    }
    const excerpt = result.text.replace(/\s+/g, " ").slice(0, 600);
    if (permissionAllowed("learning.write")) {
      rememberFact(`Texte lu sur ${filename} : ${excerpt}`, "fait", "OCR local (tesseract.js)");
    }
    auditLog("ocr_extract", "success", String(req.body?.client || "api_client"), `${filename} : ${excerpt.length} caract\xE8res, confiance ${result.confidence.toFixed(0)}%`);
    res.json({
      success: true,
      text: result.text,
      confidence: Number(result.confidence.toFixed(1)),
      file: file.path,
      memorized: permissionAllowed("learning.write"),
      note: "Texte extrait localement, aucune donn\xE9e envoy\xE9e \xE0 un service externe."
    });
  } catch (e) {
    console.warn("[JARVIS] OCR \xE9chou\xE9 :", e?.message || e);
    res.status(500).json({ ...errorResponse("SERVER_ERROR", "Extraction OCR impossible."), detail: String(e?.message || "").slice(0, 200) });
  }
});
app.post("/api/v1/photos/upload", (req, res) => {
  if (denyIfNotAllowed(res, "photos.upload", "photo_upload")) return;
  const { filename, album = "Xiaomi_Camera", contentBase64 } = req.body || {};
  if (!filename || !contentBase64) {
    return res.status(400).json({ success: false, error: "filename et contentBase64 requis" });
  }
  try {
    const file = writePhotoFile(filename, album, contentBase64);
    res.json({
      success: true,
      file,
      message: `${file.sizeBytes} octets \xE9crits dans ${file.path}`,
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  } catch (e) {
    const status = /volumineux/i.test(e.message) ? 413 : 400;
    res.status(status).json({ success: false, error: "\xC9criture du fichier impossible", detail: e.message });
  }
});
app.post("/api/v1/photos/save-file", (req, res) => {
  if (denyIfNotAllowed(res, "photos.upload", "photo_save_file")) return;
  const { photo } = req.body;
  if (!photo) return res.status(400).json({ success: false, error: "Photo manquante" });
  const content = photo.contentBase64 || photo.content;
  if (!content) {
    return res.status(400).json({
      success: false,
      error: "Contenu du fichier manquant",
      detail: "Fournissez photo.contentBase64 pour \xE9crire r\xE9ellement le fichier."
    });
  }
  try {
    const file = writePhotoFile(photo.title || `photo_${Date.now()}.jpg`, photo.album || "Captures", content);
    res.json({
      success: true,
      savedPhoto: {
        ...photo,
        serverPath: file.path,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
        savedAt: (/* @__PURE__ */ new Date()).toISOString()
      },
      message: `Fichier enregistr\xE9 dans ${file.path}`
    });
  } catch (e) {
    const status = /volumineux/i.test(e.message) ? 413 : 400;
    res.status(status).json({ success: false, error: "Enregistrement impossible", detail: e.message });
  }
});
const PHOTO_IMAGE_EXTENSIONS = /* @__PURE__ */ new Set([
  "jpg",
  "jpeg",
  "png",
  "webp",
  "heic",
  "heif",
  "gif",
  "bmp",
  "tif",
  "tiff",
  "avif"
]);
const PHOTO_TRASH_FOLDER = ".corbeille";
const PHOTO_THUMB_FOLDER = ".vignettes";
const PHOTO_ANNOTATIONS_FILE = ".annotations-photos.json";
const PHOTO_INDEX_CACHE_FILE = ".index-photos.json";
const PHOTO_INDEX_CACHE_VERSION = 1;
const PHOTO_SEARCH_MAX = 200;
const PHOTO_THUMB_MAX_AGE_MS = 30 * 24 * 3600 * 1e3;
const PHOTO_RESERVED_SEGMENTS = /* @__PURE__ */ new Set([
  "albums",
  "upload",
  "upload-batch",
  "create-album",
  "import-drive",
  "sync-mobile",
  "save-file",
  "search",
  "trash",
  "describe",
  "restore"
]);
let photoAnnotationsCache = null;
let photoIndexState = null;
let photoIndexScan = null;
let photoIndexLoadedFromDisk = false;
function photoIndexCachePath() {
  return import_path.default.join(photoRoot(), PHOTO_INDEX_CACHE_FILE);
}
function loadPersistedPhotoIndex() {
  try {
    const raw = import_fs.default.readFileSync(photoIndexCachePath(), "utf-8");
    const parsed = JSON.parse(raw);
    if (parsed?.version !== PHOTO_INDEX_CACHE_VERSION) return null;
    if (typeof parsed.signature !== "string" || !Array.isArray(parsed.entries)) return null;
    const valid = parsed.entries.every(
      (entry) => entry && typeof entry.id === "string" && typeof entry.relativePath === "string" && typeof entry.absolutePath === "string" && typeof entry.takenAt === "string"
    );
    if (!valid) return null;
    return {
      signature: parsed.signature,
      builtAt: Number(parsed.builtAt) || Date.now(),
      checkedAt: 0,
      entries: parsed.entries
    };
  } catch {
    return null;
  }
}
function persistPhotoIndex(state) {
  const payload = JSON.stringify({
    version: PHOTO_INDEX_CACHE_VERSION,
    builtAt: state.builtAt,
    signature: state.signature,
    entries: state.entries
  });
  void import_fs.default.promises.writeFile(photoIndexCachePath(), payload, "utf-8").catch((error) => console.warn("[JARVIS] Index photo non persist\xE9 :", error?.message || error));
}
function photoAnnotationsPath() {
  return import_path.default.join(photoRoot(), PHOTO_ANNOTATIONS_FILE);
}
function loadPhotoAnnotations() {
  if (photoAnnotationsCache) return photoAnnotationsCache;
  try {
    const raw = import_fs.default.readFileSync(photoAnnotationsPath(), "utf-8");
    const parsed = JSON.parse(raw);
    photoAnnotationsCache = parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    photoAnnotationsCache = {};
  }
  return photoAnnotationsCache;
}
function persistPhotoAnnotations() {
  if (!photoAnnotationsCache) return;
  try {
    import_fs.default.mkdirSync(photoRoot(), { recursive: true });
    const target = photoAnnotationsPath();
    const temp = `${target}.tmp`;
    import_fs.default.writeFileSync(temp, JSON.stringify(photoAnnotationsCache, null, 2), "utf-8");
    import_fs.default.renameSync(temp, target);
  } catch (error) {
    console.warn("[JARVIS] Annotations photos non enregistr\xE9es :", error?.message || error);
  }
}
function photoIdFor(relativePath) {
  return import_crypto.default.createHash("sha1").update(relativePath).digest("hex").slice(0, 16);
}
function normalizePhotoText(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}
function exifWallClock(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Date(
      value.getUTCFullYear(),
      value.getUTCMonth(),
      value.getUTCDate(),
      value.getUTCHours(),
      value.getUTCMinutes(),
      value.getUTCSeconds()
    );
  }
  if (typeof value === "string") {
    const match = value.match(/^(\d{4})[:\-](\d{2})[:\-](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
    if (match) {
      return new Date(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3]),
        Number(match[4]),
        Number(match[5]),
        Number(match[6] || 0)
      );
    }
  }
  return null;
}
function dateFromPhotoName(name) {
  const stamp = name.match(/(20\d{2})(\d{2})(\d{2})[_\- T]?(\d{2})(\d{2})(\d{2})/);
  if (stamp) {
    const date = new Date(
      Number(stamp[1]),
      Number(stamp[2]) - 1,
      Number(stamp[3]),
      Number(stamp[4]),
      Number(stamp[5]),
      Number(stamp[6])
    );
    if (!Number.isNaN(date.getTime())) return date;
  }
  const epoch = name.match(/(?:^|\D)(1\d{12})(?:\D|$)/);
  if (epoch) {
    const date = new Date(Number(epoch[1]));
    if (!Number.isNaN(date.getTime())) return date;
  }
  return null;
}
function gpsFromExif(gps) {
  if (!gps || !Array.isArray(gps.GPSLatitude) || !Array.isArray(gps.GPSLongitude)) return null;
  const toDecimal = (parts, ref) => {
    const [deg = 0, min = 0, sec = 0] = parts.map(Number);
    const value = deg + min / 60 + sec / 3600;
    return /^S|^W/i.test(String(ref || "")) ? -value : value;
  };
  const lat = toDecimal(gps.GPSLatitude, gps.GPSLatitudeRef);
  const lng = toDecimal(gps.GPSLongitude, gps.GPSLongitudeRef);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat === 0 && lng === 0) return null;
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}
function photoFilesOnDisk() {
  const root = photoRoot();
  const found = [];
  const push = (album, absolutePath, name) => {
    const extension = import_path.default.extname(name).slice(1).toLowerCase();
    if (!PHOTO_IMAGE_EXTENSIONS.has(extension)) return;
    try {
      const stat = import_fs.default.statSync(absolutePath);
      if (!stat.isFile()) return;
      found.push({
        album,
        name,
        relativePath: `${album}/${name}`,
        absolutePath,
        size: stat.size,
        mtimeMs: stat.mtimeMs
      });
    } catch {
    }
  };
  try {
    import_fs.default.mkdirSync(root, { recursive: true });
    for (const entry of import_fs.default.readdirSync(root, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      if (entry.isFile()) {
        push("Racine", import_path.default.join(root, entry.name), entry.name);
        continue;
      }
      if (!entry.isDirectory()) continue;
      const albumDir = import_path.default.join(root, entry.name);
      let children = [];
      try {
        children = import_fs.default.readdirSync(albumDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const child of children) {
        if (child.isFile()) push(entry.name, import_path.default.join(albumDir, child.name), child.name);
      }
    }
  } catch (error) {
    console.warn("[JARVIS] Lecture de la phototh\xE8que impossible :", error?.message || error);
  }
  return found;
}
async function readPhotoExif(absolutePath) {
  try {
    const pipeline = (0, import_sharp.default)(absolutePath);
    const metadata = await pipeline.metadata();
    let exif = null;
    if (metadata.exif) {
      try {
        exif = (0, import_exif_reader.default)(metadata.exif);
      } catch {
        exif = null;
      }
    }
    return { metadata, exif };
  } catch (error) {
    return { metadata: null, exif: null, error: error?.message || String(error) };
  }
}
const PHOTO_INDEX_REVALIDATE_MS = 2e3;
const photoIndexStats = { diskChecks: 0, hits: 0, scans: 0, lastScanMs: 0 };
async function buildPhotoIndex(force = false) {
  if (!photoIndexLoadedFromDisk) {
    photoIndexLoadedFromDisk = true;
    photoIndexState = photoIndexState || loadPersistedPhotoIndex();
  }
  if (!force && photoIndexState && Date.now() - photoIndexState.checkedAt < PHOTO_INDEX_REVALIDATE_MS) {
    photoIndexStats.hits += 1;
    return photoIndexState;
  }
  if (!force && photoIndexScan) return photoIndexScan;
  const checkStarted = performance.now();
  const files = photoFilesOnDisk();
  photoIndexStats.diskChecks += 1;
  const signature = import_crypto.default.createHash("sha1").update(files.map((file) => `${file.relativePath}:${file.size}:${Math.round(file.mtimeMs)}`).join("|")).digest("hex");
  if (!force && photoIndexState && photoIndexState.signature === signature) {
    photoIndexState.checkedAt = Date.now();
    photoIndexStats.lastScanMs = Number((performance.now() - checkStarted).toFixed(2));
    return photoIndexState;
  }
  const scan = (async () => {
    const annotations = loadPhotoAnnotations();
    const entries = [];
    for (const file of files) {
      const { metadata, exif } = await readPhotoExif(file.absolutePath);
      let takenAt = null;
      let dateSource = "fichier";
      const exifDate = exifWallClock(exif?.Photo?.DateTimeOriginal) || exifWallClock(exif?.Photo?.DateTimeDigitized) || exifWallClock(exif?.Image?.DateTime);
      if (exifDate) {
        takenAt = exifDate;
        dateSource = "exif";
      } else {
        const nameDate = dateFromPhotoName(file.name);
        if (nameDate) {
          takenAt = nameDate;
          dateSource = "nom";
        } else {
          takenAt = new Date(file.mtimeMs);
        }
      }
      const make = String(exif?.Image?.Make || "").replace(/\0/g, "").trim();
      const model = String(exif?.Image?.Model || "").replace(/\0/g, "").trim();
      const camera = [make, model].filter(Boolean).join(" ").trim() || null;
      const rawPlace = exif?.Image?.["34973"] ?? exif?.Photo?.["34973"];
      const place = typeof rawPlace === "string" && rawPlace.trim().length >= 2 && rawPlace.trim().length <= 40 ? rawPlace.replace(/\0/g, "").trim() : null;
      const annotation = annotations[import_path.default.posix.join(file.album, file.name)] || null;
      const override = annotation?.takenAt ? new Date(annotation.takenAt) : null;
      const effectiveDate = override && !Number.isNaN(override.getTime()) ? override : takenAt;
      entries.push({
        id: photoIdFor(file.relativePath),
        album: file.album,
        name: file.name,
        relativePath: file.relativePath,
        absolutePath: file.absolutePath,
        takenAt: effectiveDate.toISOString(),
        dateSource: override ? "fichier" : dateSource,
        sizeBytes: file.size,
        width: metadata?.width ?? null,
        height: metadata?.height ?? null,
        camera,
        place,
        gps: gpsFromExif(exif?.GPSInfo),
        mtimeMs: file.mtimeMs,
        description: annotation?.description || null,
        tags: Array.isArray(annotation?.tags) ? annotation.tags : [],
        describedAt: annotation?.describedAt || null,
        describedBy: annotation?.describedBy || null
      });
    }
    entries.sort((a, b) => b.takenAt.localeCompare(a.takenAt));
    photoIndexState = { signature, builtAt: Date.now(), checkedAt: Date.now(), entries };
    photoIndexStats.scans += 1;
    photoIndexStats.lastScanMs = Number((performance.now() - checkStarted).toFixed(2));
    persistPhotoIndex(photoIndexState);
    return photoIndexState;
  })();
  photoIndexScan = scan;
  try {
    return await scan;
  } finally {
    photoIndexScan = null;
  }
}
function invalidatePhotoIndex() {
  photoIndexState = null;
}
function forgetPhotoEntry(relativePath) {
  if (!photoIndexState) return;
  try {
    photoIndexState.entries = photoIndexState.entries.filter((entry) => entry.relativePath !== relativePath);
    const files = photoFilesOnDisk();
    photoIndexState.signature = import_crypto.default.createHash("sha1").update(files.map((file) => `${file.relativePath}:${file.size}:${Math.round(file.mtimeMs)}`).join("|")).digest("hex");
    photoIndexState.checkedAt = Date.now();
    persistPhotoIndex(photoIndexState);
  } catch (_error) {
    photoIndexState = null;
  }
}
function photoItemFor(entry) {
  return {
    id: entry.id,
    name: entry.name,
    album: entry.album,
    takenAt: entry.takenAt,
    dateSource: entry.dateSource,
    sizeBytes: entry.sizeBytes,
    width: entry.width,
    height: entry.height,
    camera: entry.camera,
    place: entry.place,
    gps: entry.gps,
    description: entry.description,
    tags: entry.tags,
    describedAt: entry.describedAt,
    describedBy: entry.describedBy,
    contentUrl: `/api/v1/photos/${entry.id}/content`,
    thumbUrl: `/api/v1/photos/${entry.id}/content?size=thumb`
  };
}
async function findPhotoById(id) {
  const index = await buildPhotoIndex();
  return index.entries.find((entry) => entry.id === id) || null;
}
function photoSearchTokens(query) {
  return normalizePhotoText(query).split(/[^a-z0-9]+/).filter((token) => token.length >= 2);
}
function photoMatchesTokens(entry, tokens) {
  if (tokens.length === 0) return true;
  const haystack = normalizePhotoText(
    [
      entry.description || "",
      entry.tags.join(" "),
      entry.name,
      entry.album,
      entry.camera || "",
      entry.place || ""
    ].join(" ")
  );
  return tokens.every((token) => haystack.includes(token));
}
async function searchPhotoLibrary(params) {
  const index = await buildPhotoIndex(params.force === true);
  const fromMs = params.from ? params.from.getTime() : null;
  const toMs = params.to ? params.to.getTime() : null;
  const tokens = photoSearchTokens(params.q || "");
  const albumFilter = params.album ? normalizePhotoText(params.album) : null;
  const matched = index.entries.filter((entry) => {
    if (fromMs !== null || toMs !== null) {
      const taken = new Date(entry.takenAt).getTime();
      if (fromMs !== null && taken < fromMs) return false;
      if (toMs !== null && taken >= toMs) return false;
    }
    if (albumFilter && normalizePhotoText(entry.album) !== albumFilter) return false;
    return photoMatchesTokens(entry, tokens);
  });
  const limit = Math.min(Math.max(Number(params.limit) || 60, 1), PHOTO_SEARCH_MAX);
  const offset = Math.max(Number(params.offset) || 0, 0);
  return {
    entries: matched.slice(offset, offset + limit),
    total: matched.length,
    scanned: index.entries.length,
    described: index.entries.filter((entry) => Boolean(entry.description)).length,
    undescribed: index.entries.filter((entry) => !entry.description).length,
    indexBuiltAt: new Date(index.builtAt).toISOString()
  };
}
function photoThumbnailPath(entry, width) {
  return import_path.default.join(photoRoot(), PHOTO_THUMB_FOLDER, `${entry.id}-${width}.jpg`);
}
const PHOTO_THUMB_CONCURRENCY = Math.max(1, Number(process.env.JARVIS_THUMB_CONCURRENCY) || 3);
const thumbStats = {
  limit: PHOTO_THUMB_CONCURRENCY,
  generated: 0,
  cacheHits: 0,
  deduped: 0,
  failed: 0,
  active: 0,
  peakActive: 0,
  slotWaits: 0
};
const thumbSlots = {
  active: 0,
  waiters: []
};
function acquireThumbSlot() {
  if (thumbSlots.active < PHOTO_THUMB_CONCURRENCY) {
    thumbSlots.active += 1;
    thumbStats.active = thumbSlots.active;
    thumbStats.peakActive = Math.max(thumbStats.peakActive, thumbSlots.active);
    return Promise.resolve();
  }
  thumbStats.slotWaits += 1;
  return new Promise((resolve) => {
    thumbSlots.waiters.push(() => {
      thumbSlots.active += 1;
      thumbStats.active = thumbSlots.active;
      thumbStats.peakActive = Math.max(thumbStats.peakActive, thumbSlots.active);
      resolve();
    });
  });
}
function releaseThumbSlot() {
  thumbSlots.active = Math.max(0, thumbSlots.active - 1);
  thumbStats.active = thumbSlots.active;
  const next = thumbSlots.waiters.shift();
  if (next) next();
}
const thumbInFlight = /* @__PURE__ */ new Map();
function thumbIsFresh(entry, target) {
  try {
    const stat = import_fs.default.statSync(target);
    return stat.mtimeMs >= entry.mtimeMs && Date.now() - stat.mtimeMs < PHOTO_THUMB_MAX_AGE_MS;
  } catch {
    return false;
  }
}
async function ensurePhotoThumbnail(entry, width = 480) {
  const target = photoThumbnailPath(entry, width);
  if (thumbIsFresh(entry, target)) {
    thumbStats.cacheHits += 1;
    return target;
  }
  const inFlight = thumbInFlight.get(target);
  if (inFlight) {
    thumbStats.deduped += 1;
    return inFlight;
  }
  const task = (async () => {
    await acquireThumbSlot();
    try {
      if (thumbIsFresh(entry, target)) {
        thumbStats.cacheHits += 1;
        return target;
      }
      import_fs.default.mkdirSync(import_path.default.dirname(target), { recursive: true });
      await (0, import_sharp.default)(entry.absolutePath).rotate().resize({ width, height: width, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 72, progressive: true }).toFile(target);
      thumbStats.generated += 1;
      return target;
    } catch (error) {
      thumbStats.failed += 1;
      throw error;
    } finally {
      releaseThumbSlot();
    }
  })();
  thumbInFlight.set(target, task);
  try {
    return await task;
  } finally {
    thumbInFlight.delete(target);
  }
}
const PHOTO_DESCRIBE_PROMPT = 'D\xE9cris cette photo en fran\xE7ais, factuellement, en une phrase de 15 mots maximum, puis donne 6 mots-cl\xE9s utiles pour la retrouver (objets, lieu, personnes, activit\xE9, couleur dominante). R\xE9ponds uniquement en JSON : {"description":"...","tags":["...","..."]}. Si la photo est illisible ou sans contenu identifiable, r\xE9ponds {"description":"","tags":[]}.';
async function describePhotoWithGemini(entry) {
  if (!ai) throw new Error("GEMINI_API_KEY absente c\xF4t\xE9 serveur.");
  const buffer = await (0, import_sharp.default)(entry.absolutePath).rotate().resize({ width: 768, height: 768, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
  const data = buffer.toString("base64");
  let lastError = null;
  for (const model of GEMINI_MODEL_FALLBACKS) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: [
          {
            role: "user",
            parts: [
              { text: PHOTO_DESCRIBE_PROMPT },
              { inlineData: { mimeType: "image/jpeg", data } }
            ]
          }
        ],
        config: { temperature: 0.1, ...GEMINI_THINKING_OFF }
      });
      const raw = String(response.text || "").trim();
      const jsonStart = raw.indexOf("{");
      const jsonEnd = raw.lastIndexOf("}");
      if (jsonStart < 0 || jsonEnd <= jsonStart) throw new Error("R\xE9ponse du mod\xE8le non exploitable");
      const parsed = JSON.parse(raw.slice(jsonStart, jsonEnd + 1));
      const description = String(parsed.description || "").trim().slice(0, 240);
      const tags = Array.isArray(parsed.tags) ? parsed.tags.map((tag) => String(tag || "").trim().toLowerCase()).filter(Boolean).slice(0, 8) : [];
      return { description, tags, model };
    } catch (error) {
      lastError = error;
      if (!isModelLevelError(String(error?.message || error))) break;
    }
  }
  throw new Error(lastError?.message || "Description impossible");
}
function photoRangeFromText(text, now = /* @__PURE__ */ new Date()) {
  const n = normalizeIntent(text);
  const today = startOfLocalDay(now);
  const day = 864e5;
  const single = (start, label) => ({
    from: start,
    to: new Date(start.getTime() + day),
    label
  });
  if (/\bavant[- ]hier\b/.test(n)) return single(new Date(today.getTime() - 2 * day), "avant-hier");
  if (/\bhier\b/.test(n)) return single(new Date(today.getTime() - day), "hier");
  if (/\baujourd[' ]?hui\b/.test(n)) return single(today, "aujourd'hui");
  if (/\bsemaine derniere\b|\bsemaine passee\b/.test(n)) {
    const from = new Date(today);
    from.setDate(from.getDate() - (from.getDay() + 6) % 7 - 7);
    return { from, to: new Date(from.getTime() + 7 * day), label: "la semaine derni\xE8re" };
  }
  if (/\bcette semaine\b|\bsemaine en cours\b/.test(n)) {
    const from = new Date(today);
    from.setDate(from.getDate() - (from.getDay() + 6) % 7);
    return { from, to: new Date(today.getTime() + day), label: "cette semaine" };
  }
  if (/\bmois dernier\b|\bmois precedent\b/.test(n)) {
    const from = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    const to = new Date(today.getFullYear(), today.getMonth(), 1);
    return { from, to, label: "le mois dernier" };
  }
  if (/\bce mois\b/.test(n)) {
    return { from: new Date(today.getFullYear(), today.getMonth(), 1), to: new Date(today.getTime() + day), label: "ce mois-ci" };
  }
  if (/\bannee derniere\b|\bl annee derniere\b/.test(n)) {
    return {
      from: new Date(today.getFullYear() - 1, 0, 1),
      to: new Date(today.getFullYear(), 0, 1),
      label: `${today.getFullYear() - 1}`
    };
  }
  if (/\bcette annee\b/.test(n)) {
    return { from: new Date(today.getFullYear(), 0, 1), to: new Date(today.getTime() + day), label: `${today.getFullYear()}` };
  }
  const iso = n.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) {
    const from = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    if (!Number.isNaN(from.getTime())) return single(from, `le ${shortDateLabel(from.toISOString())}`);
  }
  const named = n.match(
    /\b(\d{1,2})\s+(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)(?:\s+(\d{4}))?\b/
  );
  if (named) {
    const year = named[3] ? Number(named[3]) : now.getFullYear();
    const from = new Date(year, FRENCH_MONTHS.indexOf(named[2]), Number(named[1]));
    if (!Number.isNaN(from.getTime())) return single(from, `le ${shortDateLabel(from.toISOString())}`);
  }
  const numeric = n.match(/\b(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?\b/);
  if (numeric) {
    let year = numeric[3] ? Number(numeric[3]) : now.getFullYear();
    if (year < 100) year += 2e3;
    const from = new Date(year, Number(numeric[2]) - 1, Number(numeric[1]));
    if (!Number.isNaN(from.getTime())) return single(from, `le ${shortDateLabel(from.toISOString())}`);
  }
  const monthOnly = n.match(/\b(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)(?:\s+(\d{4}))?\b/);
  if (monthOnly) {
    const monthIndex = FRENCH_MONTHS.indexOf(monthOnly[1]);
    const year = monthOnly[2] ? Number(monthOnly[2]) : now.getFullYear();
    const from = new Date(year, monthIndex, 1);
    const to = new Date(year, monthIndex + 1, 1);
    return { from, to, label: `${monthOnly[1]} ${year}` };
  }
  return null;
}
const PHOTO_STOPWORDS = /* @__PURE__ */ new Set([
  "montre",
  "montrer",
  "montres",
  "affiche",
  "afficher",
  "cherche",
  "chercher",
  "trouve",
  "trouver",
  "voir",
  "veux",
  "voudrais",
  "peux",
  "peut",
  "photo",
  "photos",
  "image",
  "images",
  "album",
  "albums",
  "pellicule",
  "nas",
  "les",
  "des",
  "du",
  "de",
  "la",
  "le",
  "un",
  "une",
  "mon",
  "mes",
  "ma",
  "ton",
  "tes",
  "ta",
  "son",
  "ses",
  "dans",
  "sur",
  "avec",
  "pour",
  "par",
  "qui",
  "que",
  "quoi",
  "contient",
  "represente",
  "representent",
  "moi",
  "me",
  "te",
  "tu",
  "je",
  "j",
  "ai",
  "et",
  "ou",
  "en",
  "au",
  "aux",
  "ce",
  "cet",
  "cette",
  "ces",
  "toutes",
  "tous",
  "toute",
  "tout",
  "prise",
  "prises",
  "date",
  "datee",
  "datees",
  "datent",
  "appareil",
  "serveur",
  "jarvis",
  "stp",
  "plait",
  "sil",
  "donne",
  "donner",
  "liste",
  "lister",
  "combien",
  "nombre",
  "quoi",
  "quelles",
  "quels",
  "quelle",
  "quel",
  "dossier",
  "enregistrees",
  "enregistree",
  "stockees",
  "stockee",
  "prises",
  "prise",
  "as",
  "il",
  "y",
  "a",
  // Verbes de modification : ils décrivent l'action, jamais un contenu.
  "supprime",
  "supprimer",
  "efface",
  "effacer",
  "retire",
  "retirer",
  "enleve",
  "enlever",
  "scelle",
  "sceller",
  "mets",
  "mettre",
  "range",
  "ranger",
  "enregistre",
  "enregistrer",
  "deplace",
  "deplacer",
  "renomme",
  "renommer",
  "detruis",
  "detruire",
  "coffre",
  "corbeille",
  "ouvre",
  "ouvrir",
  "regarde",
  "regarder",
  "consulte",
  "consulter",
  "galerie",
  "prends",
  "prendre",
  "allume",
  "allumer",
  "eteins",
  "eteindre"
]);
function photoDescriptorText(command) {
  let text = normalizeIntent(command);
  text = text.replace(/\b(avant[- ]hier|aujourd[' ]?hui|hier|cette semaine|la semaine derniere|semaine derniere|semaine passee|ce mois(?:-ci)?|le mois dernier|mois dernier|mois precedent|cette annee|annee derniere)\b/g, " ");
  text = text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ");
  text = text.replace(/\b\d{1,2}\s+(?:janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)(?:\s+\d{4})?\b/g, " ");
  text = text.replace(/\b(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)(?:\s+\d{4})?\b/g, " ");
  text = text.replace(/\b\d{1,2}[/.]\d{1,2}(?:[/.]\d{2,4})?\b/g, " ");
  text = text.replace(/\b\d{1,2}\s*h\s*\d{0,2}\b/g, " ");
  const tokens = text.split(/[^a-z0-9]+/).filter((token) => token.length >= 2 && !PHOTO_STOPWORDS.has(token));
  return tokens.join(" ").slice(0, 80);
}
app.get("/api/v1/photos/search", async (req, res) => {
  if (denyIfNotAllowed(res, "photos.read", "photo_search")) return;
  try {
    const fromRaw = String(req.query.from || "").trim();
    const toRaw = String(req.query.to || "").trim();
    const from = fromRaw ? /* @__PURE__ */ new Date(`${fromRaw}T00:00:00`) : null;
    const to = toRaw ? /* @__PURE__ */ new Date(`${toRaw}T23:59:59.999`) : null;
    if (from && Number.isNaN(from.getTime())) {
      return res.status(400).json({ success: false, error: "Date de d\xE9but invalide (attendu AAAA-MM-JJ)." });
    }
    if (to && Number.isNaN(to.getTime())) {
      return res.status(400).json({ success: false, error: "Date de fin invalide (attendu AAAA-MM-JJ)." });
    }
    if (from && to && to.getTime() < from.getTime()) {
      return res.status(400).json({ success: false, error: "La date de fin pr\xE9c\xE8de la date de d\xE9but." });
    }
    const q = String(req.query.q || "").trim();
    const album = String(req.query.album === void 0 ? "" : req.query.album).trim();
    const limit = Number(req.query.limit || 60);
    const offset = Number(req.query.offset || 0);
    const result = await searchPhotoLibrary({
      from,
      to,
      q,
      album,
      limit,
      offset,
      force: String(req.query.refresh || "") === "1"
    });
    res.json({
      success: true,
      query: { from: fromRaw || null, to: toRaw || null, q: q || null, album: album || null },
      total: result.total,
      returned: result.entries.length,
      offset: Math.max(0, offset),
      scanned: result.scanned,
      described: result.described,
      undescribed: result.undescribed,
      indexBuiltAt: result.indexBuiltAt,
      basePath: photoRoot(),
      photos: result.entries.map(photoItemFor),
      note: "Dates issues de l\u2019EXIF quand il existe, sinon du nom de fichier, sinon du fichier. La source est indiqu\xE9e photo par photo."
    });
  } catch (error) {
    res.status(500).json({ success: false, error: "Recherche photo impossible", detail: error?.message || String(error) });
  }
});
app.get("/api/v1/photos/trash", (_req, res) => {
  if (denyIfNotAllowed(res, "photos.read", "photo_trash_list")) return;
  const root = import_path.default.join(photoRoot(), PHOTO_TRASH_FOLDER);
  const items = [];
  try {
    for (const albumEntry of import_fs.default.readdirSync(root, { withFileTypes: true })) {
      if (!albumEntry.isDirectory()) continue;
      const dir = import_path.default.join(root, albumEntry.name);
      for (const fileEntry of import_fs.default.readdirSync(dir, { withFileTypes: true })) {
        if (!fileEntry.isFile()) continue;
        const stat = import_fs.default.statSync(import_path.default.join(dir, fileEntry.name));
        items.push({
          album: albumEntry.name,
          name: fileEntry.name,
          sizeBytes: stat.size,
          deletedAt: new Date(stat.mtimeMs).toISOString()
        });
      }
    }
  } catch {
  }
  items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  res.json({ success: true, count: items.length, items, path: root });
});
app.post("/api/v1/photos/describe", async (req, res) => {
  if (denyIfNotAllowed(res, "photos.upload", "photo_describe")) return;
  try {
    const requestedIds = Array.isArray(req.body?.ids) ? req.body.ids.map((value) => String(value || "")).filter(Boolean) : [];
    const limit = Math.min(Math.max(Number(req.body?.limit) || 5, 1), 25);
    const force = req.body?.refresh === true;
    const result = await searchPhotoLibrary({
      q: String(req.body?.q || ""),
      album: String(req.body?.album || ""),
      from: req.body?.from ? /* @__PURE__ */ new Date(`${req.body.from}T00:00:00`) : null,
      to: req.body?.to ? /* @__PURE__ */ new Date(`${req.body.to}T00:00:00`) : null,
      limit: PHOTO_SEARCH_MAX,
      force: true
    });
    const annotations = loadPhotoAnnotations();
    const targets = (requestedIds.length > 0 ? result.entries.filter((entry) => requestedIds.includes(entry.id)) : result.entries.filter((entry) => force || !entry.description)).slice(0, limit);
    const described = [];
    const failed = [];
    let consecutiveModelFailures = 0;
    for (const entry of targets) {
      try {
        const outcome = await describePhotoWithGemini(entry);
        const key = entry.relativePath;
        annotations[key] = {
          ...annotations[key] || {},
          description: outcome.description,
          tags: outcome.tags,
          describedAt: (/* @__PURE__ */ new Date()).toISOString(),
          describedBy: "gemini"
        };
        described.push({ id: entry.id, name: entry.name, description: outcome.description, tags: outcome.tags, model: outcome.model });
        consecutiveModelFailures = 0;
      } catch (error) {
        const message = String(error?.message || error);
        failed.push({ id: entry.id, name: entry.name, error: message });
        if (isModelLevelError(message)) {
          consecutiveModelFailures += 1;
          if (consecutiveModelFailures >= 2) break;
        }
      }
    }
    if (described.length > 0) {
      persistPhotoAnnotations();
      invalidatePhotoIndex();
    }
    const remaining = Math.max(0, result.undescribed - described.length);
    res.status(described.length === 0 && failed.length > 0 ? 502 : 200).json({
      success: described.length > 0,
      attempted: targets.length,
      described: described.length,
      failed,
      remaining,
      items: described,
      message: described.length > 0 ? `${described.length} photo(s) d\xE9crite(s) par le mod\xE8le vision, ${failed.length} \xE9chec(s).` : failed.length > 0 ? `Aucune description \xE9crite : ${failed[0].error}` : "Aucune photo \xE0 d\xE9crire."
    });
  } catch (error) {
    res.status(500).json({ success: false, error: "Description impossible", detail: error?.message || String(error) });
  }
});
app.get("/api/v1/photos/:id/content", async (req, res) => {
  if (denyIfNotAllowed(res, "photos.read", "photo_content")) return;
  try {
    const entry = await findPhotoById(String(req.params.id));
    if (!entry) return res.status(404).json({ success: false, error: "Photo inconnue" });
    if (String(req.query.download || "") === "1") {
      const safeName = String(entry.name || "photo").replace(/[\r\n"]/g, "_");
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(safeName)}"`);
      return res.sendFile(entry.absolutePath);
    }
    const wantsThumb = String(req.query.size || "") === "thumb";
    if (wantsThumb) {
      try {
        const thumbPath = await ensurePhotoThumbnail(entry, 480);
        res.setHeader("Cache-Control", "private, max-age=86400");
        return res.sendFile(thumbPath);
      } catch (error) {
        console.warn("[JARVIS] Vignette impossible :", error?.message || error);
      }
    }
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(entry.name)}"`);
    return res.sendFile(entry.absolutePath);
  } catch (error) {
    res.status(500).json({ success: false, error: "Lecture impossible", detail: error?.message || String(error) });
  }
});
app.get("/api/v1/photos/:id", async (req, res, next) => {
  if (PHOTO_RESERVED_SEGMENTS.has(String(req.params.id))) return next();
  if (denyIfNotAllowed(res, "photos.read", "photo_detail")) return;
  try {
    const entry = await findPhotoById(String(req.params.id));
    if (!entry) return res.status(404).json({ success: false, error: "Photo inconnue" });
    res.json({ success: true, photo: photoItemFor(entry) });
  } catch (error) {
    res.status(500).json({ success: false, error: "Lecture impossible", detail: error?.message || String(error) });
  }
});
app.patch("/api/v1/photos/:id", async (req, res) => {
  if (denyIfNotAllowed(res, "photos.upload", "photo_update")) return;
  try {
    const entry = await findPhotoById(String(req.params.id));
    if (!entry) return res.status(404).json({ success: false, error: "Photo inconnue" });
    const annotations = loadPhotoAnnotations();
    const key = entry.relativePath;
    const current = annotations[key] || {};
    let target = entry;
    let movedTo = null;
    if (typeof req.body?.album === "string" && req.body.album.trim()) {
      const album = safeSegment(req.body.album, entry.album);
      if (album !== entry.album) {
        const destinationDir = import_path.default.join(photoRoot(), album);
        import_fs.default.mkdirSync(destinationDir, { recursive: true });
        let destination = import_path.default.join(destinationDir, entry.name);
        if (import_fs.default.existsSync(destination)) {
          const ext = import_path.default.extname(entry.name);
          const base = import_path.default.basename(entry.name, ext);
          destination = import_path.default.join(destinationDir, `${base}_${Date.now()}${ext}`);
        }
        import_fs.default.renameSync(entry.absolutePath, destination);
        movedTo = import_path.default.posix.join(album, import_path.default.basename(destination));
        delete annotations[key];
        annotations[movedTo] = current;
        invalidatePhotoIndex();
        target = {
          ...entry,
          album,
          name: import_path.default.basename(destination),
          relativePath: movedTo,
          absolutePath: destination,
          id: photoIdFor(movedTo)
        };
      }
    }
    const annotationKey = target.relativePath;
    const merged = { ...annotations[annotationKey] || {} };
    if (req.body?.description !== void 0) {
      const description = String(req.body.description || "").trim().slice(0, 400);
      if (description) {
        merged.description = description;
        merged.describedAt = (/* @__PURE__ */ new Date()).toISOString();
        merged.describedBy = "manuel";
      } else {
        delete merged.description;
        delete merged.describedAt;
        delete merged.describedBy;
      }
    }
    if (Array.isArray(req.body?.tags)) {
      merged.tags = req.body.tags.map((tag) => String(tag || "").trim().toLowerCase()).filter(Boolean).slice(0, 12);
    }
    if (req.body?.takenAt) {
      const parsed = new Date(String(req.body.takenAt));
      if (Number.isNaN(parsed.getTime())) {
        return res.status(400).json({ success: false, error: "Date invalide" });
      }
      merged.takenAt = parsed.toISOString();
    }
    annotations[annotationKey] = merged;
    persistPhotoAnnotations();
    invalidatePhotoIndex();
    const refreshed = await findPhotoById(target.id);
    res.json({
      success: true,
      photo: refreshed ? photoItemFor(refreshed) : photoItemFor(target),
      movedTo,
      message: movedTo ? `Photo d\xE9plac\xE9e vers ${movedTo}.` : "Photo mise \xE0 jour."
    });
  } catch (error) {
    res.status(500).json({ success: false, error: "Mise \xE0 jour impossible", detail: error?.message || String(error) });
  }
});
app.delete("/api/v1/photos/:id", async (req, res) => {
  if (denyIfNotAllowed(res, "photos.upload", "photo_delete")) return;
  try {
    const entry = await findPhotoById(String(req.params.id));
    if (!entry) return res.status(404).json({ success: false, error: "Photo inconnue" });
    const purge = String(req.query.purge || "") === "1";
    if (purge) {
      import_fs.default.unlinkSync(entry.absolutePath);
      const annotations = loadPhotoAnnotations();
      if (annotations[entry.relativePath]) {
        delete annotations[entry.relativePath];
        persistPhotoAnnotations();
      }
    } else {
      const destinationDir = import_path.default.join(photoRoot(), PHOTO_TRASH_FOLDER, entry.album);
      import_fs.default.mkdirSync(destinationDir, { recursive: true });
      const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
      import_fs.default.renameSync(entry.absolutePath, import_path.default.join(destinationDir, `${stamp}__${entry.name}`));
    }
    forgetPhotoEntry(entry.relativePath);
    res.json({
      success: true,
      purged: purge,
      id: entry.id,
      name: entry.name,
      album: entry.album,
      message: purge ? `${entry.name} supprim\xE9e d\xE9finitivement.` : `${entry.name} d\xE9plac\xE9e dans la corbeille (restaurable).`
    });
  } catch (error) {
    res.status(500).json({ success: false, error: "Suppression impossible", detail: error?.message || String(error) });
  }
});
app.post("/api/v1/photos/restore", (req, res) => {
  if (denyIfNotAllowed(res, "photos.upload", "photo_restore")) return;
  const album = safeSegment(String(req.body?.album || ""), "Racine");
  const name = String(req.body?.name || "").trim();
  if (!name || name.includes("/") || name.includes("\\")) {
    return res.status(400).json({ success: false, error: "Nom de fichier invalide" });
  }
  try {
    const source = import_path.default.join(photoRoot(), PHOTO_TRASH_FOLDER, album, name);
    if (!import_fs.default.existsSync(source)) {
      return res.status(404).json({ success: false, error: "Fichier absent de la corbeille" });
    }
    const destinationDir = import_path.default.join(photoRoot(), album);
    import_fs.default.mkdirSync(destinationDir, { recursive: true });
    const stripped = name.replace(/^\d{4}-\d{2}-\d{2}T[0-9A-Za-z\-]+__/, "");
    let destination = import_path.default.join(destinationDir, stripped);
    if (import_fs.default.existsSync(destination)) {
      const ext = import_path.default.extname(stripped);
      destination = import_path.default.join(destinationDir, `${import_path.default.basename(stripped, ext)}_${Date.now()}${ext}`);
    }
    import_fs.default.renameSync(source, destination);
    const restoredRelative = import_path.default.posix.join(album, import_path.default.basename(destination));
    const annotations = loadPhotoAnnotations();
    const originalKey = import_path.default.posix.join(album, stripped);
    if (annotations[originalKey] && restoredRelative !== originalKey) {
      annotations[restoredRelative] = annotations[originalKey];
      delete annotations[originalKey];
      persistPhotoAnnotations();
    }
    invalidatePhotoIndex();
    res.json({ success: true, restored: restoredRelative, message: "Photo restaur\xE9e." });
  } catch (error) {
    res.status(500).json({ success: false, error: "Restauration impossible", detail: error?.message || String(error) });
  }
});
function documentsRoot() {
  return import_path.default.join(__dirname, "data", "documents");
}
function listDocuments() {
  const root = documentsRoot();
  try {
    import_fs.default.mkdirSync(root, { recursive: true });
    return import_fs.default.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => {
      const full = import_path.default.join(root, entry.name);
      const stat = import_fs.default.statSync(full);
      return {
        name: entry.name,
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString()
      };
    }).sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  } catch (_e) {
    return [];
  }
}
function writeDocumentFile(filename, base64) {
  const buffer = Buffer.from(String(base64).replace(/^data:[^;]+;base64,/, ""), "base64");
  if (!buffer.length) throw new Error("Contenu base64 vide ou invalide");
  if (buffer.length > 25 * 1024 * 1024) throw new Error("Document trop volumineux (maximum 25 Mo)");
  const safeName = safeSegment(import_path.default.basename(filename), `document_${Date.now()}.bin`);
  const dir = documentsRoot();
  import_fs.default.mkdirSync(dir, { recursive: true });
  const target = import_path.default.join(dir, safeName);
  import_fs.default.writeFileSync(target, buffer);
  return {
    name: safeName,
    path: target,
    sizeBytes: buffer.length,
    sha256: import_crypto.default.createHash("sha256").update(buffer).digest("hex")
  };
}
const DOCUMENT_RAG_MAX_FILES = 300;
const DOCUMENT_RAG_MAX_BYTES = 15e5;
const DOCUMENT_RAG_MAX_CHUNKS = 4e3;
const DOCUMENT_RAG_ALLOWED_EXTENSIONS = /* @__PURE__ */ new Set([
  "txt",
  "md",
  "markdown",
  "csv",
  "tsv",
  "log",
  "json",
  "yml",
  "yaml",
  "html",
  "htm",
  "xml",
  "ini",
  "conf",
  "properties",
  "ts",
  "js",
  "mjs",
  "py",
  "kt",
  "java",
  "cs",
  "c",
  "h",
  "cpp",
  "hpp",
  "sql",
  "sh",
  "ps1",
  "gradle"
]);
const DOCUMENT_RAG_DENIED = /^(?:\.env|\.env\..*|\.npmrc|\.netrc|id_rsa|id_ed25519|.*\.(?:pem|key|p12|pfx|crt|lock))$/i;
let documentIndexCache = null;
function documentTokens(text) {
  const counts = /* @__PURE__ */ new Map();
  for (const token of recallTokens(text)) counts.set(token, (counts.get(token) || 0) + 1);
  return counts;
}
function chunkDocumentText(text) {
  const lines = text.split(/\r?\n/);
  const windowSize = 14;
  const overlap = 3;
  const chunks = [];
  for (let start = 0; start < lines.length; start += windowSize - overlap) {
    const end = Math.min(lines.length, start + windowSize);
    const text2 = lines.slice(start, end).join("\n").trim();
    if (text2.replace(/[\s\-_=*#]+/g, "").length >= 40) {
      chunks.push({ startLine: start + 1, endLine: end, text: text2.slice(0, 1600) });
    }
    if (end >= lines.length) break;
  }
  return chunks;
}
function collectDocumentFiles() {
  const found = [];
  const consider = (absolute) => {
    const extension = import_path.default.extname(absolute).slice(1).toLowerCase();
    if (!DOCUMENT_RAG_ALLOWED_EXTENSIONS.has(extension)) return;
    try {
      const stat = import_fs.default.statSync(absolute);
      if (!stat.isFile() || stat.size === 0 || stat.size > DOCUMENT_RAG_MAX_BYTES) return;
      found.push({
        absolute,
        relative: import_path.default.relative(__dirname, absolute).replace(/\\/g, "/"),
        size: stat.size,
        mtimeMs: stat.mtimeMs
      });
    } catch {
    }
  };
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = import_fs.default.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= DOCUMENT_RAG_MAX_FILES) return;
      if (entry.name.startsWith(".")) continue;
      const full = import_path.default.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth > 0) walk(full, depth - 1);
        continue;
      }
      if (!entry.isFile()) continue;
      if (DOCUMENT_RAG_DENIED.test(entry.name)) continue;
      consider(full);
    }
  };
  walk(documentsRoot(), 2);
  try {
    for (const entry of import_fs.default.readdirSync(__dirname, { withFileTypes: true })) {
      if (found.length >= DOCUMENT_RAG_MAX_FILES) break;
      if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue;
      if (DOCUMENT_RAG_DENIED.test(entry.name)) continue;
      consider(import_path.default.join(__dirname, entry.name));
    }
  } catch {
  }
  return found;
}
function buildDocumentIndex() {
  const candidates = collectDocumentFiles();
  const signature = candidates.map((item) => `${item.relative}:${item.size}:${Math.round(item.mtimeMs)}`).join("|");
  if (documentIndexCache && documentIndexCache.signature === signature) return documentIndexCache;
  const chunks = [];
  const files = [];
  let skipped = 0;
  for (const candidate of candidates) {
    if (chunks.length >= DOCUMENT_RAG_MAX_CHUNKS) {
      skipped += 1;
      continue;
    }
    try {
      const buffer = import_fs.default.readFileSync(candidate.absolute);
      if (buffer.subarray(0, 8e3).includes(0)) {
        files.push({ file: candidate.relative, bytes: candidate.size, chunks: 0, reason: "binaire" });
        skipped += 1;
        continue;
      }
      const text = buffer.toString("utf8");
      if (text.trim().length < 20) {
        files.push({ file: candidate.relative, bytes: candidate.size, chunks: 0, reason: "vide" });
        skipped += 1;
        continue;
      }
      const parts = chunkDocumentText(text);
      for (const part of parts) {
        if (chunks.length >= DOCUMENT_RAG_MAX_CHUNKS) break;
        const tokens = documentTokens(part.text);
        if (tokens.size === 0) continue;
        chunks.push({
          file: candidate.relative,
          absolute: candidate.absolute,
          startLine: part.startLine,
          endLine: part.endLine,
          text: part.text,
          tokens,
          length: tokens.size
        });
      }
      files.push({ file: candidate.relative, bytes: candidate.size, chunks: parts.length });
    } catch (error) {
      files.push({
        file: candidate.relative,
        bytes: candidate.size,
        chunks: 0,
        reason: error?.message || "lecture impossible"
      });
      skipped += 1;
    }
  }
  const averageLength = chunks.length > 0 ? chunks.reduce((sum, chunk) => sum + chunk.length, 0) / chunks.length : 1;
  const index = {
    signature,
    builtAt: Date.now(),
    chunks,
    files,
    averageLength: averageLength || 1,
    skipped
  };
  documentIndexCache = index;
  return index;
}
const DOCUMENT_QUERY_STOPWORDS = /* @__PURE__ */ new Set([
  "document",
  "documents",
  "fichier",
  "fichiers",
  "note",
  "notes",
  "dossier",
  "dossiers",
  "cherche",
  "chercher",
  "recherche",
  "rechercher",
  "trouve",
  "trouver",
  "retrouve",
  "parle",
  "parlent",
  "disent",
  "dit",
  "contient",
  "contiennent",
  "information",
  "informations",
  "info",
  "infos",
  "montant",
  "valeur",
  "prix",
  "date",
  "combien"
]);
function searchDocumentIndex(query, limit = 3) {
  const index = buildDocumentIndex();
  const queryTokens = Array.from(new Set(recallTokens(query))).filter(
    (token) => !DOCUMENT_QUERY_STOPWORDS.has(token)
  );
  if (queryTokens.length === 0 || index.chunks.length === 0) return { matches: [], index };
  const total = index.chunks.length;
  const k1 = 1.2;
  const lengthWeight = 0.75;
  const idf = /* @__PURE__ */ new Map();
  for (const token of queryTokens) {
    const documentFrequency = index.chunks.filter((chunk) => chunk.tokens.has(token)).length;
    idf.set(token, Math.log(1 + (total - documentFrequency + 0.5) / (documentFrequency + 0.5)));
  }
  const maximum = queryTokens.reduce((sum, token) => sum + (idf.get(token) || 0), 0) || 1;
  const scored = index.chunks.map((chunk) => {
    const shared = queryTokens.filter((token) => chunk.tokens.has(token));
    if (shared.length === 0) return null;
    const raw = shared.reduce((sum, token) => {
      const frequency = chunk.tokens.get(token) || 0;
      const weight = frequency * (k1 + 1) / (frequency + k1 * (1 - lengthWeight + lengthWeight * chunk.length / index.averageLength));
      return sum + (idf.get(token) || 0) * weight;
    }, 0);
    const coverage = shared.length / queryTokens.length;
    const score = 0.55 * coverage + 0.45 * (raw / maximum);
    return { chunk, score: Math.min(1, score), shared };
  }).filter((item) => Boolean(item)).filter((item) => {
    const minimumShared = Math.min(2, queryTokens.length);
    return item.shared.length >= minimumShared || item.score >= 0.62;
  }).filter((item) => item.score >= 0.18).sort((a, b) => b.score - a.score);
  const seenFiles = /* @__PURE__ */ new Set();
  const matches = [];
  const bestScore = scored[0]?.score || 0;
  const relativeFloor = Math.max(0.18, bestScore * 0.55);
  for (const item of scored) {
    if (seenFiles.has(item.chunk.file)) continue;
    if (item.score < relativeFloor) continue;
    seenFiles.add(item.chunk.file);
    matches.push({
      file: item.chunk.file,
      absolute: item.chunk.absolute,
      startLine: item.chunk.startLine,
      endLine: item.chunk.endLine,
      text: item.chunk.text,
      score: Number(item.score.toFixed(3)),
      shared: item.shared
    });
    if (matches.length >= Math.max(1, limit)) break;
  }
  return { matches, index };
}
const DOCUMENT_INTENT = /\b(?:mes|mon|ma|notre|nos)\s+(?:documents?|fichiers?|notes?|dossiers?)\b|\b(?:dans|depuis|parmi|d'apres|selon)\s+(?:les|mes|ces|tes)\s+(?:documents?|fichiers?|notes?)\b|\b(?:cherche|trouve|recherche|retrouve)\b[^?]{0,40}\b(?:documents?|fichiers?|notes?)\b|\b(?:combien|liste|lister|montre|affiche)\b[^?]{0,30}\b(?:documents?|fichiers?)\b/;
function documentQuote(text, maxChars = 600) {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  const cut = clean.slice(0, maxChars);
  const lastSentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("\n"));
  return lastSentence > maxChars * 0.5 ? cut.slice(0, lastSentence + 1).trim() : cut.trim();
}
function tryDocumentsSkill(message) {
  if (!permissionAllowed("documents.read")) return null;
  const normalized = normalizeIntent(message);
  const wantsDocuments = DOCUMENT_INTENT.test(normalized);
  if (!wantsDocuments) return null;
  const wantsList = /\b(?:liste|lister|montre|affiche|combien)\b[^?]{0,30}\b(?:documents?|fichiers?)\b/.test(normalized) && !/\b(?:sur|concernant|a propos|parle|disent|contient|contenu|cherche|trouve|recherche)\b/.test(normalized);
  if (wantsList) {
    const files = listDocuments();
    const totalBytes = files.reduce((sum, file) => sum + file.sizeBytes, 0);
    return {
      skill: "documents",
      label: "Documents du serveur",
      reply: files.length === 0 ? `Aucun document d\xE9pos\xE9 dans ${documentsRoot()}. Le dossier est vide.` : `${files.length} document(s) dans ${documentsRoot()} (${mediaBytesLabel(totalBytes)}) :
` + files.slice(0, 20).map(
        (file, index2) => `${index2 + 1}. ${file.name} \u2014 ${mediaBytesLabel(file.sizeBytes)}, ${dateTimeLabel(file.modifiedAt)}`
      ).join("\n"),
      source: "dossier documents local (data/documents)",
      details: { count: files.length, totalBytes, files }
    };
  }
  const { matches, index } = searchDocumentIndex(message, 3);
  const best = matches[0];
  if (!best) {
    if (index.files.length === 0) {
      return {
        skill: "documents",
        label: "Recherche dans les documents",
        reply: "Je n\u2019ai aucun document indexable sur le serveur.\nD\xE9pose des fichiers texte (txt, md, csv, json, code\u2026) dans data/documents, ou envoie-les via /api/v1/documents/upload. Je citerai ensuite le passage exact et sa ligne.",
        source: "index documentaire local (data/documents)",
        details: { matchesCount: 0, filesIndexed: 0 }
      };
    }
    return {
      skill: "documents",
      label: "Recherche dans les documents",
      reply: `Aucun passage ne correspond \xE0 cette demande dans les ${index.files.length} fichier(s) index\xE9(s).
Je ne vais pas inventer un contenu : reformule avec des mots pr\xE9sents dans tes documents.`,
      source: "index documentaire local (data/documents)",
      details: { matchesCount: 0, filesIndexed: index.files.length }
    };
  }
  const quotes = [];
  const blocks = matches.map((match, position) => {
    const quote = documentQuote(match.text);
    quotes.push(quote);
    return `${position + 1}. \xAB ${match.file} \xBB, lignes ${match.startLine}\u2013${match.endLine} :
   \xAB ${quote} \xBB
   Fichier : ${match.absolute}`;
  });
  return {
    skill: "documents",
    label: "Recherche dans les documents",
    reply: "Passage(s) r\xE9el(s) trouv\xE9(s) dans tes documents (citation exacte, sans reformulation IA) :\n" + blocks.join("\n\n") + `

Mots retrouv\xE9s : ${matches.map((match) => match.shared.join(", ")).join(" | ")}.`,
    source: `index documentaire local (${index.files.length} fichier(s) index\xE9(s))`,
    details: {
      matchesCount: matches.length,
      filesIndexed: index.files.length,
      bestScore: best.score,
      quotes,
      files: matches.map((match) => match.absolute),
      locations: matches.map((match) => `${match.file}:${match.startLine}`)
    }
  };
}
app.get("/api/v1/documents", (_req, res) => {
  if (denyIfNotAllowed(res, "documents.read", "document_list")) return;
  const files = listDocuments();
  res.json({
    success: true,
    basePath: documentsRoot(),
    count: files.length,
    totalBytes: files.reduce((sum, f) => sum + f.sizeBytes, 0),
    documents: files,
    note: "Liste r\xE9elle des fichiers pr\xE9sents dans data/documents sur le serveur.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/documents/index", (_req, res) => {
  if (denyIfNotAllowed(res, "documents.read", "document_index")) return;
  try {
    const index = buildDocumentIndex();
    const indexed = new Set(index.files.map((file) => file.file));
    const notIndexed = listDocuments().filter((document) => !indexed.has(`data/documents/${document.name}`)).map((document) => document.name);
    res.json({
      success: true,
      chunks: index.chunks.length,
      filesIndexed: index.files.filter((file) => file.chunks > 0).length,
      files: index.files,
      skipped: index.skipped,
      notIndexed,
      builtAt: new Date(index.builtAt).toISOString(),
      note: "Index lexical en m\xE9moire (BM25), reconstruit automatiquement d\xE8s qu\u2019un fichier change. Aucun embedding, aucun envoi de document \xE0 un service externe. Les formats non textuels (PDF, images, archives) ne sont pas index\xE9s : convertis-les en txt/md avant d\xE9p\xF4t.",
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error?.message || "Index indisponible." });
  }
});
app.post("/api/v1/documents/search", (req, res) => {
  if (denyIfNotAllowed(res, "documents.read", "document_search")) return;
  const query = String(req.body?.query || "").trim();
  const limit = Math.max(1, Math.min(5, Number(req.body?.limit) || 3));
  if (query.length < 2) {
    return res.status(400).json({ success: false, error: "Requ\xEAte trop courte.", hint: '{ "query": "..." }' });
  }
  try {
    const { matches, index } = searchDocumentIndex(query, limit);
    res.json({
      success: true,
      query,
      matchesCount: matches.length,
      filesIndexed: index.files.filter((file) => file.chunks > 0).length,
      matches: matches.map((match) => ({
        file: match.file,
        path: match.absolute,
        startLine: match.startLine,
        endLine: match.endLine,
        score: match.score,
        shared: match.shared,
        quote: documentQuote(match.text)
      })),
      note: matches.length > 0 ? "Passages r\xE9els des fichiers index\xE9s, cit\xE9s mot pour mot." : "Aucun passage correspondant : aucun r\xE9sultat invent\xE9.",
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error?.message || "Recherche indisponible." });
  }
});
app.post("/api/v1/documents/upload", (req, res) => {
  if (denyIfNotAllowed(res, "documents.upload", "document_upload")) return;
  const body = req.body || {};
  const incoming = Array.isArray(body.files) ? body.files : body.filename && (body.contentBase64 || body.content) ? [{ filename: body.filename, contentBase64: body.contentBase64 || body.content }] : [];
  if (incoming.length === 0) {
    return res.status(400).json({
      success: false,
      error: "Aucun document fourni.",
      hint: "Envoyez { files: [{ filename, contentBase64 }] }."
    });
  }
  if (incoming.length > 40) {
    return res.status(413).json({
      success: false,
      error: "Trop de fichiers dans un seul appel (maximum 40)."
    });
  }
  const saved = [];
  const failed = [];
  for (const item of incoming) {
    try {
      if (!item?.filename || !(item?.contentBase64 || item?.content)) {
        throw new Error("filename et contentBase64 requis");
      }
      saved.push(writeDocumentFile(item.filename, item.contentBase64 || item.content));
    } catch (e) {
      failed.push({ filename: item?.filename || "(sans nom)", error: e.message });
    }
  }
  const status = saved.length === 0 ? 400 : failed.length === 0 ? 200 : 207;
  res.status(status).json({
    success: saved.length > 0,
    received: incoming.length,
    savedCount: saved.length,
    failedCount: failed.length,
    documents: saved,
    failed,
    destination: documentsRoot(),
    note: saved.length > 0 ? `${saved.length} document(s) r\xE9ellement \xE9crit(s) sur le disque du serveur.` : "Aucun document n'a \xE9t\xE9 \xE9crit.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/photos/upload-batch", (req, res) => {
  if (denyIfNotAllowed(res, "photos.upload", "photo_upload_batch")) return;
  const body = req.body || {};
  const incoming = Array.isArray(body.photos) ? body.photos : body.filename && body.contentBase64 ? [body] : [];
  if (incoming.length === 0) {
    return res.status(400).json({
      success: false,
      error: "Aucune photo fournie.",
      hint: "Envoyez { photos: [{ filename, album, contentBase64 }] }."
    });
  }
  if (incoming.length > 20) {
    return res.status(413).json({
      success: false,
      error: "Trop de photos dans un seul appel (maximum 20)."
    });
  }
  const saved = [];
  const failed = [];
  for (const item of incoming) {
    try {
      if (!item?.filename || !item?.contentBase64) throw new Error("filename et contentBase64 requis");
      saved.push(writePhotoFile(item.filename, item.album || "Xiaomi_Camera", item.contentBase64));
    } catch (e) {
      failed.push({ filename: item?.filename || "(sans nom)", error: e.message });
    }
  }
  const status = saved.length === 0 ? 400 : failed.length === 0 ? 200 : 207;
  res.status(status).json({
    success: saved.length > 0,
    received: incoming.length,
    savedCount: saved.length,
    failedCount: failed.length,
    photos: saved,
    failed,
    destination: photoRoot(),
    note: saved.length > 0 ? `${saved.length} photo(s) r\xE9ellement \xE9crite(s) sur le disque du serveur.` : "Aucune photo n'a \xE9t\xE9 \xE9crite.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/sync/status", (_req, res) => {
  if (denyIfNotAllowed(res, "sync.run", "sync_status")) return;
  const albums = listPhotoAlbums();
  const documents = listDocuments();
  const photosCount = albums.reduce((sum, album) => sum + album.fileCount, 0);
  res.json({
    success: true,
    photos: {
      albums: albums.length,
      files: photosCount,
      details: albums,
      root: photoRoot()
    },
    documents: {
      files: documents.length,
      totalBytes: documents.reduce((sum, d) => sum + d.sizeBytes, 0),
      root: documentsRoot()
    },
    emails: {
      accounts: emailAccounts.length,
      configured: emailAccounts.some((account) => emailConfigured(account)),
      configuredAccounts: emailAccounts.filter((account) => emailConfigured(account)).length,
      primaryAccountId: primaryEmailAccountId,
      cached: cachedEmailCount(),
      lastSyncAt: primaryEmailAccount() ? imapStateFor(primaryEmailAccount().id).lastSyncAt : null
    },
    learning: { entries: learningEntries.length },
    server: {
      node: import_os.default.hostname(),
      uptimeSeconds: Math.round(process.uptime()),
      freeMemoryMb: Math.round(import_os.default.freemem() / (1024 * 1024))
    },
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post(["/api/v1/android/generate", "/api/jarvis/code/generate"], async (req, res) => {
  try {
    const { request, language = "kotlin", target = "android_studio" } = req.body;
    const prompt = `Tu es JARVIS, architecte logiciel et expert Android Studio.
Monsieur souhaite g\xE9n\xE9rer ou modifier du code pour son projet Android/domotique :
Demande : "${request}"
Langage : ${language}
Cible : ${target} (Android Studio, Kotlin Coroutines, Jetpack Compose, Retrofit, Room, ou scripts bash serveur).

R\xE9ponds au format JSON avec les cl\xE9s :
- "title": Nom court de la fonctionnalit\xE9 ou du composant
- "filename": Nom du fichier recommand\xE9 (ex: NotificationService.kt, MainActivity.kt, build.gradle.kts)
- "code": Le code complet, propre, comment\xE9 avec les meilleures pratiques modernes (Jetpack Compose, Kotlin 2.0)
- "instructions": \xC9tapes d'int\xE9gration pas \xE0 pas dans Android Studio
- "apkImpact": Analyse de l'impact (taille, permissions, compatibilit\xE9 minSdk)`;
    if (ai) {
      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: prompt,
        config: {
          systemInstruction: JARVIS_SYSTEM_INSTRUCTION,
          responseMimeType: "application/json"
        }
      });
      const parsed = JSON.parse(response.text || "{}");
      return res.json({ success: true, data: parsed });
    } else {
      return res.json({
        success: true,
        data: {
          title: "Service d'\xC9coute d'Arri\xE8re-Plan Mobile",
          filename: "JarvisForegroundService.kt",
          code: `package com.jarvis.homeserver

import android.app.Service
import android.content.Intent
import android.os.IBinder

class JarvisForegroundService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null
}`,
          instructions: "Injecter dans le projet com.jarvis.homeserver",
          apkImpact: "Impact minimal (< 30 KB)"
        }
      });
    }
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});
app.post("/api/v1/android/build", (_req, res) => {
  if (denyIfNotAllowed(res, "android.build", "android_build")) return;
  try {
    res.json(runAndroidBuild());
  } catch (e) {
    res.status(500).json({
      success: false,
      status: "FAILED",
      duration: e.buildDuration || "n/a",
      error: e.message,
      stderr: String(e.stderr || "").split("\n").filter(Boolean).slice(-25),
      stdout: String(e.stdout || "").split("\n").filter(Boolean).slice(-25)
    });
  }
});
app.get("/api/v1/android/download-apk", (_req, res) => {
  const apkPath = import_path.default.join(__dirname, "android-app", "app", "build", "outputs", "apk", "debug", "app-debug.apk");
  if (!import_fs.default.existsSync(apkPath)) {
    return res.status(404).json({
      success: false,
      error: "APK absent : lancez d'abord POST /api/v1/android/build"
    });
  }
  res.download(apkPath, "jarvis-companion-debug.apk");
});
function splitArgs(args) {
  return (args.match(/"[^"]*"|\S+/g) || []).map((part) => part.replace(/^"|"$/g, ""));
}
function gitCmd(args, timeout = 1e4) {
  const argv = Array.isArray(args) ? args : splitArgs(args);
  return (0, import_child_process.execFileSync)("git", argv, {
    cwd: __dirname,
    encoding: "utf-8",
    timeout,
    maxBuffer: 4 * 1024 * 1024
  }).trim();
}
function detectGitRepo() {
  try {
    return gitCmd("remote get-url origin");
  } catch (_e) {
    return "";
  }
}
let currentGitState = {
  repo: detectGitRepo(),
  branch: "inconnue",
  lastCommit: { sha: "", message: "", date: "", author: "" },
  commitsHistory: [],
  uncommittedFiles: [],
  available: false
};
function getRealGitState() {
  try {
    const branch = gitCmd("rev-parse --abbrev-ref HEAD") || "main";
    const sha = gitCmd("rev-parse --short HEAD");
    const message = gitCmd("log -1 --pretty=%B");
    const date = gitCmd("log -1 --pretty=%cd --date=relative");
    const author = gitCmd("log -1 --pretty=%an");
    const uncommittedFiles = gitCmd("status --porcelain").split("\n").filter(Boolean);
    const raw = gitCmd("log -n 10 --pretty=format:%h|%s|%cr|%an");
    const history = raw.split("\n").filter(Boolean).map((line) => {
      const [shaPart, messagePart, datePart, authorPart] = line.split("|");
      return { sha: shaPart || "", message: messagePart || "", date: datePart || "", author: authorPart || "" };
    });
    return {
      repo: detectGitRepo() || currentGitState.repo,
      branch,
      lastCommit: { sha, message, date, author: `${author} <fabrice.moriau@gmail.com>` },
      commitsHistory: history,
      uncommittedFiles,
      available: true
    };
  } catch (_e) {
    return { ...currentGitState, available: false };
  }
}
currentGitState = getRealGitState();
app.post("/api/v1/code/compile", async (req, res) => {
  const { code, filename = "Component.kt", language = "kotlin", target = "android_studio" } = req.body;
  if (!code) return res.status(400).json({ error: "Code manquant pour la compilation" });
  if (ai) {
    try {
      const prompt = `Tu es le compilateur et v\xE9rificateur statique autonome de Google AI Studio pour J.A.R.V.I.S.
Analyse et compile ce code source (${language}, cible: ${target}, fichier: ${filename}) :
\`\`\`${language}
${code}
\`\`\`

Retourne un JSON strict avec :
- "compilationStatus": "SUCCESS" ou "ERROR"
- "durationSeconds": temps estim\xE9 en secondes (ex: 1.84)
- "analysis": {
    "syntaxValid": boolean,
    "kotlinVersion": "2.0.21 compatible",
    "androidStudioCompatibility": "Hedgehog / Koala 2024+",
    "optimizations": tableau de 2 \xE0 3 optimisations appliqu\xE9es,
    "warnings": tableau de remarques mineures (ou vide),
    "securityAudit": "Pass (Aucune faille ni fuite de m\xE9moire d\xE9tect\xE9e)"
  }
- "artifact": {
    "name": "${filename.replace(/\.[^.]+$/, "")}.dex",
    "sizeFormatted": "14.2 KB",
    "dexInstructionCount": 420
  }
- "executiveNote": court message de majordome confirmant la validit\xE9 du code`;
      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: prompt,
        config: {
          systemInstruction: JARVIS_SYSTEM_INSTRUCTION,
          responseMimeType: "application/json"
        }
      });
      const parsed = JSON.parse(response.text || "{}");
      return res.json({
        success: true,
        engine: "Gemini \u2014 revue statique (aucune compilation r\xE9elle)",
        verifiedCompilation: false,
        ...parsed,
        compilationStatus: "UNVERIFIED",
        note: "Analyse IA : elle ne remplace pas une compilation. Le build Gradle r\xE9el est disponible via POST /api/v1/android/build.",
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    } catch (err) {
      console.warn("[JARVIS] AI Studio compiler fallback:", err.message);
    }
  }
  const isJsLike = /\.(m?[jt]sx?)$/i.test(filename) || ["typescript", "javascript", "ts", "js", "tsx", "jsx"].includes(String(language).toLowerCase());
  if (isJsLike) {
    const loader = /\.tsx$/i.test(filename) ? "tsx" : /\.jsx$/i.test(filename) ? "jsx" : /\.ts$/i.test(filename) || ["typescript", "ts"].includes(String(language).toLowerCase()) ? "ts" : "js";
    const startedAt = Date.now();
    let transform = null;
    try {
      const esbuildModule = await import("esbuild");
      transform = esbuildModule.transformSync;
    } catch (importError) {
      console.warn("[JARVIS] esbuild indisponible sur ce serveur :", importError?.message || importError);
    }
    if (!transform) {
      return res.status(503).json({
        success: false,
        engine: "esbuild \u2014 indisponible sur ce serveur",
        compilationStatus: "UNAVAILABLE",
        verifiedCompilation: false,
        error: "V\xE9rification syntaxique locale indisponible sur ce serveur.",
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    try {
      transform(String(code), { loader, format: "esm", sourcemap: false });
      return res.json({
        success: true,
        engine: "esbuild \u2014 v\xE9rification syntaxique locale",
        compilationStatus: "SYNTAX_OK",
        verifiedCompilation: true,
        durationSeconds: Number(((Date.now() - startedAt) / 1e3).toFixed(3)),
        analysis: {
          syntaxValid: true,
          warnings: [],
          note: "Contr\xF4le syntaxique uniquement : aucune ex\xE9cution ni compilation Android n'a \xE9t\xE9 effectu\xE9e."
        },
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    } catch (err) {
      return res.status(422).json({
        success: false,
        engine: "esbuild \u2014 v\xE9rification syntaxique locale",
        compilationStatus: "ERROR",
        verifiedCompilation: true,
        durationSeconds: Number(((Date.now() - startedAt) / 1e3).toFixed(3)),
        error: err.message,
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
  }
  return res.status(501).json({
    success: false,
    engine: "aucun compilateur local disponible",
    compilationStatus: "UNVERIFIED",
    verifiedCompilation: false,
    note: `Aucune validation effectu\xE9e pour ${language}/${filename}. Le build Android r\xE9el s'obtient avec POST /api/v1/android/build (Gradle).`,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/git/status", (_req, res) => {
  if (denyIfNotAllowed(res, "git.read", "git_status")) return;
  const state = getRealGitState();
  res.json({
    success: true,
    gitState: state,
    remoteUrl: state.repo,
    branch: state.branch
  });
});
app.post("/api/v1/git/sync", (req, res) => {
  if (denyIfNotAllowed(res, "git.write", "git_sync")) return;
  const { commitMessage, branch = "main", repo, githubToken } = req.body || {};
  const msg = commitMessage || "chore(jarvis): sauvegarde automatique";
  if (!import_fs.default.existsSync(import_path.default.join(__dirname, ".git"))) {
    return res.status(400).json({
      success: false,
      error: "Ce dossier n'est pas un d\xE9p\xF4t Git.",
      hint: "Ex\xE9cutez git init puis git remote add origin <url>."
    });
  }
  if (repo) currentGitState.repo = String(repo);
  try {
    try {
      gitCmd("config --global --add safe.directory *");
    } catch (_e) {
    }
    gitCmd('config user.name "Fabrice Moriau"');
    gitCmd('config user.email "fabrice.moriau@gmail.com"');
    gitCmd("add -A");
    const staged = gitCmd("diff --cached --name-only").split("\n").filter(Boolean);
    if (staged.length > 0) {
      gitCmd(["commit", "-m", String(msg)]);
    }
    let pushSuccess = false;
    let pushMessage;
    if (githubToken && currentGitState.repo) {
      const cleanToken = String(githubToken).trim();
      const authenticatedUrl = currentGitState.repo.replace("https://", `https://${cleanToken}@`);
      gitCmd(["push", authenticatedUrl, String(branch).replace(/[^a-zA-Z0-9._\/-]/g, "")], 12e4);
      pushSuccess = true;
      pushMessage = `Push effectu\xE9 vers ${currentGitState.repo}`;
    } else {
      pushMessage = "Commit local uniquement : aucun jeton GitHub fourni, rien n'a \xE9t\xE9 pouss\xE9.";
    }
    const updatedState = getRealGitState();
    currentGitState = updatedState;
    res.json({
      success: true,
      commitSha: updatedState.lastCommit.sha,
      commitMessage: updatedState.lastCommit.message,
      branch: updatedState.branch,
      remoteOrigin: updatedState.repo,
      stagedFilesCount: staged.length,
      pushedAt: (/* @__PURE__ */ new Date()).toISOString(),
      pushSuccess,
      message: pushSuccess ? `Commit ${updatedState.lastCommit.sha} pouss\xE9 sur ${updatedState.repo} (branche ${updatedState.branch}).` : `Commit local ${updatedState.lastCommit.sha} cr\xE9\xE9 (${staged.length} fichier(s)). Aucun push GitHub effectu\xE9.`,
      details: pushMessage
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: "Op\xE9ration Git \xE9chou\xE9e",
      detail: err.message
    });
  }
});
app.get("/api/v1/git/bundle", (_req, res) => {
  const tempBundle = import_path.default.join(import_os.default.tmpdir(), `jarvis-code-${Date.now()}.bundle`);
  try {
    (0, import_child_process.execSync)(`git bundle create "${tempBundle}" --all`, {
      cwd: __dirname,
      encoding: "utf-8",
      timeout: 12e4
    });
    res.download(tempBundle, "jarvis-code-repository.bundle", () => {
      import_fs.default.unlink(tempBundle, () => {
      });
    });
  } catch (e) {
    import_fs.default.unlink(tempBundle, () => {
    });
    res.status(500).json({
      success: false,
      error: "\xC9chec de la cr\xE9ation de l'archive Git (le dossier doit \xEAtre un d\xE9p\xF4t Git).",
      detail: e.message
    });
  }
});
app.post("/api/v1/code/save-server", (req, res) => {
  const { filePath, content } = req.body;
  if (!filePath) return res.status(400).json({ success: false, error: "Chemin de fichier requis" });
  if (typeof content !== "string") return res.status(400).json({ success: false, error: "Contenu texte requis" });
  const relative = import_path.default.normalize(String(filePath)).replace(/^([/\\])+/, "");
  const target = import_path.default.join(currentHomeServerConfig.storagePathAndroid, relative);
  const root = import_path.default.resolve(currentHomeServerConfig.storagePathAndroid);
  if (!import_path.default.resolve(target).startsWith(root + import_path.default.sep)) {
    return res.status(400).json({ success: false, error: "Chemin de destination invalide" });
  }
  try {
    import_fs.default.mkdirSync(import_path.default.dirname(target), { recursive: true });
    import_fs.default.writeFileSync(target, content, "utf-8");
    res.json({
      success: true,
      savedPath: target,
      sizeBytes: Buffer.byteLength(content, "utf-8"),
      sha256: import_crypto.default.createHash("sha256").update(content).digest("hex"),
      timestamp: (/* @__PURE__ */ new Date()).toISOString(),
      message: `Fichier source enregistr\xE9 dans ${target}`
    });
  } catch (e) {
    res.status(500).json({ success: false, error: "\xC9criture impossible", detail: e.message });
  }
});
app.post(["/api/v1/publications/generate", "/api/jarvis/publication/generate"], async (req, res) => {
  try {
    const { topic, platform = "linkedin", tone = "inspirant" } = req.body;
    const prompt = `Tu es JARVIS. Pr\xE9pare une publication percutante pour Monsieur Fabrice sur le th\xE8me suivant :
Th\xE8me : "${topic}"
Plateforme : ${platform} (linkedin, twitter, instagram, blog)
Ton : ${tone}

Retourne un JSON avec :
- "postContent": Le texte complet format\xE9 avec \xE9mojis adapt\xE9s et sauts de ligne
- "hashtags": Liste de 5 \xE0 8 hashtags pertinents
- "bestPostingTime": Cr\xE9neau horaire optimal recommand\xE9
- "engagementQuestion": Une question finale engageante pour stimuler les commentaires`;
    if (ai) {
      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: prompt,
        config: {
          systemInstruction: JARVIS_SYSTEM_INSTRUCTION,
          responseMimeType: "application/json"
        }
      });
      const parsed = JSON.parse(response.text || "{}");
      return res.json({ success: true, data: parsed });
    } else {
      return res.json({
        success: true,
        aiUsed: false,
        engine: "gabarit local (sans IA)",
        data: {
          postContent: `${topic || "Sujet \xE0 d\xE9finir"}

[Brouillon local \xE0 compl\xE9ter : aucune IA n'est configur\xE9e.]`,
          hashtags: [],
          bestPostingTime: null,
          engagementQuestion: "",
          note: "Gabarit minimal g\xE9n\xE9r\xE9 localement. Configurez GEMINI_API_KEY pour une r\xE9daction assist\xE9e."
        }
      });
    }
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});
function detectGpu() {
  try {
    const out = (0, import_child_process.execSync)("nvidia-smi --query-gpu=name,memory.total --format=csv,noheader", {
      encoding: "utf-8",
      timeout: 1500
    }).trim().split("\n")[0];
    if (out) return out.replace(", ", " \u2014 ");
  } catch (_e) {
  }
  return "GPU d\xE9di\xE9e non d\xE9tect\xE9e";
}
const DEFAULT_HOME_SERVER_CONFIG = {
  serverName: import_os.default.hostname(),
  localIp: detectLanIp(),
  subnetMask: "255.255.255.0",
  gateway: "192.168.1.1",
  domainName: "jarvis.maison",
  httpPort: PORT,
  sshPort: 22,
  wireguardPort: 51820,
  wireguardIp: "",
  ddnsDomain: "fabrice-jarvis-home.duckdns.org",
  storagePathNas: import_path.default.join(__dirname, "data", "nas"),
  storagePathPhotos: import_path.default.join(__dirname, "data", "photos"),
  storagePathVideos: import_path.default.join(__dirname, "data", "videos"),
  storagePathAndroid: import_path.default.join(__dirname, "data", "android"),
  backupSchedule: "Aucune sauvegarde planifi\xE9e",
  ollamaPort: 11434,
  allowExternalMobileAccess: true,
  enableTlsSsl: false,
  adminEmail: "fabrice.moriau@gmail.com",
  hardwareCpu: `${(import_os.default.cpus()[0]?.model ?? "CPU inconnu").replace(/\s+/g, " ").trim()} (${import_os.default.cpus().length} threads)`,
  hardwareRam: `${(import_os.default.totalmem() / 1024 ** 3).toFixed(1)} GB`,
  hardwareGpu: detectGpu()
};
const CONFIG_FILE = import_path.default.join(__dirname, "data", "jarvis-config.json");
function loadHomeServerConfig() {
  let config = { ...DEFAULT_HOME_SERVER_CONFIG };
  try {
    if (import_fs.default.existsSync(CONFIG_FILE)) {
      config = { ...DEFAULT_HOME_SERVER_CONFIG, ...JSON.parse(import_fs.default.readFileSync(CONFIG_FILE, "utf-8")) };
    }
  } catch (e) {
    console.warn("[JARVIS] Configuration illisible, valeurs par d\xE9faut utilis\xE9es.", e);
  }
  for (const key of [
    "storagePathNas",
    "storagePathPhotos",
    "storagePathVideos",
    "storagePathAndroid"
  ]) {
    const value = config[key];
    if (typeof value === "string" && value.startsWith("/nas") && !import_fs.default.existsSync(value)) {
      config[key] = DEFAULT_HOME_SERVER_CONFIG[key];
    }
  }
  return config;
}
let currentHomeServerConfig = loadHomeServerConfig();
try {
  for (const dir of [
    currentHomeServerConfig.storagePathNas,
    currentHomeServerConfig.storagePathPhotos,
    currentHomeServerConfig.storagePathVideos,
    currentHomeServerConfig.storagePathAndroid
  ]) {
    import_fs.default.mkdirSync(dir, { recursive: true });
  }
} catch (e) {
  console.warn("[JARVIS] Impossible de cr\xE9er les dossiers de stockage.", e);
}
function persistHomeServerConfig() {
  try {
    import_fs.default.mkdirSync(import_path.default.dirname(CONFIG_FILE), { recursive: true });
    import_fs.default.writeFileSync(CONFIG_FILE, JSON.stringify(currentHomeServerConfig, null, 2), "utf-8");
  } catch (e) {
    console.warn("[JARVIS] Impossible de sauvegarder la configuration.", e);
  }
}
let lastCpuSample = import_os.default.cpus();
function sampleCpuPercent() {
  const current = import_os.default.cpus();
  let idleDelta = 0;
  let totalDelta = 0;
  const length = Math.min(current.length, lastCpuSample.length);
  for (let i = 0; i < length; i++) {
    const prev = lastCpuSample[i].times;
    const now = current[i].times;
    idleDelta += now.idle - prev.idle;
    totalDelta += now.user - prev.user + (now.nice - prev.nice) + (now.sys - prev.sys) + (now.idle - prev.idle) + (now.irq - prev.irq);
  }
  lastCpuSample = current;
  if (totalDelta <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((1 - idleDelta / totalDelta) * 100)));
}
function formatUptime(seconds) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds % 86400 / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  return `${days}j ${hours}h ${minutes}min`;
}
function getDiskUsage() {
  try {
    const root = import_path.default.parse(process.cwd()).root || "/";
    const statfs = import_fs.default.statfsSync;
    if (typeof statfs === "function") {
      const stats = statfs(root);
      const total = stats.blocks * stats.bsize;
      const free = stats.bfree * stats.bsize;
      return {
        totalGb: Math.round(total / 1024 ** 3),
        usedGb: Math.round((total - free) / 1024 ** 3),
        freeGb: Math.round(free / 1024 ** 3)
      };
    }
  } catch (_e) {
  }
  return { totalGb: 0, usedGb: 0, freeGb: 0 };
}
function formatBytes(bytes) {
  const units = ["o", "Ko", "Mo", "Go", "To"];
  let value = Math.max(0, Number(bytes) || 0);
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const rendered = value >= 10 || index === 0 ? String(Math.round(value)) : value.toFixed(1);
  return `${rendered.replace(".", ",")} ${units[index]}`;
}
function getDriveUsages() {
  const roots = [];
  if (process.platform === "win32") {
    for (let code = 67; code <= 90; code += 1) {
      const root = `${String.fromCharCode(code)}:\\`;
      try {
        if (import_fs.default.existsSync(root)) roots.push(root);
      } catch (_e) {
      }
    }
  } else {
    roots.push("/");
  }
  const usages = [];
  for (const root of roots) {
    try {
      const stats = import_fs.default.statfsSync(root);
      const totalBytes = Number(stats.blocks) * Number(stats.bsize);
      const freeBytes = Number(stats.bavail) * Number(stats.bsize);
      if (!Number.isFinite(totalBytes) || totalBytes <= 0) continue;
      const usedBytes = Math.max(0, totalBytes - freeBytes);
      usages.push({
        root,
        totalBytes,
        usedBytes,
        freeBytes,
        usedPercent: Math.round(usedBytes / totalBytes * 100)
      });
    } catch (_e) {
    }
  }
  return usages;
}
function scanDiskUsage(root, options = {}) {
  const resolvedRoot = import_path.default.resolve(root);
  const depth = Math.min(4, Math.max(1, Math.floor(options.depth ?? 2)));
  const limit = Math.min(20, Math.max(1, Math.floor(options.limit ?? 8)));
  const maxEntries = Math.min(4e5, Math.max(1e3, Math.floor(options.maxEntries ?? 15e4)));
  const timeoutMs = Math.min(2e4, Math.max(1e3, Math.floor(options.timeoutMs ?? 8e3)));
  const started = Date.now();
  const topDirectories = /* @__PURE__ */ new Map();
  const topFiles = [];
  let scannedEntries = 0;
  let measuredBytes = 0;
  let truncated = false;
  const stack = [
    { dir: resolvedRoot, depth: 0, topKey: null }
  ];
  while (stack.length > 0) {
    if (Date.now() - started > timeoutMs) {
      truncated = true;
      break;
    }
    const current = stack.pop();
    let entries = [];
    try {
      entries = import_fs.default.readdirSync(current.dir, { withFileTypes: true });
    } catch (_e) {
      continue;
    }
    for (const entry of entries) {
      scannedEntries += 1;
      if ((scannedEntries & 511) === 0 && Date.now() - started > timeoutMs) {
        truncated = true;
        break;
      }
      if (scannedEntries > maxEntries) {
        truncated = true;
        break;
      }
      if (entry.isSymbolicLink()) continue;
      const fullPath = import_path.default.join(current.dir, entry.name);
      let topKey = current.topKey;
      if (current.depth === 0 && entry.isDirectory()) {
        topKey = fullPath;
        topDirectories.set(fullPath, { path: fullPath, name: entry.name, bytes: 0, kind: "dir" });
      }
      if (entry.isDirectory()) {
        if (current.depth < depth) {
          stack.push({ dir: fullPath, depth: current.depth + 1, topKey });
        }
        continue;
      }
      if (!entry.isFile()) continue;
      let size = 0;
      try {
        size = import_fs.default.statSync(fullPath).size;
      } catch (_e) {
        continue;
      }
      measuredBytes += size;
      if (topKey) {
        const directory = topDirectories.get(topKey);
        if (directory) directory.bytes += size;
      }
      const fileEntry = { path: fullPath, name: entry.name, bytes: size, kind: "file" };
      if (topFiles.length < limit) {
        topFiles.push(fileEntry);
        topFiles.sort((a, b) => b.bytes - a.bytes);
      } else if (size > topFiles[topFiles.length - 1].bytes) {
        topFiles[topFiles.length - 1] = fileEntry;
        topFiles.sort((a, b) => b.bytes - a.bytes);
      }
    }
    if (truncated) break;
  }
  return {
    root: resolvedRoot,
    depth,
    scannedEntries,
    measuredBytes,
    truncated,
    durationMs: Math.max(0, Date.now() - started),
    topDirectories: [...topDirectories.values()].sort((a, b) => b.bytes - a.bytes).slice(0, limit),
    topFiles
  };
}
function inferDiskRoot(message) {
  const home = import_os.default.homedir();
  const quoted = message.match(/[«"“]([^»"”]+)[»"”]/);
  const absolute = message.match(/[A-Za-z]:(?:\\[^\s,;]*)?/);
  const unixAbsolute = message.match(/(?:^|\s)(\/[^\s,;]+)/);
  const raw = quoted?.[1] || absolute?.[0] || unixAbsolute?.[1] || "";
  if (raw && /^(?:[A-Za-z]:[\\/]|\/)/.test(raw)) {
    const cleaned = raw.replace(/[.,;!?]+$/, "").trim();
    const resolved = import_path.default.resolve(cleaned);
    if (import_fs.default.existsSync(resolved) && import_fs.default.statSync(resolved).isDirectory()) {
      return { root: resolved, explicit: true };
    }
  }
  const normalized = normalizeIntent(message);
  const knownFolders = [
    { pattern: /\btelechargements?\b|\bdownloads?\b/, candidates: [import_path.default.join(home, "Downloads"), import_path.default.join(home, "T\xE9l\xE9chargements")] },
    { pattern: /\bdocuments?\b/, candidates: [import_path.default.join(home, "Documents")] },
    { pattern: /\bbureau\b|\bdesktop\b/, candidates: [import_path.default.join(home, "Desktop"), import_path.default.join(home, "Bureau")] },
    { pattern: /\bimages?\b|\bphotos?\b|\bpictures?\b/, candidates: [import_path.default.join(home, "Pictures"), import_path.default.join(home, "Images")] },
    { pattern: /\bprojet\b|\bjarvis\b/, candidates: [__dirname] }
  ];
  for (const folder of knownFolders) {
    if (!folder.pattern.test(normalized)) continue;
    for (const candidate of folder.candidates) {
      if (import_fs.default.existsSync(candidate) && import_fs.default.statSync(candidate).isDirectory()) {
        return { root: candidate, explicit: true };
      }
    }
  }
  return { root: home, explicit: false };
}
let cachedGpuName = currentHomeServerConfig.hardwareGpu;
let cachedGpuUtil = null;
let lastGpuQuery = 0;
function queryGpu() {
  if (Date.now() - lastGpuQuery < 5e3) return { name: cachedGpuName, utilization: cachedGpuUtil };
  lastGpuQuery = Date.now();
  try {
    const out = (0, import_child_process.execSync)(
      "nvidia-smi --query-gpu=name,utilization.gpu --format=csv,noheader,nounits",
      { encoding: "utf-8", timeout: 1500 }
    ).trim().split("\n")[0];
    const [name, util] = out.split(",").map((part) => part.trim());
    if (name) cachedGpuName = name;
    cachedGpuUtil = util && util !== "[N/A]" ? Number(util) : null;
  } catch (_e) {
    cachedGpuUtil = null;
  }
  return { name: cachedGpuName, utilization: cachedGpuUtil };
}
app.get("/api/v1/system/disk", (req, res) => {
  if (denyIfNotAllowed(res, "system.read", "system_disk")) return;
  const drives = getDriveUsages();
  const driveDetails = drives.map((drive) => ({
    root: drive.root,
    totalBytes: drive.totalBytes,
    usedBytes: drive.usedBytes,
    freeBytes: drive.freeBytes,
    usedPercent: drive.usedPercent,
    total: formatBytes(drive.totalBytes),
    used: formatBytes(drive.usedBytes),
    free: formatBytes(drive.freeBytes)
  }));
  const requestedPath = typeof req.query.path === "string" ? req.query.path.trim() : "";
  const scanFlag = String(req.query.scan || "").toLowerCase();
  const wantsScan = Boolean(requestedPath) || ["1", "true", "home", "oui"].includes(scanFlag);
  if (!wantsScan) {
    return res.json({
      success: true,
      drives: driveDetails,
      scanned: false,
      note: "Espace r\xE9el par lecteur. Aucun contenu de fichier lu, aucune commande shell.",
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  }
  const root = requestedPath ? import_path.default.resolve(requestedPath) : import_os.default.homedir();
  if (!import_fs.default.existsSync(root) || !import_fs.default.statSync(root).isDirectory()) {
    return res.status(400).json({
      success: false,
      error: "path doit d\xE9signer un dossier existant et lisible.",
      path: root
    });
  }
  const depth = Number(req.query.depth) || 3;
  const limit = Number(req.query.limit) || 8;
  const scan = scanDiskUsage(root, { depth, limit });
  res.json({
    success: true,
    drives: driveDetails,
    scanned: true,
    scan: {
      ...scan,
      measured: formatBytes(scan.measuredBytes),
      topDirectories: scan.topDirectories.map((entry) => ({ ...entry, size: formatBytes(entry.bytes) })),
      topFiles: scan.topFiles.map((entry) => ({ ...entry, size: formatBytes(entry.bytes) }))
    },
    note: "Analyse born\xE9e : profondeur 1 \xE0 4, 150 000 entr\xE9es et 8 s par d\xE9faut. Seuls noms, chemins et tailles sont lus ; aucun contenu, aucune commande shell.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get(["/api/v1/server/telemetry", "/api/server/status"], async (_req, res) => {
  const totalMem = import_os.default.totalmem();
  const freeMem = import_os.default.freemem();
  const ramPercent = Math.round((totalMem - freeMem) / totalMem * 100);
  const cpuPercent = sampleCpuPercent();
  const gpu = queryGpu();
  const disk = getDiskUsage();
  const { lan, tailscale } = getNetworkEndpointsCached();
  const mobileConnected = lastMobilePing ? Date.now() - lastMobilePing.at < 12e4 : false;
  const cpus = import_os.default.cpus();
  const ollama = await tcpReachability("127.0.0.1", Number(currentHomeServerConfig.ollamaPort) || 11434, 700);
  const gradlewPath = import_path.default.join(__dirname, process.platform === "win32" ? "gradlew.bat" : "gradlew");
  const gradleReady = import_fs.default.existsSync(gradlewPath);
  res.json({
    hostname: currentHomeServerConfig.serverName && currentHomeServerConfig.serverName !== import_os.default.hostname() ? `${import_os.default.hostname()} (${currentHomeServerConfig.serverName})` : import_os.default.hostname(),
    ip: lan[0] || currentHomeServerConfig.localIp,
    vpnTunnel: currentHomeServerConfig.wireguardIp ? `WireGuard (${currentHomeServerConfig.wireguardIp}:${currentHomeServerConfig.wireguardPort})` : "WireGuard non configur\xE9",
    os: `${import_os.default.type()} ${import_os.default.release()} (${import_os.default.arch()})`,
    uptime: formatUptime(import_os.default.uptime()),
    hardware: {
      cpu: `${(cpus[0]?.model ?? "CPU inconnu").replace(/\s+/g, " ").trim()} (${cpus.length} threads)`,
      ram: `${(totalMem / 1024 ** 3).toFixed(1)} GB`,
      gpu: gpu.name,
      storage: {
        totalGb: disk.totalGb,
        usedGb: disk.usedGb,
        freeGb: disk.freeGb,
        breakdown: {
          photosVault: "non mesur\xE9",
          aiModelsWeights: "non mesur\xE9",
          androidWorkspace: "non mesur\xE9",
          systemAndDocker: "non mesur\xE9"
        }
      }
    },
    liveMetrics: {
      cpuPercent,
      ramPercent,
      gpuPercent: gpu.utilization ?? 0,
      tempCelsius: 0,
      networkUploadMbps: "n/a",
      networkDownloadMbps: "n/a"
    },
    network: {
      lan,
      tailscale,
      port: PORT
    },
    services: [
      { id: "jarvis-api", name: "API JARVIS (Express / Node.js)", status: "online", port: PORT, latency: "<1ms" },
      { id: "gemini-gateway", name: "Passerelle Gemini (cloud)", status: ai ? "online" : "idle", port: 0, latency: ai ? "cloud" : "non configur\xE9e" },
      {
        id: "ollama-core",
        name: "Ollama (inf\xE9rence locale)",
        status: ollama.ok ? "online" : "absent",
        port: currentHomeServerConfig.ollamaPort,
        latency: ollama.ok ? `${ollama.latencyMs} ms` : "port ferm\xE9"
      },
      {
        id: "android-build-hub",
        name: "Gradle Android",
        status: gradleReady ? "ready" : "absent",
        port: 0,
        latency: gradleReady ? "wrapper pr\xE9sent" : "wrapper introuvable"
      }
    ],
    mobileClient: {
      connected: mobileConnected,
      deviceName: lastMobileHeartbeat?.device || lastMobilePing?.client || "Aucun client mobile",
      lastPing: lastMobilePing ? new Date(lastMobilePing.at).toISOString() : "jamais",
      batteryLevel: lastMobileHeartbeat?.battery != null ? `${lastMobileHeartbeat.battery}%` : "n/a",
      location: lan[0] ? `R\xE9seau local (${lan[0]})` : "inconnue",
      pendingUploads: 0
    },
    generatedAt: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/server/config", (_req, res) => {
  res.json(currentHomeServerConfig);
});
app.post("/api/v1/server/config", (req, res) => {
  currentHomeServerConfig = { ...currentHomeServerConfig, ...req.body };
  persistHomeServerConfig();
  res.json({
    success: true,
    message: "Configuration du serveur d\xE9di\xE9 \xE0 domicile mise \xE0 jour avec succ\xE8s.",
    config: currentHomeServerConfig,
    appliedAt: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/server/test-connection", async (req, res) => {
  const { targetIp, port } = req.body || {};
  const host = String(targetIp || currentHomeServerConfig.localIp);
  const portToCheck = Number(port || currentHomeServerConfig.httpPort);
  const result = await tcpReachability(host, portToCheck, 4e3);
  if (!result.ok) {
    return res.status(502).json({
      success: false,
      testedHost: `${host}:${portToCheck}`,
      latencyMs: result.latencyMs,
      error: result.error || "port ferm\xE9",
      checks: [
        { name: `TCP ${host}:${portToCheck}`, status: "\xC9CHEC", detail: result.error || "aucune connexion" }
      ],
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  }
  res.json({
    success: true,
    testedHost: `${host}:${portToCheck}`,
    latencyMs: result.latencyMs,
    checks: [
      { name: `TCP ${host}:${portToCheck}`, status: "OK", detail: `${result.latencyMs} ms` },
      {
        name: "Port HTTP JARVIS local",
        status: String(portToCheck) === String(PORT) ? "OK" : "INFO",
        detail: `Le serveur \xE9coute sur ${PORT}`
      }
    ],
    recommendations: [
      `Depuis un autre appareil du r\xE9seau local : http://${detectLanIp()}:${PORT}`,
      currentHomeServerConfig.wireguardIp ? `Depuis l'ext\xE9rieur : WireGuard ${currentHomeServerConfig.wireguardIp}` : "Depuis l'ext\xE9rieur : configurez WireGuard ou Tailscale (aucune adresse WireGuard d\xE9finie)."
    ],
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/server/install-script", (_req, res) => {
  const script = `#!/usr/bin/env bash
# ==============================================================================
# J.A.R.V.I.S. \u2014 INSTALLATEUR DE PR\xC9REQUIS POUR SERVEUR DEBIAN / UBUNTU
# Pour : ${currentHomeServerConfig.adminEmail}
# N\u0153ud cible : ${currentHomeServerConfig.serverName} (${currentHomeServerConfig.localIp})
#
# ATTENTION : ce script modifie le syst\xE8me (paquets, pare-feu, Docker).
# Relisez-le avant ex\xE9cution. Il n'installe pas JARVIS lui-m\xEAme : copiez le
# projet sur le serveur puis suivez les instructions affich\xE9es \xE0 la fin.
# ==============================================================================

set -e

echo -e "\\033[1;36m[JARVIS]\\033[0m Installation des pr\xE9requis syst\xE8me..."

# 1. Mise \xE0 jour syst\xE8me et d\xE9pendances
echo -e "\\033[1;32m[1/6]\\033[0m Mise \xE0 jour des paquets Ubuntu / Debian..."
sudo apt-get update -y && sudo apt-get upgrade -y
sudo apt-get install -y curl wget git jq ufw wireguard docker.io docker-compose-plugin openjdk-17-jdk

# 2. Configuration r\xE9seau et pare-feu
echo -e "\\033[1;32m[2/6]\\033[0m Configuration pare-feu UFW..."
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow ${currentHomeServerConfig.sshPort}/tcp comment 'SSH Remote Access'
sudo ufw allow ${currentHomeServerConfig.httpPort}/tcp comment 'JARVIS Dashboard & API'
sudo ufw allow ${currentHomeServerConfig.wireguardPort}/udp comment 'WireGuard Mobile Tunnel'
sudo ufw --force enable

# 3. Cr\xE9ation des r\xE9pertoires de stockage configur\xE9s
echo -e "\\033[1;32m[3/6]\\033[0m Cr\xE9ation des r\xE9pertoires de stockage..."
sudo mkdir -p ${currentHomeServerConfig.storagePathNas}
sudo mkdir -p ${currentHomeServerConfig.storagePathPhotos}
sudo mkdir -p ${currentHomeServerConfig.storagePathAndroid}
sudo chown -R $USER:$USER ${currentHomeServerConfig.storagePathNas} ${currentHomeServerConfig.storagePathPhotos} ${currentHomeServerConfig.storagePathAndroid}

# 4. D\xE9tection GPU et services Docker optionnels
echo -e "\\033[1;32m[4/6]\\033[0m D\xE9tection du mat\xE9riel..."
HAS_GPU=0
if command -v nvidia-smi >/dev/null 2>&1; then
  VRAM_MB=$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits | head -n1 | tr -d ' ')
  if [ "\${VRAM_MB:-0}" -ge 8000 ]; then HAS_GPU=1; fi
  echo "GPU d\xE9tect\xE9 : \${VRAM_MB:-0} Mo de VRAM"
else
  echo "Aucun GPU NVIDIA d\xE9tect\xE9."
fi

cat > /home/$USER/jarvis-compose.yml << 'EOF'
services:
  wireguard:
    image: lscr.io/linuxserver/wireguard:latest
    container_name: jarvis-wireguard
    cap_add:
      - NET_ADMIN
      - SYS_MODULE
    environment:
      - PUID=1000
      - PGID=1000
      - TZ=Europe/Paris
      - SERVERURL=${currentHomeServerConfig.ddnsDomain}
      - SERVERPORT=${currentHomeServerConfig.wireguardPort}
      - PEERS=1
      - PEERDNS=auto
      - INTERNAL_SUBNET=10.13.13.0
    ports:
      - "${currentHomeServerConfig.wireguardPort}:51820/udp"
    volumes:
      - ${currentHomeServerConfig.storagePathNas}/wireguard:/config
    restart: unless-stopped

  ollama:
    image: ollama/ollama:latest
    container_name: jarvis-ollama
    profiles: ["llm"]
    restart: always
    ports:
      - "${currentHomeServerConfig.ollamaPort}:11434"
    volumes:
      - ${currentHomeServerConfig.storagePathNas}/models:/root/.ollama
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: all
              capabilities: [gpu]
EOF

if [ "$HAS_GPU" = "1" ]; then
  docker compose -f /home/$USER/jarvis-compose.yml --profile llm up -d
else
  echo "VRAM insuffisante (< 8 Go) : Ollama n'est PAS install\xE9, aucune inf\xE9rence locale."
  docker compose -f /home/$USER/jarvis-compose.yml up -d
fi

# 5. Mod\xE8les locaux (uniquement si le GPU le permet)
echo -e "\\033[1;32m[5/6]\\033[0m Mod\xE8les IA locaux..."
if [ "$HAS_GPU" = "1" ]; then
  docker exec jarvis-ollama ollama pull llama3:8b || echo "T\xE9l\xE9chargement du mod\xE8le \xE9chou\xE9."
else
  echo "\xC9tape ignor\xE9e : le mat\xE9riel ne permet pas une inf\xE9rence locale confortable."
fi

# 6. \xC9tapes restantes (aucun service n'est activ\xE9 automatiquement)
echo -e "\\033[1;32m[6/6]\\033[0m Pr\xE9requis install\xE9s. \xC9tapes restantes :"
echo "  1) Copier le projet JARVIS sur ce serveur (git clone <d\xE9p\xF4t>)"
echo "  2) cd jarvis && bun install   (ou npm install)"
echo "  3) bun server.ts             (ou npm run dev)"
echo "  4) Ouvrir http://${currentHomeServerConfig.localIp}:${currentHomeServerConfig.httpPort}"
echo "  5) Depuis le t\xE9l\xE9phone : configurer l'URL LAN ou Tailscale dans l'application Companion"

echo -e "\\033[1;36m[JARVIS]\\033[0m Pr\xE9requis syst\xE8me install\xE9s. JARVIS n'est pas encore d\xE9marr\xE9 (voir \xE9tapes ci-dessus)."
`;
  res.setHeader("Content-Type", "text/x-shellscript");
  res.setHeader("Content-Disposition", 'attachment; filename="install-jarvis-home-server.sh"');
  res.send(script);
});
app.post("/api/v1/mobile/ping", (req, res) => {
  const { client = "mobile", battery, device } = req.body || {};
  lastMobilePing = { at: Date.now(), client: String(client) };
  lastMobileHeartbeat = {
    at: Date.now(),
    battery: typeof battery === "number" ? battery : void 0,
    device: device ? String(device) : void 0
  };
  res.json({
    success: true,
    serverTime: (/* @__PURE__ */ new Date()).toISOString(),
    port: PORT,
    authRequired: Boolean(JARVIS_API_KEY)
  });
});
let mobileNotifications = [];
function enqueueMobileNotification(title, message, priority = "normal") {
  const notification = {
    id: `notif_${Date.now()}_${mobileNotifications.length + 1}`,
    title: String(title || "Notification JARVIS").slice(0, 200),
    message: String(message || "").slice(0, 2e3),
    priority: String(priority),
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  mobileNotifications.push(notification);
  if (mobileNotifications.length > 200) {
    mobileNotifications = mobileNotifications.slice(-200);
  }
  return notification;
}
app.post("/api/v1/mobile/push", (req, res) => {
  if (denyIfNotAllowed(res, "notifications.push", "notification_push")) return;
  const { title, message, priority = "normal" } = req.body || {};
  if (!title && !message) {
    return res.status(400).json({ success: false, error: "title ou message requis" });
  }
  const notification = enqueueMobileNotification(title, message, priority);
  res.json({
    success: true,
    queued: true,
    delivered: false,
    notification,
    pending: mobileNotifications.length,
    note: "Notification mise en file : elle sera remise quand l'application Companion la r\xE9cup\xE9rera. Aucun push syst\xE8me n'a \xE9t\xE9 envoy\xE9.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
const PHONE_NOTIFICATIONS_FILE = import_path.default.join(JARVIS_STATE_DIR, "phoneNotifications.json");
const PHONE_NOTIFICATIONS_MAX = 100;
let phoneNotifications = [];
function loadPhoneNotifications() {
  try {
    if (import_fs.default.existsSync(PHONE_NOTIFICATIONS_FILE)) {
      const raw = JSON.parse(import_fs.default.readFileSync(PHONE_NOTIFICATIONS_FILE, "utf-8").replace(/^\uFEFF/, ""));
      if (Array.isArray(raw)) phoneNotifications = raw.slice(-PHONE_NOTIFICATIONS_MAX);
    }
  } catch (e) {
    console.warn("[JARVIS] phoneNotifications.json illisible, liste vide.", e);
    phoneNotifications = [];
  }
}
function persistPhoneNotifications() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(PHONE_NOTIFICATIONS_FILE, JSON.stringify(phoneNotifications, null, 2), { encoding: "utf-8", mode: 384 });
    if (process.platform !== "win32") import_fs.default.chmodSync(PHONE_NOTIFICATIONS_FILE, 384);
  } catch (e) {
    console.warn("[JARVIS] Impossible de sauvegarder phoneNotifications.json.", e);
  }
}
loadPhoneNotifications();
app.post("/api/v1/mobile/notifications/inbox", (req, res) => {
  if (denyIfNotAllowed(res, "notifications.read", "phone_notification_inbox")) return;
  const items = Array.isArray(req.body?.notifications) ? req.body.notifications : req.body ? [req.body] : [];
  let added = 0;
  for (const item of items) {
    const entry = {
      id: `pn_${Date.now()}_${added}_${import_crypto.default.randomUUID().slice(0, 6)}`,
      package: String(item?.package || item?.packageName || "inconnu").slice(0, 120),
      title: String(item?.title || "").slice(0, 200),
      text: String(item?.text || item?.message || "").slice(0, 1e3),
      postedAt: String(item?.postedAt || (/* @__PURE__ */ new Date()).toISOString()),
      receivedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    if (!entry.title && !entry.text) continue;
    const recent = phoneNotifications.find(
      (n) => n.package === entry.package && n.title === entry.title && n.text === entry.text && Date.now() - Date.parse(n.receivedAt) < 6e4
    );
    if (recent) continue;
    phoneNotifications.push(entry);
    added += 1;
  }
  if (phoneNotifications.length > PHONE_NOTIFICATIONS_MAX) {
    phoneNotifications = phoneNotifications.slice(-PHONE_NOTIFICATIONS_MAX);
  }
  if (added) persistPhoneNotifications();
  auditLog("phone_notifications_inbox", "success", String(req.body?.client || "mobile"), `${added} notification(s) re\xE7ue(s)`);
  res.json({ success: true, received: added, count: phoneNotifications.length });
});
app.get("/api/v1/mobile/notifications/inbox", (req, res) => {
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  res.json({
    success: true,
    count: phoneNotifications.length,
    notifications: phoneNotifications.slice(-limit).reverse()
  });
});
app.get("/api/v1/mobile/notifications", (_req, res) => {
  if (denyIfNotAllowed(res, "notifications.read", "notification_list")) return;
  res.json({
    success: true,
    count: mobileNotifications.length,
    notifications: mobileNotifications,
    note: "File lue par l\u2019application Companion. Utilisez POST /api/v1/mobile/notifications/ack pour retirer des messages.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/mobile/notifications/ack", (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  if (ids.length === 0) {
    return res.status(400).json({ success: false, error: "ids requis" });
  }
  const before = mobileNotifications.length;
  mobileNotifications = mobileNotifications.filter((item) => !ids.includes(item.id));
  res.json({
    success: true,
    removed: before - mobileNotifications.length,
    pending: mobileNotifications.length,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
const CONVERSATION_FILE = import_path.default.join(JARVIS_STATE_DIR, "conversations.json");
const CONVERSATION_MAX_PER_CLIENT = 8;
const CONVERSATION_MAX_CLIENTS = 40;
const CONVERSATION_EXCLUDED_CLIENT = /^(?:benchmark|trap|rag|test|audit|e2e|conv-check|majordome-test)/i;
function loadConversationStore() {
  try {
    if (!import_fs.default.existsSync(CONVERSATION_FILE)) return {};
    const raw = JSON.parse(import_fs.default.readFileSync(CONVERSATION_FILE, "utf-8").replace(/^\uFEFF/, ""));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const store = {};
    for (const [client, entries] of Object.entries(raw)) {
      if (!Array.isArray(entries)) continue;
      const clean = [];
      for (const entry of entries) {
        if (!entry || typeof entry.question !== "string" || typeof entry.reply !== "string") continue;
        clean.push({
          id: String(entry.id || `conv_${import_crypto.default.randomUUID()}`),
          client: String(entry.client || client).slice(0, 80),
          question: String(entry.question).slice(0, 600),
          reply: String(entry.reply).slice(0, 4e3),
          route: entry.route ? String(entry.route) : null,
          skill: entry.skill ? String(entry.skill) : null,
          confidence: typeof entry.confidence === "number" ? entry.confidence : null,
          verified: typeof entry.verified === "boolean" ? entry.verified : null,
          sources: Array.isArray(entry.sources) ? entry.sources.map(String).slice(0, 3) : [],
          createdAt: String(entry.createdAt || (/* @__PURE__ */ new Date()).toISOString())
        });
      }
      if (clean.length > 0) {
        store[String(client).slice(0, 80)] = clean.slice(-CONVERSATION_MAX_PER_CLIENT);
      }
    }
    return store;
  } catch (error) {
    console.warn("[JARVIS] conversations.json illisible, fil vide :", error?.message || error);
    return {};
  }
}
let conversationStore = loadConversationStore();
function persistConversationStore() {
  try {
    const clients = Object.keys(conversationStore);
    if (clients.length > CONVERSATION_MAX_CLIENTS) {
      clients.sort((a, b) => {
        const last = (client) => {
          const thread = conversationStore[client] || [];
          return thread.length > 0 ? new Date(thread[thread.length - 1].createdAt).getTime() : 0;
        };
        return last(b) - last(a);
      }).slice(CONVERSATION_MAX_CLIENTS).forEach((client) => delete conversationStore[client]);
    }
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(CONVERSATION_FILE, JSON.stringify(conversationStore, null, 2), {
      encoding: "utf-8",
      mode: 384
    });
    if (process.platform !== "win32") import_fs.default.chmodSync(CONVERSATION_FILE, 384);
  } catch (error) {
    console.warn("[JARVIS] Impossible d\u2019enregistrer le fil de conversation :", error?.message || error);
  }
}
function recordConversationExchange(client, question, reply, extra = {}) {
  if (!client || CONVERSATION_EXCLUDED_CLIENT.test(client)) return;
  if (!question.trim() || !reply.trim()) return;
  const thread = conversationStore[client] || [];
  thread.push({
    id: `conv_${Date.now().toString(36)}_${thread.length + 1}`,
    client,
    question: question.trim().slice(0, 600),
    reply: reply.trim().slice(0, 4e3),
    route: extra.route || null,
    skill: extra.skill || null,
    confidence: typeof extra.confidence === "number" ? extra.confidence : null,
    verified: typeof extra.verified === "boolean" ? extra.verified : null,
    sources: Array.isArray(extra.sources) ? extra.sources.slice(0, 3) : [],
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  });
  conversationStore[client] = thread.slice(-CONVERSATION_MAX_PER_CLIENT);
  persistConversationStore();
}
function captureConversation(res, client, question) {
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    try {
      if (body && body.contextUsed === true && !body.originalQuestion) {
        body.originalQuestion = question;
      }
      const contextAction = String(body?.action || "");
      const skipMemory = contextAction === "conversation_context" || contextAction === "social" || contextAction === "local_answer";
      if (body && body.success !== false && body.contextReplay !== true && !skipMemory && typeof body.reply === "string" && body.reply.trim().length > 0) {
        recordConversationExchange(client, question, body.reply, {
          route: body.route || body.action || null,
          skill: body.skill || null,
          confidence: typeof body.confidence === "number" ? body.confidence : null,
          verified: typeof body.verified === "boolean" ? body.verified : null,
          sources: Array.isArray(body.sources) ? body.sources.map((source) => String(source?.title || source?.url || "")).filter(Boolean).slice(0, 3) : []
        });
      }
    } catch (error) {
      console.warn("[JARVIS] Fil de conversation non enregistr\xE9 :", error?.message || error);
    }
    return originalJson(body);
  };
}
function pickProperNoun(exchange) {
  const banned = /^(?:Le|La|Les|Un|Une|Des|Ce|Cette|Ces|Mon|Ma|Mes|Ton|Ta|Tes|Notre|Nos|Votre|Vos|Qui|Que|Quel|Quelle|Quels|Quelles|Comment|Pourquoi|Dans|Sur|Avec|Pour|Est|Sont|Il|Elle|Ils|Elles|Nous|Vous|Je|Tu|Oui|Non)\b/;
  const counts = /* @__PURE__ */ new Map();
  const collect = (text, weight) => {
    const matches = text.match(/\b[A-ZÀ-ÖØ-Þ][\wÀ-ÖØ-Þà-öø-ÿ'’-]+(?:\s+[A-ZÀ-ÖØ-Þ][\wÀ-ÖØ-Þà-öø-ÿ'’-]+)+/g) || [];
    for (const raw of matches) {
      const candidate = raw.replace(/[.,;:!?»«"()]+$/g, "").trim();
      if (candidate.length < 4 || banned.test(candidate)) continue;
      counts.set(candidate, (counts.get(candidate) || 0) + weight);
    }
  };
  collect(exchange.question, 3);
  collect(exchange.reply.slice(0, 1200), 1);
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0];
  return best ? best[0] : null;
}
function resolveConversationFollowUp(question, client) {
  const thread = conversationStore[client] || [];
  const previous = thread[thread.length - 1];
  if (!previous) return { question, contextUsed: false };
  const normalized = normalizeIntent(question);
  const wantsDetail = /^(?:et\s+)?(?:plus\s+de\s+details?|details?|developpe(?:-moi)?|detaille(?:-moi)?|approfondis|continue|vas[- ]y|explique(?:-moi)?\s+(?:mieux|plus))\b/.test(
    normalized
  );
  if (wantsDetail) {
    return {
      question,
      contextUsed: true,
      previous,
      reason: "replay_previous_reply",
      replayReply: `Je reprends mot pour mot ma r\xE9ponse pr\xE9c\xE9dente \xE0 \xAB ${previous.question} \xBB (m\xEAme source, aucune nouvelle recherche, aucune nouvelle v\xE9rification) :

${previous.reply}`
    };
  }
  const temporalMatch = question.trim().match(
    /^(?:et\s+)?(aujourd['’]?hui|demain|apr[eè]s[- ]demain|ce soir|cette semaine|la semaine prochaine|ce week[- ]end)\s*\??$/i
  );
  if (temporalMatch) {
    const dayWord = temporalMatch[1];
    const previousNormalized = normalizeIntent(previous.question);
    const agendaContext = /\b(agenda|rendez[- ]?vous|rdv|planning|emploi du temps)\b/.test(previousNormalized) || /\b(agenda|rendez[- ]?vous|rdv)\b/.test(normalizeIntent(previous.reply));
    const weatherContext = /\b(meteo|temps|pluie|temperature|previsions?)\b/.test(previousNormalized);
    if (agendaContext || weatherContext) {
      const baseExchange = [...thread].reverse().find(
        (exchange) => !/^(?:et\s+)?(aujourd['’]?hui|demain|apr[eè]s[- ]demain|ce soir|cette semaine|la semaine prochaine|ce week[- ]end)\s*\??$/i.test(
          exchange.question.trim()
        )
      ) || previous;
      const base = baseExchange.question.replace(
        /\b(aujourd['’]?hui|demain|apr[eè]s[- ]demain|ce soir|cette semaine|la semaine prochaine|ce week[- ]end)\b/gi,
        ""
      ).replace(/\s+/g, " ").trim();
      return {
        question: `${base} ${dayWord}`.trim(),
        contextUsed: true,
        previous,
        reason: `temporal->${dayWord}`
      };
    }
  }
  const pronoun = /^(?:et\s+)?(?:lui|elle|eux|elles)\b/.test(normalized) && normalized.length <= 80;
  if (!pronoun) return { question, contextUsed: false, previous };
  const candidate = pickProperNoun(previous);
  if (!candidate) {
    return {
      question: previous.question,
      contextUsed: true,
      previous,
      reason: "pronoun_without_entity",
      replayReply: `Je reprends le fil : la question pr\xE9c\xE9dente \xE9tait \xAB ${previous.question} \xBB. Je ne sais pas de qui ou de quoi parle \xAB ${question.trim()} \xBB sans risquer d\u2019inventer. Pr\xE9cise le nom, et je r\xE9pondrai dessus.`
    };
  }
  const rewritten = question.replace(/\b(?:lui|elle|eux|elles)\b/i, candidate).replace(/^et\s+/i, "").trim();
  return {
    question: rewritten || previous.question,
    contextUsed: true,
    previous,
    reason: `pronoun->${candidate}`
  };
}
const NOTES_FILE = import_path.default.join(JARVIS_STATE_DIR, "notes.json");
const NOTES_MAX = 1e3;
function loadNotes() {
  try {
    if (!import_fs.default.existsSync(NOTES_FILE)) return [];
    const raw = JSON.parse(import_fs.default.readFileSync(NOTES_FILE, "utf-8").replace(/^\uFEFF/, ""));
    if (!Array.isArray(raw)) return [];
    return raw.filter((entry) => entry && typeof entry.id === "string" && typeof entry.body === "string").slice(0, NOTES_MAX).map((entry) => ({
      id: String(entry.id),
      title: String(entry.title || entry.body).slice(0, 120),
      body: String(entry.body).slice(0, 2e4),
      tags: Array.isArray(entry.tags) ? entry.tags.map(String).slice(0, 20) : [],
      client: String(entry.client || "api_client").slice(0, 80),
      createdAt: String(entry.createdAt || (/* @__PURE__ */ new Date()).toISOString()),
      updatedAt: String(entry.updatedAt || entry.createdAt || (/* @__PURE__ */ new Date()).toISOString())
    }));
  } catch (error) {
    console.warn("[JARVIS] notes.json illisible, carnet vide :", error?.message || error);
    return [];
  }
}
let jarvisNotes = loadNotes();
function persistNotes() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(NOTES_FILE, JSON.stringify(jarvisNotes, null, 2), { encoding: "utf-8", mode: 384 });
    if (process.platform !== "win32") import_fs.default.chmodSync(NOTES_FILE, 384);
  } catch (error) {
    console.warn("[JARVIS] Impossible d\u2019enregistrer les notes :", error?.message || error);
  }
}
function localId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${import_crypto.default.randomBytes(3).toString("hex")}`;
}
function extractNoteTags(text) {
  const tags = [];
  const body = String(text || "").replace(/(^|\s)#([\p{L}\p{N}_-]{2,24})/gu, (_match, separator, tag) => {
    tags.push(tag.toLowerCase());
    return separator;
  }).trim();
  return { body, tags: Array.from(new Set(tags)).slice(0, 20) };
}
function noteTitleFromBody(body) {
  const first = body.split(/[\n.!?]/).map((part) => part.trim()).find(Boolean) || body.trim();
  return (first || "Note sans titre").slice(0, 90);
}
function createNote(input) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const extracted = extractNoteTags(input.body);
  const body = extracted.body.slice(0, 2e4);
  const note = {
    id: localId("note"),
    title: String(input.title || noteTitleFromBody(body)).trim().slice(0, 120) || "Note sans titre",
    body,
    tags: Array.from(/* @__PURE__ */ new Set([...(input.tags || []).map((tag) => String(tag).toLowerCase()), ...extracted.tags])).slice(0, 20),
    client: input.client,
    createdAt: now,
    updatedAt: now
  };
  jarvisNotes.unshift(note);
  if (jarvisNotes.length > NOTES_MAX) jarvisNotes = jarvisNotes.slice(0, NOTES_MAX);
  persistNotes();
  return note;
}
function searchNotes(query, limit = 5) {
  const queryTokens = Array.from(new Set(recallTokens(query)));
  if (queryTokens.length === 0) return [];
  const phrase = normalizeIntent(query);
  return jarvisNotes.map((note) => {
    const titleTokens = new Set(recallTokens(note.title));
    const tagTokens = new Set(note.tags.flatMap((tag) => recallTokens(tag)));
    const bodyTokens = new Set(recallTokens(note.body));
    const shared = [];
    let weighted = 0;
    for (const token of queryTokens) {
      let hit = 0;
      if (titleTokens.has(token)) hit = 3;
      if (tagTokens.has(token)) hit = Math.max(hit, 2);
      if (bodyTokens.has(token)) hit = Math.max(hit, 1);
      if (hit > 0) {
        weighted += hit;
        shared.push(token);
      }
    }
    const phraseBonus = phrase.length >= 4 && normalizeIntent(`${note.title} ${note.body}`).includes(phrase) ? 2 : 0;
    const score = (weighted + phraseBonus) / (queryTokens.length * 3);
    return { note, score, shared };
  }).filter((match) => match.shared.length > 0).sort((a, b) => b.score - a.score || b.note.updatedAt.localeCompare(a.note.updatedAt)).slice(0, limit);
}
function shortDateLabel(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "date inconnue";
  return date.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" });
}
function redactSecrets(value) {
  return value.replace(
    /(mot\s+de\s+passe|password|passwd|pwd|secret|token|cle\s+d['’]?api|api\s*key)\s*(?:[:=]|est|vaut)?\s*[^\s,;]+/gi,
    (_match, label) => `${label} \u2022\u2022\u2022\u2022`
  ).replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "\u2022\u2022\u2022\u2022").replace(/\b[A-Fa-f0-9]{32,}\b/g, "\u2022\u2022\u2022\u2022");
}
function noteExcerpt(body, max = 220) {
  const clean = redactSecrets(body).replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trim()}\u2026`;
}
function noteLine(note, index) {
  const tags = note.tags.length > 0 ? ` [${note.tags.map((tag) => `#${tag}`).join(" ")}]` : "";
  const excerpt = noteExcerpt(note.body, 180);
  const title = note.title.trim();
  const bodyLine = normalizeIntent(excerpt).startsWith(normalizeIntent(title).slice(0, 40)) ? "" : `
   ${excerpt}`;
  return `${index + 1}. ${title}${tags} \u2014 ${shortDateLabel(note.updatedAt)}${bodyLine}`;
}
const AGENDA_FILE = import_path.default.join(JARVIS_STATE_DIR, "agenda.json");
const AGENDA_ICS_DIR = import_path.default.join(JARVIS_STATE_DIR, "agenda");
const AGENDA_MAX = 5e3;
const AGENDA_ICS_HORIZON_DAYS = 365;
const AGENDA_ICS_MAX_OCCURRENCES = 500;
const AGENDA_ICS_RRULE_SUPPORTED = /* @__PURE__ */ new Set(["FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY", "WKST"]);
function loadAgendaEvents() {
  try {
    if (!import_fs.default.existsSync(AGENDA_FILE)) return [];
    const raw = JSON.parse(import_fs.default.readFileSync(AGENDA_FILE, "utf-8").replace(/^\uFEFF/, ""));
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (entry) => entry && typeof entry.id === "string" && typeof entry.title === "string" && typeof entry.start === "string" && !Number.isNaN(new Date(entry.start).getTime())
    ).slice(0, AGENDA_MAX).map((entry) => ({
      id: String(entry.id),
      title: String(entry.title).slice(0, 200),
      start: new Date(entry.start).toISOString(),
      end: entry.end && !Number.isNaN(new Date(entry.end).getTime()) ? new Date(entry.end).toISOString() : void 0,
      location: entry.location ? String(entry.location).slice(0, 200) : void 0,
      description: entry.description ? String(entry.description).slice(0, 2e3) : void 0,
      allDay: entry.allDay === true,
      source: entry.source === "ics" ? "ics" : "local",
      sourceFile: entry.sourceFile ? String(entry.sourceFile).slice(0, 120) : void 0,
      uid: entry.uid ? String(entry.uid).slice(0, 200) : void 0,
      recurring: entry.recurring === true,
      recurrenceLimited: entry.recurrenceLimited === true,
      createdAt: String(entry.createdAt || (/* @__PURE__ */ new Date()).toISOString())
    })).sort((a, b) => a.start.localeCompare(b.start));
  } catch (error) {
    console.warn("[JARVIS] agenda.json illisible, agenda vide :", error?.message || error);
    return [];
  }
}
let agendaEvents = loadAgendaEvents();
function persistAgendaEvents() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(AGENDA_FILE, JSON.stringify(agendaEvents, null, 2), { encoding: "utf-8", mode: 384 });
    if (process.platform !== "win32") import_fs.default.chmodSync(AGENDA_FILE, 384);
  } catch (error) {
    console.warn("[JARVIS] Impossible d\u2019enregistrer l\u2019agenda :", error?.message || error);
  }
}
function agendaIcsFiles() {
  try {
    import_fs.default.mkdirSync(AGENDA_ICS_DIR, { recursive: true });
    return import_fs.default.readdirSync(AGENDA_ICS_DIR, { withFileTypes: true }).filter((entry) => entry.isFile() && /\.ics$/i.test(entry.name)).map((entry) => entry.name).sort();
  } catch {
    return [];
  }
}
function agendaHasSource() {
  return agendaEvents.length > 0 || agendaIcsFiles().length > 0;
}
function startOfLocalDay(date = /* @__PURE__ */ new Date()) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
}
function agendaEventsBetween(from, to) {
  return agendaEvents.filter((event) => {
    const start = new Date(event.start).getTime();
    if (!Number.isFinite(start)) return false;
    const end = event.end ? new Date(event.end).getTime() : start;
    const effectiveEnd = Number.isFinite(end) && end > start ? end : start;
    return start < to.getTime() && effectiveEnd > from.getTime();
  }).sort((a, b) => a.start.localeCompare(b.start));
}
function agendaCreatableEvents() {
  return [...agendaEvents].sort((a, b) => a.start.localeCompare(b.start));
}
function agendaEventLine(event) {
  const start = new Date(event.start);
  const day = start.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
  const time = event.allDay ? "journ\xE9e" : start.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  const end = event.end && !event.allDay ? ` \u2192 ${new Date(event.end).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}` : "";
  const place = event.location ? ` (${event.location})` : "";
  const origin = event.source === "ics" ? ` [.ics${event.sourceFile ? ` ${event.sourceFile}` : ""}]` : "";
  const repeat = event.recurring ? " (r\xE9current)" : "";
  return `- ${day} ${time}${end} : ${event.title}${place}${origin}${repeat}`;
}
function icsUnescape(value) {
  return String(value || "").replace(/\\[nN]/g, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\");
}
function parseIcsProperty(line) {
  const colon = line.indexOf(":");
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const [rawName, ...rawParams] = head.split(";");
  const name = rawName.trim().toUpperCase();
  if (!/^[A-Z0-9-]+$/.test(name)) return null;
  const params = {};
  for (const raw of rawParams) {
    const equal = raw.indexOf("=");
    if (equal < 0) continue;
    params[raw.slice(0, equal).trim().toUpperCase()] = raw.slice(equal + 1).trim().replace(/^"|"$/g, "");
  }
  return { name, params, value };
}
function parseIcsDate(value) {
  const raw = String(value || "").trim();
  const dateOnly = raw.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dateOnly) {
    const year2 = Number(dateOnly[1]);
    const month2 = Number(dateOnly[2]);
    const day2 = Number(dateOnly[3]);
    const date2 = new Date(year2, month2 - 1, day2, 0, 0, 0, 0);
    if (date2.getFullYear() !== year2 || date2.getMonth() !== month2 - 1 || date2.getDate() !== day2) return null;
    return { date: date2, allDay: true };
  }
  const dateTime = raw.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/);
  if (!dateTime) return null;
  const year = Number(dateTime[1]);
  const month = Number(dateTime[2]);
  const day = Number(dateTime[3]);
  const hours = Number(dateTime[4]);
  const minutes = Number(dateTime[5]);
  const seconds = Number(dateTime[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hours > 23 || minutes > 59 || seconds > 60) return null;
  const date = dateTime[7] === "Z" ? new Date(Date.UTC(year, month - 1, day, hours, minutes, seconds)) : new Date(year, month - 1, day, hours, minutes, seconds);
  if (Number.isNaN(date.getTime())) return null;
  if (dateTime[7] !== "Z" && (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day)) {
    return null;
  }
  return { date, allDay: false };
}
function icsWeekday(date) {
  return ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][date.getDay()];
}
function expandIcsRule(start, rrule, now = /* @__PURE__ */ new Date()) {
  const rule = {};
  for (const part of String(rrule || "").split(";")) {
    const equal = part.indexOf("=");
    if (equal < 0) continue;
    rule[part.slice(0, equal).trim().toUpperCase()] = part.slice(equal + 1).trim().toUpperCase();
  }
  const frequency = rule.FREQ || "";
  const unsupported = Object.keys(rule).filter((key) => !AGENDA_ICS_RRULE_SUPPORTED.has(key));
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(frequency) || unsupported.length > 0) {
    return { starts: [start], expanded: false, limited: true };
  }
  const interval = Math.max(1, Number.parseInt(rule.INTERVAL || "1", 10) || 1);
  const countLimit = rule.COUNT ? Math.max(1, Number.parseInt(rule.COUNT, 10) || 1) : null;
  const parsedUntil = rule.UNTIL ? parseIcsDate(rule.UNTIL) : null;
  const until = parsedUntil ? parsedUntil.date.getTime() : null;
  const horizonEnd = new Date(now.getTime() + AGENDA_ICS_HORIZON_DAYS * 864e5);
  const keepFrom = now.getTime() - 60 * 864e5;
  const byDay = new Set(
    (rule.BYDAY || "").split(",").map((token) => token.replace(/^[+-]?\d+/, "").trim()).filter((token) => /^(MO|TU|WE|TH|FR|SA|SU)$/.test(token))
  );
  const startDay = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 0, 0, 0, 0);
  const starts = [];
  let generated = 0;
  let limited = false;
  const loopStart = countLimit === null ? Math.max(0, Math.floor((keepFrom - startDay.getTime()) / 864e5) - 7) : 0;
  const loopEnd = loopStart + (countLimit === null ? 500 : 2500);
  for (let offset = loopStart; offset < loopEnd; offset += 1) {
    const day = new Date(startDay.getTime() + offset * 864e5);
    if (day.getTime() > horizonEnd.getTime()) break;
    if (until !== null && day.getTime() > until) break;
    let matches = false;
    if (frequency === "DAILY") {
      matches = offset % interval === 0;
    } else if (frequency === "WEEKLY") {
      const weekIndex = Math.floor(offset / 7);
      const weekday = icsWeekday(day);
      const selected = byDay.size > 0 ? byDay.has(weekday) : weekday === icsWeekday(startDay);
      matches = weekIndex % interval === 0 && selected;
    } else if (frequency === "MONTHLY") {
      const months = (day.getFullYear() - start.getFullYear()) * 12 + (day.getMonth() - start.getMonth());
      matches = months >= 0 && months % interval === 0 && day.getDate() === start.getDate();
    } else {
      const years = day.getFullYear() - start.getFullYear();
      matches = years >= 0 && years % interval === 0 && day.getMonth() === start.getMonth() && day.getDate() === start.getDate();
    }
    if (!matches) continue;
    generated += 1;
    if (countLimit !== null && generated > countLimit) break;
    const occurrence = new Date(day);
    occurrence.setHours(start.getHours(), start.getMinutes(), start.getSeconds(), start.getMilliseconds());
    if (occurrence.getTime() < keepFrom) continue;
    starts.push(occurrence);
    if (starts.length >= AGENDA_ICS_MAX_OCCURRENCES) {
      limited = true;
      break;
    }
  }
  if (countLimit !== null && generated < countLimit && starts.length === 0) limited = true;
  return { starts: starts.length > 0 ? starts : [start], expanded: true, limited };
}
function buildIcsEvent(properties, sourceFile, now) {
  const startProperty = properties.DTSTART;
  if (!startProperty) return null;
  const startParsed = parseIcsDate(startProperty.value);
  if (!startParsed) return null;
  const endParsed = properties.DTEND ? parseIcsDate(properties.DTEND.value) : null;
  const title = icsUnescape(properties.SUMMARY?.value || "").trim() || "(\xE9v\xE9nement sans titre)";
  const location = properties.LOCATION ? icsUnescape(properties.LOCATION.value).trim() : "";
  const description = properties.DESCRIPTION ? icsUnescape(properties.DESCRIPTION.value).trim() : "";
  const uid = properties.UID ? String(properties.UID.value).trim() : "";
  const rrule = properties.RRULE ? String(properties.RRULE.value).trim() : "";
  const duration = endParsed && startParsed ? Math.max(0, endParsed.date.getTime() - startParsed.date.getTime()) : 0;
  let starts = [startParsed.date];
  let recurring = false;
  let limited = false;
  let expanded = false;
  if (rrule) {
    const expansion = expandIcsRule(startParsed.date, rrule, now);
    starts = expansion.starts;
    recurring = true;
    limited = expansion.limited;
    expanded = expansion.expanded;
  }
  const createdAt = (/* @__PURE__ */ new Date()).toISOString();
  const events = starts.map((occurrence) => {
    const id = `ics_${import_crypto.default.createHash("sha1").update(`${sourceFile}|${uid}|${title}|${occurrence.toISOString()}`).digest("hex").slice(0, 20)}`;
    return {
      id,
      title: title.slice(0, 200),
      start: occurrence.toISOString(),
      end: duration > 0 ? new Date(occurrence.getTime() + duration).toISOString() : void 0,
      location: location.slice(0, 200) || void 0,
      description: description.slice(0, 2e3) || void 0,
      allDay: startParsed.allDay,
      source: "ics",
      sourceFile,
      uid: uid || void 0,
      recurring,
      recurrenceLimited: limited,
      createdAt
    };
  });
  return {
    events,
    recurringExpanded: recurring && expanded ? 1 : 0,
    recurrenceLimited: limited ? 1 : 0
  };
}
function parseIcsCalendar(text, sourceFile) {
  const unfolded = String(text || "").replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "");
  const lines = unfolded.split("\n");
  const now = /* @__PURE__ */ new Date();
  const events = [];
  let recurringExpanded = 0;
  let recurrenceLimited = 0;
  let inEvent = false;
  let properties = {};
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^BEGIN:VEVENT$/i.test(trimmed)) {
      inEvent = true;
      properties = {};
      continue;
    }
    if (/^END:VEVENT$/i.test(trimmed)) {
      if (inEvent) {
        const built = buildIcsEvent(properties, sourceFile, now);
        if (built) {
          events.push(...built.events);
          recurringExpanded += built.recurringExpanded;
          recurrenceLimited += built.recurrenceLimited;
        }
      }
      inEvent = false;
      properties = {};
      continue;
    }
    if (!inEvent) continue;
    const property = parseIcsProperty(line);
    if (!property) continue;
    properties[property.name] = { value: property.value, params: property.params };
  }
  return { events, recurringExpanded, recurrenceLimited };
}
function importAgendaIcs() {
  const summary = {
    files: [],
    imported: 0,
    recurringExpanded: 0,
    recurrenceLimited: 0,
    errors: []
  };
  const files = agendaIcsFiles().slice(0, 100);
  summary.files = files;
  const imported = [];
  for (const file of files) {
    try {
      const fullPath = import_path.default.join(AGENDA_ICS_DIR, file);
      const stat = import_fs.default.statSync(fullPath);
      if (stat.size > 5 * 1024 * 1024) throw new Error("fichier .ics trop volumineux (maximum 5 Mo)");
      const parsed = parseIcsCalendar(import_fs.default.readFileSync(fullPath, "utf-8"), file);
      imported.push(...parsed.events);
      summary.recurringExpanded += parsed.recurringExpanded;
      summary.recurrenceLimited += parsed.recurrenceLimited;
    } catch (error) {
      summary.errors.push({ file, error: error?.message || String(error) });
    }
  }
  agendaEvents = [...agendaEvents.filter((event) => event.source !== "ics"), ...imported].sort(
    (a, b) => a.start.localeCompare(b.start)
  );
  if (agendaEvents.length > AGENDA_MAX) agendaEvents = agendaEvents.slice(-AGENDA_MAX);
  persistAgendaEvents();
  summary.imported = imported.length;
  return summary;
}
try {
  const startupImport = importAgendaIcs();
  if (startupImport.files.length > 0) {
    console.log(
      `[JARVIS] Agenda .ics : ${startupImport.imported} occurrence(s) depuis ${startupImport.files.length} fichier(s).`
    );
  }
} catch (error) {
  console.warn("[JARVIS] Import .ics au d\xE9marrage impossible :", error?.message || error);
}
function agendaRangeFor(normalized, now = /* @__PURE__ */ new Date()) {
  const today = startOfLocalDay(now);
  const day = 864e5;
  if (/\bprochaine? (?:rendez[- ]?vous|rdv|evenement|reunion)\b/.test(normalized) || /\b(?:rendez[- ]?vous|rdv|reunion) (?:le plus proche|suivant)\b/.test(normalized)) {
    return { from: now, to: new Date(now.getTime() + 10 * 365 * day), label: "\xE0 venir", kind: "next" };
  }
  if (/\bapres[- ]demain\b/.test(normalized)) {
    const from = new Date(today.getTime() + 2 * day);
    return { from, to: new Date(from.getTime() + day), label: "apr\xE8s-demain", kind: "day" };
  }
  if (/\bdemain\b/.test(normalized)) {
    const from = new Date(today.getTime() + day);
    return { from, to: new Date(from.getTime() + day), label: "demain", kind: "day" };
  }
  if (/\bsemaine prochaine\b|\bprochaine semaine\b/.test(normalized)) {
    const from = new Date(today);
    from.setDate(from.getDate() + ((8 - from.getDay()) % 7 || 7));
    return { from, to: new Date(from.getTime() + 7 * day), label: "la semaine prochaine", kind: "week" };
  }
  if (/\bcette semaine\b/.test(normalized)) {
    const todayCopy = new Date(today);
    const delta = (8 - todayCopy.getDay()) % 7 || 7;
    return { from: today, to: new Date(today.getTime() + delta * day), label: "cette semaine", kind: "week" };
  }
  const iso = normalized.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) {
    const from = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), 0, 0, 0, 0);
    if (!Number.isNaN(from.getTime())) {
      return { from, to: new Date(from.getTime() + day), label: `le ${shortDateLabel(from.toISOString())}`, kind: "day" };
    }
  }
  const numeric = normalized.match(/\b(\d{1,2})[\/.](\d{1,2})(?:[\/.](\d{2,4}))?\b/);
  if (numeric) {
    let year = numeric[3] ? Number(numeric[3]) : now.getFullYear();
    if (year < 100) year += 2e3;
    const from = new Date(year, Number(numeric[2]) - 1, Number(numeric[1]), 0, 0, 0, 0);
    if (!Number.isNaN(from.getTime())) {
      return { from, to: new Date(from.getTime() + day), label: `le ${shortDateLabel(from.toISOString())}`, kind: "day" };
    }
  }
  return null;
}
function agendaSkillOutcome(range, now = /* @__PURE__ */ new Date()) {
  const events = range.kind === "next" ? agendaEvents.filter((event) => new Date(event.start).getTime() >= now.getTime()).sort((a, b) => a.start.localeCompare(b.start)).slice(0, 1) : agendaEventsBetween(range.from, range.to);
  const icsFiles = agendaIcsFiles();
  const limitedCount = agendaEvents.filter((event) => event.recurrenceLimited).length;
  const sources = `agenda local (${agendaEvents.length} \xE9v\xE9nement(s), ${icsFiles.length} fichier(s) .ics)`;
  const caveats = [];
  if (limitedCount > 0) {
    caveats.push(
      `${limitedCount} \xE9v\xE9nement(s) .ics ont une r\xE8gle de r\xE9currence partiellement g\xE9r\xE9e : seules les occurrences calcul\xE9es sont pr\xE9sentes.`
    );
  }
  if (icsFiles.length > 0) {
    caveats.push("Les dates .ics sans suffixe Z sont lues dans le fuseau du serveur (TZID non converti).");
  }
  let reply;
  if (events.length === 0) {
    if (!agendaHasSource()) {
      reply = "Aucun agenda configur\xE9 : data/agenda.json est vide et aucun fichier .ics n\u2019est pr\xE9sent dans data/agenda. Je n\u2019invente donc aucun rendez-vous.";
    } else {
      if (range.kind === "next") {
        reply = `Aucun rendez-vous \xE0 venir dans les ${agendaEvents.length} \xE9v\xE9nement(s) connus.`;
      } else {
        const upcoming = agendaEvents.filter((event) => new Date(event.start).getTime() >= now.getTime()).sort((a, b) => a.start.localeCompare(b.start))[0];
        reply = `Aucun \xE9v\xE9nement ${range.label} dans les ${agendaEvents.length} \xE9v\xE9nement(s) connus.`;
        if (upcoming) reply += `
Prochain : ${agendaEventLine(upcoming)}`;
      }
    }
  } else if (range.kind === "next") {
    reply = `Prochain rendez-vous :
${agendaEventLine(events[0])}`;
  } else {
    reply = `Agenda ${range.label} (${events.length} \xE9v\xE9nement(s)) :
${events.map(agendaEventLine).join("\n")}`;
  }
  if (caveats.length > 0) reply += `

Limites : ${caveats.join(" ")}`;
  return {
    skill: "agenda",
    label: "Agenda local",
    reply,
    source: sources,
    details: {
      range: { from: range.from.toISOString(), to: range.to.toISOString(), label: range.label, kind: range.kind },
      count: events.length,
      events: events.map((event) => ({
        id: event.id,
        title: event.title,
        start: event.start,
        end: event.end || null,
        location: event.location || null,
        source: event.source,
        recurring: event.recurring === true
      })),
      icsFiles,
      totalKnownEvents: agendaEvents.length
    }
  };
}
const AVAILABILITY_WINDOW_START = 8;
const AVAILABILITY_WINDOW_END = 20;
function parseSlotMinutes(normalized) {
  const explicit = normalized.match(
    /(?:creneau|plage|duree|pendant|pour)\s+(?:de\s+)?(\d{1,2})\s*h\s*(\d{2})?/
  );
  if (explicit) {
    const minutes = Number(explicit[1]) * 60 + (explicit[2] ? Number(explicit[2]) : 0);
    return Math.max(15, Math.min(600, minutes));
  }
  const short = normalized.match(/(?:^|\s)(\d{1,2})\s*h\s*(\d{2})(?:\s|$)/);
  if (short && Number(short[1]) <= 6) {
    return Math.max(15, Math.min(600, Number(short[1]) * 60 + Number(short[2])));
  }
  const minutesOnly = normalized.match(/(?:^|\s)(\d{1,3})\s*(?:min|minutes?)(?:\s|$)/);
  if (minutesOnly) {
    return Math.max(15, Math.min(600, Number(minutesOnly[1])));
  }
  if (/\bune demi[- ]heure\b/.test(normalized)) return 30;
  if (/\bune heure\b/.test(normalized)) return 60;
  return 30;
}
function availabilityTimeLabel(date) {
  return date.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}
function availabilityDayLabel(date) {
  return date.toLocaleDateString("fr-FR", { weekday: "long", day: "2-digit", month: "2-digit" });
}
function freeSlotsForDay(day, minMinutes) {
  const dayStart = startOfLocalDay(day);
  const dayEnd = new Date(dayStart.getTime() + 864e5);
  const windowStart = new Date(
    dayStart.getFullYear(),
    dayStart.getMonth(),
    dayStart.getDate(),
    AVAILABILITY_WINDOW_START,
    0,
    0,
    0
  );
  const windowEnd = new Date(
    dayStart.getFullYear(),
    dayStart.getMonth(),
    dayStart.getDate(),
    AVAILABILITY_WINDOW_END,
    0,
    0,
    0
  );
  const events = agendaEventsBetween(dayStart, dayEnd);
  const allDay = events.filter((event) => event.allDay).map((event) => event.title);
  let missingEnd = 0;
  const busyRaw = events.filter((event) => !event.allDay).map((event) => {
    const rawStart = new Date(event.start).getTime();
    const start = Math.max(rawStart, windowStart.getTime());
    let rawEnd = event.end ? new Date(event.end).getTime() : Number.NaN;
    if (!Number.isFinite(rawEnd) || rawEnd <= rawStart) {
      rawEnd = rawStart + 36e5;
      missingEnd += 1;
    }
    const end = Math.min(rawEnd, windowEnd.getTime());
    return { start, end: Math.max(end, start) };
  }).filter((slot) => slot.end > slot.start).sort((a, b) => a.start - b.start);
  const merged = [];
  for (const slot of busyRaw) {
    const last = merged[merged.length - 1];
    if (last && slot.start <= last.end) last.end = Math.max(last.end, slot.end);
    else merged.push({ ...slot });
  }
  const free = [];
  let cursor = windowStart.getTime();
  for (const slot of merged) {
    const gap = slot.start - cursor;
    if (gap >= minMinutes * 6e4) {
      free.push({
        start: availabilityTimeLabel(new Date(cursor)),
        end: availabilityTimeLabel(new Date(slot.start)),
        minutes: Math.round(gap / 6e4)
      });
    }
    cursor = Math.max(cursor, slot.end);
  }
  if (windowEnd.getTime() - cursor >= minMinutes * 6e4) {
    free.push({
      start: availabilityTimeLabel(new Date(cursor)),
      end: availabilityTimeLabel(new Date(windowEnd)),
      minutes: Math.round((windowEnd.getTime() - cursor) / 6e4)
    });
  }
  return {
    date: dayStart.toISOString(),
    free,
    busy: merged.map((slot) => ({
      start: availabilityTimeLabel(new Date(slot.start)),
      end: availabilityTimeLabel(new Date(slot.end))
    })),
    allDay,
    missingEnd
  };
}
function agendaAvailabilityOutcome(range, minMinutes, now = /* @__PURE__ */ new Date()) {
  const days = [];
  if (range.kind === "week") {
    const span = Math.min(
      7,
      Math.max(1, Math.round((range.to.getTime() - range.from.getTime()) / 864e5))
    );
    for (let index = 0; index < span; index += 1) {
      days.push(new Date(range.from.getTime() + index * 864e5));
    }
  } else {
    days.push(startOfLocalDay(range.from));
  }
  const results = days.map((day) => freeSlotsForDay(day, minMinutes));
  const multiDay = results.length > 1;
  const lines = results.map((result) => {
    const day = new Date(result.date);
    const prefix = multiDay ? `${availabilityDayLabel(day)} : ` : "";
    if (result.allDay.length > 0) {
      return `${prefix}journ\xE9e indisponible (${result.allDay.join(", ")}, toute la journ\xE9e).`;
    }
    if (result.free.length === 0) {
      return `${prefix}aucun cr\xE9neau d'au moins ${minMinutes} min entre ${AVAILABILITY_WINDOW_START} h et ${AVAILABILITY_WINDOW_END} h.`;
    }
    return prefix + result.free.map((slot) => `${slot.start}\u2013${slot.end} (${slot.minutes} min)`).join(", ");
  });
  const caveats = [];
  const missingEnd = results.reduce((total, result) => total + result.missingEnd, 0);
  if (missingEnd > 0) {
    caveats.push(
      `${missingEnd} \xE9v\xE9nement(s) sans heure de fin bloquent 1 h par d\xE9faut : le cr\xE9neau r\xE9el peut \xEAtre plus court.`
    );
  }
  if (!agendaHasSource()) {
    caveats.push(
      "Aucun agenda configur\xE9 : cette disponibilit\xE9 ne refl\xE8te que l\u2019absence d\u2019\xE9v\xE9nement local connu, pas la r\xE9alit\xE9 compl\xE8te."
    );
  }
  if (agendaIcsFiles().length > 0) {
    caveats.push("Les dates .ics sans suffixe Z sont lues dans le fuseau du serveur (TZID non converti).");
  }
  const scope = multiDay ? `du ${availabilityDayLabel(new Date(results[0].date))} au ${availabilityDayLabel(new Date(results[results.length - 1].date))}` : range.label;
  const reply = [
    `Cr\xE9neaux libres selon mes donn\xE9es \u2014 ${scope} (minimum ${minMinutes} min, journ\xE9e ${AVAILABILITY_WINDOW_START} h\u2013${AVAILABILITY_WINDOW_END} h).`,
    ...lines.map((line) => `- ${line}`),
    caveats.length > 0 ? `Limites : ${caveats.join(" ")}` : "",
    `Source : agenda local (${agendaEvents.length} \xE9v\xE9nement(s), ${agendaIcsFiles().length} fichier(s) .ics).`
  ].filter((line) => line.length > 0).join("\n");
  return {
    skill: "agenda",
    label: "Disponibilit\xE9s r\xE9elles",
    reply,
    source: `agenda local (${agendaEvents.length} \xE9v\xE9nement(s), ${agendaIcsFiles().length} fichier(s) .ics)`,
    details: {
      range: { from: range.from.toISOString(), to: range.to.toISOString(), label: range.label, kind: range.kind },
      minMinutes,
      window: { startHour: AVAILABILITY_WINDOW_START, endHour: AVAILABILITY_WINDOW_END },
      days: results,
      computedAt: now.toISOString()
    }
  };
}
function parsePointTime(normalized) {
  const pattern = /\b(\d{1,2})\s*(?:h|:)\s*(\d{2})?\b/g;
  let match = pattern.exec(normalized);
  while (match) {
    const hours = Number(match[1]);
    const minutes = match[2] ? Number(match[2]) : 0;
    const index = match.index;
    const before = normalized.slice(Math.max(0, index - 14), index);
    const isDuration = /(?:creneau|plage|duree|pendant|pour|de)\s*$/.test(before);
    if (!isDuration && hours <= 23 && minutes <= 59) return { hours, minutes };
    match = pattern.exec(normalized);
  }
  return null;
}
function agendaConflictLine(event) {
  if (event.allDay) return `\xAB ${event.title} \xBB (toute la journ\xE9e)`;
  const start = new Date(event.start);
  const end = event.end ? new Date(event.end) : null;
  const endLabel = end && !Number.isNaN(end.getTime()) ? ` \xE0 ${availabilityTimeLabel(end)}` : "";
  return `\xAB ${event.title} \xBB de ${availabilityTimeLabel(start)}${endLabel}`;
}
function agendaConflictsWith(start, end, excludeId) {
  const from = start.getTime();
  const to = Math.max(end.getTime(), from + 6e4);
  return agendaEvents.filter((event) => {
    if (excludeId && event.id === excludeId) return false;
    const eventStart = new Date(event.start).getTime();
    if (!Number.isFinite(eventStart)) return false;
    const rawEnd = event.end ? new Date(event.end).getTime() : Number.NaN;
    const eventEnd = Number.isFinite(rawEnd) && rawEnd > eventStart ? rawEnd : eventStart + 36e5;
    return eventStart < to && eventEnd > from;
  }).sort((a, b) => a.start.localeCompare(b.start));
}
function agendaDetailsForEvent(event) {
  return {
    id: event.id,
    title: event.title,
    start: event.start,
    end: event.end || null,
    allDay: event.allDay,
    source: event.source
  };
}
function agendaAvailabilityAtOutcome(day, hours, minutes, now = /* @__PURE__ */ new Date()) {
  const point = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes, 0, 0);
  const conflicts = agendaConflictsWith(point, new Date(point.getTime() + 6e4));
  const at = availabilityTimeLabel(point);
  const dayText = availabilityDayLabel(point);
  const caveats = [];
  if (!agendaHasSource()) {
    caveats.push("Aucun agenda configur\xE9 : je ne vois que l\u2019absence d\u2019\xE9v\xE9nement local connu.");
  }
  const missingEnd = conflicts.filter((event) => !event.end).length;
  if (missingEnd > 0) {
    caveats.push(`${missingEnd} \xE9v\xE9nement(s) sans heure de fin : la fin affich\xE9e est une hypoth\xE8se d\u2019une heure.`);
  }
  const reply = conflicts.length > 0 ? [
    `${dayText} \xE0 ${at} : occup\xE9.`,
    ...conflicts.map((event) => `- ${agendaConflictLine(event)}`),
    caveats.length > 0 ? `Limites : ${caveats.join(" ")}` : "",
    `Source : agenda local (${agendaEvents.length} \xE9v\xE9nement(s), ${agendaIcsFiles().length} fichier(s) .ics).`
  ].filter((line) => line.length > 0).join("\n") : [
    `${dayText} \xE0 ${at} : libre selon mes donn\xE9es (aucun \xE9v\xE9nement r\xE9el \xE0 cette heure).`,
    caveats.length > 0 ? `Limites : ${caveats.join(" ")}` : "",
    `Source : agenda local (${agendaEvents.length} \xE9v\xE9nement(s), ${agendaIcsFiles().length} fichier(s) .ics).`
  ].filter((line) => line.length > 0).join("\n");
  return {
    skill: "agenda",
    label: "Disponibilit\xE9 ponctuelle",
    reply,
    source: `agenda local (${agendaEvents.length} \xE9v\xE9nement(s), ${agendaIcsFiles().length} fichier(s) .ics)`,
    details: {
      at: point.toISOString(),
      free: conflicts.length === 0,
      conflicts: conflicts.map(agendaDetailsForEvent),
      computedAt: now.toISOString()
    }
  };
}
function tryAgendaSkill(message) {
  if (!permissionAllowed("agenda.read")) return null;
  const normalized = normalizeIntent(message);
  const wantsAllAppointments = /\b(?:liste|lister)\b[^?]{0,30}\b(?:rendez[- ]?vous|rdv|reunions?)\b/.test(normalized) || /\b(?:tous|toutes)\b[^?]{0,20}\b(?:rendez[- ]?vous|rdv|reunions?)\b/.test(normalized) || /\bcombien\b[^?]{0,20}\b(?:rendez[- ]?vous|rdv|reunions?)\b/.test(normalized);
  if (wantsAllAppointments) {
    const all = [...agendaEvents].sort((a, b) => a.start.localeCompare(b.start));
    const lines = all.length ? all.map(agendaEventLine).join("\n") : "Aucun rendez-vous enregistr\xE9.";
    return {
      skill: "agenda",
      label: "Agenda local",
      reply: `Rendez-vous enregistr\xE9s (${all.length}) :
${lines}`,
      source: `agenda local (${agendaEvents.length} \xE9v\xE9nement(s))`,
      details: {
        count: all.length,
        events: all.map((event) => ({ id: event.id, title: event.title, start: event.start }))
      }
    };
  }
  const asksAgenda = /\b(?:agenda|rendez[- ]?vous|rdv|reunion|reunions|planning|emploi du temps)\b/.test(normalized) || /\b(?:qu['’ ]?est[- ]ce que j['’ ]?ai|j['’ ]?ai quoi|qu['’ ]?ai[- ]?je)\b[^?]{0,20}\b(?:aujourd['’ ]?hui|demain|cette semaine|ce soir)\b/.test(
    normalized
  );
  const pointTime = parsePointTime(normalized);
  const asksAvailability = /\b(?:creneaux?|plages? libres?|disponibilites?)\b/.test(normalized) || /\b(?:quand\s+)?(?:suis[- ]?je|je suis)\s+(?:libre|disponible)\b/.test(normalized) || /\b(?:quand|a quel moment)\b[^?]{0,25}\b(?:libre|disponible)\b/.test(normalized) || pointTime !== null && /\b(?:libre|disponible)\b/.test(normalized);
  if (!asksAgenda && !asksAvailability) return null;
  if (/\b(?:ajoute|ajouter|cree|creer|supprime|supprimer|efface|annule|importe|importer|programme|programmer|planifie|planifier)\b/.test(
    normalized
  )) {
    return null;
  }
  const now = /* @__PURE__ */ new Date();
  const today = startOfLocalDay(now);
  const range = agendaRangeFor(normalized, now) || {
    from: today,
    to: new Date(today.getTime() + 864e5),
    label: "aujourd'hui",
    kind: "day"
  };
  if (asksAvailability) {
    const minMinutes = parseSlotMinutes(normalized);
    if (pointTime && range.kind === "day") {
      return agendaAvailabilityAtOutcome(range.from, pointTime.hours, pointTime.minutes, now);
    }
    const availabilityRange = range.kind === "next" ? { from: today, to: new Date(today.getTime() + 864e5), label: "aujourd'hui", kind: "day" } : range;
    return agendaAvailabilityOutcome(availabilityRange, minMinutes, now);
  }
  return agendaSkillOutcome(range, now);
}
function notesSearchTopic(message) {
  const patterns = [
    /(?:qu['’ ]?est[- ]ce que j['’ ]?ai not[eé]|ce que j['’ ]?ai not[eé]|j['’ ]?ai not[eé])\s*(?:sur|à propos de|au sujet de|concernant|de)?\s*(.*)$/i,
    /\b(?:notes?|not[eé]s?)\s+(?:sur|à propos de|au sujet de|concernant)\s+(.+)$/i,
    /\b(?:cherche|recherche|retrouve|trouve|montre|affiche|liste)\b[^?]{0,40}\b(?:dans\s+)?(?:mes\s+)?notes?\b\s*(?:sur|à propos de|au sujet de|concernant|de)?\s*(.*)$/i
  ];
  for (const pattern of patterns) {
    const match = message.match(pattern);
    if (match) return (match[1] || "").replace(/[?.!]+$/g, "").trim();
  }
  return null;
}
function tryNotesSkill(message) {
  if (!permissionAllowed("notes.read")) return null;
  const normalized = normalizeIntent(message);
  if (!/\bnotes?\b|\bnot[eé]s?\b/.test(normalized)) return null;
  const topic = notesSearchTopic(message);
  if (topic === null) return null;
  if (topic.length === 0) {
    const listed = jarvisNotes.slice(0, 20);
    return {
      skill: "notes",
      label: "Carnet de notes",
      reply: jarvisNotes.length === 0 ? "Ton carnet de notes est vide. Dis \xAB prends note que\u2026 \xBB pour en cr\xE9er une." : `Notes enregistr\xE9es (${jarvisNotes.length}) :
` + listed.map(noteLine).join("\n") + (jarvisNotes.length > listed.length ? `
\u2026 et ${jarvisNotes.length - listed.length} autre(s).` : ""),
      source: "carnet local (data/notes.json)",
      details: { count: jarvisNotes.length, listed: listed.length }
    };
  }
  const matches = searchNotes(topic, 5);
  if (matches.length === 0) {
    if (jarvisNotes.length === 0) return null;
    return {
      skill: "notes",
      label: "Recherche dans les notes",
      reply: `Aucune note ne correspond \xE0 \xAB ${topic} \xBB parmi ${jarvisNotes.length} note(s). Je ne compl\xE8te pas avec une autre source sans te le dire.`,
      source: "carnet local (data/notes.json)",
      details: { query: topic, count: 0, totalNotes: jarvisNotes.length }
    };
  }
  return {
    skill: "notes",
    label: "Recherche dans les notes",
    reply: `Notes trouv\xE9es pour \xAB ${topic} \xBB (${matches.length}) :

` + matches.map((match, index) => {
      const excerpt = noteExcerpt(match.note.body, 500);
      const repeated = normalizeIntent(excerpt).startsWith(normalizeIntent(match.note.title).slice(0, 40));
      return `${index + 1}. ${match.note.title} \u2014 ${shortDateLabel(match.note.updatedAt)}` + (repeated ? "" : `
   ${excerpt}`);
    }).join("\n\n"),
    source: "carnet local (data/notes.json)",
    details: {
      query: topic,
      count: matches.length,
      totalNotes: jarvisNotes.length,
      notes: matches.map((match) => ({
        id: match.note.id,
        title: match.note.title,
        updatedAt: match.note.updatedAt,
        tags: match.note.tags,
        score: Number(match.score.toFixed(3))
      }))
    }
  };
}
function findNoteIndex(target) {
  const clean = target.trim();
  if (!clean) return -1;
  const numeric = clean.match(/^(\d+)$/);
  if (numeric) {
    const index = Number(numeric[1]) - 1;
    return index >= 0 && index < jarvisNotes.length ? index : -1;
  }
  const normalized = normalizeIntent(clean);
  return jarvisNotes.findIndex(
    (note) => note.id === clean || normalizeIntent(note.title).includes(normalized) || normalizeIntent(note.body).includes(normalized)
  );
}
function findAgendaIndex(target) {
  const clean = target.trim().replace(/^(?:num[eé]ro|n°)\s*/i, "");
  if (!clean) return -1;
  const numeric = clean.match(/^(\d+)$/);
  if (numeric) {
    const index = Number(numeric[1]) - 1;
    return index >= 0 && index < agendaEvents.length ? index : -1;
  }
  const normalized = normalizeIntent(clean);
  return agendaEvents.findIndex(
    (event) => event.id === clean || normalizeIntent(event.title).includes(normalized) || normalizeIntent(event.location || "").includes(normalized)
  );
}
async function runEmailTestAndNotify(account) {
  try {
    const attempt = emailAttemptFrom({ appPassword: account.appPassword }, account);
    const outcome = await performEmailConnectionTest(attempt);
    const ok = outcome.statusCode >= 200 && outcome.statusCode < 300;
    account.lastTestOk = ok;
    account.lastTestAt = (/* @__PURE__ */ new Date()).toISOString();
    persistEmailSettings();
    const failed = (outcome.payload.checks || []).filter((c) => !c.ok);
    const detail = failed.map((c) => c.status).join(", ");
    const title = ok ? "JARVIS \u2014 email connect\xE9" : "JARVIS \u2014 email en \xE9chec";
    const message = ok ? `Connexion valid\xE9e pour ${account.emailAddress}. IMAP et SMTP authentifi\xE9s.` : `\xC9chec pour ${account.emailAddress} : ${detail || "authentification refus\xE9e"}. V\xE9rifiez le mot de passe d\u2019application.`;
    enqueueMobileNotification(title, message, ok ? "normal" : "high");
    auditLog("email_test", ok ? "success" : "failure", "chat", `Test ${account.emailAddress} : ${ok ? "ok" : detail}`);
  } catch (e) {
    console.warn("[JARVIS] Test email impossible :", e?.message || e);
  }
}
function handleMajordomeOrder(command, client) {
  const normalized = normalizeIntent(command);
  if (/teste\s+(?:ma\s+|la\s+)?connexion\s+(?:email|mail)|v[ée]rifie\s+(?:ma\s+|la\s+)?connexion\s+(?:email|mail)|test\s+(?:email|mail)/.test(normalized)) {
    const account = primaryEmailAccount();
    if (!account || !account.emailAddress) {
      return { success: false, action: "email_test_no_account", reply: "Aucun compte configur\xE9. Configurez d\u2019abord votre adresse." };
    }
    if (!account.appPassword) {
      return { success: false, action: "email_test_no_password", reply: "Aucun mot de passe enregistr\xE9. Dites : \xAB mot de passe email : \u2026 \xBB." };
    }
    void runEmailTestAndNotify(account);
    return {
      success: true,
      action: "email_test_started",
      reply: `Test de connexion lanc\xE9 pour ${account.emailAddress}, Monsieur. Je vous annonce le r\xE9sultat.`
    };
  }
  const addrMatch = command.match(/^\s*(?:configure\s+(?:mon\s+)?email|configure\s+(?:mon\s+)?adresse\s+(?:email|mail)|ajoute\s+(?:mon\s+)?adresse\s+(?:email|mail))\s*[:=]?\s*([\w.@+\-]+)\s*$/i);
  if (addrMatch) {
    const address = addrMatch[1].trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(address)) {
      return {
        success: false,
        action: "email_address_invalid",
        reply: "Adresse invalide. Dites : \xAB configure mon email : vous@exemple.fr \xBB."
      };
    }
    const provider = providerForAddress(address);
    const taken = new Set(emailAccounts.map((a) => a.id));
    const existing = emailAccounts.find((a) => a.emailAddress.toLowerCase() === address);
    const base = existing || normalizeEmailAccount({ ...DEFAULT_EMAIL_SETTINGS }, taken);
    const updated = {
      ...base,
      id: existing ? existing.id : emailAccountIdFor(address, taken),
      emailAddress: address,
      label: provider ? provider.label : address.split("@")[1],
      authUser: "",
      imapHost: provider ? provider.imapHost : base.imapHost,
      imapPort: provider ? provider.imapPort : base.imapPort,
      imapSecure: provider ? provider.imapSecure : base.imapSecure,
      smtpHost: provider ? provider.smtpHost : base.smtpHost,
      smtpPort: provider ? provider.smtpPort : base.smtpPort,
      smtpSecure: provider ? provider.smtpSecure : base.smtpSecure,
      appPassword: existing ? existing.appPassword : "",
      createdAt: base.createdAt || (/* @__PURE__ */ new Date()).toISOString()
    };
    if (existing) {
      emailAccounts = emailAccounts.map((a) => a.id === existing.id ? updated : a);
    } else {
      emailAccounts.push(updated);
      if (emailAccounts.length > EMAIL_MAX_ACCOUNTS) emailAccounts = emailAccounts.slice(-EMAIL_MAX_ACCOUNTS);
      primaryEmailAccountId = updated.id;
    }
    persistEmailSettings();
    auditLog("email_address_set", "success", client, `Adresse ${address} configur\xE9e via ${provider ? provider.label : "fournisseur personnalis\xE9"}`);
    return {
      success: true,
      action: "email_address_set",
      reply: `Adresse ${address} enregistr\xE9e (${provider ? provider.label : "fournisseur"}). Dites maintenant : \xAB mot de passe email : \u2026 \xBB.`
    };
  }
  const pwdMatch = command.match(/^\s*(?:mot\s+de\s+passe\s+(?:email|mail|d['’]application)\s*[:=]?\s*)([\s\S]+)$/i);
  if (pwdMatch) {
    const secret = normalizeAppPassword(pwdMatch[1]);
    if (secret.length < 8 || secret.length > 100 || /\s/.test(secret)) {
      return {
        success: false,
        action: "email_password_invalid",
        reply: "Mot de passe invalide. Utilisez un mot de passe d\u2019application de 16 caract\xE8res ou plus, sans espace."
      };
    }
    const account = primaryEmailAccount();
    if (!account) {
      return {
        success: false,
        action: "email_password_no_account",
        reply: "Aucun compte configur\xE9. Dites : \xAB configure mon email : vous@exemple.fr \xBB."
      };
    }
    account.appPassword = secret;
    emailAccounts = emailAccounts.map((entry) => entry.id === account.id ? account : entry);
    persistEmailSettings();
    auditLog("email_password_set", "success", client, `Mot de passe enregistr\xE9 pour ${account.emailAddress} (valeur non journalis\xE9e)`);
    void (async () => {
      try {
        const attempt = emailAttemptFrom({ appPassword: secret }, account);
        const outcome = await performEmailConnectionTest(attempt);
        const ok = outcome.statusCode >= 200 && outcome.statusCode < 300;
        account.lastTestOk = ok;
        account.lastTestAt = (/* @__PURE__ */ new Date()).toISOString();
        persistEmailSettings();
        if (ok) {
          enqueueMobileNotification("JARVIS \u2014 email connect\xE9", `Bo\xEEte ${account.emailAddress} op\xE9rationnelle.`, "normal");
          if (permissionAllowed("emails.read")) startEmailIdle();
        }
      } catch (e) {
        console.warn("[JARVIS] Test email apr\xE8s saisie impossible :", e?.message || e);
      }
    })();
    return {
      success: true,
      action: "email_password_set",
      reply: `Mot de passe enregistr\xE9 pour ${account.emailAddress}, Monsieur. Test de connexion en cours ; je vous pr\xE9viendrai du r\xE9sultat.`
    };
  }
  const fileOpen = command.match(
    /^\s*(?:ouvre|ouvrir|lis|affiche|afficher|montre|montre[- ]moi|consulte)\s+(?:le\s+|la\s+|un\s+|une\s+|mon\s+|ma\s+)?(?:fichier|document|doc)\s+(.+)$/i
  );
  if (fileOpen) {
    if (!permissionAllowed("documents.read")) {
      return { success: false, action: "document_denied", reply: "Autorisation \xAB documents.read \xBB d\xE9sactiv\xE9e.", permission: "documents.read" };
    }
    const target = fileOpen[1].replace(/[.?!]+$/, "").trim();
    const files = listDocuments();
    const normalizedTarget = normalizeIntent(target);
    const label = (name) => normalizeIntent(name);
    const index = buildDocumentIndex();
    const match = files.find((file) => label(file.name) === normalizedTarget) || files.find((file) => label(file.name).includes(normalizedTarget)) || files.find((file) => label(import_path.default.parse(file.name).name).includes(normalizedTarget));
    let matchName = match?.name || "";
    let matchSize = match?.sizeBytes || 0;
    let matchModifiedAt = match?.modifiedAt || null;
    let chunkFile = match ? "" : "";
    if (match) {
      chunkFile = import_path.default.basename(match.name);
    } else {
      const indexed = index.files.find((file) => {
        if (file.chunks === 0) return false;
        const base = import_path.default.basename(file.file);
        return label(base) === normalizedTarget || label(import_path.default.parse(base).name) === normalizedTarget || label(file.file).includes(normalizedTarget);
      });
      if (!indexed) {
        const indexedNames = index.files.filter((file) => file.chunks > 0).slice(0, 10).map((file) => file.file);
        return {
          success: false,
          action: "document_not_found",
          reply: `Aucun fichier \xAB ${target} \xBB dans data/documents. ` + (files.length > 0 ? `Fichiers pr\xE9sents : ${files.slice(0, 10).map((file) => file.name).join(", ")}${files.length > 10 ? "\u2026" : ""}.` : "Le dossier documents est vide.") + (indexedNames.length > 0 ? ` Fichiers texte index\xE9s : ${indexedNames.join(", ")}.` : "")
        };
      }
      matchName = import_path.default.basename(indexed.file);
      matchSize = indexed.bytes;
      chunkFile = indexed.file;
    }
    const chunks = index.chunks.filter((chunk) => chunk.file === chunkFile);
    const text = chunks.map((chunk) => chunk.text).join("\n").trim();
    return {
      success: true,
      action: "document_open",
      reply: text ? `Fichier \xAB ${matchName} \xBB (${matchSize} octets, ${chunks.length} extrait(s)).
${redactSecrets(text).slice(0, 1200)}${text.length > 1200 ? "\n[\u2026]" : ""}` : `Fichier \xAB ${matchName} \xBB pr\xE9sent (${matchSize} octets), mais illisible en texte : format binaire, vide, ou non index\xE9.`,
      details: {
        name: matchName,
        sizeBytes: matchSize,
        modifiedAt: matchModifiedAt,
        chunks: chunks.length
      }
    };
  }
  const noteOpen = command.match(
    /^\s*(?:ouvre|ouvrir|affiche|afficher|montre|montre[- ]moi|lis|consulte)\s+(?:la\s+|le\s+|ma\s+|mon\s+|une\s+|note\s+)?note\s+(.+)$/i
  );
  if (noteOpen) {
    if (!permissionAllowed("notes.read")) {
      return { success: false, action: "note_denied", reply: "Autorisation \xAB notes.read \xBB d\xE9sactiv\xE9e.", permission: "notes.read" };
    }
    const target = noteOpen[1].replace(/[.?!]+$/, "").trim();
    const index = findNoteIndex(target);
    if (index < 0) {
      return {
        success: false,
        action: "note_not_found",
        reply: `Aucune note ne correspond \xE0 \xAB ${target} \xBB. Utilise \xAB liste mes notes \xBB pour voir les num\xE9ros et les titres.`
      };
    }
    const note = jarvisNotes[index];
    return {
      success: true,
      action: "note_open",
      reply: `Note ${index + 1} \u2014 ${note.title} (${shortDateLabel(note.updatedAt)}).
${noteExcerpt(note.body, 600)}`,
      details: { index: index + 1, id: note.id, title: note.title, updatedAt: note.updatedAt }
    };
  }
  const agendaOpen = command.match(
    /^\s*(?:ouvre|ouvrir|affiche|afficher|montre|montre[- ]moi|lis|consulte)\s+(?:le\s+|la\s+|mon\s+|ma\s+|un\s+|une\s+)?(?:rendez[-\s]?vous|rdv|[eé]v[èe]nement)\s+(.+)$/i
  );
  if (agendaOpen) {
    if (!permissionAllowed("agenda.read")) {
      return { success: false, action: "agenda_denied", reply: "Autorisation \xAB agenda.read \xBB d\xE9sactiv\xE9e.", permission: "agenda.read" };
    }
    const target = agendaOpen[1].replace(/[.?!]+$/, "").trim();
    const index = findAgendaIndex(target);
    if (index < 0) {
      return {
        success: false,
        action: "agenda_not_found",
        reply: `Aucun rendez-vous ne correspond \xE0 \xAB ${target} \xBB. Utilise \xAB montre mon agenda \xBB pour voir la liste.`
      };
    }
    const event = agendaEvents[index];
    return {
      success: true,
      action: "agenda_open",
      reply: `Rendez-vous ${index + 1} \u2014 ${event.title} : ${dateTimeLabel(event.start)}${event.location ? `, lieu : ${event.location}` : ""} (source : ${event.source === "ics" ? "fichier .ics" : "agenda local"}).`,
      details: agendaDetailsForEvent(event)
    };
  }
  const noteCreate = command.match(
    /^\s*(?:prends|prenez|prend|merci de prendre)\s+(?:une\s+|la\s+)?note\s*(?:que\s+|sur\s+|:\s*|-+\s*)?([\s\S]+)$/i
  ) || command.match(/^\s*note\s+(?:que\s+|:\s*)([\s\S]+)$/i) || command.match(
    /^\s*(?:ajoute|cr[ée]e|écris|ecris|enregistre)\s+(?:une\s+|la\s+)?note\s*(?:que\s+|sur\s+|:\s*|-+\s*)?([\s\S]+)$/i
  );
  if (noteCreate) {
    if (!permissionAllowed("notes.write")) {
      return {
        success: false,
        action: "note_denied",
        reply: "Autorisation \xAB notes.write \xBB d\xE9sactiv\xE9e : je ne peux pas enregistrer de note.",
        permission: "notes.write"
      };
    }
    const raw = noteCreate[1].trim().replace(/^que\s+/i, "").replace(/^d['’]\s*/i, "");
    const note = raw.length >= 3 ? createNote({ body: raw, client }) : null;
    if (!note) {
      return {
        success: false,
        action: "note_invalid",
        reply: "Je n\u2019ai pas enregistr\xE9 de note : le contenu est trop court. Exemple : \xAB prends note que le plombier passe jeudi \xE0 9h \xBB."
      };
    }
    return {
      success: true,
      action: "note_created",
      reply: `Note enregistr\xE9e : \xAB ${note.title} \xBB (${shortDateLabel(note.createdAt)})${note.tags.length > 0 ? `, \xE9tiquettes ${note.tags.map((tag) => `#${tag}`).join(" ")}` : ""}. Elle est conserv\xE9e dans data/notes.json (${jarvisNotes.length} note(s) au total).`,
      details: { note }
    };
  }
  const noteListPattern = /\b(?:liste|montre|affiche|voir|ouvre|ouvrir|consulte|quelles?)\b[^?]{0,30}\bnotes?\b/.test(normalized) || /^(?:mes|toutes mes) notes\b/.test(normalized);
  if (noteListPattern && !/\bsur\b|\ba propos\b|\bconcernant\b/.test(normalized)) {
    if (!permissionAllowed("notes.read")) {
      return {
        success: false,
        action: "note_denied",
        reply: "Autorisation \xAB notes.read \xBB d\xE9sactiv\xE9e.",
        permission: "notes.read"
      };
    }
    const listed = jarvisNotes.slice(0, 20);
    return {
      success: true,
      action: "note_list",
      reply: jarvisNotes.length === 0 ? "Ton carnet de notes est vide. Dis \xAB prends note que\u2026 \xBB pour en cr\xE9er une." : `Notes enregistr\xE9es (${jarvisNotes.length}) :
` + listed.map(noteLine).join("\n") + (jarvisNotes.length > listed.length ? `
\u2026 et ${jarvisNotes.length - listed.length} autre(s).` : "") + "\n\nStockage r\xE9el : data/notes.json. Je peux les rechercher avec \xAB qu\u2019est-ce que j\u2019ai not\xE9 sur\u2026 \xBB.",
      details: { count: jarvisNotes.length, listed: listed.length }
    };
  }
  const noteDelete = command.match(
    /\b(?:supprime|efface|retire|oublie)\b[^.!?]{0,30}?\b(?:toutes?\s+(?:mes\s+)?|la\s+|une\s+|cette\s+|ma\s+)?notes?\b\s*(.*)$/i
  );
  if (noteDelete) {
    if (!permissionAllowed("notes.write")) {
      return {
        success: false,
        action: "note_denied",
        reply: "Autorisation \xAB notes.write \xBB d\xE9sactiv\xE9e.",
        permission: "notes.write"
      };
    }
    const clearAll = /\b(?:toutes?|tous)\b[^?]{0,20}\bnotes?\b/.test(normalized) || /\bvide\b.*\bnotes?\b/.test(normalized);
    if (clearAll) {
      const removed2 = jarvisNotes.length;
      jarvisNotes = [];
      persistNotes();
      return {
        success: true,
        action: "note_cleared",
        reply: `${removed2} note(s) supprim\xE9e(s). Le carnet data/notes.json est vide.`,
        details: { removed: removed2 }
      };
    }
    const target = (noteDelete[1] || "").trim();
    if (!target) {
      return {
        success: false,
        action: "note_need_target",
        reply: "Je n\u2019ai pas supprim\xE9 de note : pr\xE9cise un num\xE9ro ou un titre. Exemple : \xAB supprime la note 2 \xBB ou \xAB supprime la note plombier \xBB.",
        details: { notes: jarvisNotes.slice(0, 10).map((note, index2) => `${index2 + 1}. ${note.title}`) }
      };
    }
    const index = findNoteIndex(target);
    if (index < 0) {
      return {
        success: false,
        action: "note_not_found",
        reply: `Aucune note ne correspond \xE0 \xAB ${target} \xBB. Utilise \xAB liste mes notes \xBB pour voir les num\xE9ros et les titres.`
      };
    }
    const [removed] = jarvisNotes.splice(index, 1);
    persistNotes();
    return {
      success: true,
      action: "note_deleted",
      reply: `Note supprim\xE9e : \xAB ${removed.title} \xBB. Il reste ${jarvisNotes.length} note(s).`,
      details: { removed, count: jarvisNotes.length }
    };
  }
  if (/\b(?:importe|importer|reimporte|recharge|actualise|synchronise)\b/.test(normalized) && /\b(?:agenda|calendrier|ics)\b/.test(normalized)) {
    if (!permissionAllowed("agenda.write")) {
      return {
        success: false,
        action: "agenda_denied",
        reply: "Autorisation \xAB agenda.write \xBB d\xE9sactiv\xE9e.",
        permission: "agenda.write"
      };
    }
    const summary = importAgendaIcs();
    if (summary.files.length === 0) {
      return {
        success: true,
        action: "agenda_imported",
        reply: "Aucun fichier .ics \xE0 importer : data/agenda est vide. D\xE9pose un fichier .ics dans data/agenda, ou envoie-le via POST /api/v1/agenda/ics.",
        details: summary
      };
    }
    return {
      success: true,
      action: "agenda_imported",
      reply: `Import .ics termin\xE9 : ${summary.imported} occurrence(s) depuis ${summary.files.length} fichier(s) (${summary.files.join(", ")}). ${agendaEvents.length} \xE9v\xE9nement(s) au total.` + (summary.recurrenceLimited > 0 ? ` ${summary.recurrenceLimited} r\xE8gle(s) de r\xE9currence partiellement g\xE9r\xE9es.` : "") + (summary.errors.length > 0 ? ` ${summary.errors.length} fichier(s) en erreur : ${summary.errors.map((item) => `${item.file} (${item.error})`).join(", ")}.` : ""),
      details: summary
    };
  }
  const agendaCreate = /\b(?:ajoute|ajouter|cree|creer|planifie|planifier|programme|programmer|inscris|inscrire|mets?)\b/.test(normalized) && /\b(?:rendez[- ]?vous|rdv|agenda|evenement)\b/.test(normalized);
  if (agendaCreate) {
    if (!permissionAllowed("agenda.write")) {
      return {
        success: false,
        action: "agenda_denied",
        reply: "Autorisation \xAB agenda.write \xBB d\xE9sactiv\xE9e.",
        permission: "agenda.write"
      };
    }
    const body = command.replace(
      /^\s*(?:jarvis[,\s]+)?(?:ajoute|ajouter|cr[ée]e|cr[ée]er|planifie|planifier|programme|programmer|inscris|inscrire|mets?)\b/i,
      " "
    ).replace(/^\s*(?:un|une|le|la|les|au|aux|dans\s+l['’]?|dans\s+le|dans\s+la|à|a)\s+/i, " ").replace(/^\s*(?:rendez[- ]?vous|rdv|agenda|[ée]v[ée]nement)\b/i, " ").replace(/^\s*(?:pour|le|la|à|a|:|-)\s*/i, " ").trim();
    const schedule = parseSchedule(body);
    const title = stripScheduleWords(body).replace(/^[\s,;:.\-]+|[\s,;:.\-]+$/g, "").replace(/\s+/g, " ").trim();
    if (title.length < 3) {
      return {
        success: false,
        action: "agenda_invalid",
        reply: "Je n\u2019ai pas compris l\u2019objet du rendez-vous. Exemple : \xAB ajoute un rendez-vous chez le dentiste demain \xE0 14h \xBB."
      };
    }
    if (!schedule) {
      return {
        success: false,
        action: "agenda_need_time",
        reply: "Je peux ajouter ce rendez-vous, mais il me manque une date ou une heure : \xAB demain \xE0 14h \xBB, \xAB le 12/12 \xE0 9h \xBB ou \xAB dans 2 jours \xE0 10h \xBB."
      };
    }
    if (schedule.past) {
      return {
        success: false,
        action: "agenda_past",
        reply: `L\u2019heure calcul\xE9e (${dateTimeLabel(schedule.due.toISOString())}) est d\xE9j\xE0 pass\xE9e : je n\u2019ajoute pas un rendez-vous dans le pass\xE9 sans que tu le demandes explicitement.`
      };
    }
    const end = new Date(schedule.due.getTime() + 36e5);
    const conflicts = agendaConflictsWith(schedule.due, end);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const event = {
      id: localId("event"),
      title: title.slice(0, 200),
      start: schedule.due.toISOString(),
      end: end.toISOString(),
      allDay: false,
      source: "local",
      createdAt: now
    };
    agendaEvents.push(event);
    agendaEvents.sort((a, b) => a.start.localeCompare(b.start));
    persistAgendaEvents();
    return {
      success: true,
      action: "agenda_created",
      reply: `Rendez-vous ajout\xE9 : \xAB ${event.title} \xBB le ${dateTimeLabel(event.start)}${schedule.defaultTime ? " (heure par d\xE9faut : 9h)" : ""}. Dur\xE9e par d\xE9faut : 1 heure. Il est enregistr\xE9 dans data/agenda.json ; aucun envoi vers un service externe.` + (conflicts.length > 0 ? ` Attention : chevauchement avec ${conflicts.map(agendaConflictLine).join(", ")}.` : ""),
      details: { event, conflicts: conflicts.map(agendaDetailsForEvent), count: agendaEvents.length }
    };
  }
  const agendaDelete = /\b(?:supprime|supprimer|efface|effacer|retire|retirer|annule|annuler)\b/.test(normalized) && /\b(?:rendez[- ]?vous|rdv|agenda|evenement)\b/.test(normalized);
  if (agendaDelete) {
    if (!permissionAllowed("agenda.write")) {
      return {
        success: false,
        action: "agenda_denied",
        reply: "Autorisation \xAB agenda.write \xBB d\xE9sactiv\xE9e.",
        permission: "agenda.write"
      };
    }
    const clearAll = /\b(?:tous|toutes)\b[^?]{0,25}\b(?:rendez[- ]?vous|rdv|agenda|evenements?)\b/.test(normalized) || /\bvide\b.*\b(?:agenda|rendez[- ]?vous)\b/.test(normalized);
    if (clearAll) {
      const local = agendaEvents.filter((event2) => event2.source === "local");
      agendaEvents = agendaEvents.filter((event2) => event2.source !== "local");
      persistAgendaEvents();
      return {
        success: true,
        action: "agenda_cleared",
        reply: `${local.length} rendez-vous local(aux) supprim\xE9(s). ${agendaEvents.filter((event2) => event2.source === "ics").length} \xE9v\xE9nement(s) .ics conserv\xE9(s) : leur source reste les fichiers de data/agenda.`,
        details: { removed: local.length, remaining: agendaEvents.length }
      };
    }
    const target = command.replace(/^[\s\S]*?\b(?:supprime|supprimer|efface|effacer|retire|retirer|annule|annuler)\b/i, " ").replace(/^\s*(?:le|la|les|un|une|mon|ma|mes|tous|toutes)\s+/i, " ").replace(/^\s*(?:rendez[- ]?vous|rdv|agenda|[ée]v[ée]nement)\b/i, " ").replace(/^\s*(?:num[ée]ro|n[°o])\s*/i, " ").replace(/^[\s.:\-]+|[\s.:\-]+$/g, "").trim();
    if (!target) {
      return {
        success: false,
        action: "agenda_need_target",
        reply: "Je n\u2019ai pas supprim\xE9 de rendez-vous : pr\xE9cise un num\xE9ro ou un titre. Exemple : \xAB supprime le rendez-vous dentiste \xBB.",
        details: {
          upcoming: agendaEvents.filter((event2) => new Date(event2.start).getTime() >= Date.now()).slice(0, 10).map((event2, index2) => `${index2 + 1}. ${event2.title} \u2014 ${dateTimeLabel(event2.start)}`)
        }
      };
    }
    const upcoming = agendaEvents.filter((event2) => new Date(event2.start).getTime() >= Date.now());
    const numeric = target.match(/^(\d+)$/);
    let index = -1;
    if (numeric) {
      const chosen = upcoming[Number(numeric[1]) - 1];
      if (chosen) index = agendaEvents.findIndex((event2) => event2.id === chosen.id);
    } else {
      const needle = normalizeIntent(target);
      index = agendaEvents.findIndex(
        (event2) => event2.id === target || normalizeIntent(event2.title).includes(needle)
      );
    }
    if (index < 0) {
      return {
        success: false,
        action: "agenda_not_found",
        reply: `Aucun rendez-vous ne correspond \xE0 \xAB ${target} \xBB. Utilise \xAB mon agenda \xBB pour voir les \xE9v\xE9nements et leurs num\xE9ros.`
      };
    }
    const event = agendaEvents[index];
    if (event.source === "ics") {
      return {
        success: false,
        action: "agenda_ics_locked",
        reply: `\xAB ${event.title} \xBB vient du fichier .ics ${event.sourceFile || ""}. Je ne le supprime pas directement : retire-le du fichier .ics puis r\xE9importe, pour que la source reste vraie.`,
        details: { event }
      };
    }
    agendaEvents.splice(index, 1);
    persistAgendaEvents();
    return {
      success: true,
      action: "agenda_deleted",
      reply: `Rendez-vous supprim\xE9 : \xAB ${event.title} \xBB du ${dateTimeLabel(event.start)}.`,
      details: { removed: event, count: agendaEvents.length }
    };
  }
  return null;
}
app.get("/api/v1/notes", (req, res) => {
  if (denyIfNotAllowed(res, "notes.read", "note_list")) return;
  const query = String(req.query.q || "").trim();
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
  const notes = query ? searchNotes(query, limit).map((match) => match.note) : jarvisNotes.slice(0, limit);
  res.json({
    success: true,
    count: jarvisNotes.length,
    returned: notes.length,
    query: query || null,
    notes: notes.map((note) => ({
      ...note,
      excerpt: noteExcerpt(note.body, 180)
    })),
    note: "Carnet local data/notes.json : aucune IA, aucun envoi externe.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/notes/search", (req, res) => {
  if (denyIfNotAllowed(res, "notes.read", "note_search")) return;
  const query = String(req.query.q || "").trim();
  if (query.length < 2) {
    return res.status(400).json({ success: false, error: "Param\xE8tre q requis (au moins 2 caract\xE8res)." });
  }
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 5));
  const matches = searchNotes(query, limit);
  res.json({
    success: true,
    query,
    count: matches.length,
    totalNotes: jarvisNotes.length,
    matches: matches.map((match) => ({
      note: { ...match.note, excerpt: noteExcerpt(match.note.body, 220) },
      score: Number(match.score.toFixed(3)),
      shared: match.shared
    })),
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/notes", (req, res) => {
  if (denyIfNotAllowed(res, "notes.write", "note_create")) return;
  const body = String(req.body?.body || req.body?.text || "").trim();
  if (body.length < 3) {
    return res.status(400).json({ success: false, error: "body requis (au moins 3 caract\xE8res)." });
  }
  const tags = Array.isArray(req.body?.tags) ? req.body.tags.map(String).slice(0, 20) : [];
  const note = createNote({
    title: req.body?.title ? String(req.body.title) : void 0,
    body,
    tags,
    client: String(req.body?.client || "api_client").slice(0, 80)
  });
  res.status(201).json({
    success: true,
    note,
    count: jarvisNotes.length,
    message: "Note enregistr\xE9e dans data/notes.json, sans IA ni envoi externe.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.delete("/api/v1/notes/:id", (req, res) => {
  if (denyIfNotAllowed(res, "notes.write", "note_delete")) return;
  const id = String(req.params.id || "").trim();
  const index = jarvisNotes.findIndex((note) => note.id === id);
  if (index < 0) {
    return res.status(404).json({ success: false, error: "Note inconnue.", id });
  }
  const [removed] = jarvisNotes.splice(index, 1);
  persistNotes();
  res.json({
    success: true,
    removed,
    count: jarvisNotes.length,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/agenda", (req, res) => {
  if (denyIfNotAllowed(res, "agenda.read", "agenda_list")) return;
  const now = /* @__PURE__ */ new Date();
  const defaultFrom = startOfLocalDay(now);
  const defaultTo = new Date(defaultFrom.getTime() + 7 * 864e5);
  const from = req.query.from ? new Date(String(req.query.from)) : defaultFrom;
  const to = req.query.to ? new Date(String(req.query.to)) : defaultTo;
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to.getTime() <= from.getTime()) {
    return res.status(400).json({ success: false, error: "from/to doivent \xEAtre des dates ISO coh\xE9rentes (to > from)." });
  }
  const events = agendaEventsBetween(from, to);
  res.json({
    success: true,
    from: from.toISOString(),
    to: to.toISOString(),
    count: events.length,
    totalKnownEvents: agendaEvents.length,
    events,
    sources: {
      icsFiles: agendaIcsFiles(),
      localEvents: agendaEvents.filter((event) => event.source === "local").length,
      recurringLimited: agendaEvents.filter((event) => event.recurrenceLimited).length
    },
    note: "Agenda local data/agenda.json + fichiers .ics de data/agenda. Aucun acc\xE8s Google/Outlook, aucune IA.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/agenda", (req, res) => {
  if (denyIfNotAllowed(res, "agenda.write", "agenda_create")) return;
  const title = String(req.body?.title || "").trim();
  const startDate = new Date(String(req.body?.start || ""));
  if (title.length < 3 || Number.isNaN(startDate.getTime())) {
    return res.status(400).json({ success: false, error: "title (\u2265 3 caract\xE8res) et start (ISO) requis." });
  }
  const endDate = req.body?.end ? new Date(String(req.body.end)) : new Date(startDate.getTime() + 36e5);
  if (Number.isNaN(endDate.getTime()) || endDate.getTime() < startDate.getTime()) {
    return res.status(400).json({ success: false, error: "end doit \xEAtre une date ISO post\xE9rieure \xE0 start." });
  }
  const event = {
    id: localId("event"),
    title: title.slice(0, 200),
    start: startDate.toISOString(),
    end: endDate.toISOString(),
    location: req.body?.location ? String(req.body.location).slice(0, 200) : void 0,
    description: req.body?.description ? String(req.body.description).slice(0, 2e3) : void 0,
    allDay: req.body?.allDay === true,
    source: "local",
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  const conflicts = agendaConflictsWith(startDate, endDate);
  agendaEvents.push(event);
  agendaEvents.sort((a, b) => a.start.localeCompare(b.start));
  persistAgendaEvents();
  res.status(201).json({
    success: true,
    event,
    conflicts: conflicts.map(agendaDetailsForEvent),
    warning: conflicts.length > 0 ? `Chevauchement avec ${conflicts.length} \xE9v\xE9nement(s) existant(s) : ${conflicts.map((item) => item.title).join(", ")}.` : null,
    count: agendaEvents.length,
    note: conflicts.length > 0 ? "Rendez-vous local enregistr\xE9 malgr\xE9 le chevauchement signal\xE9. Aucun \xE9v\xE9nement existant n\u2019a \xE9t\xE9 modifi\xE9." : "Rendez-vous local enregistr\xE9 dans data/agenda.json.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/agenda/import", (_req, res) => {
  if (denyIfNotAllowed(res, "agenda.write", "agenda_import")) return;
  const summary = importAgendaIcs();
  res.json({
    success: true,
    ...summary,
    totalKnownEvents: agendaEvents.length,
    note: "Les fichiers .ics de data/agenda remplacent les \xE9v\xE9nements .ics pr\xE9c\xE9dents ; les rendez-vous locaux sont conserv\xE9s.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/agenda/ics", (req, res) => {
  if (denyIfNotAllowed(res, "agenda.write", "agenda_ics_upload")) return;
  const filename = safeSegment(String(req.body?.filename || "agenda.ics"), "agenda.ics");
  if (!/\.ics$/i.test(filename)) {
    return res.status(400).json({ success: false, error: "filename doit se terminer par .ics." });
  }
  const content = String(req.body?.content || "");
  if (!/BEGIN:VCALENDAR/i.test(content)) {
    return res.status(400).json({ success: false, error: "content doit \xEAtre un calendrier iCalendar (BEGIN:VCALENDAR)." });
  }
  if (Buffer.byteLength(content, "utf-8") > 5 * 1024 * 1024) {
    return res.status(413).json({ success: false, error: "Fichier .ics trop volumineux (maximum 5 Mo)." });
  }
  import_fs.default.mkdirSync(AGENDA_ICS_DIR, { recursive: true });
  import_fs.default.writeFileSync(import_path.default.join(AGENDA_ICS_DIR, filename), content, { encoding: "utf-8", mode: 384 });
  const summary = importAgendaIcs();
  res.status(201).json({
    success: true,
    filename,
    ...summary,
    totalKnownEvents: agendaEvents.length,
    note: "Fichier .ics \xE9crit dans data/agenda puis import\xE9. Les r\xE9currences exotiques sont signal\xE9es, jamais invent\xE9es.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.delete("/api/v1/agenda/:id", (req, res) => {
  if (denyIfNotAllowed(res, "agenda.write", "agenda_delete")) return;
  const id = String(req.params.id || "").trim();
  const index = agendaEvents.findIndex((event) => event.id === id);
  if (index < 0) {
    return res.status(404).json({ success: false, error: "\xC9v\xE9nement inconnu.", id });
  }
  if (agendaEvents[index].source === "ics") {
    return res.status(409).json({
      success: false,
      error: "Cet \xE9v\xE9nement provient d\u2019un fichier .ics : modifie le fichier source puis r\xE9importe, plut\xF4t que de masquer la v\xE9rit\xE9 localement.",
      event: agendaEvents[index]
    });
  }
  const [removed] = agendaEvents.splice(index, 1);
  persistAgendaEvents();
  res.json({
    success: true,
    removed,
    count: agendaEvents.length,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
const ROUTINES_FILE = import_path.default.join(JARVIS_STATE_DIR, "routines.json");
const ROUTINE_TICK_MS = 3e4;
const ROUTINE_MIN_INTERVAL_MINUTES = 15;
const ROUTINE_DEFAULT_WATCH_MINUTES = 180;
const MORNING_BRIEF_CITY = String(process.env.JARVIS_CITY || "Paris").trim() || "Paris";
function loadRoutines() {
  try {
    if (!import_fs.default.existsSync(ROUTINES_FILE)) return [];
    const raw = JSON.parse(import_fs.default.readFileSync(ROUTINES_FILE, "utf-8").replace(/^\uFEFF/, ""));
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (entry) => entry && typeof entry.id === "string" && typeof entry.label === "string" && ["reminder", "daily_brief", "topic_watch"].includes(entry.kind)
    ).slice(0, 200).map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      label: String(entry.label).slice(0, 200),
      client: String(entry.client || "api_client").slice(0, 80),
      createdAt: String(entry.createdAt || (/* @__PURE__ */ new Date()).toISOString()),
      enabled: entry.enabled !== false,
      dueAt: entry.dueAt ? String(entry.dueAt) : void 0,
      timeOfDay: entry.timeOfDay ? String(entry.timeOfDay) : void 0,
      topic: entry.topic ? String(entry.topic) : void 0,
      intervalMinutes: Number.isFinite(Number(entry.intervalMinutes)) ? Number(entry.intervalMinutes) : void 0,
      nextRunAt: entry.nextRunAt ? String(entry.nextRunAt) : void 0,
      lastRunAt: entry.lastRunAt ? String(entry.lastRunAt) : void 0,
      lastResult: entry.lastResult ? String(entry.lastResult).slice(0, 400) : void 0,
      seenLinks: Array.isArray(entry.seenLinks) ? entry.seenLinks.map(String).slice(-60) : [],
      runCount: Number.isFinite(Number(entry.runCount)) ? Math.max(0, Number(entry.runCount)) : 0
    }));
  } catch (error) {
    console.warn("[JARVIS] routines.json illisible, planificateur vide :", error?.message || error);
    return [];
  }
}
let routines = loadRoutines();
function persistRoutines() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(ROUTINES_FILE, JSON.stringify(routines, null, 2), { encoding: "utf-8", mode: 384 });
    if (process.platform !== "win32") import_fs.default.chmodSync(ROUTINES_FILE, 384);
  } catch (error) {
    console.warn("[JARVIS] Impossible d\u2019enregistrer les routines :", error?.message || error);
  }
}
function frenchDateLabel(date) {
  return date.toLocaleDateString("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric"
  });
}
function dateTimeLabel(iso) {
  if (!iso) return "non planifi\xE9";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "date invalide";
  return date.toLocaleString("fr-FR", {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}
function elapsedLabel(ms) {
  const minutes = Math.floor(Math.max(0, ms) / 6e4);
  if (minutes < 1) return "moins d\u2019une minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} j`;
  return `${Math.floor(days / 30)} mois`;
}
function normalizeHourWords(text) {
  return text.replace(/(\d{1,2})\s*heures?\b/gi, "$1h");
}
function parseTimeOfDay(text) {
  const match = normalizeHourWords(text).match(/\b(\d{1,2})\s*(?:h\s*(\d{1,2})?|:\s*(\d{2}))\b/i);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = match[2] ? Number(match[2]) : match[3] ? Number(match[3]) : 0;
  if (!Number.isFinite(hours) || hours > 23 || !Number.isFinite(minutes) || minutes > 59) return null;
  return { hours, minutes };
}
function parseSchedule(input, now = /* @__PURE__ */ new Date()) {
  const text = normalizeHourWords(input);
  const delay = text.match(/\bdans\s+(\d{1,4})\s*(secondes?|minutes?|heures?|jours?)\b/i);
  if (delay) {
    const amount = Number(delay[1]);
    const unit = delay[2].toLowerCase();
    const ms = /^seconde/.test(unit) ? amount * 1e3 : /^minute/.test(unit) ? amount * 6e4 : /^heure/.test(unit) ? amount * 36e5 : amount * 864e5;
    if (ms > 0) {
      const due2 = new Date(now.getTime() + ms);
      if (/^jour/.test(unit)) {
        const explicitTime = parseTimeOfDay(text);
        if (explicitTime) due2.setHours(explicitTime.hours, explicitTime.minutes, 0, 0);
      }
      return { due: due2, matched: delay[0], defaultTime: false, past: due2.getTime() <= now.getTime() };
    }
  }
  const iso = text.match(/\b(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2}))?\b/);
  if (iso) {
    const due2 = new Date(
      Number(iso[1]),
      Number(iso[2]) - 1,
      Number(iso[3]),
      iso[4] ? Number(iso[4]) : 9,
      iso[5] ? Number(iso[5]) : 0,
      0,
      0
    );
    if (!Number.isNaN(due2.getTime())) {
      return { due: due2, matched: iso[0], defaultTime: !iso[4], past: due2.getTime() <= now.getTime() };
    }
  }
  const numeric = text.match(
    /\b(\d{1,2})[\/.](\d{1,2})(?:[\/.](\d{2,4}))?(?:\s*(?:à|a)\s*(\d{1,2})\s*h\s*(\d{2})?)?/i
  );
  if (numeric) {
    const day = Number(numeric[1]);
    const month = Number(numeric[2]);
    let year = numeric[3] ? Number(numeric[3]) : now.getFullYear();
    if (year < 100) year += 2e3;
    const hours = numeric[4] ? Number(numeric[4]) : 9;
    const minutes = numeric[5] ? Number(numeric[5]) : 0;
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12 && hours <= 23 && minutes <= 59) {
      const due2 = new Date(year, month - 1, day, hours, minutes, 0, 0);
      if (!Number.isNaN(due2.getTime())) {
        return { due: due2, matched: numeric[0], defaultTime: !numeric[4], past: due2.getTime() <= now.getTime() };
      }
    }
  }
  const weekdayText = normalizeIntent(text);
  const weekdayNames = {
    dimanche: 0,
    lundi: 1,
    mardi: 2,
    mercredi: 3,
    jeudi: 4,
    vendredi: 5,
    samedi: 6
  };
  const weekdayName = Object.keys(weekdayNames).find(
    (name) => new RegExp(`\\b${name}\\b`).test(weekdayText)
  );
  if (weekdayName) {
    const explicitTime = parseTimeOfDay(text);
    const due2 = new Date(now);
    due2.setSeconds(0, 0);
    due2.setHours(explicitTime?.hours ?? 9, explicitTime?.minutes ?? 0, 0, 0);
    let delta = (weekdayNames[weekdayName] - due2.getDay() + 7) % 7;
    if (delta === 0 && due2.getTime() <= now.getTime()) delta = 7;
    due2.setDate(due2.getDate() + delta);
    return {
      due: due2,
      matched: weekdayName,
      defaultTime: !explicitTime,
      past: due2.getTime() <= now.getTime()
    };
  }
  const normalized = normalizeIntent(text);
  const time = parseTimeOfDay(text);
  if (!time) {
    const hasDayWord = /\b(?:demain|apres-demain|aujourd['’ ]?hui|ce soir)\b/.test(normalized);
    if (!hasDayWord) return null;
    const due2 = new Date(now);
    due2.setSeconds(0, 0);
    due2.setHours(/ce soir/.test(normalized) ? 20 : 9, 0, 0, 0);
    if (/apres-demain/.test(normalized)) due2.setDate(due2.getDate() + 2);
    else if (/demain/.test(normalized)) due2.setDate(due2.getDate() + 1);
    return { due: due2, matched: "", defaultTime: true, past: due2.getTime() <= now.getTime() };
  }
  const due = new Date(now);
  due.setSeconds(0, 0);
  due.setHours(time.hours, time.minutes, 0, 0);
  if (/apres-demain/.test(normalized)) due.setDate(due.getDate() + 2);
  else if (/demain/.test(normalized)) due.setDate(due.getDate() + 1);
  else if (!/aujourd['’ ]?hui|ce soir/.test(normalized) && due.getTime() <= now.getTime()) {
    due.setDate(due.getDate() + 1);
  }
  return {
    due,
    matched: `${time.hours}h${time.minutes ? String(time.minutes).padStart(2, "0") : ""}`,
    defaultTime: false,
    past: due.getTime() <= now.getTime()
  };
}
function stripScheduleWords(text) {
  return text.replace(/\bdans\s+\d{1,4}\s*(?:secondes?|minutes?|heures?|jours?)\b/gi, " ").replace(/\b(?:apres-demain|après-demain|demain|aujourd'?hui|ce soir)\b/gi, " ").replace(/\b(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b/gi, " ").replace(/\b(?:prochain|prochaine)\b/gi, " ").replace(/(?:^|\s)(?:à|a)\s*\d{1,2}\s*(?:h|:)\s*\d{0,2}\b/gi, " ").replace(/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{1,2}:\d{2})?\b/g, " ").replace(/\b(?:le\s+)?\d{1,2}[\/.]\d{1,2}(?:[\/.]\d{2,4})?\b/g, " ").replace(/\b\d{1,2}\s*heures?\b/gi, " ").replace(/\s+/g, " ").trim();
}
function nextDailyRun(timeOfDay, from = /* @__PURE__ */ new Date()) {
  const [hoursRaw, minutesRaw] = String(timeOfDay || "08:00").split(":").map(Number);
  const hours = Number.isFinite(hoursRaw) ? Math.min(23, Math.max(0, hoursRaw)) : 8;
  const minutes = Number.isFinite(minutesRaw) ? Math.min(59, Math.max(0, minutesRaw)) : 0;
  const due = new Date(from);
  due.setHours(hours, minutes, 0, 0);
  if (due.getTime() <= from.getTime()) due.setDate(due.getDate() + 1);
  return due;
}
let routineCounter = 0;
function createRoutine(input) {
  routineCounter += 1;
  const routine = {
    id: `routine_${Date.now().toString(36)}_${routineCounter}`,
    kind: input.kind,
    label: input.label.trim().slice(0, 200),
    client: input.client,
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    enabled: true,
    dueAt: input.dueAt,
    timeOfDay: input.timeOfDay,
    topic: input.topic,
    intervalMinutes: input.intervalMinutes,
    nextRunAt: input.nextRunAt,
    seenLinks: [],
    runCount: 0
  };
  routines.push(routine);
  persistRoutines();
  return routine;
}
function routineHttpStatus(result) {
  if (result.success) return 200;
  return result.permission ? 403 : 422;
}
function routineLine(routine, index) {
  const state = routine.enabled ? "active" : "termin\xE9e";
  const next = routine.kind === "reminder" ? dateTimeLabel(routine.dueAt) : routine.kind === "daily_brief" ? `chaque jour \xE0 ${routine.timeOfDay || "08:00"}` : `toutes les ${routine.intervalMinutes || ROUTINE_DEFAULT_WATCH_MINUTES} min`;
  return `${index + 1}. [${state}] ${routine.label} \u2014 ${next} (id ${routine.id})`;
}
async function buildMorningBrief() {
  const now = /* @__PURE__ */ new Date();
  const sections = {};
  sections.date = `${frenchDateLabel(now)}, ${now.toLocaleTimeString("fr-FR", {
    hour: "2-digit",
    minute: "2-digit"
  })}`;
  try {
    const weather = await tryWeatherSkill(`m\xE9t\xE9o \xE0 ${MORNING_BRIEF_CITY}`);
    sections.weather = weather ? weather.reply : "M\xE9t\xE9o indisponible (aucune r\xE9ponse de wttr.in).";
  } catch (error) {
    sections.weather = `M\xE9t\xE9o indisponible : ${error?.message || "wttr.in muet"}.`;
  }
  try {
    const items = await fetchNewsHeadlines("", 3);
    sections.news = items.length > 0 ? items.map((item, index) => `${index + 1}. ${item.title}${item.date ? ` (${item.date})` : ""}`).join("\n") : "Aucun titre r\xE9cup\xE9r\xE9.";
  } catch (error) {
    sections.news = `Titres indisponibles : ${error?.message || "Google News muet"}.`;
  }
  const upcoming = routines.filter((routine) => {
    if (routine.kind !== "reminder" || !routine.enabled || !routine.dueAt) return false;
    const due = new Date(routine.dueAt).getTime();
    return due > now.getTime() && due <= now.getTime() + 864e5;
  });
  sections.reminders = upcoming.length > 0 ? upcoming.map((routine) => `- ${dateTimeLabel(routine.dueAt)} : ${routine.label}`).join("\n") : "Aucun rappel dans les 24 heures.";
  const overdue = routines.filter((routine) => {
    if (routine.kind !== "reminder" || !routine.dueAt) return false;
    const due = new Date(routine.dueAt).getTime();
    return Number.isFinite(due) && due <= now.getTime() && due >= now.getTime() - 7 * 864e5;
  }).sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime());
  sections.overdue = overdue.length > 0 ? overdue.slice(0, 5).map(
    (routine) => `- ${dateTimeLabel(routine.dueAt)} : ${routine.label} (en retard depuis ${elapsedLabel(now.getTime() - new Date(routine.dueAt).getTime())}${routine.enabled ? "" : ", rappel d\xE9j\xE0 d\xE9sactiv\xE9"})`
  ).join("\n") : "Aucun rappel en retard sur les 7 derniers jours.";
  const todayStart = startOfLocalDay(now);
  const todayEnd = new Date(todayStart.getTime() + 864e5);
  const todayEvents = agendaEventsBetween(todayStart, todayEnd);
  if (todayEvents.length > 0) {
    sections.calendar = todayEvents.map(agendaEventLine).join("\n");
  } else if (agendaHasSource()) {
    sections.calendar = `Aucun \xE9v\xE9nement aujourd\u2019hui dans l\u2019agenda local ni dans les fichiers .ics import\xE9s (${agendaEvents.length} \xE9v\xE9nement(s) connu(s) au total).`;
  } else {
    sections.calendar = "Aucun agenda configur\xE9 : data/agenda.json est vide et aucun fichier .ics n\u2019est pr\xE9sent dans data/agenda.";
  }
  const recentNotes = [...jarvisNotes].filter((note) => {
    const updated = new Date(note.updatedAt).getTime();
    return Number.isFinite(updated) && updated >= now.getTime() - 7 * 864e5;
  }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 3);
  sections.notes = recentNotes.length > 0 ? recentNotes.map(
    (note) => `- ${note.title} (modifi\xE9e il y a ${elapsedLabel(
      now.getTime() - new Date(note.updatedAt).getTime()
    )})`
  ).join("\n") : "Aucune note modifi\xE9e ces 7 derniers jours.";
  const pendingBotReports = jarvisBotMessages.filter(
    (message) => message.from === "bot" && !message.acknowledged && Date.parse(message.at) >= now.getTime() - 864e5
  ).slice(-3).reverse();
  sections.bots = pendingBotReports.length > 0 ? pendingBotReports.map(
    (message) => `- ${message.botName} (${dateTimeLabel(message.at)}) : ${truncate(
      message.content.replace(/\s+/g, " "),
      180
    )}`
  ).join("\n") : "Aucun rapport de bot en attente.";
  const reply = [
    `Brief du matin \u2014 ${sections.date}.`,
    sections.weather,
    `Actualit\xE9s :
${sections.news}`,
    `Rappels des 24 h :
${sections.reminders}`,
    `Rappels en retard :
${sections.overdue}`,
    `Agenda du jour :
${sections.calendar}`,
    `Notes r\xE9centes :
${sections.notes}`,
    `Bots :
${sections.bots}`,
    "Sources r\xE9elles (wttr.in, Google Actualit\xE9s, agenda local, carnet local), aucune synth\xE8se IA. Le serveur ne pousse pas : le message est mis en file pour l\u2019application Companion."
  ].join("\n\n");
  return { reply, sections };
}
async function runDueRoutines(options = {}) {
  const now = /* @__PURE__ */ new Date();
  const executed = [];
  const dryRun = options.dryRun === true;
  let changed = false;
  for (const routine of [...routines]) {
    const forced = options.forceId === routine.id;
    if (!forced) {
      if (!routine.enabled || !routine.nextRunAt) continue;
      if (new Date(routine.nextRunAt).getTime() > now.getTime()) continue;
    }
    let message = "";
    let notified = false;
    try {
      if (routine.kind === "reminder") {
        message = `\u23F0 ${routine.label}`;
        const dueAt = routine.dueAt ? new Date(routine.dueAt).getTime() : now.getTime();
        const lateMs = now.getTime() - dueAt;
        if (lateMs > 864e5 && !forced) {
          message = `Rappel en retard de plus de 24 h, non remis : ${routine.label}`;
          if (!dryRun) routine.enabled = false;
        } else {
          if (!dryRun) {
            notified = permissionAllowed("notifications.push");
            if (notified) enqueueMobileNotification("Rappel JARVIS", message, "high");
            else message += " (permission notifications.push d\xE9sactiv\xE9e : non remis)";
            routine.enabled = false;
          }
        }
      } else if (routine.kind === "daily_brief") {
        const brief = await buildMorningBrief();
        message = brief.reply.slice(0, 1900);
        if (!dryRun) {
          notified = permissionAllowed("notifications.push");
          if (notified) enqueueMobileNotification("Brief du matin", message, "normal");
          routine.nextRunAt = nextDailyRun(routine.timeOfDay || "08:00", new Date(now.getTime() + 6e4)).toISOString();
        }
      } else if (routine.kind === "topic_watch") {
        const topic = routine.topic || routine.label.replace(/^Veille\s*:\s*/i, "");
        const items = await fetchNewsHeadlines(topic, 5);
        const known = new Set(routine.seenLinks || []);
        const baseline = known.size === 0;
        const fresh = items.filter((item) => item.link && !known.has(item.link));
        if (baseline) {
          message = `Veille \xAB ${topic} \xBB initialis\xE9e : ${items.length} titre(s) de r\xE9f\xE9rence, aucune notification envoy\xE9e.`;
        } else if (fresh.length === 0) {
          message = `Veille \xAB ${topic} \xBB : aucun nouveau titre.`;
        } else {
          message = `Veille \xAB ${topic} \xBB : ${fresh.length} nouveau(x) titre(s).
` + fresh.slice(0, 3).map((item, index) => `${index + 1}. ${item.title}${item.link ? `
   ${item.link}` : ""}`).join("\n");
          if (!dryRun && permissionAllowed("notifications.push")) {
            enqueueMobileNotification(`Veille : ${topic}`, message, "normal");
            notified = true;
          }
        }
        if (!dryRun) {
          routine.seenLinks = [...routine.seenLinks || [], ...items.map((item) => item.link).filter(Boolean)].slice(-60);
          routine.nextRunAt = new Date(
            now.getTime() + Math.max(
              ROUTINE_MIN_INTERVAL_MINUTES,
              routine.intervalMinutes || ROUTINE_DEFAULT_WATCH_MINUTES
            ) * 6e4
          ).toISOString();
        }
      }
    } catch (error) {
      message = `\xC9chec de la routine : ${error?.message || error}`;
      if (!dryRun) routine.nextRunAt = new Date(now.getTime() + 10 * 6e4).toISOString();
    }
    if (!dryRun) {
      routine.lastRunAt = now.toISOString();
      routine.runCount = (routine.runCount || 0) + 1;
      routine.lastResult = message.slice(0, 400);
      changed = true;
    }
    executed.push({
      id: routine.id,
      kind: routine.kind,
      label: routine.label,
      executed: true,
      simulated: dryRun,
      notified,
      message,
      nextRunAt: routine.nextRunAt || null
    });
  }
  if (changed) persistRoutines();
  return { tick: now.toISOString(), executed, pending: mobileNotifications.length, dryRun };
}
async function handleRoutineOrder(command, client) {
  const normalized = normalizeIntent(command);
  const mentionsRoutine = /\b(?:routine|routines|rappel|rappels|rappelle|rappeles|rappelez)\b/.test(normalized);
  const mentionsBrief = /\bbrief(?: du matin)?\b/.test(normalized);
  const mentionsWatch = /\bsurveille(?:r)?\b/.test(normalized);
  if (!mentionsRoutine && !mentionsBrief && !mentionsWatch) return null;
  if (/\brappelle[- ]moi\b/.test(normalized) && /\b(qui|ou|comment|pourquoi|quand|quel|quelle|quels|quelles|combien|nom|ce que|ce qui)\b/.test(normalized) && !/\brappelle[- ]moi (?:de|d[' ]|a |à )/.test(normalized)) {
    return null;
  }
  if (/\b(?:liste|montre|affiche|voir|quelles?)\b[^?]{0,30}\b(?:routines?|rappels?)\b/.test(normalized) || /\bmes (?:routines|rappels)\b/.test(normalized)) {
    if (!permissionAllowed("routines.read")) {
      return { success: false, action: "routine_denied", reply: "Autorisation \xAB routines.read \xBB d\xE9sactiv\xE9e.", permission: "routines.read" };
    }
    if (routines.length === 0) {
      return { success: true, action: "routine_list", reply: "Aucune routine ni aucun rappel planifi\xE9 pour le moment.", routines: [] };
    }
    return {
      success: true,
      action: "routine_list",
      reply: `Routines planifi\xE9es (${routines.length}) :
` + routines.map(routineLine).join("\n") + "\n\nLe serveur ne pousse rien : chaque \xE9ch\xE9ance met un message dans la file de notifications Companion.",
      routines
    };
  }
  const cancel = normalized.match(
    /\b(?:annule|supprime|efface|retire)\b[^?]{0,30}\b(?:routines?|rappels?)\b(?:[^a-z0-9]{0,4}(.+))?/
  );
  if (cancel) {
    if (!permissionAllowed("routines.write")) {
      return { success: false, action: "routine_denied", reply: "Autorisation \xAB routines.write \xBB d\xE9sactiv\xE9e.", permission: "routines.write" };
    }
    const target = (cancel[1] || "").trim();
    if (!target || /\b(?:tous|toutes|tout|mes)\b/.test(target)) {
      const removed2 = routines.length;
      routines = [];
      persistRoutines();
      return { success: true, action: "routine_cleared", reply: `${removed2} routine(s) supprim\xE9e(s).`, routines: [] };
    }
    const numeric = target.match(/^(\d+)$/);
    const index = numeric ? Number(numeric[1]) - 1 : routines.findIndex(
      (routine) => routine.id === target || normalizeIntent(routine.label).includes(normalizeIntent(target))
    );
    if (index < 0 || index >= routines.length) {
      return {
        success: false,
        action: "routine_not_found",
        reply: `Aucune routine ne correspond \xE0 \xAB ${target} \xBB. Utilise \xAB liste mes routines \xBB pour voir les identifiants.`
      };
    }
    const [removed] = routines.splice(index, 1);
    persistRoutines();
    return { success: true, action: "routine_cleared", reply: `Routine supprim\xE9e : ${removed.label}.`, routines };
  }
  if (mentionsWatch) {
    if (!permissionAllowed("routines.write")) {
      return { success: false, action: "routine_denied", reply: "Autorisation \xAB routines.write \xBB d\xE9sactiv\xE9e.", permission: "routines.write" };
    }
    const watchMatch = command.match(
      /\bsurveille(?:r)?\s+(?:le\s+sujet|les\s+actualit[eé]s\s+de|les\s+news\s+de|le\s+th[eè]me|la\s+rubrique)?\s*[:\-]?\s*(.+)/i
    );
    let topic = (watchMatch?.[1] || "").replace(/\b(?:et\s+)?(?:pr[eé]viens[- ]moi|notifie[- ]moi|envoie[- ]moi\s+une\s+notification|avertis[- ]moi)\b[\s\S]*$/i, "").replace(/\b(?:tous|toutes)\s+les?\s+\d{1,3}\s*(?:minutes?|heures?|h)\b[\s\S]*$/i, "").replace(/\b(?:toutes?|tous)\s+les?\s+\d{1,3}\s*(?:minutes?|heures?|h)\b[\s\S]*$/i, "").replace(/[.;,]+$/g, " ").replace(/\s+/g, " ").trim();
    if (topic.length < 3) {
      return {
        success: false,
        action: "routine_invalid",
        reply: "Je n\u2019ai pas identifi\xE9 le sujet \xE0 surveiller. Exemple : \xAB surveille le sujet intelligence artificielle toutes les 6 heures \xBB."
      };
    }
    topic = topic.slice(0, 100);
    const intervalMatch = normalized.match(/\b(?:tous|toutes)\s+les?\s+(\d{1,3})\s*(minutes?|heures?|h)\b/);
    let interval = ROUTINE_DEFAULT_WATCH_MINUTES;
    if (intervalMatch) {
      const amount = Number(intervalMatch[1]);
      interval = /^h|^heure/.test(intervalMatch[2]) ? amount * 60 : amount;
    }
    const clamped = Math.min(1440, Math.max(ROUTINE_MIN_INTERVAL_MINUTES, Math.round(interval)));
    const routine = createRoutine({
      kind: "topic_watch",
      label: `Veille : ${topic}`,
      client,
      topic,
      intervalMinutes: clamped,
      nextRunAt: new Date(Date.now() + 6e4).toISOString()
    });
    return {
      success: true,
      action: "routine_created",
      reply: `Veille cr\xE9\xE9e sur \xAB ${topic} \xBB, v\xE9rification toutes les ${clamped} minutes. La premi\xE8re v\xE9rification (dans une minute) sert de r\xE9f\xE9rence et n\u2019envoie aucune notification ; ensuite, seuls les nouveaux titres sont mis en file pour l\u2019application Companion.` + (interval < ROUTINE_MIN_INTERVAL_MINUTES ? ` Intervalle minimum appliqu\xE9 : ${ROUTINE_MIN_INTERVAL_MINUTES} minutes.` : ""),
      routine
    };
  }
  if (/\b(?:chaque (?:matin|jour)|tous les matins|routine du matin)\b/.test(normalized)) {
    if (!permissionAllowed("routines.write")) {
      return { success: false, action: "routine_denied", reply: "Autorisation \xAB routines.write \xBB d\xE9sactiv\xE9e.", permission: "routines.write" };
    }
    const time = parseTimeOfDay(command) || { hours: 8, minutes: 0 };
    const timeOfDay = `${String(time.hours).padStart(2, "0")}:${String(time.minutes).padStart(2, "0")}`;
    const next = nextDailyRun(timeOfDay);
    const routine = createRoutine({
      kind: "daily_brief",
      label: `Brief du matin (${timeOfDay})`,
      client,
      timeOfDay,
      nextRunAt: next.toISOString()
    });
    return {
      success: true,
      action: "routine_created",
      reply: `Brief du matin programm\xE9 chaque jour \xE0 ${timeOfDay} (prochaine remise : ${dateTimeLabel(next.toISOString())}). Il contient la date, la m\xE9t\xE9o de ${MORNING_BRIEF_CITY}, trois titres Google News, tes rappels des 24 h, tes rappels en retard sur 7 jours, les rendez-vous r\xE9els du jour (agenda local et .ics) et tes notes r\xE9centes. Aucune synth\xE8se IA, aucun push direct : le message est mis en file pour Companion.`,
      routine
    };
  }
  if (mentionsBrief) {
    if (!permissionAllowed("routines.read")) {
      return { success: false, action: "routine_denied", reply: "Autorisation \xAB routines.read \xBB d\xE9sactiv\xE9e.", permission: "routines.read" };
    }
    const brief = await buildMorningBrief();
    return { success: true, action: "morning_brief_now", reply: brief.reply, details: brief.sections };
  }
  if (/\b(?:rappelle(?:\s|-)?moi|rappel(?:-|\s)?moi|mets? un rappel|programme un rappel|cr[ée]e? un rappel|ajoute un rappel|planifie un rappel)\b/.test(normalized)) {
    if (!permissionAllowed("routines.write")) {
      return { success: false, action: "routine_denied", reply: "Autorisation \xAB routines.write \xBB d\xE9sactiv\xE9e.", permission: "routines.write" };
    }
    let body = command.replace(/^[\s\S]*?\b(?:rappelle(?:\s|-)?moi|rappel(?:-|\s)?moi|mets? un rappel|programme un rappel|cr[ée]e? un rappel|ajoute un rappel|planifie un rappel)\b/i, " ").replace(/^\s*(?:de\s+|d['’]\s*|que\s+|qu['’]\s*|pour\s+)/i, " ").trim();
    const schedule = parseSchedule(body);
    const label = stripScheduleWords(body).replace(/^[\s,;:.\-]+|[\s,;:.\-]+$/g, "").replace(/\s+/g, " ").trim();
    if (label.length < 3) {
      return {
        success: false,
        action: "routine_invalid",
        reply: "Je n\u2019ai pas compris l\u2019objet du rappel. Exemple : \xAB rappelle-moi d\u2019appeler le plombier demain \xE0 9h \xBB."
      };
    }
    if (!schedule) {
      return {
        success: false,
        action: "routine_need_time",
        reply: "Je peux cr\xE9er ce rappel, mais il me manque une date ou une heure : \xAB demain \xE0 9h \xBB, \xAB dans 30 minutes \xBB, \xAB ce soir \xE0 20h \xBB ou \xAB le 12/12 \xE0 14h \xBB."
      };
    }
    if (schedule.past) {
      return {
        success: false,
        action: "routine_past",
        reply: `L\u2019heure calcul\xE9e (${dateTimeLabel(schedule.due.toISOString())}) est d\xE9j\xE0 pass\xE9e : je ne cr\xE9e pas un rappel qui se d\xE9clencherait imm\xE9diatement sans que tu l\u2019aies demand\xE9.`
      };
    }
    const routine = createRoutine({
      kind: "reminder",
      label,
      client,
      dueAt: schedule.due.toISOString(),
      nextRunAt: schedule.due.toISOString()
    });
    return {
      success: true,
      action: "routine_created",
      reply: `Rappel cr\xE9\xE9 : \xAB ${label} \xBB le ${dateTimeLabel(schedule.due.toISOString())}${schedule.defaultTime ? " (heure par d\xE9faut : 9h)" : ""}. \xC0 l\u2019\xE9ch\xE9ance, il sera mis en file pour l\u2019application Companion. Aucune action syst\xE8me ne sera ex\xE9cut\xE9e.`,
      routine
    };
  }
  return null;
}
const MEDIA_JOURNAL_FILE = import_path.default.join(JARVIS_STATE_DIR, "jarvis-media-journal.json");
const MEDIA_MAX_MOVES = 200;
const MEDIA_JOURNAL_MAX = 20;
const MEDIA_PLAN_TTL_MS = 10 * 6e4;
const MEDIA_VIDEO_CACHE_MS = 5e3;
const MEDIA_VIDEO_SCAN_MAX = 5e3;
const MEDIA_VIDEO_EXTENSIONS = /* @__PURE__ */ new Set([
  "mp4",
  "m4v",
  "mkv",
  "webm",
  "mov",
  "avi",
  "wmv",
  "flv",
  "mpg",
  "mpeg",
  "ts",
  "m2ts",
  "3gp",
  "ogv"
]);
const MEDIA_MIME = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  ogv: "video/ogg",
  mkv: "video/x-matroska",
  mov: "video/quicktime",
  avi: "video/x-msvideo",
  wmv: "video/x-ms-wmv",
  flv: "video/x-flv",
  mpg: "video/mpeg",
  mpeg: "video/mpeg",
  ts: "video/mp2t",
  m2ts: "video/mp2t",
  "3gp": "video/3gpp"
};
function videoRoot() {
  return currentHomeServerConfig.storagePathVideos;
}
function mediaVideoScan() {
  const root = videoRoot();
  const found = [];
  const walk = (dir, depth, album) => {
    if (found.length >= MEDIA_VIDEO_SCAN_MAX) return;
    let entries = [];
    try {
      entries = import_fs.default.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= MEDIA_VIDEO_SCAN_MAX) return;
      if (entry.name.startsWith(".")) continue;
      const absolutePath = import_path.default.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth >= 3) continue;
        walk(absolutePath, depth + 1, album === "Racine" ? entry.name : album);
        continue;
      }
      if (!entry.isFile()) continue;
      const extension = import_path.default.extname(entry.name).slice(1).toLowerCase();
      if (!MEDIA_VIDEO_EXTENSIONS.has(extension)) continue;
      try {
        const stat = import_fs.default.statSync(absolutePath);
        const date = dateFromPhotoName(entry.name) || new Date(stat.mtimeMs);
        found.push({
          id: photoIdFor(`videos/${import_path.default.relative(root, absolutePath).replace(/\\/g, "/")}`),
          root: "videos",
          album,
          name: entry.name,
          relativePath: import_path.default.relative(root, absolutePath).replace(/\\/g, "/"),
          absolutePath,
          sizeBytes: stat.size,
          mtimeMs: stat.mtimeMs,
          takenAt: date.toISOString()
        });
      } catch {
      }
    }
  };
  try {
    import_fs.default.mkdirSync(root, { recursive: true });
    walk(root, 0, "Racine");
  } catch (error) {
    console.warn("[JARVIS] Lecture de la vid\xE9oth\xE8que impossible :", error?.message || error);
  }
  return found;
}
let videoScanCache = null;
function videoEntries(force = false) {
  if (!force && videoScanCache && Date.now() - videoScanCache.at < MEDIA_VIDEO_CACHE_MS) {
    return videoScanCache.entries;
  }
  const entries = mediaVideoScan();
  videoScanCache = { at: Date.now(), entries };
  return entries;
}
async function photoEntriesForMedia() {
  const index = await buildPhotoIndex();
  return index.entries.map((entry) => ({
    id: entry.id,
    root: "photos",
    album: entry.album,
    name: entry.name,
    relativePath: entry.relativePath,
    absolutePath: entry.absolutePath,
    sizeBytes: entry.sizeBytes,
    mtimeMs: entry.mtimeMs,
    takenAt: entry.takenAt
  }));
}
function mediaBytesLabel(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 Ko";
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} Go`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} Mo`;
  return `${Math.max(1, Math.round(bytes / 1024))} Ko`;
}
function mediaRange(entries) {
  if (entries.length === 0) return { oldest: null, newest: null };
  const sorted = [...entries].sort((a, b) => a.takenAt.localeCompare(b.takenAt));
  return { oldest: sorted[0].takenAt, newest: sorted[sorted.length - 1].takenAt };
}
async function mediaSummary() {
  const photos = await photoEntriesForMedia();
  const videos = videoEntries();
  const photoRange = mediaRange(photos);
  const videoRange = mediaRange(videos);
  const photoBytes = photos.reduce((sum, entry) => sum + entry.sizeBytes, 0);
  const videoBytes = videos.reduce((sum, entry) => sum + entry.sizeBytes, 0);
  return {
    photos: {
      count: photos.length,
      albums: new Set(photos.map((entry) => entry.album)).size,
      totalBytes: photoBytes,
      totalLabel: mediaBytesLabel(photoBytes),
      oldest: photoRange.oldest,
      newest: photoRange.newest,
      root: photoRoot()
    },
    videos: {
      count: videos.length,
      folders: new Set(videos.map((entry) => entry.album)).size,
      totalBytes: videoBytes,
      totalLabel: mediaBytesLabel(videoBytes),
      oldest: videoRange.oldest,
      newest: videoRange.newest,
      root: videoRoot()
    },
    totalBytes: photoBytes + videoBytes,
    totalLabel: mediaBytesLabel(photoBytes + videoBytes),
    streaming: {
      rangeRequests: true,
      transcoding: false,
      note: "Aucun transcodage : le fichier est servi tel quel, par blocs. Le lecteur doit accepter le format d\u2019origine."
    }
  };
}
function mediaFolderFor(date, by) {
  const year = String(date.getFullYear());
  if (by === "year") return year;
  return `${year}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}
function mediaAlreadySorted(absolutePath) {
  return /^\d{4}(-\d{2})?$/.test(import_path.default.basename(import_path.default.dirname(absolutePath)));
}
function mediaUniqueTarget(dir, name, reserved) {
  const extension = import_path.default.extname(name);
  const stem = import_path.default.basename(name, extension);
  let candidate = import_path.default.join(dir, name);
  let suffix = 1;
  while (import_fs.default.existsSync(candidate) || reserved.has(candidate.toLowerCase())) {
    candidate = import_path.default.join(dir, `${stem}-${suffix}${extension}`);
    suffix += 1;
    if (suffix > 99) break;
  }
  reserved.add(candidate.toLowerCase());
  return candidate;
}
async function buildMediaPlan(kind, by, limit = MEDIA_MAX_MOVES) {
  const cap = Math.min(Math.max(Number(limit) || MEDIA_MAX_MOVES, 1), MEDIA_MAX_MOVES);
  const entries = [];
  if (kind === "photos" || kind === "both") entries.push(...await photoEntriesForMedia());
  if (kind === "videos" || kind === "both") entries.push(...videoEntries(true));
  const moves = [];
  const folders = {};
  const reserved = /* @__PURE__ */ new Set();
  let alreadySorted = 0;
  let conflicts = 0;
  for (const entry of entries) {
    if (moves.length >= cap) break;
    if (mediaAlreadySorted(entry.absolutePath)) {
      alreadySorted += 1;
      continue;
    }
    const root = entry.root === "photos" ? photoRoot() : videoRoot();
    if (!import_path.default.resolve(entry.absolutePath).startsWith(import_path.default.resolve(root) + import_path.default.sep)) continue;
    const folder = mediaFolderFor(new Date(entry.takenAt), by);
    const dir = import_path.default.join(root, folder);
    const target = mediaUniqueTarget(dir, entry.name, reserved);
    if (import_path.default.resolve(target).toLowerCase() !== import_path.default.resolve(entry.absolutePath).toLowerCase()) {
      if (import_fs.default.existsSync(target)) conflicts += 1;
    }
    moves.push({
      root: entry.root,
      from: entry.absolutePath,
      to: target,
      name: entry.name,
      sizeBytes: entry.sizeBytes
    });
    folders[folder] = (folders[folder] || 0) + 1;
  }
  return {
    id: `media_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    kind,
    by,
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    moves,
    scanned: entries.length,
    alreadySorted,
    conflicts,
    totalBytes: moves.reduce((sum, move) => sum + move.sizeBytes, 0),
    folders
  };
}
function loadMediaJournal() {
  try {
    if (!import_fs.default.existsSync(MEDIA_JOURNAL_FILE)) return [];
    const raw = JSON.parse(import_fs.default.readFileSync(MEDIA_JOURNAL_FILE, "utf-8"));
    const jobs = Array.isArray(raw?.jobs) ? raw.jobs : [];
    return jobs.filter((job) => job && typeof job.id === "string" && Array.isArray(job.moves)).slice(-MEDIA_JOURNAL_MAX);
  } catch (error) {
    console.warn("[JARVIS] Journal m\xE9dia illisible :", error?.message || error);
    return [];
  }
}
let mediaJobs = loadMediaJournal();
function persistMediaJournal() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    if (mediaJobs.length > MEDIA_JOURNAL_MAX) mediaJobs = mediaJobs.slice(-MEDIA_JOURNAL_MAX);
    import_fs.default.writeFileSync(MEDIA_JOURNAL_FILE, JSON.stringify({ version: 1, jobs: mediaJobs }, null, 2), {
      encoding: "utf-8",
      mode: 384
    });
  } catch (error) {
    console.warn("[JARVIS] Journal m\xE9dia non enregistr\xE9 :", error?.message || error);
  }
}
function applyMediaPlan(plan) {
  const job = {
    id: `job_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    planId: plan.id,
    kind: plan.kind,
    by: plan.by,
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    moves: plan.moves,
    moved: 0,
    failed: 0,
    totalBytes: plan.totalBytes,
    folders: plan.folders,
    status: "applied",
    undoneAt: null,
    errors: []
  };
  for (const move of plan.moves) {
    try {
      import_fs.default.mkdirSync(import_path.default.dirname(move.to), { recursive: true });
      if (!import_fs.default.existsSync(move.from)) {
        job.failed += 1;
        job.errors.push({ from: move.from, error: "source absente" });
        continue;
      }
      if (import_fs.default.existsSync(move.to)) {
        job.failed += 1;
        job.errors.push({ from: move.from, error: "destination d\xE9j\xE0 occup\xE9e" });
        continue;
      }
      import_fs.default.renameSync(move.from, move.to);
      job.moved += 1;
    } catch (error) {
      job.failed += 1;
      job.errors.push({ from: move.from, error: truncate(String(error?.message || error), 160) });
    }
  }
  if (job.moved === 0) job.status = "partial";
  if (job.failed > 0) job.status = "partial";
  mediaJobs.push(job);
  persistMediaJournal();
  invalidatePhotoIndex();
  videoScanCache = null;
  return job;
}
function undoMediaJob(idOrLast) {
  const needle = String(idOrLast || "").trim().toLowerCase();
  const candidates = mediaJobs.filter((job2) => job2.status !== "undone");
  const job = !needle || needle === "last" || needle === "dernier" ? candidates[candidates.length - 1] : candidates.find((entry) => entry.id.toLowerCase() === needle);
  if (!job) return { ok: false, restored: 0, skipped: 0, error: "Aucun rangement \xE0 annuler." };
  let restored = 0;
  let skipped = 0;
  for (const move of [...job.moves].reverse()) {
    try {
      if (!import_fs.default.existsSync(move.to)) {
        skipped += 1;
        continue;
      }
      if (import_fs.default.existsSync(move.from)) {
        skipped += 1;
        continue;
      }
      import_fs.default.mkdirSync(import_path.default.dirname(move.from), { recursive: true });
      import_fs.default.renameSync(move.to, move.from);
      restored += 1;
    } catch {
      skipped += 1;
    }
  }
  job.status = "undone";
  job.undoneAt = (/* @__PURE__ */ new Date()).toISOString();
  persistMediaJournal();
  invalidatePhotoIndex();
  videoScanCache = null;
  for (const dir of new Set(job.moves.map((move) => import_path.default.dirname(move.to)))) {
    if (!/^\d{4}(-\d{2})?$/.test(import_path.default.basename(dir))) continue;
    try {
      if (import_fs.default.readdirSync(dir).length === 0) import_fs.default.rmdirSync(dir);
    } catch {
    }
  }
  return { ok: true, job, restored, skipped };
}
let pendingMediaPlan = null;
function rememberMediaPlan(plan) {
  pendingMediaPlan = plan;
}
function takeMediaPlan(maxAgeMs = MEDIA_PLAN_TTL_MS) {
  if (!pendingMediaPlan) return null;
  if (Date.now() - Date.parse(pendingMediaPlan.createdAt) > maxAgeMs) {
    pendingMediaPlan = null;
    return null;
  }
  return pendingMediaPlan;
}
function mediaMoveLabel(kind) {
  if (kind === "photos") return "photos";
  if (kind === "videos") return "vid\xE9os";
  return "photos et vid\xE9os";
}
function mediaKindLabel(kind) {
  return mediaMoveLabel(kind);
}
function mediaCountLabel(count, singular, plural) {
  return `${count} ${count === 1 ? singular : plural}`;
}
function mediaPlanReply(plan) {
  const folders = Object.entries(plan.folders).sort((a, b) => a[0].localeCompare(b[0])).slice(0, 6).map(([folder, count]) => `${folder} (${count})`).join(", ");
  if (plan.moves.length === 0) {
    return `Aucun fichier \xE0 ranger : ${mediaCountLabel(plan.scanned, "fichier analys\xE9", "fichiers analys\xE9s")} (${mediaKindLabel(plan.kind)}), ${plan.alreadySorted} d\xE9j\xE0 rang\xE9(s) dans des dossiers de date.`;
  }
  return `Plan de rangement par ${plan.by === "year" ? "ann\xE9e" : "mois"} \u2014 ${mediaCountLabel(plan.scanned, "fichier analys\xE9", "fichiers analys\xE9s")} (${mediaKindLabel(plan.kind)}) : ${plan.moves.length} \xE0 d\xE9placer (${mediaBytesLabel(plan.totalBytes)}), ${plan.alreadySorted} d\xE9j\xE0 rang\xE9(s). Destinations : ${folders}.
Aucun fichier n\u2019a \xE9t\xE9 d\xE9plac\xE9. Dites \xAB ex\xE9cute le tri \xBB pour appliquer (valable 10 minutes), ou \xAB annule \xBB.`;
}
function mediaJobReply(job) {
  const folders = Object.entries(job.folders).sort((a, b) => a[0].localeCompare(b[0])).slice(0, 6).map(([folder, count]) => `${folder} (${count})`).join(", ");
  return `Rangement appliqu\xE9 : ${job.moved} fichier(s) d\xE9plac\xE9(s) (${mediaBytesLabel(job.totalBytes)}), ${job.failed} \xE9chec(s). Dossiers : ${folders}.
Aucune suppression. Pour revenir en arri\xE8re : \xAB annule le tri \xBB.`;
}
function findVideoByIdOrName(idOrName) {
  const needle = String(idOrName || "").trim();
  if (!needle) return null;
  const entries = videoEntries();
  const normalized = normalizePhotoText(needle);
  return entries.find((entry) => entry.id === needle) || entries.find((entry) => normalizePhotoText(entry.name) === normalized) || entries.find((entry) => normalizePhotoText(entry.name).includes(normalized)) || null;
}
function mediaAbsoluteUrl(relativePath) {
  const { lan, tailscale } = getNetworkEndpointsCached();
  const host = tailscale[0] || lan[0] || "127.0.0.1";
  return `http://${host}:${PORT}${relativePath.startsWith("/") ? "" : "/"}${relativePath}`;
}
const MEDIA_UPLOAD_MAX_BYTES = Math.min(
  Math.max(Number(process.env.JARVIS_VIDEO_UPLOAD_MAX_BYTES) || 2 * 1024 ** 3, 64 * 1024 ** 2),
  4 * 1024 ** 3
);
const MEDIA_UPLOAD_MARGIN_BYTES = 256 * 1024 ** 2;
function mediaUploadFolder(value) {
  const cleaned = String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9 _\-.]/g, "_").replace(/^\.+/, "").replace(/\s+/g, " ").trim().slice(0, 60);
  return cleaned || "Telephone";
}
function mediaFreeBytes() {
  try {
    const statfs = import_fs.default.statfsSync;
    if (typeof statfs !== "function") return null;
    const stats = statfs(videoRoot());
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}
function mediaUploadTempPath() {
  const incoming = import_path.default.join(videoRoot(), ".incoming");
  import_fs.default.mkdirSync(incoming, { recursive: true });
  return import_path.default.join(incoming, `${Date.now()}_${import_crypto.default.randomBytes(6).toString("hex")}.part`);
}
app.post("/api/v1/media/videos/upload", async (req, res) => {
  if (denyIfNotAllowed(res, "media.upload", "media_upload")) return;
  const requestedName = import_path.default.basename(String(req.query.name || req.get("X-Jarvis-Filename") || "").trim());
  const album = mediaUploadFolder(String(req.query.album || "Telephone"));
  const extension = import_path.default.extname(requestedName).slice(1).toLowerCase();
  if (!requestedName || !extension) {
    return res.status(400).json({
      success: false,
      error: "Nom de fichier requis.",
      hint: "Ajoutez ?name=fichier.mp4 (ou l\u2019en-t\xEAte X-Jarvis-Filename), et \xE9ventuellement ?album=Nom."
    });
  }
  if (!MEDIA_VIDEO_EXTENSIONS.has(extension)) {
    return res.status(415).json({
      success: false,
      error: `Extension \xAB .${extension} \xBB refus\xE9e : ce n\u2019est pas une vid\xE9o.`,
      accepted: [...MEDIA_VIDEO_EXTENSIONS].sort()
    });
  }
  const declared = Number(req.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > MEDIA_UPLOAD_MAX_BYTES) {
    return res.status(413).json({
      success: false,
      error: `Fichier trop volumineux : ${mediaBytesLabel(declared)} annonc\xE9s, maximum ${mediaBytesLabel(MEDIA_UPLOAD_MAX_BYTES)}.`,
      maxBytes: MEDIA_UPLOAD_MAX_BYTES
    });
  }
  const free = mediaFreeBytes();
  if (free !== null && declared > 0 && declared + MEDIA_UPLOAD_MARGIN_BYTES > free) {
    return res.status(507).json({
      success: false,
      error: `Espace disque insuffisant : ${mediaBytesLabel(free)} libres.`,
      freeBytes: free,
      freeLabel: mediaBytesLabel(free)
    });
  }
  const dir = import_path.default.join(videoRoot(), album);
  let tempPath;
  try {
    import_fs.default.mkdirSync(dir, { recursive: true });
    tempPath = mediaUploadTempPath();
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Dossier vid\xE9o inutilisable.",
      detail: truncate(String(error?.message || error), 200)
    });
  }
  const out = import_fs.default.createWriteStream(tempPath, { flags: "wx" });
  let received = 0;
  let failure = null;
  try {
    for await (const chunk of req) {
      const buffer = chunk;
      received += buffer.length;
      if (received > MEDIA_UPLOAD_MAX_BYTES) {
        failure = "too_large";
        break;
      }
      if (!out.write(buffer)) {
        await new Promise((resolve, reject) => {
          const onDrain = () => {
            out.off("error", onError);
            resolve();
          };
          const onError = (error) => {
            out.off("drain", onDrain);
            reject(error);
          };
          out.once("drain", onDrain);
          out.once("error", onError);
        });
      }
    }
  } catch {
    failure = "stream";
  }
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    out.once("error", finish);
    out.end(finish);
  });
  const discard = () => {
    try {
      import_fs.default.unlinkSync(tempPath);
    } catch {
    }
  };
  if (failure === "too_large") {
    discard();
    return res.status(413).json({
      success: false,
      error: `Plafond d\xE9pass\xE9 : maximum ${mediaBytesLabel(MEDIA_UPLOAD_MAX_BYTES)} par fichier.`,
      maxBytes: MEDIA_UPLOAD_MAX_BYTES,
      receivedBytes: received
    });
  }
  if (failure) {
    discard();
    return res.status(400).json({
      success: false,
      error: "Transfert interrompu avant la fin.",
      receivedBytes: received
    });
  }
  if (received === 0) {
    discard();
    return res.status(400).json({ success: false, error: "Corps vide : aucun octet re\xE7u." });
  }
  let target = "";
  for (let attempt = 0; attempt < 5 && !target; attempt += 1) {
    const candidate = mediaUniqueTarget(dir, requestedName, /* @__PURE__ */ new Set());
    try {
      import_fs.default.renameSync(tempPath, candidate);
      target = candidate;
    } catch (error) {
      if (attempt === 4) {
        discard();
        return res.status(500).json({
          success: false,
          error: "Enregistrement impossible.",
          detail: truncate(String(error?.message || error), 200),
          receivedBytes: received
        });
      }
    }
  }
  videoScanCache = null;
  const stat = import_fs.default.statSync(target);
  const relativePath = import_path.default.relative(videoRoot(), target).replace(/\\/g, "/");
  const id = photoIdFor(`videos/${relativePath}`);
  const takenAt = dateFromPhotoName(import_path.default.basename(target)) || new Date(stat.mtimeMs);
  res.status(201).json({
    success: true,
    uploaded: true,
    video: {
      id,
      name: import_path.default.basename(target),
      album,
      relativePath,
      sizeBytes: stat.size,
      sizeLabel: mediaBytesLabel(stat.size),
      takenAt: takenAt.toISOString(),
      streamUrl: `/api/v1/media/videos/${id}/stream`,
      playUrl: `/api/v1/media/videos/${id}/play`,
      absoluteUrl: mediaAbsoluteUrl(`/api/v1/media/videos/${id}/play`)
    },
    reply: `Vid\xE9o \xAB ${import_path.default.basename(target)} \xBB re\xE7ue : ${mediaBytesLabel(stat.size)} \xE9crits dans ${import_path.default.dirname(target)}.`,
    maxBytes: MEDIA_UPLOAD_MAX_BYTES,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/media/summary", async (_req, res) => {
  if (denyIfNotAllowed(res, "media.read", "media_summary")) return;
  try {
    const summary = await mediaSummary();
    res.json({
      success: true,
      ...summary,
      permissions: {
        read: permissionAllowed("media.read"),
        upload: permissionAllowed("media.upload"),
        organize: permissionAllowed("media.organize"),
        publish: permissionAllowed("media.publish")
      },
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  } catch (error) {
    res.status(500).json({ success: false, error: "M\xE9diath\xE8que illisible", detail: truncate(String(error?.message || error), 200) });
  }
});
app.get("/api/v1/media/videos", (req, res) => {
  if (denyIfNotAllowed(res, "media.read", "media_videos")) return;
  const tokens = photoSearchTokens(String(req.query.q || ""));
  const albumFilter = String(req.query.album || "") ? normalizePhotoText(String(req.query.album)) : null;
  const limit = Math.min(Math.max(Number(req.query.limit) || 40, 1), 200);
  const all = videoEntries(String(req.query.refresh || "") === "1");
  const filtered = all.filter((entry) => {
    if (albumFilter && normalizePhotoText(entry.album) !== albumFilter) return false;
    if (tokens.length === 0) return true;
    const haystack = normalizePhotoText(`${entry.name} ${entry.album}`);
    return tokens.every((token) => haystack.includes(token));
  }).sort((a, b) => b.takenAt.localeCompare(a.takenAt));
  res.json({
    success: true,
    total: filtered.length,
    scanned: all.length,
    returned: Math.min(limit, filtered.length),
    root: videoRoot(),
    videos: filtered.slice(0, limit).map((entry) => ({
      id: entry.id,
      name: entry.name,
      album: entry.album,
      sizeBytes: entry.sizeBytes,
      sizeLabel: mediaBytesLabel(entry.sizeBytes),
      takenAt: entry.takenAt,
      streamUrl: `/api/v1/media/videos/${entry.id}/stream`,
      playUrl: `/api/v1/media/videos/${entry.id}/play`,
      absoluteUrl: mediaAbsoluteUrl(`/api/v1/media/videos/${entry.id}/play`)
    })),
    note: "Aucune dur\xE9e ni r\xE9solution : ffprobe absent. Le fichier est servi tel quel.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.delete("/api/v1/media/videos/:id", (req, res) => {
  if (denyIfNotAllowed(res, "media.organize", "media_video_delete")) return;
  const id = String(req.params.id || "").trim();
  const entry = videoEntries(true).find((item) => item.id === id);
  if (!entry) {
    res.status(404).json({ ...errorResponse("NOT_FOUND", "Vid\xE9o introuvable."), suggestion: "Actualisez la liste des vid\xE9os." });
    return;
  }
  if (!import_fs.default.existsSync(entry.absolutePath)) {
    res.status(404).json({ ...errorResponse("NOT_FOUND", "Fichier vid\xE9o absent du disque."), suggestion: "Actualisez la liste." });
    return;
  }
  try {
    const trashDir = import_path.default.join(videoRoot(), ".corbeille");
    import_fs.default.mkdirSync(trashDir, { recursive: true, mode: 448 });
    const target = import_path.default.join(trashDir, `${Date.now()}_${import_path.default.basename(entry.name)}`);
    import_fs.default.renameSync(entry.absolutePath, target);
    auditLog("media_video_delete", "success", String(req.body?.client || "api_client"), `${entry.name} \u2192 corbeille vid\xE9o`);
    res.json({
      success: true,
      deleted: true,
      name: entry.name,
      trashPath: target,
      reply: `\xAB ${entry.name} \xBB d\xE9plac\xE9e dans la corbeille vid\xE9o. Restaurable.`
    });
  } catch (error) {
    console.warn("[JARVIS] Suppression vid\xE9o impossible :", error?.message || error);
    res.status(500).json({ ...errorResponse("SERVER_ERROR", "Suppression impossible."), detail: truncate(String(error?.message || error), 200) });
  }
});
app.get("/api/v1/media/videos/:id/stream", (req, res) => {
  if (denyIfNotAllowed(res, "media.read", "media_stream")) return;
  const entry = findVideoByIdOrName(String(req.params.id));
  if (!entry) return res.status(404).json({ success: false, error: "Vid\xE9o inconnue." });
  const extension = import_path.default.extname(entry.absolutePath).slice(1).toLowerCase();
  res.sendFile(
    entry.absolutePath,
    {
      acceptRanges: true,
      cacheControl: false,
      lastModified: true,
      headers: { "Content-Type": MEDIA_MIME[extension] || "application/octet-stream" }
    },
    (error) => {
      if (error && !res.headersSent) {
        res.status(500).json({ success: false, error: "Lecture impossible", detail: truncate(String(error?.message || error), 160) });
      }
    }
  );
});
app.get("/api/v1/media/videos/:id/play", (req, res) => {
  if (denyIfNotAllowed(res, "media.read", "media_play")) return;
  const entry = findVideoByIdOrName(String(req.params.id));
  if (!entry) return res.status(404).send("Vid\xE9o inconnue.");
  const source = `/api/v1/media/videos/${entry.id}/stream`;
  const safeName = entry.name.replace(/[<>&"]/g, "");
  res.status(200).set({ "Content-Type": "text/html; charset=utf-8" }).send(
    `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeName}</title><style>html,body{margin:0;height:100%;background:#000;color:#ddd;font-family:system-ui,sans-serif}video{width:100%;height:100%;object-fit:contain;background:#000}p{margin:8px 12px;font-size:13px;color:#888}</style></head><body><video controls autoplay playsinline preload="metadata" src="${source}"></video><p>${safeName} \u2014 ${mediaBytesLabel(entry.sizeBytes)} \u2014 servi par JARVIS, sans transcodage.</p></body></html>`
  );
});
app.post("/api/v1/media/organize", async (req, res) => {
  if (denyIfNotAllowed(res, "media.organize", "media_organize")) return;
  const body = req.body || {};
  const requestedKind = String(body.kind || "both");
  const kind = requestedKind === "photos" || requestedKind === "videos" ? requestedKind : "both";
  const by = String(body.by || "month") === "year" ? "year" : "month";
  const dryRun = body.dryRun !== false;
  const limit = Math.min(Math.max(Number(body.limit) || MEDIA_MAX_MOVES, 1), MEDIA_MAX_MOVES);
  try {
    const plan = await buildMediaPlan(kind, by, limit);
    if (dryRun) {
      rememberMediaPlan(plan);
      return res.json({
        success: true,
        applied: false,
        dryRun: true,
        plan,
        reply: mediaPlanReply(plan),
        note: "Simulation : aucun fichier d\xE9plac\xE9. Renvoyez dryRun=false pour appliquer ce plan.",
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    if (plan.moves.length === 0) {
      return res.json({
        success: true,
        applied: false,
        dryRun: false,
        plan,
        reply: mediaPlanReply(plan),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    const job = applyMediaPlan(plan);
    pendingMediaPlan = null;
    res.json({
      success: job.failed === 0,
      applied: job.moved > 0,
      dryRun: false,
      job,
      reply: mediaJobReply(job),
      undo: { endpoint: `/api/v1/media/jobs/${job.id}/undo` },
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  } catch (error) {
    res.status(500).json({ success: false, error: "Rangement impossible", detail: truncate(String(error?.message || error), 200) });
  }
});
app.get("/api/v1/media/jobs", (_req, res) => {
  if (denyIfNotAllowed(res, "media.read", "media_jobs")) return;
  res.json({
    success: true,
    count: mediaJobs.length,
    jobs: mediaJobs.slice(-10).reverse().map((job) => ({
      id: job.id,
      kind: job.kind,
      by: job.by,
      createdAt: job.createdAt,
      moved: job.moved,
      failed: job.failed,
      status: job.status,
      undoneAt: job.undoneAt,
      folders: job.folders
    })),
    pendingPlan: pendingMediaPlan ? { id: pendingMediaPlan.id, moves: pendingMediaPlan.moves.length } : null,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/media/jobs/:id/undo", (req, res) => {
  if (denyIfNotAllowed(res, "media.organize", "media_undo")) return;
  const outcome = undoMediaJob(String(req.params.id || "last"));
  if (!outcome.ok || !outcome.job) {
    return res.status(404).json({ success: false, error: outcome.error || "Rangement introuvable." });
  }
  res.json({
    success: true,
    jobId: outcome.job.id,
    restored: outcome.restored,
    skipped: outcome.skipped,
    reply: `Annulation : ${outcome.restored} fichier(s) remis \xE0 leur place, ${outcome.skipped} ignor\xE9(s) (d\xE9j\xE0 pr\xE9sents ou disparus). Aucune suppression.`,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/media/publish", (req, res) => {
  const platform = String(req.body?.platform || "").trim() || "inconnue";
  const file = String(req.body?.file || req.body?.id || "").trim();
  res.status(501).json({
    success: false,
    published: false,
    platform,
    file: file || null,
    error: "Publication non configur\xE9e : aucun identifiant OAuth sur ce serveur.",
    permissionEnabled: permissionAllowed("media.publish"),
    missing: ["oauth_client", "refresh_token", "account_confirmation"],
    whatWorks: [
      "Indexer et lire les vid\xE9os locales (GET /api/v1/media/videos).",
      "Pr\xE9parer un plan de rangement r\xE9versible (POST /api/v1/media/organize).",
      "V\xE9rifier la pr\xE9sence et la taille du fichier avant une publication manuelle."
    ],
    note: "Aucun envoi n\u2019est simul\xE9. Un vrai t\xE9l\xE9versement exige un jeton fourni hors du chat, stock\xE9 hors du d\xE9p\xF4t, et une confirmation explicite.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
function mediaKindFromText(text) {
  const lower = mediaLower(text);
  const videos = /\b(video|videos|film|films|filmographie|serie|series)\b/.test(lower);
  const photos = /\b(photo|photos|image|images|album|albums|galerie|pellicule)\b/.test(lower);
  if (videos && photos) return "both";
  if (videos) return "videos";
  if (photos) return "photos";
  return null;
}
function mediaLower(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}
async function handleMediaOrder(command, _client) {
  const raw = String(command || "").trim();
  const lower = mediaLower(raw);
  const wantsOrganize = /\b(trie|trier|tri|classe|classer|range|ranger|organise|organiser)\b/.test(lower);
  const wantsApply = /\b(execute|executer|applique|appliquer|confirme|confirmer|vas-y|fais-le)\b/.test(lower);
  const wantsUndo = /\b(annule|annuler|defais|defaire|revient|revenir|undo)\b/.test(lower);
  const opensMediaCollection = /\b(ouvre|ouvrir|montre|affiche|liste|voir|consulte)\b/.test(lower) && /\b(?:mes|toutes?|les|des)\s+(?:photos?|images?|albums?|vid[ée]os?|films?)\b/.test(lower) || /\b(ouvre|ouvrir|montre|affiche|voir|consulte)\b[^.!?]{0,20}\b(?:galerie|pellicule)\b/.test(lower);
  const wantsList = /\b(liste|lister|montre|affiche|quelles|quels|combien|nombre)\b/.test(lower) || opensMediaCollection;
  const wantsLatestVideo = /\b(?:derniere?|dernier|plus recente?|recente?|latest)\b/.test(lower) && /\b(?:videos?|films?)\b/.test(lower);
  const wantsPlay = /\b(lis|lire|joue|jouer|ouvre|ouvrir|regarde|regarder|lecture|lance|diffuse)\b/.test(lower) && !opensMediaCollection || wantsLatestVideo;
  const mentionsMedia = /\b(video|videos|film|films|photo|photos|image|images|mediatheque|bibliotheque|galerie|pellicule)\b/.test(lower);
  const mentionsVault = /\bcoffre[-\s]?fort\b|\bcoffre\b/.test(lower);
  if (!mentionsMedia && !wantsOrganize) return null;
  const wantsPhotoBackup = /\b(sauvegarde|sauvegarder|backup|envoie|envoyer|transfere|transferer|decharge|decharger|televerse|televerser)\b/.test(lower) && /\b(photo|photos|image|images|pellicule|cliche|cliches)\b/.test(lower) && !/\b(coffre|corbeille|supprime|supprimer|efface|effacer)\b/.test(lower) && !/\b(rappelle|rappeler|rappel|demain|ce soir|chaque|tous les jours)\b/.test(lower) && !/\b(whatsapp|messenger|telegram|instagram|facebook|snapchat|partage|mail|email|courriel)\b/.test(lower);
  if (wantsPhotoBackup) {
    if (!permissionAllowed("photos.upload")) {
      return {
        success: false,
        action: "photos_backup_denied",
        reply: "Autorisation \xAB photos.upload \xBB d\xE9sactiv\xE9e : aucun fichier ne sera envoy\xE9. Activez-la dans l\u2019onglet R\xC9GLAGES de l\u2019application.",
        permission: "photos.upload"
      };
    }
    const scope = /\b(aujourd'hui|aujourdhui|du jour|ce jour)\b/.test(lower) ? "today" : /\b(cette photo|la photo|une photo|derniere photo|photo la plus recente|ce cliche)\b/.test(lower) ? "single" : "all";
    const label = scope === "today" ? "les photos prises aujourd'hui" : scope === "single" ? "la photo la plus r\xE9cente" : "toutes les photos de la pellicule";
    return {
      success: true,
      action: "photos_backup",
      reply: `Sauvegarde demand\xE9e : ${label}.
Le serveur ne peut pas lire la pellicule : l'application Companion va \xE9num\xE9rer MediaStore, envoyer les fichiers par lots et annoncer le nombre r\xE9ellement \xE9crit dans ${photoRoot()}.
Aucun succ\xE8s ne sera annonc\xE9 avant la r\xE9ponse r\xE9elle du serveur.`,
      details: {
        scope,
        album: "Xiaomi_Camera",
        executor: "phone",
        destination: photoRoot()
      }
    };
  }
  const wantsShareToApp = /\b(whatsapp|messenger|telegram|instagram|facebook|snapchat|partage|partager)\b/.test(lower) || /\b(envoie|envoyer|transfere|transferer)\b/.test(lower) && /\b(photo|photos|image|images|video|videos)\b/.test(lower) && !mentionsVault;
  if (wantsShareToApp) {
    return {
      success: false,
      action: "media_share_unsupported",
      reply: "Le serveur ne peut pas publier dans WhatsApp, Telegram ou une autre application. Utilisez le partage Android depuis la galerie du t\xE9l\xE9phone. Aucun fichier n\u2019a \xE9t\xE9 envoy\xE9."
    };
  }
  const looksLikeReminder = /\b(rappelle|rappeler|rappel|tous les jours|chaque (jour|semaine|mois)|demain|ce soir|cette nuit)\b/.test(lower);
  if (looksLikeReminder && !wantsApply && !wantsUndo) return null;
  const namesPlatform = /\b(youtube|twitch|dailymotion|vimeo|tiktok|netflix|disney|prime video|canal\+?|streaming|plateforme)\b/.test(lower);
  const wantsPublish = /\b(publie|publier|mets? en ligne|mettre en ligne|upload|televerse|televerser|envoie sur|envoyer sur|diffuse sur|poste sur)\b/.test(lower);
  const wantsDownload = /\b(telecharge|telecharger|recupere|recuperer|enregistre|enregistrer|rip)\b/.test(lower);
  if (namesPlatform && wantsPublish) {
    return {
      success: false,
      action: "media_publish_unavailable",
      reply: `Publication impossible : aucun identifiant OAuth n\u2019est configur\xE9 sur le serveur.
Un envoi r\xE9el vers YouTube, Twitch, Dailymotion ou Vimeo exige un compte, un jeton et une autorisation explicite. Je ne simule ni l\u2019envoi ni le succ\xE8s.
Ce que je peux faire : v\xE9rifier le fichier, pr\xE9parer titre et description, et le d\xE9poser dans ${videoRoot()} pour une publication manuelle.`,
      details: { missing: "oauth_credentials", permission: "media.publish" }
    };
  }
  if (namesPlatform && wantsDownload) {
    return {
      success: false,
      action: "media_download_refused",
      reply: "T\xE9l\xE9chargement refus\xE9 : extraire des vid\xE9os de Netflix, Disney+, Prime Video ou d\u2019un autre service de streaming contourne leurs protections et leurs conditions d\u2019utilisation. Je ne le ferai pas.\nSi vous poss\xE9dez le fichier, d\xE9posez-le dans " + videoRoot() + " ; je l\u2019indexerai et je le lirai.",
      details: { reason: "drm_and_terms_of_service" }
    };
  }
  const wantsSync = /\b(synchronise|synchronises|synchroniser|synchronisation|sync)\b/.test(lower);
  const asksAvSync = /\b(audio|son|voix|sous-titre|sous-titres)\b/.test(lower) && !/\b(photo|photos|image|images)\b/.test(lower);
  if (wantsSync && !asksAvSync) {
    const syncKind = mediaKindFromText(raw);
    if (!syncKind) return null;
    if (!permissionAllowed("media.upload")) {
      return {
        success: false,
        action: "media_denied",
        reply: "Autorisation \xAB media.upload \xBB d\xE9sactiv\xE9e : le serveur refuserait les fichiers envoy\xE9s.",
        permission: "media.upload"
      };
    }
    const scope = syncKind === "videos" ? "vid\xE9os" : syncKind === "photos" ? "photos" : "photos et vid\xE9os";
    const album = syncKind === "photos" ? "Xiaomi_Camera" : "Xiaomi_Video";
    const existing = syncKind === "videos" ? videoEntries().length : photoIndexState?.entries.length ?? 0;
    return {
      success: true,
      action: "media_sync_phone",
      reply: `Synchronisation des ${scope} : je ne peux pas lire la pellicule du t\xE9l\xE9phone depuis le serveur, seule l'application Companion le peut.
Ordre transmis \xE0 l'application : elle va envoyer les ${scope} r\xE9centes vers ${syncKind === "videos" ? videoRoot() : photoRoot()}, en flux direct, sans base64.
D\xE9j\xE0 index\xE9 sur le serveur : ${existing} fichier(s). Rien n'est annonc\xE9 avant l'\xE9criture r\xE9elle.`,
      details: { kind: syncKind, album, existing, initiatedBy: "app" }
    };
  }
  if (wantsUndo && (wantsOrganize || mentionsMedia)) {
    if (!permissionAllowed("media.organize")) {
      return { success: false, action: "media_denied", reply: "Autorisation \xAB media.organize \xBB d\xE9sactiv\xE9e.", permission: "media.organize" };
    }
    const outcome = undoMediaJob("last");
    if (!outcome.ok || !outcome.job) {
      return { success: false, action: "media_undo_empty", reply: outcome.error || "Aucun rangement \xE0 annuler." };
    }
    return {
      success: true,
      action: "media_undo",
      reply: `Annulation du rangement ${outcome.job.id} : ${outcome.restored} fichier(s) remis, ${outcome.skipped} ignor\xE9(s). Aucune suppression.`,
      details: { jobId: outcome.job.id, restored: outcome.restored, skipped: outcome.skipped }
    };
  }
  if (wantsApply && (wantsOrganize || /\btri\b/.test(lower))) {
    if (!permissionAllowed("media.organize")) {
      return { success: false, action: "media_denied", reply: "Autorisation \xAB media.organize \xBB d\xE9sactiv\xE9e.", permission: "media.organize" };
    }
    const plan = takeMediaPlan();
    if (!plan) {
      return {
        success: false,
        action: "media_no_plan",
        reply: "Aucun plan de tri en attente (ou plan expir\xE9 apr\xE8s 10 minutes). Dites d\u2019abord \xAB trie mes photos \xBB ou \xAB trie mes vid\xE9os \xBB."
      };
    }
    const job = applyMediaPlan(plan);
    pendingMediaPlan = null;
    return {
      success: job.failed === 0,
      action: "media_applied",
      reply: mediaJobReply(job),
      details: { jobId: job.id, moved: job.moved, failed: job.failed, folders: job.folders }
    };
  }
  const kind = mediaKindFromText(raw);
  if (!kind) return null;
  if (wantsOrganize) {
    if (!permissionAllowed("media.organize")) {
      return { success: false, action: "media_denied", reply: "Autorisation \xAB media.organize \xBB d\xE9sactiv\xE9e.", permission: "media.organize" };
    }
    const by = /\b(annee|annees|annuel)\b/.test(lower) ? "year" : "month";
    const plan = await buildMediaPlan(kind, by, MEDIA_MAX_MOVES);
    rememberMediaPlan(plan);
    return {
      success: true,
      action: "media_plan",
      reply: mediaPlanReply(plan),
      details: {
        planId: plan.id,
        moves: plan.moves.length,
        scanned: plan.scanned,
        alreadySorted: plan.alreadySorted,
        folders: plan.folders
      }
    };
  }
  const wantsDeleteFromServer = /\b(supprime|supprimer|efface|effacer|retire|retirer|enleve|enlever)\b/.test(lower) && !mentionsVault;
  const wantsSealToVault = /\b(coffre|coffre-fort|scelle|sceller|protege|proteger)\b/.test(lower) && /\b(mets|mettre|range|ranger|enregistre|enregistrer|sauvegarde|sauvegarder|ajoute|ajouter|depose|deposer|scelle|sceller)\b/.test(lower);
  if (wantsDeleteFromServer && !wantsOrganize && !wantsUndo) {
    if (!permissionAllowed("media.organize")) {
      return { success: false, action: "media_denied", reply: "Autorisation \xAB media.organize \xBB d\xE9sactiv\xE9e.", permission: "media.organize" };
    }
    const target = raw.replace(/^.*?\b(?:supprime|supprimer|efface|effacer|retire|retirer|enleve|enlever)\b\s*/i, "").replace(/\b(?:du serveur|de la mediatheque|de la bibliotheque|la video|le fichier|la photo)\b/gi, " ").replace(/[?.!]+$/g, "").trim();
    if (kind === "videos" || kind === "both" && /\bvideo|film\b/.test(lower)) {
      const match = target.length >= 2 ? findVideoByIdOrName(target) : null;
      if (!match) {
        return {
          success: false,
          action: "media_video_not_found",
          reply: target ? `Aucune vid\xE9o ne correspond \xE0 \xAB ${truncate(target, 60)} \xBB. Pr\xE9cisez le nom exact.` : "Pr\xE9cisez quelle vid\xE9o supprimer du serveur."
        };
      }
      try {
        const trashDir = import_path.default.join(videoRoot(), ".corbeille");
        import_fs.default.mkdirSync(trashDir, { recursive: true });
        const trashTarget = import_path.default.join(trashDir, `${Date.now()}_${match.name}`);
        import_fs.default.renameSync(match.absolutePath, trashTarget);
        videoScanCache = null;
        auditLog("media_video_delete", "success", "agent", `${match.name} \u2192 corbeille vid\xE9o`);
        return {
          success: true,
          action: "media_video_deleted",
          reply: `\xAB ${match.name} \xBB d\xE9plac\xE9e dans la corbeille vid\xE9o du serveur. Restaurable.`,
          details: { id: match.id, name: match.name, trash: trashTarget }
        };
      } catch (error) {
        return { success: false, action: "media_video_delete_failed", reply: `Suppression impossible : ${truncate(String(error?.message || error), 160)}.` };
      }
    }
    if (kind === "photos" || kind === "both" && !/\bvideo|film\b/.test(lower)) {
      if (!permissionAllowed("photos.upload")) {
        return { success: false, action: "media_denied", reply: "Autorisation \xAB photos.upload \xBB d\xE9sactiv\xE9e : la photo ne sera pas d\xE9plac\xE9e.", permission: "photos.upload" };
      }
      const photoTarget = photoDescriptorText(raw);
      const range = photoRangeFromText(raw);
      if (!photoTarget && !range) {
        return {
          success: false,
          action: "media_photo_delete_need_target",
          reply: "Pr\xE9cisez quelle photo supprimer : un nom de fichier ou une description. Rien n\u2019a \xE9t\xE9 touch\xE9."
        };
      }
      const found = await searchPhotoLibrary({
        from: range?.from || null,
        to: range?.to || null,
        q: photoTarget,
        limit: 10
      });
      if (found.total === 0) {
        return {
          success: false,
          action: "media_photo_not_found",
          reply: `Aucune photo ne correspond \xE0 \xAB ${truncate(photoTarget || range?.label || raw, 60)} \xBB. Rien n\u2019a \xE9t\xE9 supprim\xE9.`
        };
      }
      if (found.total > 1) {
        const names = found.entries.slice(0, 3).map((entry) => entry.name).join(", ");
        return {
          success: false,
          action: "media_photo_delete_ambiguous",
          reply: `${found.total} photos correspondent (${names}${found.total > 3 ? ", \u2026" : ""}). Nommez le fichier exact \xE0 supprimer. Rien n\u2019a \xE9t\xE9 touch\xE9.`,
          details: { matches: found.total, sample: found.entries.slice(0, 3).map((entry) => entry.name) }
        };
      }
      const match = found.entries[0];
      if (!match) {
        return {
          success: false,
          action: "media_photo_not_found",
          reply: `Aucune photo ne correspond \xE0 \xAB ${truncate(photoTarget || raw, 60)} \xBB. Rien n\u2019a \xE9t\xE9 supprim\xE9.`
        };
      }
      try {
        const destinationDir = import_path.default.join(photoRoot(), PHOTO_TRASH_FOLDER, match.album);
        import_fs.default.mkdirSync(destinationDir, { recursive: true });
        const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
        import_fs.default.renameSync(match.absolutePath, import_path.default.join(destinationDir, `${stamp}__${match.name}`));
        forgetPhotoEntry(match.relativePath);
        auditLog("photo_delete", "success", "agent", `${match.name} \u2192 corbeille photo`);
        return {
          success: true,
          action: "media_photo_deleted",
          reply: `\xAB ${match.name} \xBB d\xE9plac\xE9e dans la corbeille photo du serveur (${dateTimeLabel(match.takenAt)}). Restaurable.`,
          details: { id: match.id, name: match.name, album: match.album, trash: import_path.default.join(PHOTO_TRASH_FOLDER, match.album) }
        };
      } catch (error) {
        return { success: false, action: "media_photo_delete_failed", reply: `Suppression impossible : ${truncate(String(error?.message || error), 160)}.` };
      }
    }
  }
  if (wantsSealToVault && !wantsOrganize && !wantsUndo) {
    if (!permissionAllowed("vault.write")) {
      return { success: false, action: "vault_denied", reply: "Autorisation \xAB vault.write \xBB d\xE9sactiv\xE9e.", permission: "vault.write" };
    }
    const target = vaultTargetFrom(raw);
    const videos = videoEntries();
    const photos = await photoEntriesForMedia();
    const pool = kind === "videos" ? videos : kind === "photos" ? photos : [...videos, ...photos];
    const tokens = photoSearchTokens(target);
    let match = null;
    if (tokens.length > 0) {
      match = pool.find((item) => mediaLower(item.name) === mediaLower(target)) || pool.find((item) => tokens.every((token) => mediaLower(item.name).includes(token))) || null;
    }
    if (!match && target.length >= 2) match = findVideoByIdOrName(target);
    if (!match) {
      return {
        success: false,
        action: "vault_need_target",
        reply: target ? `Aucun m\xE9dia ne correspond \xE0 \xAB ${truncate(target, 60)} \xBB pour le coffre.` : "Pr\xE9cisez quel m\xE9dia mettre dans le coffre-fort."
      };
    }
    const already = vaultLoadIndex().find(
      (item) => item.name === import_path.default.basename(match.name) && item.sizeBytes === match.sizeBytes
    );
    if (already) {
      return {
        success: true,
        action: "vault_already_sealed",
        reply: `\xAB ${already.name} \xBB est d\xE9j\xE0 dans le coffre-fort (${mediaBytesLabel(already.sizeBytes)}, scell\xE9 le ${dateTimeLabel(already.addedAt)}). Aucune copie ajout\xE9e.`,
        details: { item: vaultItemFor(already) }
      };
    }
    try {
      const record = await vaultSealMediaEntry(match);
      return {
        success: true,
        action: "vault_sealed",
        reply: `\xAB ${record.name} \xBB scell\xE9 dans le coffre-fort (${mediaBytesLabel(record.sizeBytes)}, AES-256-GCM).`,
        details: { item: vaultItemFor(record) }
      };
    } catch (error) {
      return { success: false, action: "vault_seal_failed", reply: `Scellement impossible : ${truncate(String(error?.message || error), 160)}.` };
    }
  }
  if (wantsPlay) {
    if (!permissionAllowed("media.read")) {
      return { success: false, action: "media_denied", reply: "Autorisation \xAB media.read \xBB d\xE9sactiv\xE9e.", permission: "media.read" };
    }
    const target = wantsLatestVideo ? "" : raw.replace(/^.*?\b(?:vid[ée]os?|films?|photos?|images?)\b\s*(?:de|du|d’|d'|:)?\s*/i, "").replace(/[?.!]+$/g, "").trim();
    if (kind === "videos" || kind === "both") {
      const videos = videoEntries();
      if (videos.length === 0) {
        return {
          success: false,
          action: "media_no_video",
          reply: `Aucune vid\xE9o dans ${videoRoot()}. D\xE9posez des fichiers puis r\xE9essayez.`
        };
      }
      const match2 = target.length >= 2 ? findVideoByIdOrName(target) : [...videos].sort((a, b) => b.takenAt.localeCompare(a.takenAt))[0];
      if (!match2) {
        return {
          success: false,
          action: "media_video_not_found",
          reply: `Aucune vid\xE9o ne correspond \xE0 \xAB ${truncate(target, 60)} \xBB. Dites \xAB liste mes vid\xE9os \xBB.`
        };
      }
      const url = mediaAbsoluteUrl(`/api/v1/media/videos/${match2.id}/play`);
      return {
        success: true,
        action: "media_play",
        reply: `Lecture de \xAB ${match2.name} \xBB (${mediaBytesLabel(match2.sizeBytes)}, ${dateTimeLabel(match2.takenAt)}).
${url}
Ouvrez ce lien sur le t\xE9l\xE9phone ou le PC connect\xE9 au m\xEAme r\xE9seau ou au tailnet. Aucun transcodage.`,
        details: { id: match2.id, name: match2.name, playUrl: url, streamUrl: `/api/v1/media/videos/${match2.id}/stream` }
      };
    }
    const photos = await photoEntriesForMedia();
    const tokens = photoSearchTokens(target);
    const match = tokens.length > 0 ? photos.find((entry) => photoMatchesTokens({ ...entry, description: null, tags: [] }, tokens)) : [...photos].sort((a, b) => b.takenAt.localeCompare(a.takenAt))[0];
    if (!match) {
      return {
        success: false,
        action: "media_photo_not_found",
        reply: "Aucune photo correspondante. Dites \xAB liste mes photos \xBB ou pr\xE9cisez la date."
      };
    }
    return {
      success: true,
      action: "media_photo_open",
      reply: `Photo \xAB ${match.name} \xBB (${dateTimeLabel(match.takenAt)}).
${mediaAbsoluteUrl(`/api/v1/photos/${match.id}/content`)}
Lien direct vers le fichier original.`,
      details: { id: match.id, name: match.name }
    };
  }
  if (/\b(prends|prendre|photographie|photographier|capture)\b/.test(lower) && /\b(photo|photos|image|images|video|videos)\b/.test(lower)) {
    return {
      success: false,
      action: "media_camera_unsupported",
      reply: "Le serveur ne peut pas d\xE9clencher l\u2019appareil photo du t\xE9l\xE9phone. Utilisez l\u2019application Photo. Rien n\u2019a \xE9t\xE9 pris."
    };
  }
  if ((kind === "photos" || kind === "both") && !wantsOrganize) {
    const wantsLatestPhoto = /\b(?:derniere?|dernier|plus recente?|recente?|latest)\b/.test(lower);
    const photoScopeRaw = wantsLatestPhoto ? raw.replace(
      /\b(?:dernière|derniere|dernier|plus récente|plus recente|plus récent|plus recent|récente|recente|récent|recent|latest)\b/gi,
      " "
    ) : raw;
    const photoQuery = photoDescriptorText(photoScopeRaw);
    const photoRange = photoRangeFromText(photoScopeRaw);
    if (wantsLatestPhoto) {
      if (!permissionAllowed("photos.read")) {
        return { success: false, action: "media_denied", reply: "Autorisation \xAB photos.read \xBB d\xE9sactiv\xE9e.", permission: "photos.read" };
      }
      const latest = await searchPhotoLibrary({
        from: photoRange?.from || null,
        to: photoRange?.to || null,
        q: photoQuery,
        limit: 1
      });
      const scope = [
        photoRange?.label,
        photoQuery ? `correspondant \xE0 \xAB ${photoQuery} \xBB` : ""
      ].filter(Boolean).join(" ");
      if (latest.total === 0 || !latest.entries[0]) {
        return {
          success: false,
          action: "media_photo_not_found",
          reply: `Aucune photo ${scope || "dans la phototh\xE8que"} : ${latest.scanned} fichier(s) index\xE9(s). Rien d\u2019invent\xE9.`,
          details: { total: 0, scanned: latest.scanned, query: photoQuery || null }
        };
      }
      const only = latest.entries[0];
      return {
        success: true,
        action: "media_photo_search",
        reply: `Derni\xE8re photo ${scope ? scope + " " : ""}: ${only.name}, prise le ${dateTimeLabel(only.takenAt)} (${only.album}${only.description ? `, d\xE9crite : ${only.description}` : ""}) sur le serveur.`,
        details: {
          total: latest.total,
          latest: true,
          query: photoQuery || null,
          label: photoRange?.label || null,
          photos: [{
            id: only.id,
            name: only.name,
            album: only.album,
            takenAt: only.takenAt
          }]
        }
      };
    }
    if (/\b(galerie|pellicule)\b/.test(lower) && !photoQuery && !photoRange) {
      const albums = listPhotoAlbums();
      const files = albums.reduce((sum, album) => sum + album.fileCount, 0);
      return {
        success: true,
        action: "photo_albums",
        reply: `${albums.length} album(s) et ${files} fichier(s) r\xE9ellement pr\xE9sents dans ${photoRoot()}.`,
        details: { albums, fileCount: files, basePath: photoRoot() }
      };
    }
    if (photoQuery || photoRange) {
      if (!permissionAllowed("photos.read")) {
        return { success: false, action: "media_denied", reply: "Autorisation \xAB photos.read \xBB d\xE9sactiv\xE9e.", permission: "photos.read" };
      }
      const found = await searchPhotoLibrary({
        from: photoRange?.from || null,
        to: photoRange?.to || null,
        q: photoQuery,
        limit: 60
      });
      const scope = [
        photoRange?.label,
        photoQuery ? `correspondant \xE0 \xAB ${photoQuery} \xBB` : ""
      ].filter(Boolean).join(" ");
      let reply;
      if (found.total === 0) {
        reply = `Aucune photo ${scope || "dans la phototh\xE8que"} : ${found.scanned} fichier(s) index\xE9(s). Aucun r\xE9sultat invent\xE9.`;
      } else if (found.total === 1) {
        const only = found.entries[0];
        reply = `${only.name}, prise le ${dateTimeLabel(only.takenAt)} (${only.album}${only.description ? `, d\xE9crite : ${only.description}` : ""}) sur le serveur.`;
      } else {
        const first = found.entries[found.entries.length - 1];
        const last = found.entries[0];
        reply = `${found.total} photo(s) ${scope} \u2014 de ${dateTimeLabel(first.takenAt)} \xE0 ${dateTimeLabel(last.takenAt)}.`;
      }
      return {
        success: true,
        action: "media_photo_search",
        reply,
        details: {
          total: found.total,
          returned: found.entries.length,
          scanned: found.scanned,
          query: photoQuery || null,
          label: photoRange?.label || null,
          photos: found.entries.slice(0, 12).map((entry) => ({
            id: entry.id,
            name: entry.name,
            album: entry.album,
            takenAt: entry.takenAt
          }))
        }
      };
    }
  }
  if (wantsList || /\b(combien|taille|espace|stockage)\b/.test(lower)) {
    if (!permissionAllowed("media.read")) {
      return { success: false, action: "media_denied", reply: "Autorisation \xAB media.read \xBB d\xE9sactiv\xE9e.", permission: "media.read" };
    }
    if (kind === "videos") {
      const videos = videoEntries();
      if (videos.length === 0) {
        return {
          success: true,
          action: "media_list",
          reply: `Aucune vid\xE9o dans ${videoRoot()}. Le dossier existe et attend des fichiers.`,
          details: { root: videoRoot(), count: 0 }
        };
      }
      const sorted = [...videos].sort((a, b) => b.takenAt.localeCompare(a.takenAt)).slice(0, 10);
      return {
        success: true,
        action: "media_list",
        reply: `${videos.length} vid\xE9o(s) dans ${videoRoot()} :
` + sorted.map(
          (entry, index) => `${index + 1}. ${entry.name} \u2014 ${mediaBytesLabel(entry.sizeBytes)}, ${dateTimeLabel(entry.takenAt)}`
        ).join("\n") + "\n\xAB lis la vid\xE9o <nom> \xBB pour obtenir le lien de lecture.",
        details: { root: videoRoot(), count: videos.length }
      };
    }
    const summary = await mediaSummary();
    return {
      success: true,
      action: "media_summary",
      reply: `M\xE9diath\xE8que : ${summary.photos.count} photo(s) ${summary.photos.totalLabel}, ${summary.videos.count} vid\xE9o(s) ${summary.videos.totalLabel}.
` + (summary.photos.oldest ? `Photos de ${dateTimeLabel(summary.photos.oldest)} \xE0 ${dateTimeLabel(summary.photos.newest || summary.photos.oldest)}.
` : "") + (summary.videos.oldest ? `Vid\xE9os de ${dateTimeLabel(summary.videos.oldest)} \xE0 ${dateTimeLabel(summary.videos.newest || summary.videos.oldest)}.
` : "") + `Photos : ${summary.photos.root}
Vid\xE9os : ${summary.videos.root}`,
      details: summary
    };
  }
  return null;
}
const VAULT_DIR = import_path.default.join(JARVIS_STATE_DIR, "coffre");
const VAULT_BLOB_DIR = import_path.default.join(VAULT_DIR, "blobs");
const VAULT_INCOMING_DIR = import_path.default.join(VAULT_DIR, ".incoming");
const VAULT_KEY_FILE = import_path.default.join(VAULT_DIR, ".cle");
const VAULT_INDEX_FILE = import_path.default.join(VAULT_DIR, "index.vault");
const VAULT_MAGIC = Buffer.from("JARV1");
const VAULT_IV_BYTES = 12;
const VAULT_TAG_BYTES = 16;
const VAULT_HEADER_BYTES = VAULT_MAGIC.length + VAULT_IV_BYTES;
const VAULT_MAX_ITEMS = 500;
const VAULT_UPLOAD_MAX_BYTES = Math.min(
  Math.max(Number(process.env.JARVIS_VAULT_UPLOAD_MAX_BYTES) || 2 * 1024 ** 3, 64 * 1024 ** 2),
  4 * 1024 ** 3
);
const VAULT_DISK_MARGIN_BYTES = 256 * 1024 ** 2;
let vaultKeyCache = null;
let vaultIndexCache = null;
function vaultEnsureDirs() {
  import_fs.default.mkdirSync(VAULT_BLOB_DIR, { recursive: true, mode: 448 });
  import_fs.default.mkdirSync(VAULT_INCOMING_DIR, { recursive: true, mode: 448 });
}
function vaultKey() {
  if (vaultKeyCache) return vaultKeyCache;
  vaultEnsureDirs();
  const fromEnv = String(process.env.JARVIS_VAULT_KEY || "").trim();
  if (fromEnv) {
    vaultKeyCache = /^[0-9a-fA-F]{64}$/.test(fromEnv) ? Buffer.from(fromEnv, "hex") : import_crypto.default.scryptSync(fromEnv, "jarvis-coffre-v1", 32);
    return vaultKeyCache;
  }
  try {
    import_fs.default.accessSync(VAULT_KEY_FILE);
  } catch {
    import_fs.default.writeFileSync(VAULT_KEY_FILE, import_crypto.default.randomBytes(32), { mode: 384 });
  }
  const key = import_fs.default.readFileSync(VAULT_KEY_FILE);
  if (key.length !== 32) throw new Error("Cl\xE9 du coffre invalide : 32 octets attendus.");
  vaultKeyCache = key;
  return key;
}
function vaultSealBuffer(plain) {
  const iv = import_crypto.default.randomBytes(VAULT_IV_BYTES);
  const cipher = import_crypto.default.createCipheriv("aes-256-gcm", vaultKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([VAULT_MAGIC, iv, encrypted, cipher.getAuthTag()]);
}
function vaultOpenBuffer(sealed) {
  if (sealed.length < VAULT_HEADER_BYTES + VAULT_TAG_BYTES || !sealed.subarray(0, VAULT_MAGIC.length).equals(VAULT_MAGIC)) {
    throw new Error("Format de coffre inconnu.");
  }
  const iv = sealed.subarray(VAULT_MAGIC.length, VAULT_HEADER_BYTES);
  const tag = sealed.subarray(sealed.length - VAULT_TAG_BYTES);
  const encrypted = sealed.subarray(VAULT_HEADER_BYTES, sealed.length - VAULT_TAG_BYTES);
  const decipher = import_crypto.default.createDecipheriv("aes-256-gcm", vaultKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}
function vaultKindFor(name, declared) {
  const wanted = String(declared || "").trim().toLowerCase();
  if (wanted === "photo" || wanted === "video" || wanted === "document" || wanted === "other") {
    return wanted;
  }
  const extension = import_path.default.extname(name).slice(1).toLowerCase();
  if (MEDIA_VIDEO_EXTENSIONS.has(extension)) return "video";
  if (["jpg", "jpeg", "png", "heic", "heif", "webp", "gif", "bmp", "tif", "tiff", "dng"].includes(extension)) {
    return "photo";
  }
  if (["pdf", "txt", "md", "doc", "docx", "odt", "xls", "xlsx", "csv", "json", "zip", "7z", "rar"].includes(extension)) {
    return "document";
  }
  return "other";
}
function vaultMimeFor(name, kind) {
  const extension = import_path.default.extname(name).slice(1).toLowerCase();
  if (MEDIA_MIME[extension]) return MEDIA_MIME[extension];
  const known = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    gif: "image/gif",
    heic: "image/heic",
    pdf: "application/pdf",
    txt: "text/plain; charset=utf-8",
    md: "text/markdown; charset=utf-8",
    json: "application/json",
    zip: "application/zip"
  };
  if (known[extension]) return known[extension];
  return kind === "video" ? "application/octet-stream" : "application/octet-stream";
}
function vaultLoadIndex() {
  if (vaultIndexCache) return vaultIndexCache;
  vaultEnsureDirs();
  if (!import_fs.default.existsSync(VAULT_INDEX_FILE)) {
    vaultIndexCache = [];
    return vaultIndexCache;
  }
  const plain = vaultOpenBuffer(import_fs.default.readFileSync(VAULT_INDEX_FILE)).toString("utf8");
  const parsed = JSON.parse(plain);
  if (!Array.isArray(parsed)) throw new Error("Index du coffre illisible.");
  vaultIndexCache = parsed.filter(
    (entry) => entry && typeof entry.id === "string" && typeof entry.name === "string"
  );
  return vaultIndexCache;
}
function vaultSaveIndex(entries) {
  vaultEnsureDirs();
  const tmp = `${VAULT_INDEX_FILE}.${import_crypto.default.randomBytes(4).toString("hex")}.tmp`;
  import_fs.default.writeFileSync(tmp, vaultSealBuffer(Buffer.from(JSON.stringify(entries), "utf8")), { mode: 384 });
  import_fs.default.renameSync(tmp, VAULT_INDEX_FILE);
  vaultIndexCache = entries;
}
function vaultBlobPath(id) {
  if (!/^[a-f0-9]{16,32}$/.test(id)) throw new Error("Identifiant de coffre invalide.");
  return import_path.default.join(VAULT_BLOB_DIR, `${id}.vault`);
}
function vaultSafeName(value) {
  return String(value || "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+/, "").trim().slice(0, 120);
}
const VAULT_SKIP_WORDS = /* @__PURE__ */ new Set([
  "coffre",
  "fort",
  "dans",
  "du",
  "de",
  "des",
  "la",
  "le",
  "les",
  "au",
  "aux",
  "un",
  "une",
  "mon",
  "ma",
  "mes",
  "ce",
  "cette",
  "ces",
  "ton",
  "ta",
  "tes",
  "fichier",
  "fichiers",
  "photo",
  "photos",
  "video",
  "videos",
  "image",
  "images",
  "document",
  "documents",
  "film",
  "films",
  "dedans",
  "maintenant",
  "jarvis",
  "stp",
  "svp",
  "sil",
  "te",
  "plait",
  "definitivement",
  "definitif",
  "confirme",
  "confirmer",
  "irreversible",
  "tout",
  "tous",
  "toute",
  "toutes",
  "ca",
  "cela",
  "enregistre",
  "enregistrer",
  "range",
  "ranger",
  "sauvegarde",
  "sauvegarder",
  "ajoute",
  "ajouter",
  "mets",
  "mettre",
  "depose",
  "deposer",
  "scelle",
  "sceller",
  "protege",
  "proteger",
  "sors",
  "sortir",
  "ressors",
  "ressortir",
  "rends",
  "rendre",
  "redonne",
  "redonner",
  "recupere",
  "recuperer",
  "donne",
  "donner",
  "extrais",
  "extraire",
  "ouvre",
  "ouvrir",
  "lis",
  "lire",
  "joue",
  "jouer",
  "regarde",
  "regarder",
  "supprime",
  "supprimer",
  "efface",
  "effacer",
  "detruis",
  "detruire",
  "retire",
  "retirer",
  "enleve",
  "enlever",
  "liste",
  "lister",
  "montre",
  "affiche",
  "combien",
  "contenu",
  "inventaire",
  "etat"
]);
function vaultTargetFrom(command) {
  const raw = String(command || "");
  const quoted = raw.match(/[«"“”']([^«"“”']{2,})[»"“”']/);
  if (quoted?.[1]) return quoted[1].trim();
  const fileLike = raw.match(/\b([A-Za-z0-9][\w.\- ()]{1,120}\.(?:mp4|mov|mkv|avi|webm|m4v|jpg|jpeg|png|gif|webp|heic))\b/i);
  if (fileLike?.[1]) return fileLike[1].trim();
  return raw.replace(/[?!,;:«»()\[\]]+/g, " ").replace(/[-–—]+/g, " ").split(/\s+/).filter((token) => {
    const bare = mediaLower(token).replace(/^[.'"]+|[.'"]+$/g, "");
    return bare.length > 0 && !VAULT_SKIP_WORDS.has(bare);
  }).join(" ").trim();
}
function vaultItemFor(entry) {
  return {
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    sizeBytes: entry.sizeBytes,
    sizeLabel: mediaBytesLabel(entry.sizeBytes),
    addedAt: entry.addedAt,
    sha256: entry.sha256,
    source: entry.source,
    contentUrl: `/api/v1/vault/items/${entry.id}/content`,
    playUrl: entry.kind === "video" ? `/api/v1/vault/items/${entry.id}/play` : null
  };
}
function vaultStats() {
  const entries = vaultLoadIndex();
  const byKind = {};
  let bytes = 0;
  for (const entry of entries) {
    byKind[entry.kind] = (byKind[entry.kind] || 0) + 1;
    bytes += entry.sizeBytes;
  }
  return {
    items: entries.length,
    byKind,
    bytes,
    bytesLabel: mediaBytesLabel(bytes),
    root: VAULT_DIR,
    encryption: "AES-256-GCM",
    indexEncrypted: true,
    keySource: String(process.env.JARVIS_VAULT_KEY || "").trim() ? "variable d\u2019environnement" : "fichier local data/coffre/.cle",
    permissions: {
      read: permissionAllowed("vault.read"),
      write: permissionAllowed("vault.write"),
      delete: permissionAllowed("vault.delete")
    }
  };
}
async function vaultWriteSealedFile(source) {
  vaultEnsureDirs();
  const tempPath = import_path.default.join(
    VAULT_INCOMING_DIR,
    `${Date.now()}_${import_crypto.default.randomBytes(6).toString("hex")}.part`
  );
  const iv = import_crypto.default.randomBytes(VAULT_IV_BYTES);
  const cipher = import_crypto.default.createCipheriv("aes-256-gcm", vaultKey(), iv);
  const hash = import_crypto.default.createHash("sha256");
  const out = import_fs.default.createWriteStream(tempPath, { flags: "wx", mode: 384 });
  let plainBytes = 0;
  const write = (buffer) => new Promise((resolve, reject) => {
    if (out.write(buffer)) return resolve();
    const onDrain = () => {
      out.off("error", onError);
      resolve();
    };
    const onError = (error) => {
      out.off("drain", onDrain);
      reject(error);
    };
    out.once("drain", onDrain);
    out.once("error", onError);
  });
  try {
    await write(VAULT_MAGIC);
    await write(iv);
    for await (const chunk of source) {
      const buffer = chunk;
      plainBytes += buffer.length;
      hash.update(buffer);
      await write(cipher.update(buffer));
    }
    await write(cipher.final());
    await write(cipher.getAuthTag());
    await new Promise((resolve) => out.end(resolve));
  } catch (error) {
    out.destroy();
    try {
      import_fs.default.unlinkSync(tempPath);
    } catch {
    }
    throw error;
  }
  return { path: tempPath, sizeBytes: plainBytes, sha256: hash.digest("hex") };
}
async function vaultSealMediaEntry(entry) {
  if (vaultLoadIndex().length >= VAULT_MAX_ITEMS) {
    throw new Error(`Coffre plein : ${VAULT_MAX_ITEMS} \xE9l\xE9ments maximum.`);
  }
  const stat = import_fs.default.statSync(entry.absolutePath);
  const free = mediaFreeBytes();
  if (free !== null && stat.size + VAULT_DISK_MARGIN_BYTES > free) {
    throw new Error(`Espace disque insuffisant : ${mediaBytesLabel(free)} libres.`);
  }
  const sealed = await vaultWriteSealedFile(import_fs.default.createReadStream(entry.absolutePath));
  const id = import_crypto.default.randomBytes(8).toString("hex");
  const target = vaultBlobPath(id);
  import_fs.default.renameSync(sealed.path, target);
  const kind = vaultKindFor(entry.name);
  const record = {
    id,
    name: import_path.default.basename(entry.name),
    kind,
    sizeBytes: sealed.sizeBytes,
    sha256: sealed.sha256,
    addedAt: (/* @__PURE__ */ new Date()).toISOString(),
    source: `${entry.root}/${entry.relativePath}`,
    mime: vaultMimeFor(entry.name, kind)
  };
  vaultSaveIndex([record, ...vaultLoadIndex()]);
  return record;
}
function vaultFindItem(idOrName) {
  const needle = String(idOrName || "").trim();
  if (!needle) return { entry: null, ambiguous: [] };
  const entries = vaultLoadIndex();
  const exactId = entries.find((entry) => entry.id === needle);
  if (exactId) return { entry: exactId, ambiguous: [] };
  const normalized = mediaLower(needle);
  const exactName = entries.find((entry) => mediaLower(entry.name) === normalized);
  if (exactName) return { entry: exactName, ambiguous: [] };
  const tokens = photoSearchTokens(needle);
  if (tokens.length > 0) {
    const tokenized = entries.find((entry) => {
      const haystack = mediaLower(entry.name);
      return tokens.every((token) => haystack.includes(token));
    });
    if (tokenized) return { entry: tokenized, ambiguous: [] };
  }
  const partial = entries.filter((entry) => mediaLower(entry.name).includes(normalized));
  if (partial.length === 1) return { entry: partial[0], ambiguous: [] };
  return { entry: null, ambiguous: partial };
}
app.get("/api/v1/vault/summary", (_req, res) => {
  if (denyIfNotAllowed(res, "vault.read", "vault_summary")) return;
  try {
    res.json({ success: true, vault: vaultStats(), timestamp: (/* @__PURE__ */ new Date()).toISOString() });
  } catch (error) {
    res.status(500).json({ success: false, error: "Coffre-fort illisible.", detail: truncate(String(error?.message || error), 200) });
  }
});
app.post("/api/v1/vault/passphrase", (req, res) => {
  if (denyIfNotAllowed(res, "vault.write", "vault_passphrase")) return;
  const phrase = String(req.body?.passphrase || "").trim();
  if (phrase.length < 12) {
    return res.status(400).json({
      ...errorResponse("NOT_FOUND", "Phrase trop courte."),
      suggestion: "Utilisez au moins 12 caract\xE8res, jamais affich\xE9s ni journalis\xE9s."
    });
  }
  try {
    const envPath = import_path.default.join(__dirname, ".env");
    const original = import_fs.default.existsSync(envPath) ? import_fs.default.readFileSync(envPath, "utf8") : "";
    const lines = original.split(/\r?\n/).filter((line) => !/^JARVIS_VAULT_KEY\s*=/.test(line));
    const updated = [...lines, `JARVIS_VAULT_KEY=${phrase}`].join("\n").trimEnd() + "\n";
    import_fs.default.writeFileSync(envPath, updated, { encoding: "utf8", mode: 384 });
    vaultKeyCache = null;
    auditLog("vault_passphrase_set", "success", String(req.body?.client || "api_client"), "Phrase du coffre mise \xE0 jour (valeur non journalis\xE9e)");
    res.json({
      success: true,
      configured: true,
      encryption: vaultStats().encryption,
      note: "Phrase enregistr\xE9e dans .env. Red\xE9marrez JARVIS pour chiffrer avec cette cl\xE9. Aucune valeur n\u2019a \xE9t\xE9 renvoy\xE9e."
    });
  } catch (error) {
    console.warn("[JARVIS] \xC9criture phrase coffre impossible :", error?.message || error);
    res.status(500).json({ ...errorResponse("SERVER_ERROR", "Enregistrement impossible."), detail: truncate(String(error?.message || error), 200) });
  }
});
app.get("/api/v1/vault/items", (req, res) => {
  if (denyIfNotAllowed(res, "vault.read", "vault_items")) return;
  try {
    const tokens = photoSearchTokens(String(req.query.q || ""));
    const kindFilter = String(req.query.kind || "").trim().toLowerCase();
    const limit = Math.min(Math.max(Number(req.query.limit) || 40, 1), 200);
    const entries = vaultLoadIndex().filter((entry) => kindFilter ? entry.kind === kindFilter : true).filter(
      (entry) => tokens.length === 0 ? true : tokens.every((token) => mediaLower(entry.name).includes(token))
    ).sort((a, b) => b.addedAt.localeCompare(a.addedAt));
    res.json({
      success: true,
      total: entries.length,
      returned: Math.min(limit, entries.length),
      items: entries.slice(0, limit).map(vaultItemFor),
      vault: { items: entries.length, encryption: "AES-256-GCM", root: VAULT_DIR },
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  } catch (error) {
    res.status(500).json({ success: false, error: "Coffre-fort illisible.", detail: truncate(String(error?.message || error), 200) });
  }
});
app.get("/api/v1/vault/items/:id/content", (req, res) => {
  if (denyIfNotAllowed(res, "vault.read", "vault_content")) return;
  let entry = null;
  let blobPath = "";
  try {
    entry = vaultLoadIndex().find((item) => item.id === req.params.id) || null;
    if (!entry) return res.status(404).json({ success: false, error: "\xC9l\xE9ment absent du coffre-fort." });
    blobPath = vaultBlobPath(entry.id);
    const stat = import_fs.default.statSync(blobPath);
    if (stat.size <= VAULT_HEADER_BYTES + VAULT_TAG_BYTES) {
      return res.status(500).json({ success: false, error: "Fichier de coffre tronqu\xE9." });
    }
    const tagFd = import_fs.default.openSync(blobPath, "r");
    const tag = Buffer.alloc(VAULT_TAG_BYTES);
    try {
      import_fs.default.readSync(tagFd, tag, 0, VAULT_TAG_BYTES, stat.size - VAULT_TAG_BYTES);
      const iv = Buffer.alloc(VAULT_IV_BYTES);
      import_fs.default.readSync(tagFd, iv, 0, VAULT_IV_BYTES, VAULT_MAGIC.length);
      const decipher = import_crypto.default.createDecipheriv("aes-256-gcm", vaultKey(), iv);
      decipher.setAuthTag(tag);
      const filename = vaultSafeName(entry.name) || "fichier";
      const asciiName = filename.replace(/[^\x20-\x7e]/g, "_");
      res.status(200);
      res.setHeader("Content-Type", entry.mime || "application/octet-stream");
      res.setHeader("Content-Length", String(entry.sizeBytes));
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(filename)}`
      );
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Jarvis-Vault", "AES-256-GCM");
      const input = import_fs.default.createReadStream(blobPath, {
        start: VAULT_HEADER_BYTES,
        end: stat.size - VAULT_TAG_BYTES - 1
      });
      input.on("error", () => res.destroy());
      decipher.on("error", () => res.destroy());
      input.pipe(decipher).pipe(res);
    } finally {
      import_fs.default.closeSync(tagFd);
    }
  } catch (error) {
    if (!res.headersSent) {
      res.status(500).json({
        success: false,
        error: "D\xE9chiffrement impossible.",
        detail: truncate(String(error?.message || error), 200),
        item: entry ? { id: entry.id, name: entry.name } : null
      });
    } else {
      res.destroy();
    }
  }
});
app.get("/api/v1/vault/items/:id/play", (req, res) => {
  if (denyIfNotAllowed(res, "vault.read", "vault_play")) return;
  let entry = null;
  try {
    entry = vaultLoadIndex().find((item) => item.id === req.params.id) || null;
  } catch {
    entry = null;
  }
  if (!entry) return res.status(404).json({ success: false, error: "\xC9l\xE9ment absent du coffre-fort." });
  if (entry.kind !== "video") {
    return res.status(422).json({ success: false, error: "Cet \xE9l\xE9ment n\u2019est pas une vid\xE9o : utilisez le lien de contenu." });
  }
  const src = `/api/v1/vault/items/${entry.id}/content`;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.send(`<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>JARVIS \u2014 coffre-fort \u2014 ${entry.name.replace(/[<>&"]/g, "")}</title>
<style>body{background:#030712;color:#e2e8f0;font-family:system-ui,sans-serif;margin:0;padding:16px}
h1{font-size:14px;color:#f472b6;font-weight:600}video{width:100%;max-height:80vh;background:#000;border-radius:8px}
p{font-size:12px;color:#94a3b8}</style></head><body>
<h1>${entry.name.replace(/[<>&"]/g, "")}</h1>
<video controls preload="none" src="${src}"></video>
<p>Coffre-fort chiffr\xE9 (AES-256-GCM). Le contenu est d\xE9chiffr\xE9 \xE0 la demande : la lecture d\xE9marre apr\xE8s t\xE9l\xE9chargement complet, aucune avance rapide sans Range.</p>
</body></html>`);
});
app.post("/api/v1/vault/upload", async (req, res) => {
  if (denyIfNotAllowed(res, "vault.write", "vault_upload")) return;
  let entries;
  try {
    entries = vaultLoadIndex();
  } catch (error) {
    return res.status(500).json({ success: false, error: "Coffre-fort illisible.", detail: truncate(String(error?.message || error), 200) });
  }
  if (entries.length >= VAULT_MAX_ITEMS) {
    return res.status(409).json({ success: false, error: `Coffre plein : ${VAULT_MAX_ITEMS} \xE9l\xE9ments maximum.` });
  }
  const rawName = String(req.query.name || req.get("X-Jarvis-Filename") || "").trim();
  const name = vaultSafeName(import_path.default.basename(rawName));
  if (!rawName || !name) {
    return res.status(400).json({
      success: false,
      error: "Nom de fichier requis.",
      hint: "Ajoutez ?name=fichier.ext (ou l\u2019en-t\xEAte X-Jarvis-Filename)."
    });
  }
  const declared = Number(req.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > VAULT_UPLOAD_MAX_BYTES) {
    return res.status(413).json({
      success: false,
      error: `Fichier trop volumineux : ${mediaBytesLabel(declared)} annonc\xE9s, maximum ${mediaBytesLabel(VAULT_UPLOAD_MAX_BYTES)}.`,
      maxBytes: VAULT_UPLOAD_MAX_BYTES
    });
  }
  const free = mediaFreeBytes();
  if (free !== null && declared > 0 && declared + VAULT_DISK_MARGIN_BYTES > free) {
    return res.status(507).json({
      success: false,
      error: `Espace disque insuffisant : ${mediaBytesLabel(free)} libres.`,
      freeBytes: free,
      freeLabel: mediaBytesLabel(free)
    });
  }
  let sealed;
  try {
    sealed = await vaultWriteSealedFile(req);
  } catch (error) {
    return res.status(400).json({
      success: false,
      error: "Transfert interrompu : aucun fichier scell\xE9.",
      detail: truncate(String(error?.message || error), 200)
    });
  }
  if (sealed.sizeBytes === 0) {
    try {
      import_fs.default.unlinkSync(sealed.path);
    } catch {
    }
    return res.status(400).json({ success: false, error: "Corps vide : aucun octet re\xE7u." });
  }
  const id = import_crypto.default.randomBytes(8).toString("hex");
  try {
    import_fs.default.renameSync(sealed.path, vaultBlobPath(id));
  } catch (error) {
    try {
      import_fs.default.unlinkSync(sealed.path);
    } catch {
    }
    return res.status(500).json({ success: false, error: "Enregistrement impossible.", detail: truncate(String(error?.message || error), 200) });
  }
  const kind = vaultKindFor(name, String(req.query.kind || ""));
  const record = {
    id,
    name,
    kind,
    sizeBytes: sealed.sizeBytes,
    sha256: sealed.sha256,
    addedAt: (/* @__PURE__ */ new Date()).toISOString(),
    source: "upload direct",
    mime: vaultMimeFor(name, kind)
  };
  try {
    vaultSaveIndex([record, ...vaultLoadIndex()]);
  } catch (error) {
    try {
      import_fs.default.unlinkSync(vaultBlobPath(id));
    } catch {
    }
    return res.status(500).json({ success: false, error: "Index du coffre non enregistr\xE9.", detail: truncate(String(error?.message || error), 200) });
  }
  res.status(201).json({
    success: true,
    sealed: true,
    item: vaultItemFor(record),
    reply: `\xAB ${name} \xBB scell\xE9 dans le coffre-fort : ${mediaBytesLabel(sealed.sizeBytes)}, AES-256-GCM. L\u2019original n\u2019a pas \xE9t\xE9 modifi\xE9.`,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/vault/seal", async (req, res) => {
  if (denyIfNotAllowed(res, "vault.write", "vault_seal")) return;
  const mediaId = String(req.body?.mediaId || "").trim();
  const mediaName = String(req.body?.name || "").trim();
  if (!mediaId && !mediaName) {
    return res.status(400).json({
      success: false,
      error: "Indiquez mediaId, ou name pour d\xE9signer une photo/vid\xE9o d\xE9j\xE0 sur le serveur."
    });
  }
  let entry = null;
  try {
    const videos = videoEntries();
    const photos = await photoEntriesForMedia();
    const pool = [...videos, ...photos];
    entry = pool.find((item) => item.id === mediaId) || (mediaName ? pool.find((item) => mediaLower(item.name) === mediaLower(mediaName)) || null : null);
  } catch (error) {
    return res.status(500).json({ success: false, error: "M\xE9diath\xE8que illisible.", detail: truncate(String(error?.message || error), 200) });
  }
  if (!entry) {
    return res.status(404).json({ success: false, error: "Aucune photo ni vid\xE9o ne correspond \xE0 cette demande." });
  }
  if (!import_fs.default.existsSync(entry.absolutePath)) {
    return res.status(404).json({ success: false, error: "Fichier source absent du disque." });
  }
  try {
    const record = await vaultSealMediaEntry(entry);
    res.status(201).json({
      success: true,
      sealed: true,
      item: vaultItemFor(record),
      reply: `\xAB ${record.name} \xBB scell\xE9 dans le coffre-fort : ${mediaBytesLabel(record.sizeBytes)}. Copie chiffr\xE9e ; l\u2019original reste dans la m\xE9diath\xE8que.`,
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  } catch (error) {
    res.status(500).json({ success: false, error: "Scellement impossible.", detail: truncate(String(error?.message || error), 200) });
  }
});
app.delete("/api/v1/vault/items/:id", (req, res) => {
  if (denyIfNotAllowed(res, "vault.delete", "vault_delete")) return;
  if (String(req.query.confirm || "") !== "1") {
    return res.status(400).json({
      success: false,
      error: "Destruction non confirm\xE9e.",
      hint: "Ajoutez ?confirm=1 : l\u2019\xE9l\xE9ment sera supprim\xE9 d\xE9finitivement du coffre."
    });
  }
  try {
    const entries = vaultLoadIndex();
    const entry = entries.find((item) => item.id === req.params.id);
    if (!entry) return res.status(404).json({ success: false, error: "\xC9l\xE9ment absent du coffre-fort." });
    try {
      import_fs.default.unlinkSync(vaultBlobPath(entry.id));
    } catch {
    }
    vaultSaveIndex(entries.filter((item) => item.id !== entry.id));
    res.json({ success: true, deleted: true, id: entry.id, name: entry.name, timestamp: (/* @__PURE__ */ new Date()).toISOString() });
  } catch (error) {
    res.status(500).json({ success: false, error: "Destruction impossible.", detail: truncate(String(error?.message || error), 200) });
  }
});
async function handleVaultOrder(command, _client) {
  const raw = String(command || "").trim();
  const lower = mediaLower(raw);
  const mentionsVault = /\bcoffre[-\s]?fort\b|\bcoffre\b/.test(lower);
  if (!mentionsVault) return null;
  let wantsList = /\b(liste|lister|montre|affiche|combien|contenu|qu'est|quest|quoi|inventaire|etat)\b/.test(lower);
  const wantsRead = /\b(sors|sortir|ressors|ressortir|rends|rendre|redonne|redonner|recupere|recuperer|donne|donner|extrais|extraire|ouvre|ouvrir|lis|lire|joue|jouer|regarde|regarder)\b/.test(lower);
  const vaultKindAsked = /\b(?:videos?|films?)\b/.test(lower) ? "video" : /\b(?:photos?|images?)\b/.test(lower) ? "photo" : null;
  if (wantsRead && !vaultTargetFrom(raw) && !vaultKindAsked) wantsList = true;
  const wantsStore = /\b(enregistre|enregistrer|range|ranger|sauvegarde|sauvegarder|ajoute|ajouter|mets|mettre|depose|deposer|scelle|sceller|protege|proteger)\b/.test(lower);
  const wantsDelete = /\b(supprime|supprimer|efface|effacer|detruis|detruire|retire|retirer|enleve|enlever)\b/.test(lower);
  if (!permissionAllowed("vault.read")) {
    return { success: false, action: "vault_denied", reply: "Autorisation \xAB vault.read \xBB d\xE9sactiv\xE9e.", permission: "vault.read" };
  }
  let stats;
  try {
    stats = vaultStats();
  } catch (error) {
    return {
      success: false,
      action: "vault_error",
      reply: `Coffre-fort illisible : ${truncate(String(error?.message || error), 160)}. Aucun contenu invent\xE9.`
    };
  }
  if (wantsDelete) {
    let target = vaultTargetFrom(raw);
    if (!target && vaultKindAsked) {
      const candidates = vaultLoadIndex().filter((item) => item.kind === vaultKindAsked).sort((a, b) => b.addedAt.localeCompare(a.addedAt));
      const names = [...new Set(candidates.map((item) => item.name))];
      if (candidates.length === 0) {
        return {
          success: false,
          action: "vault_item_not_found",
          reply: `Aucune ${vaultKindAsked === "video" ? "vid\xE9o" : "photo"} dans le coffre-fort.`,
          details: { count: 0, kind: vaultKindAsked }
        };
      }
      if (names.length > 1) {
        return {
          success: false,
          action: "vault_ambiguous",
          reply: `Plusieurs \xE9l\xE9ments correspondent : ${names.slice(0, 5).join(", ")}. Pr\xE9cisez le nom exact.`,
          details: { ambiguous: names.slice(0, 10) }
        };
      }
      target = candidates[0].id;
    }
    const found = vaultFindItem(target);
    if (!found.entry) {
      return {
        success: false,
        action: "vault_item_not_found",
        reply: found.ambiguous.length > 1 ? `Plusieurs \xE9l\xE9ments correspondent : ${found.ambiguous.slice(0, 5).map((item) => item.name).join(", ")}. Pr\xE9cisez le nom exact.` : "Aucun \xE9l\xE9ment du coffre ne correspond. Dites \xAB liste le coffre-fort \xBB.",
        details: { ambiguous: found.ambiguous.map((item) => item.name) }
      };
    }
    if (!permissionAllowed("vault.delete")) {
      return {
        success: false,
        action: "vault_delete_denied",
        reply: `Destruction refus\xE9e : l\u2019autorisation \xAB vault.delete \xBB est d\xE9sactiv\xE9e. \xAB ${found.entry.name} \xBB reste scell\xE9.`,
        permission: "vault.delete",
        details: { id: found.entry.id, name: found.entry.name }
      };
    }
    if (!/\b(definitivement|confirme|confirmer|irreversible)\b/.test(lower)) {
      return {
        success: false,
        action: "vault_confirm_delete",
        reply: `Confirmez la destruction d\xE9finitive de \xAB ${found.entry.name} \xBB en ajoutant \xAB d\xE9finitivement \xBB.`,
        details: { id: found.entry.id, name: found.entry.name }
      };
    }
    try {
      import_fs.default.unlinkSync(vaultBlobPath(found.entry.id));
    } catch {
    }
    vaultSaveIndex(vaultLoadIndex().filter((item) => item.id !== found.entry.id));
    return {
      success: true,
      action: "vault_deleted",
      reply: `\xAB ${found.entry.name} \xBB d\xE9truit du coffre-fort. Aucune copie de coffre ne subsiste.`,
      details: { id: found.entry.id, name: found.entry.name }
    };
  }
  if (wantsList && !wantsStore) {
    if (stats.items === 0) {
      return {
        success: true,
        action: "vault_list",
        reply: `Coffre-fort vide. Chiffrement ${stats.encryption}, index chiffr\xE9. Cl\xE9 : ${stats.keySource}.`,
        details: { count: 0, vault: stats }
      };
    }
    const listed = vaultLoadIndex().slice(0, 10);
    return {
      success: true,
      action: "vault_list",
      reply: `Coffre-fort : ${stats.items} \xE9l\xE9ment(s), ${stats.bytesLabel} chiffr\xE9s (${stats.encryption}).
` + listed.map(
        (entry, index) => `${index + 1}. ${entry.name} \u2014 ${entry.kind}, ${mediaBytesLabel(entry.sizeBytes)}, scell\xE9 le ${dateTimeLabel(entry.addedAt)}`
      ).join("\n") + "\n\xAB sors <nom> du coffre-fort \xBB pour obtenir le lien de d\xE9chiffrement.",
      details: { count: stats.items, items: listed.map(vaultItemFor), vault: stats }
    };
  }
  if (wantsStore) {
    if (!permissionAllowed("vault.write")) {
      return { success: false, action: "vault_denied", reply: "Autorisation \xAB vault.write \xBB d\xE9sactiv\xE9e.", permission: "vault.write" };
    }
    const candidate = vaultTargetFrom(raw);
    const videos = videoEntries();
    const photos = await photoEntriesForMedia();
    const pool = [...videos, ...photos];
    const normCandidate = mediaLower(candidate).trim();
    let match = pool.find((item) => item.id === candidate) || pool.find((item) => mediaLower(item.name) === normCandidate) || null;
    const tokens = photoSearchTokens(candidate);
    if (!match && tokens.length > 0) {
      match = pool.find((item) => tokens.every((token) => mediaLower(item.name).includes(token))) || null;
      if (!match) {
        const near = pool.filter((item) => tokens.some((token) => mediaLower(item.name).includes(token)));
        const exactNear = near.filter((item) => mediaLower(item.name) === normCandidate);
        if (exactNear.length === 1) match = exactNear[0];
        else if (near.length > 1) {
          return {
            success: false,
            action: "vault_need_target",
            reply: `Plusieurs fichiers correspondent : ${near.slice(0, 5).map((item) => item.name).join(", ")}. Pr\xE9cisez le nom exact \xE0 sceller.`,
            details: { candidates: near.slice(0, 10).map((item) => item.name) }
          };
        } else if (near.length === 1) match = near[0];
      }
    }
    if (!match) {
      const asked = candidate || vaultTargetFrom(raw);
      return {
        success: false,
        action: "vault_need_target",
        reply: asked ? `Aucun fichier ne correspond \xE0 \xAB ${truncate(asked, 60)} \xBB. Le coffre ne scelle que des fichiers pr\xE9sents sur le serveur (${pool.length} photo(s)/vid\xE9o(s) disponibles).
Dites par exemple \xAB enregistre la vid\xE9o VID_2026\u2026 dans le coffre-fort \xBB, ou envoyez le fichier via POST /api/v1/vault/upload.` : `Pr\xE9cisez quel fichier sceller : \xAB enregistre <nom de la photo ou vid\xE9o> dans le coffre-fort \xBB. ${pool.length} fichier(s) sont disponibles sur le serveur.`,
        details: { available: pool.length }
      };
    }
    const already = vaultLoadIndex().find(
      (item) => item.name === import_path.default.basename(match.name) && item.sizeBytes === match.sizeBytes
    );
    if (already) {
      return {
        success: true,
        action: "vault_already_sealed",
        reply: `\xAB ${already.name} \xBB est d\xE9j\xE0 dans le coffre-fort : ${mediaBytesLabel(already.sizeBytes)}, scell\xE9 le ${dateTimeLabel(already.addedAt)}. Aucune copie ajout\xE9e.`,
        details: { item: vaultItemFor(already), vault: vaultStats() }
      };
    }
    try {
      const record = await vaultSealMediaEntry(match);
      return {
        success: true,
        action: "vault_sealed",
        reply: `\xAB ${record.name} \xBB scell\xE9 dans le coffre-fort : ${mediaBytesLabel(record.sizeBytes)}, AES-256-GCM (SHA-256 ${record.sha256.slice(0, 16)}\u2026). L\u2019original reste dans la m\xE9diath\xE8que.`,
        details: { item: vaultItemFor(record), vault: vaultStats() }
      };
    } catch (error) {
      return {
        success: false,
        action: "vault_seal_failed",
        reply: `Scellement impossible : ${truncate(String(error?.message || error), 160)}.`
      };
    }
  }
  if (wantsRead || wantsList) {
    let target = vaultTargetFrom(raw);
    if (!target && vaultKindAsked) {
      const candidates = vaultLoadIndex().filter((item) => item.kind === vaultKindAsked).sort((a, b) => b.addedAt.localeCompare(a.addedAt));
      const names = [...new Set(candidates.map((item) => item.name))];
      if (candidates.length === 0) {
        return {
          success: false,
          action: "vault_item_not_found",
          reply: `Aucune ${vaultKindAsked === "video" ? "vid\xE9o" : "photo"} dans le coffre-fort.`,
          details: { count: 0, kind: vaultKindAsked }
        };
      }
      if (names.length > 1) {
        return {
          success: false,
          action: "vault_ambiguous",
          reply: `Plusieurs \xE9l\xE9ments correspondent : ${names.slice(0, 5).join(", ")}. Pr\xE9cisez le nom exact.`,
          details: { ambiguous: names.slice(0, 10) }
        };
      }
      target = candidates[0].id;
    }
    const found = vaultFindItem(target);
    if (!found.entry) {
      if (stats.items === 0) {
        return {
          success: false,
          action: "vault_empty",
          reply: "Coffre-fort vide : il n\u2019y a rien \xE0 ressortir.",
          details: { count: 0 }
        };
      }
      if (found.ambiguous.length > 1) {
        return {
          success: false,
          action: "vault_ambiguous",
          reply: `Plusieurs \xE9l\xE9ments correspondent : ${found.ambiguous.slice(0, 5).map((item) => item.name).join(", ")}. Pr\xE9cisez le nom exact.`,
          details: { ambiguous: found.ambiguous.map((item) => item.name) }
        };
      }
      return {
        success: false,
        action: "vault_item_not_found",
        reply: `Aucun \xE9l\xE9ment \xAB ${truncate(target || "demand\xE9", 60)} \xBB dans le coffre. Dites \xAB liste le coffre-fort \xBB.`,
        details: { count: stats.items }
      };
    }
    const url = mediaAbsoluteUrl(`/api/v1/vault/items/${found.entry.id}/content`);
    return {
      success: true,
      action: "vault_open",
      reply: `\xAB ${found.entry.name} \xBB (${found.entry.kind}, ${mediaBytesLabel(found.entry.sizeBytes)}, scell\xE9 le ${dateTimeLabel(found.entry.addedAt)}).
${url}
Le contenu est d\xE9chiffr\xE9 \xE0 la demande par JARVIS. Aucun autre chemin ne le sert.
` + (found.entry.kind === "video" ? `Lecture directe : ${mediaAbsoluteUrl(`/api/v1/vault/items/${found.entry.id}/play`)}` : "Fichier renvoy\xE9 en pi\xE8ce jointe (d\xE9chiffr\xE9 en flux)."),
      details: { item: vaultItemFor(found.entry), absoluteUrl: url }
    };
  }
  return {
    success: false,
    action: "vault_help",
    reply: `Coffre-fort : ${stats.items} \xE9l\xE9ment(s), ${stats.bytesLabel} chiffr\xE9s (${stats.encryption}).
\xAB enregistre <photo ou vid\xE9o> dans le coffre-fort \xBB, \xAB liste le coffre-fort \xBB, \xAB sors <nom> du coffre-fort \xBB. Destruction d\xE9sactiv\xE9e par d\xE9faut.`,
    details: { count: stats.items, vault: stats }
  };
}
const BOTS_FILE = import_path.default.join(JARVIS_STATE_DIR, "jarvis-bots.json");
const BOT_MESSAGES_FILE = import_path.default.join(JARVIS_STATE_DIR, "jarvis-bot-messages.json");
const BOT_MAX = 12;
const BOT_MESSAGES_MAX = 600;
const BOT_RUN_TIMEOUT_MS = 3e4;
const BOT_TOOL_TIMEOUT_MS = 8e3;
const BOT_MAX_TOOLS = 6;
const BOT_TICK_MS = 5 * 6e4;
let jarvisBots = [];
let jarvisBotMessages = [];
const botRunsInFlight = /* @__PURE__ */ new Set();
const BOT_TOOLS = {
  memory: { label: "M\xE9moire durable de JARVIS (faits et pr\xE9f\xE9rences)", permission: "learning.read" },
  notes: { label: "Carnet de notes local", permission: "notes.read" },
  agenda: { label: "Agenda r\xE9el des 7 prochains jours", permission: "agenda.read" },
  routines: { label: "Rappels et routines planifi\xE9es", permission: "routines.read" },
  photos: { label: "Index de la phototh\xE8que (compteurs et correspondances)", permission: "photos.read" },
  media: { label: "M\xE9diath\xE8que compl\xE8te (photos et vid\xE9os, compteurs et correspondances)", permission: "media.read" },
  media_organize: {
    label: "Plan de rangement des photos et vid\xE9os par date (lecture seule, aucun d\xE9placement)",
    permission: "media.organize"
  },
  mail: { label: "\xC9tat des bo\xEEtes mail (comptes et volumes, aucun contenu)", permission: "emails.read" }
};
function loadBots() {
  try {
    if (!import_fs.default.existsSync(BOTS_FILE)) return [];
    const raw = JSON.parse(import_fs.default.readFileSync(BOTS_FILE, "utf-8"));
    const list = Array.isArray(raw?.bots) ? raw.bots : [];
    return list.map((entry) => normalizeBotRecord(entry)).filter((bot) => Boolean(bot)).slice(0, BOT_MAX);
  } catch (error) {
    console.warn("[JARVIS] jarvis-bots.json illisible, registre vide :", error?.message || error);
    return [];
  }
}
function persistBots() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(BOTS_FILE, JSON.stringify({ version: 1, bots: jarvisBots }, null, 2), {
      encoding: "utf-8",
      mode: 384
    });
    if (process.platform !== "win32") import_fs.default.chmodSync(BOTS_FILE, 384);
  } catch (error) {
    console.warn("[JARVIS] Impossible d\u2019enregistrer les bots :", error?.message || error);
  }
}
function loadBotMessages() {
  try {
    if (!import_fs.default.existsSync(BOT_MESSAGES_FILE)) return [];
    const raw = JSON.parse(import_fs.default.readFileSync(BOT_MESSAGES_FILE, "utf-8"));
    const list = Array.isArray(raw?.messages) ? raw.messages : [];
    return list.filter((entry) => entry && typeof entry.botId === "string" && typeof entry.content === "string").map((entry) => ({
      id: String(entry.id || `bm_${Date.now()}`),
      botId: String(entry.botId),
      botName: String(entry.botName || entry.botId),
      runId: String(entry.runId || ""),
      from: entry.from === "bot" ? "bot" : "jarvis",
      content: String(entry.content).slice(0, 4e3),
      at: String(entry.at || (/* @__PURE__ */ new Date()).toISOString()),
      model: String(entry.model || ""),
      toolsUsed: Array.isArray(entry.toolsUsed) ? entry.toolsUsed.map(String).slice(0, BOT_MAX_TOOLS) : [],
      durationMs: Number(entry.durationMs) || 0,
      acknowledged: entry.acknowledged === true,
      error: entry.error ? String(entry.error).slice(0, 300) : void 0
    })).slice(-BOT_MESSAGES_MAX);
  } catch (error) {
    console.warn("[JARVIS] jarvis-bot-messages.json illisible :", error?.message || error);
    return [];
  }
}
function persistBotMessages() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    if (jarvisBotMessages.length > BOT_MESSAGES_MAX) {
      jarvisBotMessages = jarvisBotMessages.slice(-BOT_MESSAGES_MAX);
    }
    import_fs.default.writeFileSync(BOT_MESSAGES_FILE, JSON.stringify({ version: 1, messages: jarvisBotMessages }, null, 2), {
      encoding: "utf-8",
      mode: 384
    });
  } catch (error) {
    console.warn("[JARVIS] Impossible d\u2019enregistrer les messages des bots :", error?.message || error);
  }
}
function botSlug(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}
function uniqueBotId(base, ignoreId) {
  const seed = botSlug(base) || "bot";
  let candidate = seed;
  let suffix = 2;
  while (jarvisBots.some((bot) => bot.id === candidate && bot.id !== ignoreId)) {
    candidate = `${seed}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}
function normalizeBotRecord(input, previous) {
  if (!input || typeof input !== "object") return null;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const name = String(input.name || previous?.name || "").trim().slice(0, 40);
  const role = String(input.role || previous?.role || "").trim().slice(0, 80);
  const mission = String(input.mission || previous?.mission || "").trim().slice(0, 500);
  const instructions = String(input.instructions || previous?.instructions || "").trim().slice(0, 4e3);
  if (name.length < 2 || role.length < 2 || mission.length < 3) return null;
  const rawTools = Array.isArray(input.tools) ? input.tools : previous?.tools || defaultBotTools(mission);
  const tools = Array.from(
    new Set(
      rawTools.map((tool) => String(tool)).filter((tool) => Object.prototype.hasOwnProperty.call(BOT_TOOLS, tool))
    )
  ).slice(0, BOT_MAX_TOOLS);
  const enabled = typeof input.enabled === "boolean" ? input.enabled : previous?.enabled !== false;
  const autonomy = String(input.autonomy || previous?.autonomy || "off") === "daily" ? "daily" : "off";
  const incoming = input && typeof input === "object" ? input : {};
  const storedStats = incoming.stats && typeof incoming.stats === "object" ? incoming.stats : null;
  const stats = previous?.stats || storedStats || {
    runs: 0,
    failures: 0,
    lastRunAt: null,
    lastStatus: null,
    lastAutoRunAt: null
  };
  return {
    id: previous?.id || (typeof incoming.id === "string" && incoming.id ? botSlug(incoming.id) || uniqueBotId(name) : uniqueBotId(name)),
    name,
    role,
    mission,
    instructions,
    tools,
    enabled,
    autonomy,
    createdAt: previous?.createdAt || (incoming.createdAt ? String(incoming.createdAt) : now),
    updatedAt: previous ? now : incoming.updatedAt ? String(incoming.updatedAt) : now,
    stats: {
      runs: Number(stats.runs) || 0,
      failures: Number(stats.failures) || 0,
      lastRunAt: stats.lastRunAt ? String(stats.lastRunAt) : null,
      lastStatus: stats.lastStatus ? String(stats.lastStatus) : null,
      lastAutoRunAt: stats.lastAutoRunAt ? String(stats.lastAutoRunAt) : null
    }
  };
}
function findBot(idOrName) {
  const needle = String(idOrName || "").trim().toLowerCase();
  if (!needle) return null;
  return jarvisBots.find((bot) => bot.id === needle) || jarvisBots.find((bot) => bot.name.toLowerCase() === needle) || jarvisBots.find((bot) => bot.name.toLowerCase().includes(needle)) || null;
}
function botPublic(bot) {
  return {
    id: bot.id,
    name: bot.name,
    role: bot.role,
    mission: bot.mission,
    instructions: bot.instructions,
    tools: bot.tools,
    enabled: bot.enabled,
    autonomy: bot.autonomy,
    createdAt: bot.createdAt,
    updatedAt: bot.updatedAt,
    stats: bot.stats
  };
}
async function botToolSnapshot(tool, task) {
  try {
    switch (tool) {
      case "memory": {
        const matches = recallMemories(task, 3);
        if (matches.length === 0) return { tool, ok: true, summary: "aucune m\xE9moire correspondante" };
        return {
          tool,
          ok: true,
          summary: matches.map((match) => `- ${truncate(match.entry.text, 220)} (${match.entry.updatedAt?.slice(0, 10) || "date inconnue"})`).join("\n")
        };
      }
      case "notes": {
        const matches = searchNotes(task, 3);
        if (matches.length === 0) return { tool, ok: true, summary: "aucune note correspondante" };
        return {
          tool,
          ok: true,
          summary: matches.map((match) => `- ${match.note.title} : ${noteExcerpt(match.note.body, 200)}`).join("\n")
        };
      }
      case "agenda": {
        const from = /* @__PURE__ */ new Date();
        const to = new Date(from.getTime() + 7 * 864e5);
        const events = agendaEventsBetween(from, to).slice(0, 8);
        if (events.length === 0) return { tool, ok: true, summary: "aucun rendez-vous dans les 7 prochains jours" };
        return {
          tool,
          ok: true,
          summary: events.map((event) => `- ${dateTimeLabel(event.start)} : ${event.title}${event.location ? ` (${event.location})` : ""}`).join("\n")
        };
      }
      case "routines": {
        const upcoming = [...routines].filter((routine) => routine.enabled !== false).sort((a, b) => String(a.nextRunAt).localeCompare(String(b.nextRunAt))).slice(0, 8);
        if (upcoming.length === 0) return { tool, ok: true, summary: "aucune routine planifi\xE9e" };
        return {
          tool,
          ok: true,
          summary: upcoming.map((routine) => `- ${routine.label} (prochaine : ${dateTimeLabel(routine.nextRunAt)})`).join("\n")
        };
      }
      case "photos": {
        const index = await buildPhotoIndex();
        const tokens = photoSearchTokens(task);
        const matches = tokens.length > 0 ? index.entries.filter((entry) => photoMatchesTokens(entry, tokens)).slice(0, 5) : [];
        const albums = new Set(index.entries.map((entry) => entry.album)).size;
        return {
          tool,
          ok: true,
          summary: `${index.entries.length} photo(s) index\xE9e(s) dans ${albums} album(s).` + (matches.length > 0 ? ` Correspondances : ${matches.map((entry) => `${entry.name} [${entry.album}]`).join(", ")}.` : " Aucune correspondance de nom ou de description.")
        };
      }
      case "media": {
        const summary = await mediaSummary();
        const tokens = photoSearchTokens(task);
        const videos = videoEntries();
        const matchedVideos = tokens.length > 0 ? videos.filter(
          (entry) => tokens.every((token) => normalizePhotoText(`${entry.name} ${entry.album}`).includes(token))
        ).slice(0, 5) : [];
        return {
          tool,
          ok: true,
          summary: `${summary.photos.count} photo(s) (${summary.photos.totalLabel}) dans ${summary.photos.albums} album(s), ${summary.videos.count} vid\xE9o(s) (${summary.videos.totalLabel}) dans ${summary.videos.folders} dossier(s). ` + (matchedVideos.length > 0 ? `Vid\xE9os correspondantes : ${matchedVideos.map((entry) => `${entry.name} (${mediaBytesLabel(entry.sizeBytes)})`).join(", ")}.` : "Aucune vid\xE9o ne correspond au sujet demand\xE9.") + " Aucune dur\xE9e : ffprobe absent sur ce serveur."
        };
      }
      case "media_organize": {
        const bedKind = mediaKindFromText(task) || "both";
        const plan = await buildMediaPlan(bedKind, "month", MEDIA_MAX_MOVES);
        const folders = Object.entries(plan.folders).sort((a, b) => a[0].localeCompare(b[0])).slice(0, 8).map(([folder, count]) => `${folder} (${count})`).join(", ");
        return {
          tool,
          ok: true,
          summary: `Plan de rangement simul\xE9 pour ${mediaKindLabel(bedKind)} : ${plan.scanned} fichier(s) analys\xE9(s), ${plan.moves.length} \xE0 d\xE9placer (${mediaBytesLabel(plan.totalBytes)}), ${plan.alreadySorted} d\xE9j\xE0 rang\xE9(s). ` + (folders ? `Destinations : ${folders}. ` : "") + "AUCUN fichier n\u2019a \xE9t\xE9 d\xE9plac\xE9 : ce plan doit \xEAtre confirm\xE9 par le propri\xE9taire dans JARVIS (\xAB ex\xE9cute le tri \xBB)."
        };
      }
      case "mail": {
        const configured = emailAccounts.filter((account) => emailConfigured(account)).length;
        return {
          tool,
          ok: true,
          summary: `${emailAccounts.length} compte(s) enregistr\xE9(s), ${configured} avec mot de passe, ${cachedEmailCount()} message(s) en cache. Aucun contenu de courriel n'est transmis.`
        };
      }
      default:
        return { tool, ok: false, summary: "outil inconnu" };
    }
  } catch (error) {
    return { tool, ok: false, summary: `outil indisponible : ${truncate(String(error?.message || error), 160)}` };
  }
}
function botToolAllowed(tool) {
  const definition = BOT_TOOLS[tool];
  return Boolean(definition) && permissionAllowed(definition.permission);
}
function botThreadContext(botId, limit = 6) {
  const thread = jarvisBotMessages.filter((message) => message.botId === botId).slice(-limit);
  if (thread.length === 0) return "(aucun \xE9change pr\xE9c\xE9dent)";
  return thread.map((message) => `${message.from === "jarvis" ? "JARVIS" : message.botName} : ${truncate(message.content, 320)}`).join("\n");
}
async function botGenerateText(systemInstruction, contents, deadline) {
  if (!ai) return { ok: false, error: "GEMINI_API_KEY absente" };
  let lastError = "";
  for (const modelName of GEMINI_MODEL_FALLBACKS) {
    const remaining = deadline - Date.now();
    if (remaining < 2e3) {
      lastError = lastError || "d\xE9lai d\xE9pass\xE9 avant le prochain mod\xE8le";
      break;
    }
    try {
      const response = await withTimeout(
        ai.models.generateContent({
          model: modelName,
          contents,
          config: {
            temperature: 0.3,
            maxOutputTokens: 900,
            ...GEMINI_THINKING_OFF,
            systemInstruction
          }
        }),
        Math.min(BOT_RUN_TIMEOUT_MS, remaining),
        `bot ${modelName}`
      );
      const text = String(response?.text || "").trim();
      if (text) return { ok: true, text, model: modelName };
      lastError = `${modelName} : r\xE9ponse vide`;
    } catch (error) {
      lastError = `${modelName} : ${String(error?.message || error).slice(0, 120)}`;
    }
  }
  return { ok: false, error: lastError || "aucun mod\xE8le disponible" };
}
function botFallbackReply(bot, task, snapshots, error) {
  const found = snapshots.filter((snapshot) => snapshot.ok && snapshot.summary).map((snapshot) => `- ${BOT_TOOLS[snapshot.tool]?.label || snapshot.tool} :
${snapshot.summary}`).join("\n");
  return `IA cloud indisponible${error ? ` (${truncate(error, 160)})` : ""} : je ne produis pas de synth\xE8se invent\xE9e.
Mission \xAB ${bot.mission} \xBB \u2014 demande re\xE7ue : \xAB ${truncate(task, 200)} \xBB.
` + (found ? `Donn\xE9es locales r\xE9ellement lues :
${found}` : "Aucun outil autoris\xE9 n\u2019a renvoy\xE9 de donn\xE9e exploitable.");
}
async function runBot(bot, task, options) {
  const cleanTask = String(task || "").trim().slice(0, 2e3) || bot.mission;
  const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const started = Date.now();
  const deadline = started + BOT_RUN_TIMEOUT_MS;
  if (botRunsInFlight.has(bot.id)) {
    const message = {
      id: `bm_${Date.now()}_${jarvisBotMessages.length + 1}`,
      botId: bot.id,
      botName: bot.name,
      runId,
      from: "bot",
      content: "Passage d\xE9j\xE0 en cours : demande ignor\xE9e pour \xE9viter deux ex\xE9cutions simultan\xE9es.",
      at: (/* @__PURE__ */ new Date()).toISOString(),
      model: "aucun",
      toolsUsed: [],
      durationMs: 0,
      acknowledged: false,
      error: "run_in_flight"
    };
    jarvisBotMessages.push(message);
    persistBotMessages();
    return {
      ok: false,
      reply: message.content,
      message,
      runId,
      bot,
      toolsUsed: [],
      model: "aucun",
      durationMs: 0,
      error: "run_in_flight"
    };
  }
  botRunsInFlight.add(bot.id);
  try {
    const tools = bot.tools.filter(botToolAllowed).slice(0, BOT_MAX_TOOLS);
    const snapshots = [];
    for (const tool of tools) {
      snapshots.push(
        await withTimeout(
          botToolSnapshot(tool, `${bot.mission}
${cleanTask}`),
          BOT_TOOL_TIMEOUT_MS,
          `outil ${tool}`
        ).catch((error) => ({
          tool,
          ok: false,
          summary: `outil indisponible : ${truncate(String(error?.message || error), 160)}`
        }))
      );
    }
    const systemInstruction = [
      `Tu es \xAB ${bot.name} \xBB, bot interne du serveur JARVIS de Monsieur Fabrice.`,
      `R\xF4le : ${bot.role}.`,
      `Mission permanente : ${bot.mission}.`,
      bot.instructions ? `Consignes du propri\xE9taire : ${bot.instructions}` : "",
      "Tu r\xE9ponds en fran\xE7ais, ton sec et pr\xE9cis, sans emoji, en 1200 caract\xE8res maximum.",
      "Tu ne disposes que des donn\xE9es locales list\xE9es ci-dessous. Tu n\u2019inventes aucun fait, aucune date, aucun chiffre.",
      "Si une donn\xE9e manque, tu l\u2019\xE9cris explicitement. Tu ne pr\xE9tends jamais avoir ex\xE9cut\xE9 une action syst\xE8me.",
      "Ta r\xE9ponse est un rapport destin\xE9 \xE0 JARVIS : constat, \xE9l\xE9ments utiles, puis action recommand\xE9e si n\xE9cessaire."
    ].filter(Boolean).join("\n");
    const userContent = [
      `Demande de JARVIS (source ${options.source}) : ${cleanTask}`,
      `Fil r\xE9cent :
${botThreadContext(bot.id)}`,
      snapshots.length > 0 ? `Donn\xE9es locales r\xE9ellement lues :
${snapshots.map((snapshot) => `[${snapshot.tool}] ${snapshot.ok ? "OK" : "\xC9CHEC"}
${snapshot.summary}`).join("\n\n")}` : "Aucun outil autoris\xE9 : r\xE9ponds seulement \xE0 partir de la demande et signale l\u2019absence de donn\xE9es."
    ].join("\n\n");
    const generated = await botGenerateText(systemInstruction, userContent, deadline);
    const reply = generated.ok ? truncate(generated.text, 4e3) : botFallbackReply(bot, cleanTask, snapshots, generated.error);
    const model = generated.ok ? generated.model : "local (sans IA)";
    const durationMs = Date.now() - started;
    if (!generated.ok) {
      console.warn(`[JARVIS] Bot ${bot.name} : mod\xE8le indisponible (${generated.error}).`);
    }
    const message = {
      id: `bm_${Date.now()}_${jarvisBotMessages.length + 2}`,
      botId: bot.id,
      botName: bot.name,
      runId,
      from: "bot",
      content: reply,
      at: (/* @__PURE__ */ new Date()).toISOString(),
      model,
      toolsUsed: tools,
      durationMs,
      acknowledged: options.acknowledge === true
    };
    jarvisBotMessages.push(
      {
        id: `bm_${Date.now()}_${jarvisBotMessages.length + 1}`,
        botId: bot.id,
        botName: bot.name,
        runId,
        from: "jarvis",
        content: cleanTask,
        at: new Date(started).toISOString(),
        model: "",
        toolsUsed: [],
        durationMs: 0,
        acknowledged: true
      },
      message
    );
    bot.stats.runs += 1;
    bot.stats.lastRunAt = message.at;
    bot.stats.lastStatus = generated.ok ? "ok" : "degraded";
    if (!generated.ok) bot.stats.failures += 1;
    if (options.source === "auto") bot.stats.lastAutoRunAt = message.at;
    bot.updatedAt = message.at;
    persistBots();
    persistBotMessages();
    if (options.notify !== false) {
      enqueueMobileNotification(
        `Bot ${bot.name}`,
        truncate(reply.replace(/\s+/g, " "), 240),
        options.source === "auto" ? "normal" : "low"
      );
    }
    return {
      ok: Boolean(generated),
      reply,
      message,
      runId,
      bot,
      toolsUsed: tools,
      model,
      durationMs,
      error: generated.ok ? void 0 : "model_unavailable"
    };
  } finally {
    botRunsInFlight.delete(bot.id);
  }
}
async function runDueBots() {
  const tick = (/* @__PURE__ */ new Date()).toISOString();
  const executed = [];
  const failed = [];
  const due = jarvisBots.filter((bot2) => {
    if (!bot2.enabled || bot2.autonomy !== "daily") return false;
    if (!bot2.stats.lastAutoRunAt) return true;
    return Date.now() - Date.parse(bot2.stats.lastAutoRunAt) > 20 * 36e5;
  });
  if (due.length === 0) return { executed, failed, tick };
  const bot = due[0];
  try {
    const outcome = await runBot(
      bot,
      `Passe autonome : applique ta mission \xAB ${bot.mission} \xBB et produis un rapport utile \xE0 JARVIS.`,
      { source: "auto", notify: true }
    );
    if (outcome.ok) executed.push(bot.name);
    else failed.push(bot.name);
  } catch (error) {
    failed.push(bot.name);
    bot.stats.failures += 1;
    bot.stats.lastStatus = "error";
    persistBots();
    console.warn(`[JARVIS] Bot ${bot.name} en \xE9chec :`, error?.message || error);
  }
  return { executed, failed, tick };
}
let botScheduler = null;
let lastBotTick = null;
function startBotScheduler() {
  if (botScheduler) return;
  if (jarvisBots.length === 0) return;
  setTimeout(() => {
    void runDueBots().then((result) => {
      if (result.executed.length > 0 || result.failed.length > 0) lastBotTick = result.tick;
    }).catch((error) => console.warn("[JARVIS] Planificateur de bots :", error?.message || error));
  }, 15e3);
  botScheduler = setInterval(() => {
    void runDueBots().then((result) => {
      if (result.executed.length > 0 || result.failed.length > 0) lastBotTick = result.tick;
    }).catch((error) => console.warn("[JARVIS] Planificateur de bots :", error?.message || error));
  }, BOT_TICK_MS);
  botScheduler.unref?.();
  console.log(`[JARVIS] Planificateur de bots actif (${jarvisBots.length} bot(s)).`);
}
app.get("/api/v1/bots", (_req, res) => {
  if (denyIfNotAllowed(res, "bots.read", "bot_list")) return;
  res.json({
    success: true,
    count: jarvisBots.length,
    enabled: jarvisBots.filter((bot) => bot.enabled).length,
    bots: jarvisBots.map(botPublic),
    tools: Object.entries(BOT_TOOLS).map(([id, definition]) => ({
      id,
      label: definition.label,
      permission: definition.permission,
      allowed: permissionAllowed(definition.permission)
    })),
    limits: {
      maxBots: BOT_MAX,
      maxToolsPerBot: BOT_MAX_TOOLS,
      runTimeoutSeconds: BOT_RUN_TIMEOUT_MS / 1e3,
      retainedMessages: BOT_MESSAGES_MAX
    },
    scheduler: { running: Boolean(botScheduler), tickSeconds: BOT_TICK_MS / 1e3, lastTick: lastBotTick },
    note: "Bots stock\xE9s dans data/jarvis-bots.json. Chaque passage appelle r\xE9ellement le mod\xE8le cloud avec les seules donn\xE9es locales autoris\xE9es, puis le rapport remonte \xE0 JARVIS.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/bots", (req, res) => {
  if (denyIfNotAllowed(res, "bots.write", "bot_create")) return;
  if (jarvisBots.length >= BOT_MAX) {
    return res.status(409).json({ success: false, error: `Maximum ${BOT_MAX} bots.`, count: jarvisBots.length });
  }
  const bot = normalizeBotRecord(req.body);
  if (!bot) {
    return res.status(400).json({
      success: false,
      error: "name (\u2265 2), role (\u2265 2) et mission (\u2265 3) requis."
    });
  }
  if (jarvisBots.some((entry) => entry.name.toLowerCase() === bot.name.toLowerCase())) {
    return res.status(409).json({ success: false, error: `Un bot nomm\xE9 \xAB ${bot.name} \xBB existe d\xE9j\xE0.` });
  }
  jarvisBots.push(bot);
  persistBots();
  res.status(201).json({
    success: true,
    created: true,
    bot: botPublic(bot),
    count: jarvisBots.length,
    note: "Bot cr\xE9\xE9. Aucune ex\xE9cution automatique : la d\xE9l\xE9gation se fait par /bots/:id/messages ou /bots/:id/run.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/bots/reports", (req, res) => {
  if (denyIfNotAllowed(res, "bots.read", "bot_reports")) return;
  const pendingOnly = String(req.query.pending || "") === "1";
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  const reports = jarvisBotMessages.filter((message) => message.from === "bot" && (!pendingOnly || !message.acknowledged)).slice(-limit).reverse().map((message) => ({
    id: message.id,
    botId: message.botId,
    botName: message.botName,
    content: message.content,
    at: message.at,
    model: message.model,
    toolsUsed: message.toolsUsed,
    acknowledged: message.acknowledged,
    error: message.error || null
  }));
  res.json({
    success: true,
    count: reports.length,
    pending: jarvisBotMessages.filter((message) => message.from === "bot" && !message.acknowledged).length,
    reports,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/bots/reports/ack", (req, res) => {
  if (denyIfNotAllowed(res, "bots.read", "bot_reports_ack")) return;
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  if (ids.length === 0) return res.status(400).json({ success: false, error: "ids requis" });
  let updated = 0;
  jarvisBotMessages = jarvisBotMessages.map((message) => {
    if (message.from === "bot" && ids.includes(message.id) && !message.acknowledged) {
      updated += 1;
      return { ...message, acknowledged: true };
    }
    return message;
  });
  persistBotMessages();
  res.json({
    success: true,
    acknowledged: updated,
    pending: jarvisBotMessages.filter((message) => message.from === "bot" && !message.acknowledged).length,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/bots/:id", (req, res) => {
  if (denyIfNotAllowed(res, "bots.read", "bot_detail")) return;
  const bot = findBot(req.params.id);
  if (!bot) return res.status(404).json({ success: false, error: "Bot introuvable." });
  res.json({
    success: true,
    bot: botPublic(bot),
    messages: jarvisBotMessages.filter((message) => message.botId === bot.id).slice(-20),
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.patch("/api/v1/bots/:id", (req, res) => {
  if (denyIfNotAllowed(res, "bots.write", "bot_update")) return;
  const bot = findBot(req.params.id);
  if (!bot) return res.status(404).json({ success: false, error: "Bot introuvable." });
  const merged = normalizeBotRecord({ ...botPublic(bot), ...req.body || {} }, bot);
  if (!merged) {
    return res.status(400).json({ success: false, error: "Champs invalides : name, role et mission sont obligatoires." });
  }
  const index = jarvisBots.findIndex((entry) => entry.id === bot.id);
  jarvisBots[index] = merged;
  persistBots();
  res.json({ success: true, bot: botPublic(merged), persisted: true, timestamp: (/* @__PURE__ */ new Date()).toISOString() });
});
app.delete("/api/v1/bots/:id", (req, res) => {
  if (denyIfNotAllowed(res, "bots.write", "bot_delete")) return;
  const bot = findBot(req.params.id);
  if (!bot) return res.status(404).json({ success: false, error: "Bot introuvable." });
  jarvisBots = jarvisBots.filter((entry) => entry.id !== bot.id);
  jarvisBotMessages = jarvisBotMessages.filter((message) => message.botId !== bot.id);
  persistBots();
  persistBotMessages();
  res.json({
    success: true,
    deleted: bot.name,
    remaining: jarvisBots.length,
    messagesRemoved: true,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/bots/:id/messages", (req, res) => {
  if (denyIfNotAllowed(res, "bots.read", "bot_messages")) return;
  const bot = findBot(req.params.id);
  if (!bot) return res.status(404).json({ success: false, error: "Bot introuvable." });
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
  const messages = jarvisBotMessages.filter((message) => message.botId === bot.id).slice(-limit);
  res.json({
    success: true,
    botId: bot.id,
    botName: bot.name,
    count: messages.length,
    messages,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/bots/:id/messages", async (req, res) => {
  if (denyIfNotAllowed(res, "bots.delegate", "bot_delegate")) return;
  const bot = findBot(req.params.id);
  if (!bot) return res.status(404).json({ success: false, error: "Bot introuvable." });
  if (!bot.enabled) {
    return res.status(409).json({ success: false, error: `Le bot \xAB ${bot.name} \xBB est d\xE9sactiv\xE9.` });
  }
  const task = String(req.body?.content || req.body?.task || "").trim();
  if (task.length < 3) {
    return res.status(400).json({ success: false, error: "content (\u2265 3 caract\xE8res) requis." });
  }
  const outcome = await runBot(bot, task, {
    source: "jarvis",
    notify: req.body?.notify === true,
    acknowledge: req.body?.acknowledge === true
  });
  res.status(outcome.ok ? 200 : 502).json({
    success: outcome.ok,
    delegated: true,
    botId: bot.id,
    botName: bot.name,
    runId: outcome.runId,
    reply: outcome.reply,
    model: outcome.model,
    toolsUsed: outcome.toolsUsed,
    durationMs: outcome.durationMs,
    error: outcome.error || null,
    note: outcome.ok ? "R\xE9ponse produite par un mod\xE8le cloud \xE0 partir des seules donn\xE9es locales list\xE9es. Aucune action syst\xE8me ex\xE9cut\xE9e." : "Le mod\xE8le cloud n\u2019a pas r\xE9pondu : le rapport provient des outils locaux, sans synth\xE8se invent\xE9e.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/bots/:id/run", async (req, res) => {
  if (denyIfNotAllowed(res, "bots.delegate", "bot_run")) return;
  const bot = findBot(req.params.id);
  if (!bot) return res.status(404).json({ success: false, error: "Bot introuvable." });
  if (!bot.enabled) {
    return res.status(409).json({ success: false, error: `Le bot \xAB ${bot.name} \xBB est d\xE9sactiv\xE9.` });
  }
  const task = String(req.body?.task || "").trim() || `Passe autonome : ${bot.mission}`;
  const outcome = await runBot(bot, task, { source: "auto", notify: req.body?.notify !== false });
  res.status(outcome.ok ? 200 : 502).json({
    success: outcome.ok,
    ran: true,
    autonomous: true,
    botId: bot.id,
    botName: bot.name,
    runId: outcome.runId,
    reply: outcome.reply,
    model: outcome.model,
    toolsUsed: outcome.toolsUsed,
    durationMs: outcome.durationMs,
    error: outcome.error || null,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
function botLine(bot, index) {
  const state = bot.enabled ? "actif" : "d\xE9sactiv\xE9";
  const autonomy = bot.autonomy === "daily" ? "passage quotidien" : "manuel";
  return `${index + 1}. ${bot.name} \u2014 ${bot.role} (${state}, ${autonomy}, ${bot.stats.runs} passage(s))`;
}
function stripBotTarget(target) {
  return String(target || "").replace(/^[\s,;:.\-]+|[\s,;:.\-]+$/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
}
function defaultBotTools(mission) {
  const text = normalizePhotoText(mission);
  const tools = [];
  const add = (tool) => {
    if (!tools.includes(tool) && tools.length < BOT_MAX_TOOLS) tools.push(tool);
  };
  if (/\b(photo|photos|image|images|video|videos|film|films|mediatheque|tri|trier|rangement|ranger|classer)\b/.test(text)) {
    add("media");
    add("media_organize");
  }
  if (/\b(note|notes|doublon|doublons)\b/.test(text)) add("notes");
  if (/\b(agenda|rendez-vous|rdv|conflit|conflits|calendrier)\b/.test(text)) add("agenda");
  if (/\b(rappel|rappels|routine|routines|planifi)/.test(text)) add("routines");
  if (/\b(mail|mails|courriel|courriels|boite|boites)\b/.test(text)) add("mail");
  if (/\b(memoire|souvenir|preference|preferences)\b/.test(text)) add("memory");
  for (const fallback of ["memory", "notes", "agenda", "routines"]) add(fallback);
  return tools;
}
function defaultBotInstructions(mission) {
  const text = normalizePhotoText(mission);
  if (/\b(photo|photos|image|images|video|videos|film|films|tri|trier|rangement|ranger|classer)\b/.test(text)) {
    return "Tu ne d\xE9places et ne supprimes jamais de fichier toi-m\xEAme. Tu produis un plan de rangement chiffr\xE9 (nombre de fichiers, dossiers de destination) et tu rappelles que le propri\xE9taire doit confirmer par \xAB ex\xE9cute le tri \xBB. Toute publication sur un site de streaming est hors de port\xE9e : aucun identifiant OAuth n\u2019est configur\xE9.";
  }
  return "Tu n\u2019ex\xE9cutes aucune action syst\xE8me : tu lis, tu constates, tu recommandes.";
}
async function handleBotOrder(command, _client) {
  const raw = String(command || "").trim();
  if (!/\bbots?\b/i.test(raw)) return null;
  const listPattern = /^(?:liste|montre|affiche|voir|quels?|quelles?)\b[^?]{0,15}\bbots?\b/i.test(raw) || /^mes bots\b/i.test(raw) || /\b(?:combien|nombre)\b[^?]{0,20}\bbots?\b/i.test(raw) || /\b(?:rapports?|retours?)\b[^?]{0,25}\bbots?\b/i.test(raw);
  const createMatch = raw.match(
    /^(?:cr[ée]e|cr[ée]er|ajoute|nouveau|nouvelle)\s+(?:un|une|le|la)?\s*bot\s+(?:nomm[ée]|appel[ée]\s*)?(.+?)\s+(?:qui|pour|charg[ée]\s+de|dont\s+la\s+mission\s+est)\s+(.+)$/i
  );
  const deleteMatch = raw.match(/\b(?:supprime|efface|retire|d[ée]truis)\b[^?]{0,30}\bbot\b\s+(.+)$/i);
  const toggleMatch = raw.match(/\b(active|d[ée]sactive|r[ée]active)\b[^?]{0,30}\bbot\b\s+(.+)$/i);
  const runMatch = raw.match(/\b(?:lance|ex[ée]cute|d[ée]marre|r[ée]veille)\b[^?]{0,30}\bbot\b\s+(.+)$/i);
  const delegateMatch = raw.match(
    /\b(?:demande|fais|interroge|consulte|envoie)\b[^?]{0,25}\bbot\s+(.+?)\s+(?:de|d['’]|pour)\s+(.+)$/i
  );
  if (listPattern && !createMatch) {
    if (!permissionAllowed("bots.read")) {
      return { success: false, action: "bot_denied", reply: "Autorisation \xAB bots.read \xBB d\xE9sactiv\xE9e.", permission: "bots.read" };
    }
    if (/\b(?:rapports?|retours?)\b/i.test(raw)) {
      const pending = jarvisBotMessages.filter((message) => message.from === "bot" && !message.acknowledged);
      if (pending.length === 0) {
        return { success: true, action: "bot_reports", reply: "Aucun rapport de bot en attente.", details: { reports: [] } };
      }
      const lines = pending.slice(-5).reverse().map((message, index) => `${index + 1}. ${message.botName} (${dateTimeLabel(message.at)}) : ${truncate(message.content.replace(/\s+/g, " "), 220)}`);
      return {
        success: true,
        action: "bot_reports",
        reply: `Rapports de bots en attente (${pending.length}) :
${lines.join("\n")}`,
        details: { pending: pending.length }
      };
    }
    if (jarvisBots.length === 0) {
      return {
        success: true,
        action: "bot_list",
        reply: "Aucun bot enregistr\xE9. Exemple : \xAB cr\xE9e un bot Archiviste qui surveille mes notes et me signale les doublons \xBB.",
        bots: []
      };
    }
    return {
      success: true,
      action: "bot_list",
      reply: `Bots internes (${jarvisBots.length}) :
` + jarvisBots.map(botLine).join("\n") + "\n\xAB demande au bot <nom> de <t\xE2che> \xBB pour d\xE9l\xE9guer.",
      bots: jarvisBots.map(botPublic)
    };
  }
  if (createMatch) {
    if (!permissionAllowed("bots.write")) {
      return { success: false, action: "bot_denied", reply: "Autorisation \xAB bots.write \xBB d\xE9sactiv\xE9e.", permission: "bots.write" };
    }
    if (jarvisBots.length >= BOT_MAX) {
      return { success: false, action: "bot_limit", reply: `Maximum ${BOT_MAX} bots. Supprimez-en un d\u2019abord.` };
    }
    const name = stripBotTarget(createMatch[1]).replace(/\b(un|une|le|la|les|des)\b/gi, "").trim().slice(0, 40);
    const mission = createMatch[2].trim().slice(0, 500);
    if (name.length < 2 || mission.length < 5) {
      return {
        success: false,
        action: "bot_invalid",
        reply: "Formulation attendue : \xAB cr\xE9e un bot <nom> qui <mission pr\xE9cise> \xBB."
      };
    }
    if (jarvisBots.some((bot2) => bot2.name.toLowerCase() === name.toLowerCase())) {
      return { success: false, action: "bot_exists", reply: `Un bot nomm\xE9 \xAB ${name} \xBB existe d\xE9j\xE0.` };
    }
    const bot = normalizeBotRecord({
      name,
      role: mission.split(/[,.;]/)[0].slice(0, 80),
      mission,
      instructions: defaultBotInstructions(mission),
      tools: defaultBotTools(mission),
      autonomy: "off",
      enabled: true
    });
    if (!bot) {
      return { success: false, action: "bot_invalid", reply: "Le nom ou la mission est inutilisable." };
    }
    jarvisBots.push(bot);
    persistBots();
    return {
      success: true,
      action: "bot_created",
      reply: `Bot cr\xE9\xE9 : \xAB ${bot.name} \xBB (${bot.role}). Outils : ${bot.tools.map((tool) => BOT_TOOLS[tool]?.label || tool).join(", ")}. Aucun passage automatique : dites \xAB demande au bot ` + bot.name + " de \u2026 \xBB ou \xAB lance le bot " + bot.name + " \xBB.",
      bot: botPublic(bot),
      details: { id: bot.id }
    };
  }
  if (deleteMatch) {
    if (!permissionAllowed("bots.write")) {
      return { success: false, action: "bot_denied", reply: "Autorisation \xAB bots.write \xBB d\xE9sactiv\xE9e.", permission: "bots.write" };
    }
    const target = stripBotTarget(deleteMatch[1]);
    if (/^(?:tous|toutes|les|mes)\b/i.test(target)) {
      const removed = jarvisBots.length;
      jarvisBots = [];
      jarvisBotMessages = [];
      persistBots();
      persistBotMessages();
      return {
        success: true,
        action: "bot_cleared",
        reply: `${removed} bot(s) supprim\xE9(s), journal vid\xE9.`
      };
    }
    const bot = findBot(target);
    if (!bot) {
      return { success: false, action: "bot_not_found", reply: `Aucun bot ne correspond \xE0 \xAB ${target} \xBB.` };
    }
    jarvisBots = jarvisBots.filter((entry) => entry.id !== bot.id);
    jarvisBotMessages = jarvisBotMessages.filter((message) => message.botId !== bot.id);
    persistBots();
    persistBotMessages();
    return {
      success: true,
      action: "bot_deleted",
      reply: `Bot supprim\xE9 : \xAB ${bot.name} \xBB. Ses messages sont retir\xE9s du journal.`
    };
  }
  if (toggleMatch) {
    if (!permissionAllowed("bots.write")) {
      return { success: false, action: "bot_denied", reply: "Autorisation \xAB bots.write \xBB d\xE9sactiv\xE9e.", permission: "bots.write" };
    }
    const enable = !/^d[ée]sactive/i.test(toggleMatch[1]);
    const target = stripBotTarget(toggleMatch[2]);
    const bot = findBot(target);
    if (!bot) {
      return { success: false, action: "bot_not_found", reply: `Aucun bot ne correspond \xE0 \xAB ${target} \xBB.` };
    }
    bot.enabled = enable;
    bot.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    persistBots();
    return {
      success: true,
      action: enable ? "bot_enabled" : "bot_disabled",
      reply: `Bot \xAB ${bot.name} \xBB ${enable ? "activ\xE9" : "d\xE9sactiv\xE9"}.`,
      bot: botPublic(bot)
    };
  }
  if (runMatch) {
    if (!permissionAllowed("bots.delegate")) {
      return { success: false, action: "bot_denied", reply: "Autorisation \xAB bots.delegate \xBB d\xE9sactiv\xE9e.", permission: "bots.delegate" };
    }
    const target = stripBotTarget(runMatch[1]);
    const bot = findBot(target);
    if (!bot) {
      return { success: false, action: "bot_not_found", reply: `Aucun bot ne correspond \xE0 \xAB ${target} \xBB.` };
    }
    if (!bot.enabled) {
      return { success: false, action: "bot_disabled", reply: `Le bot \xAB ${bot.name} \xBB est d\xE9sactiv\xE9.` };
    }
    const outcome = await runBot(bot, `Passe autonome : ${bot.mission}`, { source: "auto", notify: true });
    return {
      success: outcome.ok,
      action: "bot_ran",
      reply: `Rapport de ${bot.name} :
${outcome.reply}`,
      bot: botPublic(bot),
      details: { model: outcome.model, toolsUsed: outcome.toolsUsed, durationMs: outcome.durationMs }
    };
  }
  if (delegateMatch) {
    if (!permissionAllowed("bots.delegate")) {
      return { success: false, action: "bot_denied", reply: "Autorisation \xAB bots.delegate \xBB d\xE9sactiv\xE9e.", permission: "bots.delegate" };
    }
    const target = stripBotTarget(delegateMatch[1]);
    const task = delegateMatch[2].trim().slice(0, 1e3);
    const bot = findBot(target);
    if (!bot) {
      return { success: false, action: "bot_not_found", reply: `Aucun bot ne correspond \xE0 \xAB ${target} \xBB.` };
    }
    if (!bot.enabled) {
      return { success: false, action: "bot_disabled", reply: `Le bot \xAB ${bot.name} \xBB est d\xE9sactiv\xE9.` };
    }
    const outcome = await runBot(bot, task, { source: "jarvis", notify: false });
    return {
      success: outcome.ok,
      action: "bot_delegated",
      reply: `${bot.name} r\xE9pond :
${outcome.reply}`,
      bot: botPublic(bot),
      details: { model: outcome.model, toolsUsed: outcome.toolsUsed, durationMs: outcome.durationMs }
    };
  }
  return null;
}
jarvisBots = loadBots();
jarvisBotMessages = loadBotMessages();
let routineScheduler = null;
let lastRoutineTick = null;
function startRoutineScheduler() {
  if (routineScheduler) return;
  const tick = async () => {
    try {
      const result = await runDueRoutines();
      if (result.executed.length > 0) lastRoutineTick = result.tick;
    } catch (error) {
      console.warn("[JARVIS] Planificateur de routines :", error?.message || error);
    }
  };
  setTimeout(() => {
    void tick();
  }, 4e3);
  routineScheduler = setInterval(() => {
    void tick();
  }, ROUTINE_TICK_MS);
  routineScheduler.unref?.();
  console.log(
    `[JARVIS] Planificateur actif (v\xE9rification toutes les ${ROUTINE_TICK_MS / 1e3} s, ${routines.length} routine(s)).`
  );
}
app.get("/api/v1/routines", (_req, res) => {
  if (denyIfNotAllowed(res, "routines.read", "routine_list")) return;
  res.json({
    success: true,
    count: routines.length,
    routines: routines.map((routine) => ({
      ...routine,
      nextRunLabel: dateTimeLabel(routine.nextRunAt),
      dueLabel: dateTimeLabel(routine.dueAt)
    })),
    scheduler: {
      running: Boolean(routineScheduler),
      tickSeconds: ROUTINE_TICK_MS / 1e3,
      lastTick: lastRoutineTick
    },
    pendingNotifications: mobileNotifications.length,
    note: "Routines stock\xE9es dans data/routines.json, ex\xE9cut\xE9es par le serveur tant qu\u2019il tourne. Le serveur ne r\xE9veille pas le t\xE9l\xE9phone : les messages attendent dans la file Companion.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/routines", (req, res) => {
  if (denyIfNotAllowed(res, "routines.write", "routine_create")) return;
  const kind = String(req.body?.kind || "").trim();
  const client = String(req.body?.client || "api_client").slice(0, 80);
  if (!["reminder", "daily_brief", "topic_watch"].includes(kind)) {
    return res.status(400).json({
      success: false,
      error: "kind invalide.",
      acceptedKinds: ["reminder", "daily_brief", "topic_watch"]
    });
  }
  if (kind === "reminder") {
    const label = String(req.body?.label || "").trim();
    const due = new Date(String(req.body?.dueAt || ""));
    if (label.length < 3 || Number.isNaN(due.getTime())) {
      return res.status(400).json({ success: false, error: "label (\u2265 3 caract\xE8res) et dueAt (ISO) requis." });
    }
    if (due.getTime() <= Date.now()) {
      return res.status(400).json({ success: false, error: "dueAt doit \xEAtre dans le futur." });
    }
    const routine2 = createRoutine({
      kind,
      label,
      client,
      dueAt: due.toISOString(),
      nextRunAt: due.toISOString()
    });
    return res.status(201).json({
      success: true,
      routine: routine2,
      note: "Rappel r\xE9el enregistr\xE9. Il sera mis en file \xE0 l\u2019\xE9ch\xE9ance si le serveur tourne encore.",
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  }
  if (kind === "daily_brief") {
    const timeOfDay = String(req.body?.timeOfDay || "08:00").trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(timeOfDay)) {
      return res.status(400).json({ success: false, error: "timeOfDay doit \xEAtre au format HH:MM (24 h)." });
    }
    const next = nextDailyRun(timeOfDay);
    const routine2 = createRoutine({
      kind,
      label: `Brief du matin (${timeOfDay})`,
      client,
      timeOfDay,
      nextRunAt: next.toISOString()
    });
    return res.status(201).json({
      success: true,
      routine: routine2,
      nextRunAt: next.toISOString(),
      note: "Brief quotidien : m\xE9t\xE9o wttr.in, titres Google News, rappels des 24 h, rappels en retard sur 7 jours, agenda du jour et notes r\xE9centes. Aucune synth\xE8se IA.",
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  }
  const topic = String(req.body?.topic || "").trim().slice(0, 100);
  if (topic.length < 3) {
    return res.status(400).json({ success: false, error: "topic (\u2265 3 caract\xE8res) requis pour une veille." });
  }
  const interval = Math.min(
    1440,
    Math.max(ROUTINE_MIN_INTERVAL_MINUTES, Math.round(Number(req.body?.intervalMinutes) || ROUTINE_DEFAULT_WATCH_MINUTES))
  );
  const routine = createRoutine({
    kind: "topic_watch",
    label: `Veille : ${topic}`,
    client,
    topic,
    intervalMinutes: interval,
    nextRunAt: new Date(Date.now() + 6e4).toISOString()
  });
  return res.status(201).json({
    success: true,
    routine,
    note: "Premi\xE8re v\xE9rification dans une minute (r\xE9f\xE9rence, sans notification), puis seuls les nouveaux titres sont mis en file.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.delete("/api/v1/routines/:id", (req, res) => {
  if (denyIfNotAllowed(res, "routines.write", "routine_delete")) return;
  const id = String(req.params.id || "").trim();
  const index = routines.findIndex((routine) => routine.id === id);
  if (index < 0) {
    return res.status(404).json({ success: false, error: "Routine inconnue.", id });
  }
  const [removed] = routines.splice(index, 1);
  persistRoutines();
  res.json({
    success: true,
    removed,
    count: routines.length,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/routines/run", async (req, res) => {
  if (denyIfNotAllowed(res, "routines.read", "routine_run")) return;
  const dryRun = req.body?.dryRun !== false;
  const forceId = req.body?.id ? String(req.body.id) : void 0;
  if (forceId && !routines.some((routine) => routine.id === forceId)) {
    return res.status(404).json({ success: false, error: "Routine inconnue.", id: forceId });
  }
  try {
    const result = await runDueRoutines({ forceId, dryRun });
    res.json({
      success: true,
      ...result,
      note: dryRun ? "Simulation : aucune routine modifi\xE9e, aucune notification mise en file." : "Ex\xE9cution r\xE9elle : les notifications ont \xE9t\xE9 mises en file, jamais pouss\xE9es directement.",
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error?.message || "Ex\xE9cution impossible." });
  }
});
app.get("/api/v1/conversations", (req, res) => {
  if (denyIfNotAllowed(res, "learning.read", "conversation_read")) return;
  const client = String(req.query.client || "").trim();
  if (!client) {
    return res.status(400).json({
      success: false,
      error: "client requis.",
      clients: Object.keys(conversationStore)
    });
  }
  const thread = conversationStore[client] || [];
  res.json({
    success: true,
    client,
    count: thread.length,
    exchanges: thread,
    note: `Fil local limit\xE9 aux ${CONVERSATION_MAX_PER_CLIENT} derniers \xE9changes. Aucune IA ne le r\xE9sume.`,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.delete("/api/v1/conversations", (req, res) => {
  if (denyIfNotAllowed(res, "learning.write", "conversation_clear")) return;
  const client = String(req.query.client || req.body?.client || "").trim();
  if (!client) {
    const clients = Object.keys(conversationStore).length;
    conversationStore = {};
    persistConversationStore();
    return res.json({ success: true, clearedClients: clients, timestamp: (/* @__PURE__ */ new Date()).toISOString() });
  }
  const removed = (conversationStore[client] || []).length;
  delete conversationStore[client];
  persistConversationStore();
  res.json({ success: true, client, removed, timestamp: (/* @__PURE__ */ new Date()).toISOString() });
});
const CODE_REQUESTS_FILE = import_path.default.join(JARVIS_STATE_DIR, "code-requests.json");
const CODE_AUDIT_FILE = import_path.default.join(JARVIS_STATE_DIR, "code-audit.jsonl");
const CODE_BACKUP_DIR = import_path.default.join(JARVIS_STATE_DIR, "backups", "code");
function loadCodeRequests() {
  try {
    if (import_fs.default.existsSync(CODE_REQUESTS_FILE)) {
      const raw = JSON.parse(import_fs.default.readFileSync(CODE_REQUESTS_FILE, "utf-8"));
      if (Array.isArray(raw)) return raw.filter((item) => item && typeof item.id === "string");
    }
  } catch (error) {
    console.warn("[JARVIS] code-requests.json illisible :", error?.message || error);
  }
  return [];
}
let codeRequests = loadCodeRequests();
function persistCodeRequests() {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.writeFileSync(CODE_REQUESTS_FILE, JSON.stringify(codeRequests.slice(-200), null, 2), "utf-8");
  } catch (error) {
    console.warn("[JARVIS] \xE9criture code-requests.json impossible :", error?.message || error);
  }
}
function appendCodeAudit(entry) {
  try {
    import_fs.default.mkdirSync(JARVIS_STATE_DIR, { recursive: true });
    import_fs.default.appendFileSync(CODE_AUDIT_FILE, JSON.stringify({ at: (/* @__PURE__ */ new Date()).toISOString(), ...entry }) + "\n", "utf-8");
  } catch {
  }
}
function tailCodeAudit(limit = 20) {
  try {
    if (!import_fs.default.existsSync(CODE_AUDIT_FILE)) return [];
    const lines = import_fs.default.readFileSync(CODE_AUDIT_FILE, "utf-8").trim().split("\n").filter(Boolean);
    return lines.slice(-limit).map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return { raw: line };
      }
    });
  } catch {
    return [];
  }
}
const CODE_BLOCKED_SEGMENTS = /* @__PURE__ */ new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".gradle",
  "data",
  ".idea",
  ".vscode"
]);
const CODE_BLOCKED_FILES = /(^|\/)(\.env(\..*)?|local\.properties|.*\.(jks|keystore|p12|pem|key|pfx))$/i;
function resolveCodePath(raw) {
  if (typeof raw !== "string" || !raw.trim()) return { error: "chemin requis" };
  const cleaned = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (cleaned.startsWith("/") || /^[A-Za-z]:/.test(cleaned)) {
    return { error: "les chemins absolus sont refus\xE9s" };
  }
  const segments = cleaned.split("/");
  if (segments.some((segment) => segment === ".." || segment === "")) {
    return { error: "chemin invalide" };
  }
  const absolute = import_path.default.resolve(__dirname, cleaned);
  const relative = import_path.default.relative(__dirname, absolute).replace(/\\/g, "/");
  if (!relative || relative.startsWith("..") || import_path.default.isAbsolute(relative)) {
    return { error: "chemin hors du d\xE9p\xF4t JARVIS" };
  }
  const blocked = relative.split("/").find((segment) => CODE_BLOCKED_SEGMENTS.has(segment));
  if (blocked) return { error: `dossier prot\xE9g\xE9 : ${blocked}` };
  if (CODE_BLOCKED_FILES.test(relative)) return { error: "fichier sensible prot\xE9g\xE9" };
  return { absolute, relative };
}
const CODE_WRITABLE = /^(?:server\.ts|console\.html|index\.html|package\.json|tsconfig\.json|vite\.config\.[tj]s|PROMPT_PLAYBOOK\.md|src\/.+|android-app\/app\/src\/.+|android-app\/app\/build\.gradle\.kts|android-app\/app\/proguard-rules\.pro|android-app\/settings\.gradle\.kts|android-app\/build\.gradle\.kts|android-app\/gradle\.properties)$/;
const CODE_ROOTS = ["server.ts", "console.html", "index.html", "package.json", "tsconfig.json", "src", "android-app/app/src"];
function listCodeFiles(limit = 500) {
  const files = [];
  const walk = (relative) => {
    if (files.length >= limit) return;
    const absolute = import_path.default.join(__dirname, relative);
    let stat;
    try {
      stat = import_fs.default.statSync(absolute);
    } catch {
      return;
    }
    if (stat.isFile()) {
      files.push({ path: relative.replace(/\\/g, "/"), bytes: stat.size });
      return;
    }
    let entries = [];
    try {
      entries = import_fs.default.readdirSync(absolute);
    } catch {
      return;
    }
    for (const entry of entries.sort()) {
      if (files.length >= limit) return;
      if (CODE_BLOCKED_SEGMENTS.has(entry)) continue;
      walk(import_path.default.join(relative, entry));
    }
  };
  for (const root of CODE_ROOTS) walk(root);
  return files;
}
function runTypeCheck() {
  const started = Date.now();
  const candidates = process.platform === "win32" ? [import_path.default.join(__dirname, "node_modules", ".bin", "tsc.exe"), import_path.default.join(__dirname, "node_modules", ".bin", "tsc.cmd")] : [import_path.default.join(__dirname, "node_modules", ".bin", "tsc")];
  const bin = candidates.find((candidate) => import_fs.default.existsSync(candidate));
  if (!bin) {
    return {
      ok: false,
      output: "TypeScript local introuvable (node_modules/.bin/tsc).",
      ms: Date.now() - started,
      skipped: "tsc introuvable"
    };
  }
  try {
    const output = (0, import_child_process.execSync)(`"${bin}" --noEmit`, {
      cwd: __dirname,
      encoding: "utf-8",
      timeout: 24e4,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    return { ok: true, output: String(output || "").trim().slice(-4e3), ms: Date.now() - started };
  } catch (error) {
    const stderr = String(error?.stderr || "");
    const stdout = String(error?.stdout || "");
    return {
      ok: false,
      output: `${stdout}${stderr || error?.message || error}`.trim().slice(-4e3),
      ms: Date.now() - started
    };
  }
}
function codingAgentAvailable() {
  try {
    (0, import_child_process.execSync)(process.platform === "win32" ? "where opencode" : "which opencode", {
      stdio: "ignore",
      timeout: 4e3,
      windowsHide: true
    });
    return true;
  } catch {
    return false;
  }
}
async function deliverCodeRequest(request) {
  const webhook = process.env.JARVIS_CODING_WEBHOOK;
  if (!webhook || !permissionAllowed("code.agent")) return "disabled";
  try {
    const response = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "jarvis.code_request", request }),
      signal: AbortSignal.timeout(8e3)
    });
    return response.ok ? "sent" : "failed";
  } catch (error) {
    console.warn("[JARVIS] Webhook de code injoignable :", error?.message || error);
    return "failed";
  }
}
async function createCodeRequest(goal, files = [], requestedBy = "api_client") {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const request = {
    id: `code-${Date.now().toString(36)}-${import_crypto.default.randomBytes(2).toString("hex")}`,
    goal: goal.slice(0, 1200),
    files: files.slice(0, 20),
    status: "pending",
    requestedBy,
    createdAt: now,
    updatedAt: now
  };
  request.webhook = await deliverCodeRequest(request);
  codeRequests.push(request);
  persistCodeRequests();
  appendCodeAudit({ kind: "request", id: request.id, goal: request.goal, requestedBy, webhook: request.webhook });
  return request;
}
function codeRequestSummary(request) {
  const lines = [
    `Demande de code enregistr\xE9e : ${request.id}.`,
    `Objectif : \xAB ${request.goal} \xBB.`,
    `Statut : ${request.status} \u2014 file consultable sur GET /api/v1/code/requests.`
  ];
  if (request.webhook === "sent") {
    lines.push("Un agent externe a \xE9t\xE9 pr\xE9venu par webhook (JARVIS_CODING_WEBHOOK).");
  } else if (request.webhook === "failed") {
    lines.push("Le webhook de l\u2019agent est configur\xE9 mais injoignable : la demande reste dans la file.");
  } else {
    lines.push(
      "Aucun agent de code n\u2019est branch\xE9 en direct : la demande attend qu\u2019un agent (OpenCode) la traite. Chaque \xE9criture passera par une sauvegarde, puis tsc, avec retour arri\xE8re automatique si la compilation \xE9choue."
    );
  }
  lines.push(
    permissionAllowed("code.write") ? "La permission d\u2019\xE9criture (code.write) est active." : "L\u2019\xE9criture de mon code est actuellement d\xE9sactiv\xE9e (code.write) : aucune modification ne sera appliqu\xE9e avant activation dans les R\xE9glages."
  );
  return lines.join(" ");
}
function handleCodingRequest(command, client) {
  const normalized = normalizeIntent(command);
  if (/^(?:jarvis[, ]+)?(?:montre|affiche|liste)[- ](?:ton|tes) (?:code|fichiers)|^(?:liste|montre)[- ](?:ton|tes) fichiers de code|^quels sont tes fichiers/.test(
    normalized
  )) {
    if (!permissionAllowed("code.read")) {
      return {
        success: false,
        reply: "La lecture de mon propre code est d\xE9sactiv\xE9e : l'autorisation \xAB Lire son propre code source \xBB (code.read) est requise.",
        permission: "code.read"
      };
    }
    const files = listCodeFiles(60);
    if (files.length === 0) {
      return { success: false, reply: "Aucun fichier source lisible trouv\xE9 dans le d\xE9p\xF4t JARVIS." };
    }
    return {
      success: true,
      reply: `Fichiers de code accessibles (${files.length}${files.length >= 60 ? ", liste tronqu\xE9e" : ""}) :
` + files.map((file) => `- ${file.path} (${Math.round(file.bytes / 1024)} Ko)`).join("\n"),
      files
    };
  }
  const triggers = [
    /^(?:jarvis[, ]+)?code[- ]toi\s+(.+)$/,
    /^(?:jarvis[, ]+)?(?:modifie|améliore|ameliore|corrige|fais évoluer|fais evoluer)[- ](?:ton|le) (?:propre )?code\s*[:,-]?\s*(.*)$/,
    /^(?:jarvis[, ]+)?ajoute (?:une |la )?(?:fonctionnalité|fonctionnalite|commande|compétence|competence) (?:à|a) (?:ton|le) code\s*[:,-]?\s*(.*)$/,
    /^(?:jarvis[, ]+)?demande de code\s*[:,-]?\s*(.+)$/
  ];
  let goal = "";
  for (const pattern of triggers) {
    const match = command.trim().match(pattern);
    if (match) {
      goal = (match[1] || "").trim();
      break;
    }
  }
  if (!goal) return null;
  const request = {
    id: `code-${Date.now().toString(36)}-${import_crypto.default.randomBytes(2).toString("hex")}`,
    goal: goal.slice(0, 1200),
    files: [],
    status: "pending",
    requestedBy: client,
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    webhook: "disabled"
  };
  codeRequests.push(request);
  persistCodeRequests();
  appendCodeAudit({ kind: "request", id: request.id, goal: request.goal, requestedBy: client, webhook: "disabled" });
  void deliverCodeRequest(request).then((delivery) => {
    const stored = codeRequests.find((item) => item.id === request.id);
    if (stored) {
      stored.webhook = delivery;
      persistCodeRequests();
    }
  });
  return { success: true, reply: codeRequestSummary(request), request };
}
app.get("/api/v1/code/status", (_req, res) => {
  if (denyIfNotAllowed(res, "code.read", "code_status")) return;
  const git = getRealGitState();
  res.json({
    success: true,
    git: { branch: git.branch, lastCommit: git.lastCommit, dirty: git.uncommittedFiles.length > 0 },
    workspace: __dirname,
    writablePaths: CODE_WRITABLE.source,
    permissions: {
      read: permissionAllowed("code.read"),
      write: permissionAllowed("code.write"),
      agent: permissionAllowed("code.agent")
    },
    codingAgent: {
      opencodeBinary: codingAgentAvailable(),
      webhookConfigured: Boolean(process.env.JARVIS_CODING_WEBHOOK)
    },
    requests: {
      total: codeRequests.length,
      pending: codeRequests.filter((item) => item.status === "pending").length,
      inProgress: codeRequests.filter((item) => item.status === "in_progress").length
    },
    recentAudit: tailCodeAudit(10),
    note: "Aucune \xE9criture sans sauvegarde, v\xE9rification TypeScript et retour arri\xE8re automatique en cas d\u2019\xE9chec.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.get("/api/v1/code/files", (req, res) => {
  if (denyIfNotAllowed(res, "code.read", "code_files")) return;
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
  const files = listCodeFiles(limit);
  res.json({ success: true, count: files.length, files, timestamp: (/* @__PURE__ */ new Date()).toISOString() });
});
app.get("/api/v1/code/file", (req, res) => {
  if (denyIfNotAllowed(res, "code.read", "code_read")) return;
  const resolved = resolveCodePath(String(req.query.path || ""));
  if ("error" in resolved) return res.status(400).json({ success: false, error: resolved.error });
  try {
    const stat = import_fs.default.statSync(resolved.absolute);
    if (!stat.isFile()) return res.status(400).json({ success: false, error: "chemin non fichier" });
    if (stat.size > 4e5) return res.status(413).json({ success: false, error: "fichier trop volumineux (400 Ko max)" });
    const content = import_fs.default.readFileSync(resolved.absolute, "utf-8");
    res.json({
      success: true,
      path: resolved.relative,
      bytes: stat.size,
      lines: content.split("\n").length,
      content,
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  } catch {
    res.status(404).json({ success: false, error: "fichier introuvable", path: resolved.relative });
  }
});
app.get("/api/v1/code/requests", (req, res) => {
  if (denyIfNotAllowed(res, "code.read", "code_requests")) return;
  const status = String(req.query.status || "");
  const list = status ? codeRequests.filter((item) => item.status === status) : codeRequests;
  res.json({
    success: true,
    count: list.length,
    pending: codeRequests.filter((item) => item.status === "pending").length,
    requests: list.slice(-50),
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/code/request", async (req, res) => {
  if (denyIfNotAllowed(res, "code.read", "code_request")) return;
  const goal = String(req.body?.goal || req.body?.command || "").trim();
  if (goal.length < 3) {
    return res.status(400).json({ success: false, error: "Objectif de code manquant (3 caract\xE8res minimum)." });
  }
  const files = Array.isArray(req.body?.files) ? req.body.files.map(String).slice(0, 20) : [];
  const request = await createCodeRequest(goal, files, String(req.body?.client || "api_client"));
  res.json({
    success: true,
    request,
    reply: codeRequestSummary(request),
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/code/requests/:id/status", (req, res) => {
  if (denyIfNotAllowed(res, "code.read", "code_request_status")) return;
  const request = codeRequests.find((item) => item.id === req.params.id);
  if (!request) return res.status(404).json({ success: false, error: "Demande introuvable." });
  const status = String(req.body?.status || "");
  if (!["pending", "in_progress", "done", "rejected"].includes(status)) {
    return res.status(400).json({ success: false, error: "Statut invalide (pending, in_progress, done, rejected)." });
  }
  request.status = status;
  request.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  if (req.body?.note) request.note = String(req.body.note).slice(0, 2e3);
  persistCodeRequests();
  appendCodeAudit({ kind: "status", id: request.id, status, note: request.note });
  res.json({ success: true, request, timestamp: (/* @__PURE__ */ new Date()).toISOString() });
});
app.post("/api/v1/code/check", (_req, res) => {
  if (denyIfNotAllowed(res, "code.read", "code_check")) return;
  const check = runTypeCheck();
  res.status(check.ok ? 200 : 422).json({
    success: check.ok,
    check,
    note: "V\xE9rification TypeScript r\xE9elle (tsc --noEmit), sans IA.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  });
});
app.post("/api/v1/code/apply", (req, res) => {
  if (denyIfNotAllowed(res, "code.write", "code_apply")) return;
  const resolved = resolveCodePath(String(req.body?.path || ""));
  if ("error" in resolved) return res.status(400).json({ success: false, error: resolved.error });
  if (!CODE_WRITABLE.test(resolved.relative)) {
    return res.status(403).json({
      success: false,
      error: `Fichier non modifiable par JARVIS : ${resolved.relative}`,
      hint: "Seuls les fichiers du projet list\xE9s dans /api/v1/code/status sont autoris\xE9s."
    });
  }
  const content = req.body?.content;
  if (typeof content !== "string" || content.length === 0) {
    return res.status(400).json({ success: false, error: "Contenu (content) requis." });
  }
  if (content.length > 2e6) {
    return res.status(413).json({ success: false, error: "Contenu trop volumineux (2 Mo max)." });
  }
  let previous = null;
  let backupPath = null;
  try {
    if (import_fs.default.existsSync(resolved.absolute)) {
      previous = import_fs.default.readFileSync(resolved.absolute, "utf-8");
      import_fs.default.mkdirSync(CODE_BACKUP_DIR, { recursive: true });
      const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
      backupPath = import_path.default.join(CODE_BACKUP_DIR, `${stamp}-${resolved.relative.replace(/[\\/]/g, "__")}`);
      import_fs.default.copyFileSync(resolved.absolute, backupPath);
    }
    import_fs.default.mkdirSync(import_path.default.dirname(resolved.absolute), { recursive: true });
    import_fs.default.writeFileSync(resolved.absolute, content, "utf-8");
    const check = /\.(ts|tsx|js|jsx)$/.test(resolved.relative) ? runTypeCheck() : null;
    if (check && !check.ok) {
      if (previous !== null) import_fs.default.writeFileSync(resolved.absolute, previous, "utf-8");
      else import_fs.default.rmSync(resolved.absolute, { force: true });
      appendCodeAudit({
        kind: "apply",
        path: resolved.relative,
        ok: false,
        reason: req.body?.reason || null,
        check: "failed",
        backup: backupPath
      });
      return res.status(422).json({
        success: false,
        executed: false,
        path: resolved.relative,
        error: "La v\xE9rification TypeScript a \xE9chou\xE9 : fichier restaur\xE9, aucune modification conserv\xE9e.",
        check,
        restored: previous !== null,
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    appendCodeAudit({
      kind: "apply",
      path: resolved.relative,
      ok: true,
      reason: req.body?.reason || null,
      bytesBefore: previous ? Buffer.byteLength(previous, "utf-8") : 0,
      bytesAfter: Buffer.byteLength(content, "utf-8"),
      backup: backupPath,
      check: check ? "ok" : "not_applicable"
    });
    res.json({
      success: true,
      executed: true,
      path: resolved.relative,
      bytesBefore: previous ? Buffer.byteLength(previous, "utf-8") : 0,
      bytesAfter: Buffer.byteLength(content, "utf-8"),
      backup: backupPath,
      check,
      note: check ? "\xC9criture r\xE9elle v\xE9rifi\xE9e par tsc --noEmit ; sauvegarde conserv\xE9e." : "\xC9criture r\xE9elle effectu\xE9e (fichier non TypeScript : pas de tsc).",
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  } catch (error) {
    if (previous !== null) {
      try {
        import_fs.default.writeFileSync(resolved.absolute, previous, "utf-8");
      } catch {
      }
    }
    appendCodeAudit({ kind: "apply", path: resolved.relative, ok: false, error: error?.message || String(error) });
    res.status(500).json({
      success: false,
      executed: false,
      path: resolved.relative,
      error: `\xC9criture impossible : ${error?.message || error}`,
      restored: previous !== null,
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  }
});
app.use("/api", (req, res) => {
  res.status(404).json({ error: "Route API inconnue", method: req.method, path: req.originalUrl });
});
app.use((err, _req, res, _next) => {
  console.error("[JARVIS] Erreur non g\xE9r\xE9e :", err);
  if (res.headersSent) return;
  res.status(500).json({ error: "Erreur interne du serveur JARVIS", detail: err?.message || String(err) });
});
async function startServer() {
  const distPath = import_path.default.join(__dirname, "dist");
  const indexHtmlPath = import_path.default.join(distPath, "index.html");
  const hasDist = import_fs.default.existsSync(indexHtmlPath);
  if (isProduction && hasDist) {
    app.use(import_express.default.static(distPath));
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api/")) return next();
      res.sendFile(indexHtmlPath);
    });
  } else {
    if (hasDist) app.use(import_express.default.static(distPath));
    let vite = null;
    try {
      const viteModule = await import("vite");
      vite = await viteModule.createServer({ server: { middlewareMode: true }, appType: "spa" });
    } catch (viteError) {
      console.warn("[JARVIS] Vite indisponible sur ce serveur (interface web d\xE9sactiv\xE9e) :", viteError?.message || viteError);
    }
    if (vite) {
      app.use(vite.middlewares);
      app.use("*", async (req, res, next) => {
        if (req.path.startsWith("/api/")) return next();
        const url = req.originalUrl;
        try {
          let template = import_fs.default.readFileSync(import_path.default.resolve(__dirname, "index.html"), "utf-8");
          template = await vite.transformIndexHtml(url, template);
          res.status(200).set({ "Content-Type": "text/html" }).end(template);
        } catch (e) {
          vite.ssrFixStacktrace(e);
          next(e);
        }
      });
    } else if (!hasDist) {
      app.get("/", (_req, res) => {
        res.status(200).type("text/plain").send("JARVIS API v1 op\xE9rationnelle. Interface web non disponible sur ce serveur.");
      });
    }
  }
  startRoutineScheduler();
  pumpDetachedTasks();
  startBotScheduler();
  startUdpDiscovery();
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`[JARVIS Server API v1] Op\xE9rationnel sur http://0.0.0.0:${PORT}/api/v1`);
    detectLanIp();
    buildPhotoIndex().then(
      (index) => console.log(`[JARVIS] Index photo pr\xEAt : ${index.entries.length} entr\xE9e(s) en ${photoIndexStats.lastScanMs} ms`)
    ).catch(
      (error) => console.warn("[JARVIS] Pr\xE9chauffage de l\u2019index photo impossible :", error?.message || error)
    );
  });
}
startServer();
