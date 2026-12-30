import fs from 'fs';
import path from 'path';
import { safeFetchText } from './net-guard';
import type { LookupFn } from './net-guard';

export interface AgentToolArgSpec {
  type: 'string' | 'number' | 'boolean';
  description: string;
  required?: boolean;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  enum?: string[];
}

export interface AgentToolContext {
  agentId: string;
  runId: string;
  simulation: boolean;
}

export interface AgentToolResult {
  ok: boolean;
  summary: string;
  data?: unknown;
}

export interface AgentTool {
  id: string;
  label: string;
  description: string;
  /** Autorisation JARVIS requise (les agents n'ont aucune autorisation propre). */
  permission: string;
  risk: 'read' | 'write' | 'destructive';
  parameters: Record<string, AgentToolArgSpec>;
  execute(args: Record<string, any>, ctx: AgentToolContext): Promise<AgentToolResult>;
}

function readJsonArray(filePath: string): any[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, ''));
    return Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
  } catch {
    return [];
  }
}

function clean(value: unknown, max = 120): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function clipText(text: string, max = 6000): string {
  const value = String(text || '');
  return value.length > max ? `${value.slice(0, max)}\n[texte tronqué]` : value;
}

/** Outils locaux en lecture seule, branchés sur les données réelles de JARVIS. */
export function createLocalReadTools(stateDir: string, now: () => number = () => Date.now()): AgentTool[] {
  return [
    {
      id: 'notes_list',
      label: 'Carnet de notes (lecture)',
      description: 'Liste les notes locales, éventuellement filtrées par un mot-clé.',
      permission: 'notes.read',
      risk: 'read',
      parameters: { query: { type: 'string', description: 'Mot-clé facultatif', maxLength: 100 } },
      async execute(args) {
        const query = clean(args.query, 100).toLowerCase();
        const notes = readJsonArray(path.join(stateDir, 'notes.json'));
        const matched = notes
          .filter((note) => {
            if (!query) return true;
            return `${note?.title || ''} ${note?.body || ''} ${Array.isArray(note?.tags) ? note.tags.join(' ') : ''}`
              .toLowerCase()
              .includes(query);
          })
          .slice(0, 30)
          .map((note) => ({
            title: clean(note?.title || note?.body, 160),
            at: clean(note?.updatedAt || note?.createdAt, 40),
          }));
        if (!matched.length) return { ok: true, summary: 'Aucune note ne correspond.', data: [] };
        return {
          ok: true,
          summary: matched.map((note, i) => `${i + 1}. ${note.title}${note.at ? ` (${note.at.slice(0, 10)})` : ''}`).join('\n'),
          data: matched,
        };
      },
    },
    {
      id: 'memory_search',
      label: 'Mémoire durable (lecture)',
      description: 'Recherche dans les faits et préférences mémorisés par JARVIS.',
      permission: 'learning.read',
      risk: 'read',
      parameters: { query: { type: 'string', description: 'Mots-clés (facultatif)', maxLength: 100 } },
      async execute(args) {
        const terms = clean(args.query, 100).toLowerCase().split(/\s+/).filter(Boolean);
        const entries = readJsonArray(path.join(stateDir, 'learning.json'));
        const matched = entries
          .filter((entry) => {
            if (!terms.length) return true;
            const text = `${entry?.text || ''} ${entry?.kind || ''}`.toLowerCase();
            return terms.some((term) => text.includes(term));
          })
          .slice(0, 25)
          .map((entry) => ({ kind: clean(entry?.kind, 20), text: clean(entry?.text, 240) }));
        if (!matched.length) return { ok: true, summary: 'Aucune entrée de mémoire ne correspond.', data: [] };
        return {
          ok: true,
          summary: matched.map((entry, i) => `${i + 1}. [${entry.kind || 'note'}] ${entry.text}`).join('\n'),
          data: matched,
        };
      },
    },
    {
      id: 'agenda_next',
      label: 'Agenda (7 prochains jours)',
      description: 'Liste les rendez-vous de l’agenda local à venir sur les 7 prochains jours.',
      permission: 'agenda.read',
      risk: 'read',
      parameters: {},
      async execute() {
        const start = now();
        const end = start + 7 * 24 * 3600 * 1000;
        const events = readJsonArray(path.join(stateDir, 'agenda.json'))
          .map((event) => ({ title: clean(event?.title, 160), start: Date.parse(String(event?.start || '')) }))
          .filter((event) => Number.isFinite(event.start) && event.start >= start - 3600_000 && event.start <= end)
          .sort((a, b) => a.start - b.start)
          .slice(0, 20);
        if (!events.length) return { ok: true, summary: 'Aucun rendez-vous dans les 7 prochains jours.', data: [] };
        return {
          ok: true,
          summary: events
            .map((event) => `- ${new Date(event.start).toISOString().slice(0, 16).replace('T', ' ')} : ${event.title}`)
            .join('\n'),
          data: events.map((event) => ({ title: event.title, start: new Date(event.start).toISOString() })),
        };
      },
    },
    {
      id: 'routines_list',
      label: 'Rappels et routines (lecture)',
      description: 'Liste les rappels et routines planifiées.',
      permission: 'routines.read',
      risk: 'read',
      parameters: {},
      async execute() {
        const routines = readJsonArray(path.join(stateDir, 'routines.json'))
          .slice(0, 20)
          .map((routine) => ({
            label: clean(routine?.label, 160),
            kind: clean(routine?.kind, 30),
            enabled: routine?.enabled !== false,
            nextRunAt: clean(routine?.nextRunAt || routine?.dueAt, 40),
          }));
        if (!routines.length) return { ok: true, summary: 'Aucune routine enregistrée.', data: [] };
        return {
          ok: true,
          summary: routines
            .map((routine) => `- ${routine.label} [${routine.kind || 'routine'}, ${routine.enabled ? 'active' : 'désactivée'}]`)
            .join('\n'),
          data: routines,
        };
      },
    },
  ];
}

export interface HttpToolOptions {
  /** Domaines autorisés (liste blanche stricte). Vide = outil inutilisable. */
  allowlist: string[];
  allowHttp?: boolean;
  lookup?: LookupFn;
  fetchImpl?: (url: string, init: any) => Promise<any>;
  timeoutMs?: number;
  maxBytes?: number;
}

/** Lecture HTTP contrôlée : liste blanche de domaines, adresses privées refusées, taille et délai bornés. */
export function createHttpFetchTool(options: HttpToolOptions): AgentTool {
  const allowlist = (options.allowlist || []).map((d) => String(d || '').trim()).filter(Boolean);
  return {
    id: 'http_fetch',
    label: 'Lecture HTTP (domaines autorisés)',
    description:
      allowlist.length
        ? `Lit une URL https des domaines autorisés : ${allowlist.slice(0, 12).join(', ')}${allowlist.length > 12 ? '…' : ''}.`
        : 'Lecture HTTP désactivée : aucune liste blanche de domaines configurée (AGENT_HTTP_ALLOWLIST).',
    permission: 'agents.network',
    risk: 'read',
    parameters: {
      url: { type: 'string', description: 'URL https à lire', required: true, maxLength: 600 },
    },
    async execute(args) {
      const url = String(args.url || '').trim();
      const result = await safeFetchText(url, {
        allowlist,
        allowHttp: options.allowHttp,
        lookup: options.lookup,
        fetchImpl: options.fetchImpl,
        timeoutMs: options.timeoutMs,
        maxBytes: options.maxBytes,
        maxRedirects: 2,
      });
      if (!result.ok || typeof result.text !== 'string') {
        return { ok: false, summary: `Lecture refusée ou impossible : ${result.error || `HTTP ${result.status}`}` };
      }
      const body = clipText(result.text.slice(0, 12_000), 6000);
      return {
        ok: true,
        summary: `HTTP ${result.status} — ${result.contentType || 'texte'}${result.truncated ? ' (extrait tronqué)' : ''}\n${body}`,
        data: { status: result.status, finalUrl: result.finalUrl, truncated: Boolean(result.truncated) },
      };
    },
  };
}
