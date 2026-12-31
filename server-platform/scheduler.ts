import type { AgentEngine, AgentAuditEvent } from './agents';

export interface AgentSchedulerOptions {
  engine: AgentEngine;
  audit?: (event: AgentAuditEvent) => void;
  /** Période de vérification (5 s à 5 min, défaut 30 s). */
  tickMs?: number;
  now?: () => number;
}

export interface SchedulerTickResult {
  checked: number;
  started: string[];
  skipped: Array<{ id: string; code: string }>;
}

/**
 * Planificateur borné de la plateforme d'agents : ne touche que les agents de
 * `/api/v1/agents` ayant explicitement `autonomy: "scheduled"` et un statut `active`.
 * Les bots historiques (`jarvis-bots.json`) ne sont jamais modifiés ici.
 */
export class AgentScheduler {
  readonly tickMs: number;
  lastTickAt: string | null = null;
  lastStartedCount = 0;
  private readonly engine: AgentEngine;
  private readonly audit?: (event: AgentAuditEvent) => void;
  private readonly now: () => number;
  private readonly pending = new Set<Promise<void>>();
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(options: AgentSchedulerOptions) {
    this.engine = options.engine;
    this.audit = options.audit;
    this.now = options.now || (() => Date.now());
    this.tickMs = Math.max(1000, Math.min(300_000, Number(options.tickMs) || 30_000));
  }

  get running(): boolean {
    return Boolean(this.timer);
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.tickMs);
    (this.timer as any).unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Vérifie les agents échus et lance au plus une exécution par agent échu. */
  async tick(): Promise<SchedulerTickResult> {
    const result: SchedulerTickResult = { checked: 0, started: [], skipped: [] };
    if (this.ticking) return result;
    this.ticking = true;
    try {
      const nowMs = this.now();
      const due = this.engine.listDueScheduled(nowMs);
      result.checked = due.length;
      for (const agent of due) {
        let claimed;
        try {
          claimed = this.engine.claimScheduledRun(agent.id, nowMs);
        } catch (error: any) {
          result.skipped.push({ id: agent.id, code: String(error?.code || 'claim_failed') });
          continue;
        }
        result.started.push(agent.id);
        const task = String(claimed.scheduleTask || claimed.objective || 'Exécute ta mission périodique.').trim() || 'Exécute ta mission périodique.';
        let promise: Promise<void>;
        promise = this.engine
          .runAgent(claimed.id, task, { actor: 'scheduler', trigger: 'schedule' })
          .then(() => undefined)
          .catch((error: any) => {
            try {
              this.audit?.({
                action: 'agent.schedule',
                result: error?.code === 'daily_limit_reached' ? 'denied' : 'failure',
                actor: 'scheduler',
                details: `agent=${claimed.id} code=${String(error?.code || 'error').slice(0, 60)}`,
              });
            } catch {
              /* l'audit ne doit jamais bloquer le planificateur */
            }
            console.warn('[JARVIS] Exécution planifiée refusée :', String(error?.message || error).slice(0, 200));
          })
          .finally(() => {
            this.pending.delete(promise);
          });
        this.pending.add(promise);
      }
      this.lastTickAt = new Date(nowMs).toISOString();
      this.lastStartedCount = result.started.length;
      return result;
    } finally {
      this.ticking = false;
    }
  }

  /** Attend la fin des exécutions lancées (utile pour les tests et un arrêt propre). */
  async whenIdle(): Promise<void> {
    while (this.pending.size) {
      await Promise.allSettled(Array.from(this.pending));
    }
  }
}
