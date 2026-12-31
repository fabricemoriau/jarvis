import { knownSecretValues, redactSecrets } from './atomic-store';
import type { FetchLike } from './net-guard';

export type ProviderKind = 'openai-chat' | 'ollama' | 'gemini';

export interface ProviderEntry {
  id: string;
  label: string;
  kind: ProviderKind;
  endpoint: string;
  model: string;
  keyEnv?: string;
  /** La clé est obligatoire pour que le fournisseur soit configuré. */
  requiresKey?: boolean;
  anonymous?: boolean;
  /** Déclencheur d'activation par variable d'environnement (Ollama local). */
  enabled?: boolean;
  /** Intervalle minimal entre deux appels (quota anonyme). */
  minIntervalMs?: number;
  priority: number;
  docs?: string;
  quotaNote?: string;
}

export interface AiCompletionRequest {
  system: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  /** Identifiant de fournisseur à essayer en premier (ex. « gemini »). */
  preferredProvider?: string;
}

export interface AiAttempt {
  providerId: string;
  model: string;
  ok: boolean;
  status?: number;
  latencyMs: number;
  error?: string;
  skipped?: string;
}

export interface AiCompletionResult {
  ok: boolean;
  text?: string;
  providerId?: string;
  providerLabel?: string;
  model?: string;
  latencyMs: number;
  attempts: AiAttempt[];
  error?: string;
}

export interface FreeAiRouterDeps {
  env?: Record<string, string | undefined>;
  providers?: ProviderEntry[];
  fetchImpl?: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Surcharge pour les tests : limite maximale d'un appel (défaut 20 s). */
  maxCallTimeoutMs?: number;
}

function truthy(value: unknown): boolean {
  return ['1', 'true', 'on', 'yes', 'oui'].includes(String(value ?? '').trim().toLowerCase());
}

function pickEnv(env: Record<string, string | undefined>, ...names: string[]): string {
  for (const name of names) {
    const value = String(env[name] ?? '').trim();
    if (value) return value;
  }
  return '';
}

/** Catalogue des fournisseurs gratuits connus (aucun secret n'est stocké ici). */
export function buildDefaultProviders(env: Record<string, string | undefined> = process.env): ProviderEntry[] {
  const ollamaEnabled = truthy(env.AGENT_OLLAMA_ENABLED ?? env.BOT_OLLAMA_ENABLED);
  return [
    {
      id: 'ollama',
      label: 'Ollama local',
      kind: 'ollama',
      endpoint: pickEnv(env, 'OLLAMA_BASE_URL') || 'http://100.67.0.126:11434',
      model: pickEnv(env, 'OLLAMA_MODEL_BOT', 'OLLAMA_MODEL') || 'smollm2:360m',
      anonymous: true,
      enabled: ollamaEnabled,
      priority: 10,
      docs: 'https://ollama.com',
      quotaNote: 'Gratuit et local ; désactivé par défaut (AGENT_OLLAMA_ENABLED=1), saturation si RAM insuffisante.',
    },
    {
      id: 'gemini',
      label: 'Google Gemini (palier gratuit)',
      kind: 'gemini',
      endpoint: pickEnv(env, 'GEMINI_BASE_URL') || 'https://generativelanguage.googleapis.com/v1beta/models',
      model: pickEnv(env, 'GEMINI_MODEL') || 'gemini-3.6-flash',
      keyEnv: 'GEMINI_API_KEY',
      requiresKey: true,
      priority: 20,
      docs: 'https://ai.google.dev/',
      quotaNote: 'Palier gratuit lié au compte Google ; quotas et disponibilité variables.',
    },
    {
      id: 'pollinations',
      label: 'Pollinations (anonyme)',
      kind: 'openai-chat',
      endpoint: pickEnv(env, 'POLLINATIONS_ENDPOINT') || 'https://text.pollinations.ai/openai',
      model: pickEnv(env, 'POLLINATIONS_MODEL') || 'openai-fast',
      keyEnv: 'POLLINATIONS_API_KEY',
      anonymous: true,
      minIntervalMs: 45_000,
      priority: 30,
      docs: 'https://pollinations.ai',
      quotaNote: 'Accès anonyme : 1 nouvelle réponse toutes les 45 s par réseau ; clé Pollinations optionnelle.',
    },
    {
      id: 'openrouter',
      label: 'OpenRouter (modèles :free)',
      kind: 'openai-chat',
      endpoint: 'https://openrouter.ai/api/v1/chat/completions',
      model: pickEnv(env, 'OPENROUTER_MODEL', 'FREE_AI_MODEL'),
      keyEnv: 'OPENROUTER_API_KEY',
      requiresKey: true,
      priority: 40,
      docs: 'https://openrouter.ai/docs',
      quotaNote: 'Modèles suffixés « :free » uniquement ; quota quotidien par clé. Définir OPENROUTER_MODEL.',
    },
    {
      id: 'groq',
      label: 'Groq (palier gratuit)',
      kind: 'openai-chat',
      endpoint: 'https://api.groq.com/openai/v1/chat/completions',
      model: pickEnv(env, 'GROQ_MODEL', 'FREE_AI_MODEL') || 'llama-3.3-70b-versatile',
      keyEnv: 'GROQ_API_KEY',
      requiresKey: true,
      priority: 50,
      docs: 'https://console.groq.com/docs',
      quotaNote: 'Palier gratuit soumis à limites de débit par minute et par jour.',
    },
    {
      id: 'mistral',
      label: 'Mistral (palier gratuit)',
      kind: 'openai-chat',
      endpoint: 'https://api.mistral.ai/v1/chat/completions',
      model: pickEnv(env, 'MISTRAL_MODEL', 'FREE_AI_MODEL') || 'mistral-small-latest',
      keyEnv: 'MISTRAL_API_KEY',
      requiresKey: true,
      priority: 60,
      docs: 'https://docs.mistral.ai/',
      quotaNote: 'Palier gratuit « Experiment » ; conditions et modèles susceptibles de changer.',
    },
    {
      id: 'huggingface',
      label: 'Hugging Face Inference (gratuit limité)',
      kind: 'openai-chat',
      endpoint: 'https://router.huggingface.co/v1/chat/completions',
      model: pickEnv(env, 'HUGGINGFACE_MODEL', 'HF_MODEL'),
      keyEnv: 'HUGGINGFACE_API_KEY',
      requiresKey: true,
      priority: 70,
      docs: 'https://huggingface.co/docs/inference-providers',
      quotaNote: 'Crédits mensuels gratuits limités ; définir HUGGINGFACE_MODEL.',
    },
  ];
}

interface ProviderRuntime {
  entry: ProviderEntry;
  key: string;
  configured: boolean;
  missing?: string;
}

export class FreeAiRouter {
  private readonly env: Record<string, string | undefined>;
  private readonly entries: ProviderEntry[];
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxCallTimeoutMs: number;
  private readonly cooldownUntil = new Map<string, number>();
  private readonly failureCount = new Map<string, number>();
  private readonly lastCallAt = new Map<string, number>();
  private readonly secrets: string[];

  constructor(deps: FreeAiRouterDeps = {}) {
    this.env = deps.env || process.env;
    this.entries = (deps.providers || buildDefaultProviders(this.env)).slice();
    this.fetchImpl = deps.fetchImpl || ((url, init) => fetch(url, init));
    this.now = deps.now || (() => Date.now());
    this.sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.maxCallTimeoutMs = Math.max(1000, Number(deps.maxCallTimeoutMs) || 20_000);
    this.secrets = knownSecretValues(this.env);
  }

  private runtime(): ProviderRuntime[] {
    return this.entries.map((entry) => {
      const key = entry.keyEnv ? String(this.env[entry.keyEnv] ?? '').trim() : '';
      let configured = true;
      let missing: string | undefined;
      if (entry.enabled === false) {
        configured = false;
        missing = 'désactivé par configuration';
      } else if (entry.requiresKey && !key) {
        configured = false;
        missing = `clé absente (${entry.keyEnv})`;
      } else if (!String(entry.model || '').trim()) {
        configured = false;
        missing = 'modèle non défini';
      }
      return { entry, key, configured, missing };
    });
  }

  /** État public des fournisseurs : jamais de clé, seulement présence/absence. */
  listProviders() {
    const now = this.now();
    return this.runtime()
      .map(({ entry, configured, missing }) => {
        const until = this.cooldownUntil.get(entry.id) || 0;
        return {
          id: entry.id,
          label: entry.label,
          kind: entry.kind,
          model: entry.model,
          configured,
          requiresKey: Boolean(entry.requiresKey),
          anonymous: Boolean(entry.anonymous),
          priority: entry.priority,
          missing,
          coolingDown: until > now,
          cooldownRemainingMs: until > now ? until - now : 0,
          quotaNote: entry.quotaNote || '',
          docs: entry.docs || '',
        };
      })
      .sort((a, b) => a.priority - b.priority);
  }

  resetCooldowns(): void {
    this.cooldownUntil.clear();
    this.failureCount.clear();
    this.lastCallAt.clear();
  }

  private cleanError(error: unknown): string {
    return redactSecrets(String((error as any)?.message ?? error ?? ''), this.secrets).slice(0, 160);
  }

  private parseRetryAfter(res: any): number {
    const raw = res?.headers?.get?.('retry-after');
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, 10 * 60_000);
    return 60_000;
  }

  private async callProvider(
    runtime: ProviderRuntime,
    request: AiCompletionRequest,
    timeoutMs: number,
  ): Promise<{ ok: boolean; text?: string; status?: number; error?: string; quotaLimited?: boolean; retryAfterMs?: number }> {
    const { entry, key } = runtime;
    const system = String(request.system || '').slice(0, 4000);
    const prompt = String(request.prompt || '').slice(0, 16_000);
    const maxTokens = Math.max(16, Math.min(2048, Number(request.maxTokens) || 600));
    const temperature = Number.isFinite(Number(request.temperature)) ? Number(request.temperature) : 0.2;

    let url: string;
    let init: any;
    if (entry.kind === 'ollama') {
      url = `${entry.endpoint.replace(/\/+$/, '')}/api/generate`;
      init = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: entry.model,
          prompt,
          system,
          stream: false,
          keep_alive: '1m',
          options: { temperature, num_predict: maxTokens, num_ctx: 2048 },
        }),
      };
    } else if (entry.kind === 'gemini') {
      url = `${entry.endpoint.replace(/\/+$/, '')}/${encodeURIComponent(entry.model)}:generateContent?key=${encodeURIComponent(key)}`;
      init = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          systemInstruction: { parts: [{ text: system }] },
          generationConfig: { temperature, maxOutputTokens: maxTokens, thinkingConfig: { thinkingBudget: 0 } },
        }),
      };
    } else {
      url = entry.endpoint;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (key) headers.Authorization = `Bearer ${key}`;
      init = {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: entry.model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: prompt },
          ],
          temperature,
          max_tokens: maxTokens,
        }),
      };
    }

    let res: any;
    try {
      res = await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (error: any) {
      const name = String(error?.name || '');
      return {
        ok: false,
        error: name === 'TimeoutError' || name === 'AbortError' ? 'délai dépassé' : this.cleanError(error),
      };
    }
    const status = Number(res?.status) || 0;
    let payload: any = {};
    try {
      payload = await res.json();
    } catch {
      payload = {};
    }
    if (status < 200 || status >= 300) {
      const detail = String(payload?.error?.message || payload?.error || '').slice(0, 100);
      return {
        ok: false,
        status,
        error: `HTTP ${status}${detail ? ` : ${redactSecrets(detail, this.secrets)}` : ''}`,
        quotaLimited: status === 402 || status === 429,
        retryAfterMs: status === 402 || status === 429 ? this.parseRetryAfter(res) : undefined,
      };
    }
    let text = '';
    if (entry.kind === 'ollama') {
      text = String(payload?.response || '');
    } else if (entry.kind === 'gemini') {
      const parts = payload?.candidates?.[0]?.content?.parts;
      if (Array.isArray(parts)) text = parts.map((part: any) => String(part?.text || '')).join('');
    } else {
      const content = payload?.choices?.[0]?.message?.content;
      if (Array.isArray(content)) {
        text = content.map((part: any) => String(part?.text || '')).join('');
      } else {
        text = String(content || payload?.choices?.[0]?.text || payload?.response || payload?.text || '');
      }
    }
    text = text.trim();
    if (!text) return { ok: false, status, error: 'réponse vide' };
    return { ok: true, status, text };
  }

  async complete(request: AiCompletionRequest): Promise<AiCompletionResult> {
    const startedAt = this.now();
    const runtimes = this.runtime();
    const preferred = String(request.preferredProvider || '').trim();
    const ordered = runtimes.slice().sort((a, b) => {
      const aPreferred = preferred && a.entry.id === preferred ? 0 : 1;
      const bPreferred = preferred && b.entry.id === preferred ? 0 : 1;
      if (aPreferred !== bPreferred) return aPreferred - bPreferred;
      return a.entry.priority - b.entry.priority;
    });

    const attempts: AiAttempt[] = [];
    let lastError = '';
    // Fournisseur préféré inconnu : signalé immédiatement pour le diagnostic.
    if (preferred && !runtimes.some((runtime) => runtime.entry.id === preferred)) {
      attempts.push({ providerId: preferred, model: '', ok: false, latencyMs: 0, skipped: 'fournisseur inconnu' });
    }

    for (const runtime of ordered) {
      const { entry } = runtime;
      if (!runtime.configured) {
        attempts.push({ providerId: entry.id, model: entry.model, ok: false, latencyMs: 0, skipped: runtime.missing || 'non configuré' });
        continue;
      }
      let now = this.now();
      const until = this.cooldownUntil.get(entry.id) || 0;
      if (until > now) {
        const info = `refroidissement (${Math.ceil((until - now) / 1000)} s)`;
        attempts.push({ providerId: entry.id, model: entry.model, ok: false, latencyMs: 0, skipped: info });
        lastError = `${entry.label} : ${info}`;
        continue;
      }
      // Respect de l'intervalle minimal (quota anonyme) : on attend si le budget global le permet.
      const minInterval = Number(entry.minIntervalMs) || 0;
      const last = this.lastCallAt.get(entry.id) || 0;
      if (minInterval > 0 && last > 0 && now - last < minInterval) {
        const wait = minInterval - (now - last);
        const budget = Math.max(0, Number(request.timeoutMs) || 15_000) - 1200;
        if (wait > budget) {
          const info = `quota anonyme (encore ${Math.ceil(wait / 1000)} s)`;
          attempts.push({ providerId: entry.id, model: entry.model, ok: false, latencyMs: 0, skipped: info });
          lastError = `${entry.label} : ${info}`;
          continue;
        }
        await this.sleep(wait);
        now = this.now();
      }
      this.lastCallAt.set(entry.id, this.now());
      const requested = Number(request.timeoutMs) || 15_000;
      const cap = Math.min(Math.max(1000, requested), entry.kind === 'ollama' ? 12_000 : this.maxCallTimeoutMs);
      const attemptStart = this.now();
      const outcome = await this.callProvider(runtime, request, cap);
      const latency = this.now() - attemptStart;
      if (outcome.ok && outcome.text) {
        this.failureCount.delete(entry.id);
        attempts.push({ providerId: entry.id, model: entry.model, ok: true, status: outcome.status, latencyMs: latency });
        return {
          ok: true,
          text: outcome.text,
          providerId: entry.id,
          providerLabel: entry.label,
          model: entry.model,
          latencyMs: this.now() - startedAt,
          attempts,
        };
      }
      const error = outcome.error || 'échec inconnu';
      lastError = `${entry.label} : ${error}`;
      attempts.push({ providerId: entry.id, model: entry.model, ok: false, status: outcome.status, latencyMs: latency, error });
      if (outcome.quotaLimited) {
        const cooldown = Math.max(entry.minIntervalMs || 0, outcome.retryAfterMs || 60_000);
        this.cooldownUntil.set(entry.id, this.now() + cooldown);
      } else {
        const failures = (this.failureCount.get(entry.id) || 0) + 1;
        this.failureCount.set(entry.id, failures);
        const isTimeout = /délai dépassé/i.test(error);
        if (entry.kind === 'ollama' || failures >= 3 || isTimeout) {
          this.cooldownUntil.set(entry.id, this.now() + (entry.kind === 'ollama' ? 5 * 60_000 : 60_000));
        }
      }
    }

    return {
      ok: false,
      latencyMs: this.now() - startedAt,
      attempts,
      error: lastError ? redactSecrets(lastError, this.secrets) : 'Aucun fournisseur IA configuré ou disponible',
    };
  }
}
