import crypto from 'crypto';
import path from 'path';
import { AgentError } from './agents';
import type { AgentAuditEvent } from './agents';
import { AtomicJsonStore, knownSecretValues, redactSecrets } from './atomic-store';
import type { AgentTool } from './tools';

export const MEMORY_KEY_MAX_LENGTH = 80;
export const MEMORY_VALUE_MAX_LENGTH = 2000;
export const MEMORY_TAGS_MAX = 8;
export const MEMORY_TAG_MAX_LENGTH = 32;
export const MEMORY_MAX_ENTRIES = 2000;

export type MemoryScope = 'shared' | 'agent';

/** Fiche de mémoire structurée : partagée (tous les agents) ou personnelle à un agent. */
export interface StructuredMemoryEntry {
  id: string;
  scope: MemoryScope;
  /** Identifiant de l'agent propriétaire pour `scope: 'agent'`, sinon null. */
  agentId: string | null;
  key: string;
  value: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  revision: number;
  createdBy: string;
  updatedBy: string;
  lastRunId: string | null;
}

interface MemoryFile {
  version: number;
  entries: StructuredMemoryEntry[];
}

export interface AgentMemoryStoreOptions {
  stateDir: string;
  env?: Record<string, string | undefined>;
  now?: () => number;
  audit?: (event: AgentAuditEvent) => void;
  /** Limite de fiches (défaut 2000) ; surchargée uniquement par les tests. */
  maxEntries?: number;
}

export interface MemoryFilter {
  scope?: 'all' | 'shared' | 'agent';
  agentId?: string;
  query?: string;
  tag?: string;
  limit?: number;
}

export interface MemoryUpsertInput {
  scope: MemoryScope;
  agentId?: string | null;
  key: string;
  value: string;
  tags?: string[];
  actor: string;
  runId?: string | null;
}

export interface MemoryUpsertResult {
  entry: StructuredMemoryEntry;
  action: 'created' | 'updated';
}

const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;
const AGENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;
const TAG_RE = /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,31}$/u;

function cleanActor(raw: unknown): string {
  return (
    String(raw ?? '')
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || 'inconnu'
  );
}

function cleanRunId(raw: unknown): string | null {
  const value = String(raw ?? '')
    .replace(/[^A-Za-z0-9_.:-]/g, '')
    .slice(0, 80);
  return value || null;
}

function cleanTags(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,;\n]+/) : [];
  const out: string[] = [];
  for (const item of items) {
    const tag = String(item ?? '')
      .normalize('NFC')
      .trim()
      .toLowerCase();
    if (tag.length > MEMORY_TAG_MAX_LENGTH || !TAG_RE.test(tag)) continue;
    if (!out.includes(tag)) out.push(tag);
    if (out.length >= MEMORY_TAGS_MAX) break;
  }
  return out;
}

function normalizeEntry(raw: any): StructuredMemoryEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const scope: MemoryScope = raw.scope === 'agent' ? 'agent' : 'shared';
  const agentId = scope === 'agent' ? String(raw.agentId ?? '').trim().slice(0, 80) : null;
  if (scope === 'agent' && !agentId) return null;
  const key = String(raw.key ?? '').trim();
  if (!KEY_RE.test(key)) return null;
  const value = String(raw.value ?? '').trim().slice(0, MEMORY_VALUE_MAX_LENGTH);
  if (!value) return null;
  const createdAt = Number.isFinite(Date.parse(String(raw.createdAt || '')))
    ? new Date(String(raw.createdAt)).toISOString()
    : new Date(0).toISOString();
  const updatedAt = Number.isFinite(Date.parse(String(raw.updatedAt || '')))
    ? new Date(String(raw.updatedAt)).toISOString()
    : createdAt;
  return {
    id: String(raw.id || `mem_${crypto.randomUUID()}`).slice(0, 80),
    scope,
    agentId,
    key,
    value,
    tags: cleanTags(raw.tags) || [],
    createdAt,
    updatedAt,
    revision: Number.isFinite(Number(raw.revision)) ? Math.max(1, Math.round(Number(raw.revision))) : 1,
    createdBy: cleanActor(raw.createdBy),
    updatedBy: cleanActor(raw.updatedBy),
    lastRunId: cleanRunId(raw.lastRunId),
  };
}

function parseTerms(query: unknown): string[] {
  return String(query ?? '')
    .toLowerCase()
    .split(/\s+/)
    .map((term) => term.trim())
    .filter((term) => term.length >= 2)
    .slice(0, 8);
}

function matchesAndSort(entries: StructuredMemoryEntry[], filter: MemoryFilter): StructuredMemoryEntry[] {
  const terms = parseTerms(filter.query);
  const tag = filter.tag ? String(filter.tag).trim().toLowerCase().slice(0, MEMORY_TAG_MAX_LENGTH) : '';
  const limit = Math.max(1, Math.min(100, Math.round(Number(filter.limit) || 20)));
  return entries
    .filter((entry) => {
      if (tag && !entry.tags.includes(tag)) return false;
      if (!terms.length) return true;
      const haystack = `${entry.key} ${entry.value} ${entry.tags.join(' ')}`.toLowerCase();
      return terms.every((term) => haystack.includes(term));
    })
    .sort((a, b) => {
      const byUpdate = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      if (byUpdate !== 0) return byUpdate;
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    })
    .slice(0, limit);
}

/**
 * Mémoire structurée des agents : fiches clé/valeur/tags dans `agent-memory.json`
 * (écriture atomique 0600), séparée de la zone d'apprentissage historique
 * (`learning.json`). Les secrets connus sont masqués avant tout enregistrement.
 */
export class AgentMemoryStore {
  private readonly store: AtomicJsonStore<MemoryFile>;
  private readonly now: () => number;
  private readonly audit?: (event: AgentAuditEvent) => void;
  private readonly secrets: string[];
  private readonly maxEntries: number;

  constructor(options: AgentMemoryStoreOptions) {
    this.store = new AtomicJsonStore<MemoryFile>(path.join(options.stateDir, 'agent-memory.json'), () => ({
      version: 1,
      entries: [],
    }));
    this.now = options.now || (() => Date.now());
    this.audit = options.audit;
    this.secrets = knownSecretValues(options.env || {});
    this.maxEntries = Math.max(1, Math.round(Number(options.maxEntries) || MEMORY_MAX_ENTRIES));
  }

  private loadEntries(): StructuredMemoryEntry[] {
    const file = this.store.load() as any;
    const raw = Array.isArray(file) ? file : Array.isArray(file?.entries) ? file.entries : [];
    return raw.map(normalizeEntry).filter((entry: StructuredMemoryEntry | null): entry is StructuredMemoryEntry => Boolean(entry));
  }

  private saveEntries(entries: StructuredMemoryEntry[]): void {
    this.store.save({ version: 1, entries });
  }

  private isoNow(): string {
    return new Date(this.now()).toISOString();
  }

  private emitAudit(actor: string, details: string): void {
    if (!this.audit) return;
    try {
      this.audit({ action: 'agent.memory', result: 'success', actor: cleanActor(actor), details });
    } catch {
      /* l'audit ne doit jamais bloquer l'opération mémoire */
    }
  }

  /** Vue API : toutes les fiches ou filtrées par portée, agent, mots-clés et tag. */
  list(filter: MemoryFilter = {}): StructuredMemoryEntry[] {
    const scope = filter.scope === 'shared' || filter.scope === 'agent' ? filter.scope : 'all';
    const agentId = filter.agentId ? String(filter.agentId).trim() : '';
    let entries = this.loadEntries();
    if (scope === 'shared') entries = entries.filter((entry) => entry.scope === 'shared');
    else if (scope === 'agent') {
      entries = entries.filter((entry) => entry.scope === 'agent' && (!agentId || entry.agentId === agentId));
    }
    return matchesAndSort(entries, filter);
  }

  /** Vue agent : fiches partagées + fiches personnelles de cet agent uniquement. */
  listForAgent(agentIdRaw: string, filter: Omit<MemoryFilter, 'scope' | 'agentId'> = {}): StructuredMemoryEntry[] {
    const agentId = String(agentIdRaw || '').trim();
    if (!agentId) throw new AgentError(400, 'invalid_agent_id', 'Identifiant d’agent requis.');
    const entries = this.loadEntries().filter(
      (entry) => entry.scope === 'shared' || (entry.scope === 'agent' && entry.agentId === agentId),
    );
    return matchesAndSort(entries, filter);
  }

  upsert(input: MemoryUpsertInput): MemoryUpsertResult {
    if (input.scope !== 'shared' && input.scope !== 'agent') {
      throw new AgentError(400, 'invalid_scope', 'Portée attendue : « shared » ou « agent ».');
    }
    const scope: MemoryScope = input.scope;
    let agentId: string | null = null;
    if (scope === 'agent') {
      agentId = String(input.agentId ?? '').trim();
      if (!AGENT_ID_RE.test(agentId)) {
        throw new AgentError(400, 'agent_required', 'Identifiant d’agent valide requis pour une fiche personnelle.');
      }
    }
    const key = String(input.key ?? '').trim();
    if (!KEY_RE.test(key)) {
      throw new AgentError(
        400,
        'invalid_memory_key',
        'Clé de mémoire invalide : 1 à 80 caractères parmi lettres, chiffres, point, deux-points, tiret et souligné.',
      );
    }
    let value = String(input.value ?? '')
      .replace(/\r\n/g, '\n')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
      .trim();
    value = redactSecrets(value, this.secrets).trim();
    if (!value) throw new AgentError(400, 'invalid_memory_value', 'Valeur de mémoire requise (2 000 caractères maximum).');
    if (value.length > MEMORY_VALUE_MAX_LENGTH) {
      throw new AgentError(400, 'invalid_memory_value', `Valeur de mémoire trop longue (${MEMORY_VALUE_MAX_LENGTH} caractères maximum).`);
    }
    const tags = cleanTags(input.tags);
    const actor = cleanActor(input.actor);
    const runId = cleanRunId(input.runId);
    const entries = this.loadEntries();
    const index = entries.findIndex((entry) => entry.scope === scope && entry.agentId === agentId && entry.key === key);
    const nowIso = this.isoNow();
    let action: 'created' | 'updated';
    let entry: StructuredMemoryEntry;
    if (index >= 0) {
      const current = entries[index];
      entry = {
        ...current,
        value,
        tags: tags === undefined ? current.tags : tags,
        updatedAt: nowIso,
        updatedBy: actor,
        lastRunId: runId,
        revision: current.revision + 1,
      };
      entries[index] = entry;
      action = 'updated';
    } else {
      if (entries.length >= this.maxEntries) {
        throw new AgentError(409, 'memory_limit_reached', `Limite de mémoire structurée atteinte (${this.maxEntries} fiches).`);
      }
      entry = {
        id: `mem_${crypto.randomUUID()}`,
        scope,
        agentId,
        key,
        value,
        tags: tags || [],
        createdAt: nowIso,
        updatedAt: nowIso,
        revision: 1,
        createdBy: actor,
        updatedBy: actor,
        lastRunId: runId,
      };
      entries.push(entry);
      action = 'created';
    }
    this.saveEntries(entries);
    this.emitAudit(
      actor,
      `action=${action} scope=${scope}${agentId ? ` agent=${agentId}` : ''} key=${entry.key}${runId ? ` run=${runId}` : ''}`,
    );
    return { entry, action };
  }

  remove(idRaw: string, options: { actor: string }): StructuredMemoryEntry | null {
    const id = String(idRaw ?? '').trim();
    if (!id) return null;
    const entries = this.loadEntries();
    const index = entries.findIndex((entry) => entry.id === id);
    if (index < 0) return null;
    const [removed] = entries.splice(index, 1);
    this.saveEntries(entries);
    this.emitAudit(
      options.actor,
      `action=deleted scope=${removed.scope}${removed.agentId ? ` agent=${removed.agentId}` : ''} key=${removed.key}`,
    );
    return removed;
  }
}

function compactEntry(entry: StructuredMemoryEntry) {
  return {
    id: entry.id,
    scope: entry.scope,
    agentId: entry.agentId,
    key: entry.key,
    value: entry.value.length > 600 ? `${entry.value.slice(0, 600)}…` : entry.value,
    tags: entry.tags,
    updatedAt: entry.updatedAt,
    revision: entry.revision,
  };
}

/**
 * Outils d'agent pour la mémoire structurée :
 * - `memory_lookup` (lecture, partagées + fiches de l'agent) ;
 * - `memory_save` (écriture limitée aux fiches personnelles de l'agent appelant).
 */
export function createMemoryTools(store: AgentMemoryStore): AgentTool[] {
  return [
    {
      id: 'memory_lookup',
      label: 'Mémoire structurée (lecture)',
      description:
        'Recherche dans la mémoire structurée : fiches partagées et fiches personnelles de cet agent (clé, valeur, tags).',
      permission: 'agents.memory.read',
      risk: 'read',
      parameters: {
        query: { type: 'string', description: 'Mots-clés facultatifs (clé, valeur, tags)', maxLength: 200 },
        tag: { type: 'string', description: 'Tag exact facultatif', maxLength: 32 },
        limit: { type: 'number', description: 'Nombre de fiches (1 à 20, défaut 8)', minimum: 1, maximum: 20 },
      },
      async execute(args, ctx) {
        const limit = Number.isFinite(Number(args.limit)) ? Math.max(1, Math.min(20, Math.round(Number(args.limit)))) : 8;
        const entries = store.listForAgent(ctx.agentId, {
          query: String(args.query ?? ''),
          tag: args.tag === undefined ? undefined : String(args.tag),
          limit,
        });
        if (!entries.length) {
          return { ok: true, summary: 'Aucune fiche en mémoire structurée ne correspond.', data: [] };
        }
        const summary = entries
          .map((entry, index) => {
            const label = entry.scope === 'shared' ? 'partagée' : 'personnelle';
            const tags = entry.tags.length ? ` [tags: ${entry.tags.join(', ')}]` : '';
            const value = entry.value.length > 400 ? `${entry.value.slice(0, 400)}…` : entry.value;
            return `${index + 1}. ${entry.key} (${label}${tags}) : ${value}`;
          })
          .join('\n');
        return { ok: true, summary, data: entries.map(compactEntry) };
      },
    },
    {
      id: 'memory_save',
      label: 'Mémoire structurée (écriture)',
      description:
        'Crée ou met à jour une fiche dans la mémoire structurée personnelle de cet agent (clé unique, valeur, tags facultatifs).',
      permission: 'agents.memory.write',
      risk: 'write',
      parameters: {
        key: { type: 'string', description: 'Clé unique (lettres, chiffres, . : - _, 80 max)', required: true, maxLength: MEMORY_KEY_MAX_LENGTH },
        value: { type: 'string', description: 'Valeur à mémoriser (2 000 caractères maximum)', required: true, maxLength: MEMORY_VALUE_MAX_LENGTH },
        tags: { type: 'string', description: 'Tags séparés par des virgules (8 maximum)', maxLength: 200 },
      },
      async execute(args, ctx) {
        try {
          const tags =
            args.tags === undefined
              ? undefined
              : String(args.tags)
                  .split(/[,;]+/)
                  .map((tag) => tag.trim())
                  .filter(Boolean);
          const result = store.upsert({
            scope: 'agent',
            agentId: ctx.agentId,
            key: args.key,
            value: args.value,
            tags,
            actor: `agent:${ctx.agentId}`,
            runId: ctx.runId,
          });
          return {
            ok: true,
            summary: `Fiche « ${result.entry.key} » ${result.action === 'created' ? 'créée' : 'mise à jour'} (révision ${result.entry.revision}).`,
            data: { id: result.entry.id, key: result.entry.key, action: result.action, revision: result.entry.revision },
          };
        } catch (error: any) {
          return {
            ok: false,
            summary: `Mémoire structurée refusée : ${String(error?.message || error).slice(0, 200)}`,
          };
        }
      },
    },
  ];
}
