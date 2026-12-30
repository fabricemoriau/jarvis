import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bot,
  KeyRound,
  Lock,
  RefreshCw,
  Plus,
  Play,
  Pause,
  ShieldCheck,
  Trash2,
  Send,
  Database,
  Cpu,
  Wrench,
  Clock,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Search,
  Zap,
  Activity,
  X,
} from 'lucide-react';
import {
  AgentsApiError,
  type AgentAutonomy,
  type AgentConnectorsPayload,
  type AgentCreateInput,
  type AgentMemoryEntry,
  type AgentProviderInfo,
  type AgentRecord,
  type AgentRole,
  type AgentRunResult,
  type AgentSchedulerInfo,
  type AgentStatus,
  type AgentToolInfo,
  agentLifecycleAction,
  createAgent,
  deleteAgent,
  deleteAgentMemory,
  fetchAgentConnectors,
  fetchAgentMemory,
  fetchAgentProviders,
  fetchAgentScheduler,
  fetchAgentTools,
  fetchAgents,
  getAgentRole,
  runAgent,
  saveAgentMemory,
  sendConnectorMessage,
} from '../../services/agentsApi';

interface AgentsModuleProps {
  onNotify?: (msg: string, type?: 'info' | 'success') => void;
}

type SubTab = 'agents' | 'memory' | 'providers' | 'connectors';

const SESSION_KEY = 'jarvis.agents.apiKey';

const STATUS_LABELS: Record<AgentStatus, string> = {
  draft: 'Brouillon',
  validated: 'Validé',
  active: 'Actif',
  paused: 'En pause',
};

const STATUS_STYLES: Record<AgentStatus, string> = {
  draft: 'bg-slate-700/60 text-slate-200 border-slate-500/40',
  validated: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40',
  active: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
  paused: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
};

const AUTONOMY_LABELS: Record<AgentAutonomy, string> = {
  manual: 'Manuelle',
  idle: 'En veille',
  scheduled: 'Planifiée',
};

const RISK_STYLES: Record<string, string> = {
  read: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  write: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  destructive: 'bg-red-500/15 text-red-300 border-red-500/30',
};

const inputClass =
  'w-full rounded-lg bg-slate-950/70 border border-cyan-500/20 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-cyan-400/60 focus:ring-1 focus:ring-cyan-400/30';
const labelClass = 'block text-[11px] font-hud uppercase tracking-wider text-slate-400 mb-1';
const btnPrimary =
  'inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 px-4 py-2 text-xs font-hud font-bold text-white shadow-lg shadow-cyan-500/20 transition-all disabled:opacity-50 disabled:cursor-not-allowed';
const btnGhost =
  'inline-flex items-center justify-center gap-2 rounded-lg border border-cyan-500/25 bg-slate-900/70 hover:bg-slate-800 px-3 py-2 text-xs font-hud text-cyan-300 transition-colors disabled:opacity-50 disabled:cursor-not-allowed';
const btnDanger =
  'inline-flex items-center justify-center gap-2 rounded-lg border border-red-500/30 bg-red-950/40 hover:bg-red-900/40 px-3 py-2 text-xs font-hud text-red-300 transition-colors disabled:opacity-50 disabled:cursor-not-allowed';
const badgeClass = 'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-hud uppercase tracking-wide';

function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function safeHttpUrl(url: string): string {
  return /^https?:\/\//i.test(url || '') ? url : '';
}

export const AgentsModule: React.FC<AgentsModuleProps> = ({ onNotify }) => {
  const [apiKey, setApiKey] = useState<string>(() => {
    try {
      return sessionStorage.getItem(SESSION_KEY) || '';
    } catch {
      return '';
    }
  });
  const [keyDraft, setKeyDraft] = useState('');
  const [role, setRole] = useState<AgentRole | null>(null);
  const [roleOverview, setRoleOverview] = useState('');
  const [authError, setAuthError] = useState('');
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ text: string; kind: 'success' | 'error' } | null>(null);

  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [tools, setTools] = useState<AgentToolInfo[]>([]);
  const [providers, setProviders] = useState<AgentProviderInfo[]>([]);
  const [networkAllowlist, setNetworkAllowlist] = useState<string[]>([]);
  const [scheduler, setScheduler] = useState<AgentSchedulerInfo | null>(null);
  const [connectors, setConnectors] = useState<AgentConnectorsPayload | null>(null);
  const [memory, setMemory] = useState<AgentMemoryEntry[]>([]);
  const [memoryError, setMemoryError] = useState('');
  const [tab, setTab] = useState<SubTab>('agents');

  const notify = useCallback(
    (text: string, kind: 'success' | 'error' = 'success') => {
      setNotice({ text, kind });
      if (kind === 'success') onNotify?.(text, 'success');
    },
    [onNotify]
  );

  const loadAll = useCallback(async (key: string, silent = false) => {
    if (!key) return;
    if (silent) setRefreshing(true);
    else setLoading(true);
    setError('');

    try {
      const roleInfo = await getAgentRole(key);
      setRole(roleInfo.role);
      setRoleOverview(roleInfo.overview || '');
      setAuthError('');
    } catch (err: any) {
      if (err instanceof AgentsApiError && (err.status === 401 || err.status === 403)) {
        setAuthError(err.message || 'Clé refusée.');
        setRole(null);
      } else {
        setError(err?.message || 'Connexion au serveur impossible.');
      }
      setLoading(false);
      setRefreshing(false);
      return;
    }

    const [agentsRes, toolsRes, providersRes, schedulerRes, connectorsRes, memoryRes] = await Promise.allSettled([
      fetchAgents(key),
      fetchAgentTools(key),
      fetchAgentProviders(key),
      fetchAgentScheduler(key),
      fetchAgentConnectors(key),
      fetchAgentMemory(key),
    ]);

    const failures: string[] = [];
    if (agentsRes.status === 'fulfilled') setAgents(agentsRes.value);
    else failures.push(agentsRes.reason?.message || 'Agents illisibles');

    if (toolsRes.status === 'fulfilled') setTools(toolsRes.value.tools || []);
    else failures.push(toolsRes.reason?.message || 'Outils illisibles');

    if (providersRes.status === 'fulfilled') {
      setProviders(providersRes.value.providers || []);
      setNetworkAllowlist(providersRes.value.networkAllowlist || []);
    } else {
      failures.push(providersRes.reason?.message || 'Fournisseurs illisibles');
    }

    if (schedulerRes.status === 'fulfilled') setScheduler(schedulerRes.value);
    else failures.push(schedulerRes.reason?.message || 'Planificateur illisible');

    if (connectorsRes.status === 'fulfilled') setConnectors(connectorsRes.value);
    else failures.push(connectorsRes.reason?.message || 'Connecteurs illisibles');

    if (memoryRes.status === 'fulfilled') {
      setMemory(memoryRes.value.entries || []);
      setMemoryError('');
    } else {
      setMemory([]);
      setMemoryError(memoryRes.reason?.message || 'Mémoire illisible');
    }

    if (failures.length) setError(failures.join(' · '));
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    if (apiKey) void loadAll(apiKey);
  }, [apiKey, loadAll]);

  const handleUnlock = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = keyDraft.trim();
    if (!cleaned) return;
    try {
      sessionStorage.setItem(SESSION_KEY, cleaned);
    } catch {
      /* sessionStorage indisponible : la clé reste en mémoire de l'onglet */
    }
    setKeyDraft('');
    setAuthError('');
    setError('');
    setNotice(null);
    if (cleaned === apiKey) void loadAll(cleaned);
    else setApiKey(cleaned);
  };

  const handleLock = () => {
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch {
      /* sans conséquence */
    }
    setApiKey('');
    setRole(null);
    setRoleOverview('');
    setAuthError('');
    setError('');
    setNotice(null);
    setAgents([]);
    setTools([]);
    setProviders([]);
    setNetworkAllowlist([]);
    setScheduler(null);
    setConnectors(null);
    setMemory([]);
    setMemoryError('');
    setRunResult(null);
    setShowCreate(false);
  };

  /* ----------------------------- Création d'agent ---------------------------- */

  const [showCreate, setShowCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [objective, setObjective] = useState('');
  const [instructions, setInstructions] = useState('');
  const [autonomy, setAutonomy] = useState<AgentAutonomy>('manual');
  const [intervalMinutes, setIntervalMinutes] = useState('60');
  const [scheduleTask, setScheduleTask] = useState('');
  const [simulation, setSimulation] = useState(true);
  const [providerPreference, setProviderPreference] = useState('auto');
  const [selectedTools, setSelectedTools] = useState<string[]>([]);

  const toggleTool = (toolId: string) => {
    setSelectedTools((prev) =>
      prev.includes(toolId) ? prev.filter((id) => id !== toolId) : [...prev, toolId]
    );
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating || !apiKey) return;
    setFormError('');
    if (name.trim().length < 2) {
      setFormError('Le nom doit contenir au moins 2 caractères.');
      return;
    }
    if (objective.trim().length < 3) {
      setFormError("L'objectif est obligatoire (3 caractères minimum).");
      return;
    }
    if (autonomy === 'scheduled') {
      const n = Number(intervalMinutes);
      if (!Number.isInteger(n) || n < 5 || n > 10080) {
        setFormError('Intervalle planifié : entier entre 5 et 10080 minutes.');
        return;
      }
    }
    const input: AgentCreateInput = {
      name: name.trim(),
      objective: objective.trim(),
      autonomy,
      simulation,
      tools: selectedTools,
    };
    if (description.trim()) input.description = description.trim();
    if (instructions.trim()) input.instructions = instructions.trim();
    if (providerPreference !== 'auto') input.providerPreference = providerPreference;
    if (autonomy === 'scheduled') {
      input.scheduleIntervalMinutes = Number(intervalMinutes);
      if (scheduleTask.trim()) input.scheduleTask = scheduleTask.trim();
    }

    setCreating(true);
    try {
      const created = await createAgent(apiKey, input);
      notify(`Agent « ${created.name} » créé en brouillon. Validation requise avant activation.`);
      setShowCreate(false);
      setName('');
      setDescription('');
      setObjective('');
      setInstructions('');
      setAutonomy('manual');
      setIntervalMinutes('60');
      setScheduleTask('');
      setSimulation(true);
      setProviderPreference('auto');
      setSelectedTools([]);
      await loadAll(apiKey, true);
    } catch (err: any) {
      setFormError(err?.message || 'Création impossible.');
    } finally {
      setCreating(false);
    }
  };

  /* --------------------------- Cycle de vie / exécution ---------------------- */

  const [busyId, setBusyId] = useState<string | null>(null);
  const [runResult, setRunResult] = useState<{
    agentName: string;
    agentId: string;
    result: AgentRunResult;
  } | null>(null);

  const handleLifecycle = async (agent: AgentRecord, action: 'validate' | 'activate' | 'pause') => {
    if (!apiKey || busyId) return;
    if (action === 'activate' && !agent.simulation) {
      if (!window.confirm(`Activer « ${agent.name} » en mode RÉEL (hors simulation) ?`)) return;
    }
    setBusyId(agent.id);
    try {
      await agentLifecycleAction(apiKey, agent.id, action);
      const verbs = { validate: 'validé', activate: 'activé', pause: 'mis en pause' };
      notify(`Agent « ${agent.name} » ${verbs[action]}.`);
      await loadAll(apiKey, true);
    } catch (err: any) {
      notify(err?.message || 'Action impossible.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleRun = async (agent: AgentRecord, forceSimulation: boolean) => {
    if (!apiKey || busyId) return;
    if (!forceSimulation && !agent.simulation) {
      if (!window.confirm(`Exécuter « ${agent.name} » en mode RÉEL ? Les outils autorisés pourront agir.`)) {
        return;
      }
    }
    setBusyId(agent.id);
    try {
      const result = await runAgent(apiKey, agent.id, forceSimulation ? { simulation: true } : {});
      setRunResult({ agentName: agent.name, agentId: agent.id, result });
      notify(
        result.success ? `Exécution de « ${agent.name} » terminée.` : `Exécution de « ${agent.name} » en échec.`,
        result.success ? 'success' : 'error'
      );
      await loadAll(apiKey, true);
    } catch (err: any) {
      setRunResult({
        agentName: agent.name,
        agentId: agent.id,
        result: {
          success: false,
          simulation: true,
          reply: '',
          error: err?.message || 'Exécution impossible.',
          toolsUsed: [],
          durationMs: 0,
        },
      });
      notify(err?.message || 'Exécution impossible.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteAgent = async (agent: AgentRecord) => {
    if (!apiKey || busyId) return;
    if (!window.confirm(`Supprimer définitivement l'agent « ${agent.name} » (${agent.id}) ?`)) return;
    setBusyId(agent.id);
    try {
      await deleteAgent(apiKey, agent.id);
      notify(`Agent « ${agent.name} » supprimé.`);
      if (runResult?.agentId === agent.id) setRunResult(null);
      await loadAll(apiKey, true);
    } catch (err: any) {
      notify(err?.message || 'Suppression impossible.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  /* --------------------------------- Mémoire -------------------------------- */

  const [memKey, setMemKey] = useState('');
  const [memValue, setMemValue] = useState('');
  const [memTags, setMemTags] = useState('');
  const [memScope, setMemScope] = useState<'shared' | 'agent'>('shared');
  const [memAgentId, setMemAgentId] = useState('');
  const [memSaving, setMemSaving] = useState(false);
  const [memFormError, setMemFormError] = useState('');
  const [memFilter, setMemFilter] = useState('');

  const filteredMemory = useMemo(() => {
    const q = memFilter.trim().toLowerCase();
    if (!q) return memory;
    return memory.filter((entry) =>
      [entry.key, entry.value, entry.tags.join(' '), entry.agentId || '']
        .join(' ')
        .toLowerCase()
        .includes(q)
    );
  }, [memory, memFilter]);

  const handleSaveMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKey || memSaving) return;
    setMemFormError('');
    if (!memKey.trim()) {
      setMemFormError('La clé est obligatoire.');
      return;
    }
    if (!memValue.trim()) {
      setMemFormError('La valeur est obligatoire.');
      return;
    }
    if (memScope === 'agent' && !agents.some((a) => a.id === memAgentId)) {
      setMemFormError("Choisissez l'agent propriétaire de la fiche personnelle.");
      return;
    }
    const tags = memTags
      .split(/[,;\n]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    setMemSaving(true);
    try {
      const saved = await saveAgentMemory(apiKey, {
        key: memKey.trim(),
        value: memValue.trim(),
        tags,
        scope: memScope,
        ...(memScope === 'agent' ? { agentId: memAgentId } : {}),
      });
      notify(saved.action === 'created' ? 'Fiche de mémoire enregistrée.' : 'Fiche de mémoire mise à jour.');
      setMemKey('');
      setMemValue('');
      setMemTags('');
      await loadAll(apiKey, true);
    } catch (err: any) {
      setMemFormError(err?.message || 'Enregistrement impossible.');
    } finally {
      setMemSaving(false);
    }
  };

  const handleDeleteMemory = async (entry: AgentMemoryEntry) => {
    if (!apiKey) return;
    if (!window.confirm(`Supprimer la fiche « ${entry.key} » ?`)) return;
    try {
      await deleteAgentMemory(apiKey, entry.id);
      notify('Fiche de mémoire supprimée.');
      await loadAll(apiKey, true);
    } catch (err: any) {
      notify(err?.message || 'Suppression impossible.', 'error');
    }
  };

  /* -------------------------------- Connecteurs ------------------------------ */

  const configuredConnectors = useMemo(
    () => (connectors?.connectors || []).filter((c) => c.configured),
    [connectors]
  );
  const [connectorId, setConnectorId] = useState('');
  const [connectorMessage, setConnectorMessage] = useState('');
  const [sendingConnector, setSendingConnector] = useState(false);
  const [connectorResult, setConnectorResult] = useState<{ ok: boolean; text: string } | null>(null);

  const effectiveConnectorId = configuredConnectors.some((c) => c.id === connectorId)
    ? connectorId
    : configuredConnectors[0]?.id || '';

  const handleSendConnector = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKey || sendingConnector || !effectiveConnectorId) return;
    const message = connectorMessage.trim();
    if (!message) return;
    const label = configuredConnectors.find((c) => c.id === effectiveConnectorId)?.label || effectiveConnectorId;
    if (!window.confirm(`Envoyer ce message via « ${label} » ?`)) return;
    setSendingConnector(true);
    setConnectorResult(null);
    try {
      const result = await sendConnectorMessage(apiKey, effectiveConnectorId, message);
      if (result.success) {
        setConnectorResult({ ok: true, text: `Message envoyé via ${effectiveConnectorId}.` });
        setConnectorMessage('');
        notify('Message envoyé via le connecteur.');
      } else {
        const text = result.error || result.code || "Échec de l'envoi.";
        setConnectorResult({ ok: false, text });
        notify(text, 'error');
      }
    } catch (err: any) {
      const text = err?.message || 'Envoi impossible.';
      setConnectorResult({ ok: false, text });
      notify(text, 'error');
    } finally {
      setSendingConnector(false);
    }
  };

  /* ---------------------------------- Rendu --------------------------------- */

  if (!apiKey) {
    return (
      <div className="space-y-6">
        <div className="hud-glass-card rounded-2xl p-6 md:p-8 max-w-2xl mx-auto">
          <div className="flex items-center gap-3 mb-3">
            <div className="w-10 h-10 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center">
              <Lock className="w-5 h-5 text-cyan-300" />
            </div>
            <div>
              <h2 className="font-hud text-xl font-bold text-white tracking-wide">Agents autonomes</h2>
              <p className="text-xs text-slate-400 font-mono">Plateforme /api/v1/agents — accès protégé par clé API</p>
            </div>
          </div>
          <p className="text-sm text-slate-300 mb-4 leading-relaxed">
            Cette console pilote les agents autonomes, la mémoire structurée, les fournisseurs gratuits et les
            connecteurs. Elle exige une clé API à rôle (<span className="text-cyan-300">administrateur</span>,{' '}
            <span className="text-cyan-300">opérateur</span> ou <span className="text-cyan-300">lecteur</span>).
            La clé d'application de l'APK n'ouvre jamais ces routes.
          </p>
          {authError && (
            <div className="mb-4 flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-2 text-xs text-red-200">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{authError}</span>
            </div>
          )}
          <form onSubmit={handleUnlock} className="space-y-3">
            <div>
              <label className={labelClass} htmlFor="jarvis-agent-key">
                Clé API
              </label>
              <input
                id="jarvis-agent-key"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={keyDraft}
                onChange={(e) => setKeyDraft(e.target.value)}
                placeholder="Collez une clé API JARVIS"
                className={inputClass}
              />
            </div>
            <button type="submit" disabled={!keyDraft.trim()} className={`${btnPrimary} w-full`}>
              <KeyRound className="w-4 h-4" />
              Déverrouiller la console
            </button>
          </form>
          <p className="mt-3 text-[11px] text-slate-500 font-mono">
            La clé reste uniquement dans la mémoire de cet onglet (sessionStorage) et n'est jamais journalisée.
          </p>
        </div>
      </div>
    );
  }

  if (authError) {
    return (
      <div className="space-y-6">
        <div className="hud-glass-card rounded-2xl p-6 md:p-8 max-w-2xl mx-auto">
          <div className="flex items-center gap-3 mb-3">
            <AlertTriangle className="w-6 h-6 text-amber-300" />
            <h2 className="font-hud text-xl font-bold text-white">Clé refusée</h2>
          </div>
          <p className="text-sm text-slate-300 mb-4">{authError}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void loadAll(apiKey)} className={btnPrimary}>
              <RefreshCw className="w-4 h-4" />
              Réessayer
            </button>
            <button type="button" onClick={handleLock} className={btnGhost}>
              <KeyRound className="w-4 h-4" />
              Changer de clé
            </button>
          </div>
        </div>
      </div>
    );
  }

  const locked = loading && agents.length === 0 && !scheduler && !connectors;
  const roleLabel = role === 'admin' ? 'Administrateur' : role === 'operator' ? 'Opérateur' : 'Lecteur';
  const canOperate = role === 'admin' || role === 'operator';
  const canAdmin = role === 'admin';

  const subTabs: Array<{ id: SubTab; label: string; count?: number; icon: React.ComponentType<any> }> = [
    { id: 'agents', label: 'Agents', count: agents.length, icon: Bot },
    { id: 'memory', label: 'Mémoire', count: memory.length, icon: Database },
    { id: 'providers', label: 'Fournisseurs & outils', count: providers.length, icon: Cpu },
    { id: 'connectors', label: 'Connecteurs & planificateur', count: connectors?.configured.length, icon: Send },
  ];

  return (
    <div className="space-y-5">
      {/* En-tête */}
      <div className="hud-glass-card rounded-2xl p-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-cyan-500/20 to-blue-600/20 border border-cyan-500/30 flex items-center justify-center">
              <Bot className="w-5 h-5 text-cyan-300" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-hud text-xl font-bold text-white tracking-wide">Agents autonomes</h2>
                <span className={`${badgeClass} bg-cyan-500/15 text-cyan-300 border-cyan-500/35`}>{roleLabel}</span>
                {refreshing && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 font-mono">
                    <Loader2 className="w-3 h-3 animate-spin" /> actualisation
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 font-mono mt-0.5">
                {roleOverview || 'Orchestration contrôlée : simulation par défaut, permissions strictes, audit.'}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => void loadAll(apiKey, true)} disabled={refreshing} className={btnGhost}>
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Rafraîchir
            </button>
            <button type="button" onClick={handleLock} className={btnGhost} title="Effacer la clé de cet onglet">
              <Lock className="w-3.5 h-3.5" />
              Verrouiller
            </button>
          </div>
        </div>

        {/* Statistiques */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-5">
          <div className="rounded-xl bg-slate-950/60 border border-cyan-500/15 p-3">
            <div className="flex items-center gap-2 text-[11px] font-hud uppercase tracking-wider text-slate-400">
              <Bot className="w-3.5 h-3.5 text-cyan-300" /> Agents
            </div>
            <div className="mt-1 font-hud text-2xl font-bold text-white">{agents.length}</div>
            <div className="text-[11px] text-slate-500 font-mono">
              {agents.filter((a) => a.status === 'active').length} actif(s) · {agents.filter((a) => !a.simulation).length} réel(s)
            </div>
          </div>
          <div className="rounded-xl bg-slate-950/60 border border-cyan-500/15 p-3">
            <div className="flex items-center gap-2 text-[11px] font-hud uppercase tracking-wider text-slate-400">
              <Database className="w-3.5 h-3.5 text-cyan-300" /> Mémoire
            </div>
            <div className="mt-1 font-hud text-2xl font-bold text-white">{memoryError ? '—' : memory.length}</div>
            <div className="text-[11px] text-slate-500 font-mono truncate">
              {memoryError ? 'accès restreint' : `${memory.filter((m) => m.scope === 'shared').length} partagée(s)`}
            </div>
          </div>
          <div className="rounded-xl bg-slate-950/60 border border-cyan-500/15 p-3">
            <div className="flex items-center gap-2 text-[11px] font-hud uppercase tracking-wider text-slate-400">
              <Clock className="w-3.5 h-3.5 text-cyan-300" /> Planificateur
            </div>
            <div className="mt-1 font-hud text-2xl font-bold text-white">
              {scheduler ? (scheduler.enabled && scheduler.running ? 'Actif' : 'Arrêté') : '—'}
            </div>
            <div className="text-[11px] text-slate-500 font-mono">
              {scheduler ? `${scheduler.scheduled.length} planifié(s) · ${scheduler.pendingRuns} en attente` : '—'}
            </div>
          </div>
          <div className="rounded-xl bg-slate-950/60 border border-cyan-500/15 p-3">
            <div className="flex items-center gap-2 text-[11px] font-hud uppercase tracking-wider text-slate-400">
              <Send className="w-3.5 h-3.5 text-cyan-300" /> Connecteurs
            </div>
            <div className="mt-1 font-hud text-2xl font-bold text-white">
              {connectors ? `${connectors.configured.length}/${connectors.count}` : '—'}
            </div>
            <div className="text-[11px] text-slate-500 font-mono">configurés (env.)</div>
          </div>
        </div>
      </div>

      {/* Erreurs / notifications */}
      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-950/40 px-4 py-3 text-xs text-red-200">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span className="flex-1">{error}</span>
        </div>
      )}
      {notice && (
        <div
          className={`flex items-start gap-2 rounded-xl border px-4 py-3 text-xs ${
            notice.kind === 'success'
              ? 'border-emerald-500/40 bg-emerald-950/35 text-emerald-200'
              : 'border-red-500/40 bg-red-950/40 text-red-200'
          }`}
        >
          {notice.kind === 'success' ? (
            <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
          ) : (
            <XCircle className="w-4 h-4 mt-0.5 shrink-0" />
          )}
          <span className="flex-1">{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="opacity-70 hover:opacity-100" title="Fermer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Sous-onglets */}
      <div className="flex flex-wrap gap-1.5 bg-slate-900/70 p-1.5 rounded-xl border border-cyan-500/15">
        {subTabs.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-hud tracking-wide transition-all ${
                active ? 'bg-cyan-500 text-slate-950 font-bold shadow-md shadow-cyan-500/25' : 'text-slate-300 hover:bg-slate-800/70'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {item.label}
              {item.count !== undefined && (
                <span
                  className={`px-1.5 rounded-full text-[10px] font-bold ${
                    active ? 'bg-slate-950/20 text-slate-950' : 'bg-slate-800 text-cyan-300'
                  }`}
                >
                  {item.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {locked ? (
        <div className="hud-glass-card rounded-2xl p-10 flex flex-col items-center justify-center text-slate-400 gap-3">
          <Loader2 className="w-6 h-6 animate-spin text-cyan-300" />
          <span className="text-xs font-mono">Chargement de la plateforme d'agents…</span>
        </div>
      ) : (
        <>
          {/* ------------------------------- AGENTS ------------------------------ */}
          {tab === 'agents' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-hud text-sm font-bold text-white uppercase tracking-wider">Agents déclarés</h3>
                  <p className="text-xs text-slate-400">
                    Brouillon → validation → activation. Par défaut les agents restent en simulation.
                  </p>
                </div>
                {canOperate && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowCreate((v) => !v);
                      setFormError('');
                    }}
                    className={showCreate ? btnGhost : btnPrimary}
                  >
                    {showCreate ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                    {showCreate ? 'Fermer' : 'Nouvel agent'}
                  </button>
                )}
              </div>

              {showCreate && canOperate && (
                <form onSubmit={handleCreate} className="hud-glass-card rounded-2xl p-5 space-y-4">
                  <div className="flex items-center gap-2 text-cyan-300 font-hud text-xs uppercase tracking-wider">
                    <Plus className="w-4 h-4" /> Créer un agent (brouillon)
                  </div>
                  <div className="grid md:grid-cols-2 gap-4">
                    <div>
                      <label className={labelClass} htmlFor="agent-name">Nom</label>
                      <input
                        id="agent-name"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        maxLength={80}
                        placeholder="Veilleur de serveur"
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label className={labelClass} htmlFor="agent-description">Description (facultative)</label>
                      <input
                        id="agent-description"
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        maxLength={400}
                        placeholder="Résumé court du rôle de l'agent"
                        className={inputClass}
                      />
                    </div>
                  </div>
                  <div>
                    <label className={labelClass} htmlFor="agent-objective">Objectif</label>
                    <textarea
                      id="agent-objective"
                      value={objective}
                      onChange={(e) => setObjective(e.target.value)}
                      maxLength={1000}
                      rows={2}
                      placeholder="Ex. : Résumer l'état du serveur et signaler les anomalies."
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className={labelClass} htmlFor="agent-instructions">Consignes (facultatives)</label>
                    <textarea
                      id="agent-instructions"
                      value={instructions}
                      onChange={(e) => setInstructions(e.target.value)}
                      maxLength={4000}
                      rows={2}
                      placeholder="Cadre, ton, limites propres à cet agent"
                      className={inputClass}
                    />
                  </div>
                  <div className="grid md:grid-cols-3 gap-4">
                    <div>
                      <label className={labelClass} htmlFor="agent-autonomy">Autonomie</label>
                      <select
                        id="agent-autonomy"
                        value={autonomy}
                        onChange={(e) => setAutonomy(e.target.value as AgentAutonomy)}
                        className={inputClass}
                      >
                        <option value="manual">Manuelle (exécution sur demande)</option>
                        <option value="idle">En veille</option>
                        <option value="scheduled">Planifiée</option>
                      </select>
                    </div>
                    <div>
                      <label className={labelClass} htmlFor="agent-provider">Fournisseur</label>
                      <select
                        id="agent-provider"
                        value={providerPreference}
                        onChange={(e) => setProviderPreference(e.target.value)}
                        className={inputClass}
                      >
                        <option value="auto">Automatique (repli gratuit)</option>
                        {providers.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                            {p.configured ? '' : ' — non configuré'}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex items-end pb-2">
                      <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={simulation}
                          onChange={(e) => setSimulation(e.target.checked)}
                          className="w-4 h-4 accent-cyan-500"
                        />
                        Simulation (recommandé)
                      </label>
                    </div>
                  </div>
                  {autonomy === 'scheduled' && (
                    <div className="grid md:grid-cols-2 gap-4">
                      <div>
                        <label className={labelClass} htmlFor="agent-interval">Intervalle (minutes, 5 à 10080)</label>
                        <input
                          id="agent-interval"
                          type="number"
                          min={5}
                          max={10080}
                          step={1}
                          value={intervalMinutes}
                          onChange={(e) => setIntervalMinutes(e.target.value)}
                          className={inputClass}
                        />
                      </div>
                      <div>
                        <label className={labelClass} htmlFor="agent-schedule-task">Tâche planifiée (facultative)</label>
                        <input
                          id="agent-schedule-task"
                          value={scheduleTask}
                          onChange={(e) => setScheduleTask(e.target.value)}
                          maxLength={1000}
                          placeholder="Par défaut : l'objectif de l'agent"
                          className={inputClass}
                        />
                      </div>
                    </div>
                  )}
                  <div>
                    <div className={labelClass}>Outils autorisés ({selectedTools.length})</div>
                    {tools.length === 0 ? (
                      <p className="text-xs text-slate-500">Aucun outil exposé par le serveur.</p>
                    ) : (
                      <div className="grid sm:grid-cols-2 gap-2">
                        {tools.map((tool) => (
                          <label
                            key={tool.id}
                            className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                              tool.permissionAllowed
                                ? 'border-cyan-500/20 bg-slate-950/50 hover:border-cyan-400/40 cursor-pointer'
                                : 'border-slate-800 bg-slate-950/30 text-slate-500 cursor-not-allowed'
                            }`}
                          >
                            <input
                              type="checkbox"
                              disabled={!tool.permissionAllowed}
                              checked={selectedTools.includes(tool.id)}
                              onChange={() => toggleTool(tool.id)}
                              className="mt-0.5 w-3.5 h-3.5 accent-cyan-500"
                            />
                            <span className="flex-1">
                              <span className="font-mono text-slate-200">{tool.id}</span>
                              <span className="block text-[11px] text-slate-400">
                                {tool.description}
                                {!tool.permissionAllowed && ' — autorisation désactivée côté serveur'}
                              </span>
                            </span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                  {formError && (
                    <div className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-2 text-xs text-red-200">
                      <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                      <span>{formError}</span>
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" disabled={creating} className={btnPrimary}>
                      {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                      Créer le brouillon
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowCreate(false);
                        setFormError('');
                      }}
                      className={btnGhost}
                    >
                      Annuler
                    </button>
                  </div>
                </form>
              )}

              {runResult && (
                <div className="hud-glass-card rounded-2xl p-5 border-l-4 border-l-cyan-400">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Zap className="w-4 h-4 text-cyan-300" />
                      <span className="font-hud text-sm font-bold text-white">Résultat — {runResult.agentName}</span>
                      <span
                        className={`${badgeClass} ${
                          runResult.result.simulation
                            ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35'
                            : 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                        }`}
                      >
                        {runResult.result.simulation ? 'Simulation' : 'Réel'}
                      </span>
                      <span
                        className={`${badgeClass} ${
                          runResult.result.success
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                            : 'bg-red-500/15 text-red-300 border-red-500/35'
                        }`}
                      >
                        {runResult.result.success ? 'Succès' : 'Échec'}
                      </span>
                    </div>
                    <button type="button" onClick={() => setRunResult(null)} className={btnGhost}>
                      <X className="w-3.5 h-3.5" /> Fermer
                    </button>
                  </div>
                  <div className="text-[11px] text-slate-400 font-mono mb-2">
                    {runResult.agentId}
                    {runResult.result.providerId ? ` · ${runResult.result.providerId}` : ''}
                    {runResult.result.model ? ` / ${runResult.result.model}` : ''}
                    {` · ${formatDuration(runResult.result.durationMs)}`}
                    {runResult.result.toolsUsed?.length ? ` · outils : ${runResult.result.toolsUsed.join(', ')}` : ''}
                  </div>
                  {runResult.result.error && (
                    <div className="mb-2 rounded-lg border border-red-500/35 bg-red-950/35 px-3 py-2 text-xs text-red-200">
                      {runResult.result.error}
                    </div>
                  )}
                  {runResult.result.reply && (
                    <pre className="whitespace-pre-wrap break-words rounded-lg bg-slate-950/70 border border-cyan-500/15 p-3 text-sm text-slate-200 font-sans max-h-96 overflow-auto">
                      {runResult.result.reply}
                    </pre>
                  )}
                </div>
              )}

              {agents.length === 0 ? (
                <div className="hud-glass-card rounded-2xl p-8 text-center">
                  <Bot className="w-8 h-8 text-slate-600 mx-auto mb-2" />
                  <p className="text-sm text-slate-300">Aucun agent déclaré.</p>
                  <p className="text-xs text-slate-500 mt-1">
                    Créez un brouillon puis validez-le et activez-le pour l'exécuter.
                  </p>
                </div>
              ) : (
                <div className="grid xl:grid-cols-2 gap-4">
                  {agents.map((agent) => {
                    const busy = busyId === agent.id;
                    return (
                      <div key={agent.id} className="hud-glass-card rounded-2xl p-5 flex flex-col gap-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <h4 className="font-hud text-base font-bold text-white truncate">{agent.name}</h4>
                            <p className="text-[11px] font-mono text-slate-500 truncate">{agent.id}</p>
                          </div>
                          <div className="flex flex-col items-end gap-1 shrink-0">
                            <span className={`${badgeClass} ${STATUS_STYLES[agent.status] || STATUS_STYLES.draft}`}>
                              {STATUS_LABELS[agent.status] || agent.status}
                            </span>
                            <div className="flex gap-1">
                              <span className={`${badgeClass} bg-slate-800/80 text-slate-300 border-slate-600/40`}>
                                {AUTONOMY_LABELS[agent.autonomy] || agent.autonomy}
                              </span>
                              <span
                                className={`${badgeClass} ${
                                  agent.simulation
                                    ? 'bg-cyan-500/10 text-cyan-300 border-cyan-500/30'
                                    : 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                                }`}
                              >
                                {agent.simulation ? 'Simulation' : 'Réel'}
                              </span>
                            </div>
                          </div>
                        </div>

                        {agent.description && <p className="text-xs text-slate-400">{agent.description}</p>}
                        <div className="rounded-lg bg-slate-950/50 border border-cyan-500/10 p-3 text-xs text-slate-300">
                          <div className="text-[10px] font-hud uppercase tracking-wider text-slate-500 mb-1">Objectif</div>
                          <p className="whitespace-pre-wrap break-words">{agent.objective || '—'}</p>
                        </div>

                        {agent.autonomy === 'scheduled' && (
                          <div className="text-[11px] font-mono text-slate-400 flex flex-wrap gap-x-3 gap-y-1">
                            <span>toutes les {agent.scheduleIntervalMinutes ?? '—'} min</span>
                            <span>dernière : {formatDate(agent.lastScheduledAt)}</span>
                            <span>prochaine : {formatDate(agent.nextScheduledAt)}</span>
                          </div>
                        )}

                        <div className="flex flex-wrap gap-1.5">
                          {agent.tools.length === 0 ? (
                            <span className="text-[11px] text-slate-500 italic">Aucun outil</span>
                          ) : (
                            agent.tools.map((toolId) => (
                              <span
                                key={toolId}
                                className="inline-flex items-center gap-1 rounded bg-slate-800/80 border border-slate-700/60 px-2 py-0.5 text-[10px] font-mono text-slate-300"
                              >
                                <Wrench className="w-3 h-3 text-cyan-400" />
                                {toolId}
                              </span>
                            ))
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono text-slate-400">
                          <span>Fournisseur : {agent.providerPreference}</span>
                          <span>
                            Exécutions : {agent.stats.runs} ({agent.stats.successes} ok / {agent.stats.failures} échec)
                          </span>
                          <span>Dernière : {formatDate(agent.stats.lastRunAt)}</span>
                        </div>

                        <div className="flex flex-wrap gap-2 pt-1 mt-auto border-t border-cyan-500/10">
                          {!canOperate && (
                            <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 font-mono">
                              <ShieldCheck className="w-3.5 h-3.5" /> Consultation seule (rôle lecteur)
                            </span>
                          )}
                          {canOperate && agent.status === 'draft' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleLifecycle(agent, 'validate')}
                              className={btnPrimary}
                            >
                              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                              Valider
                            </button>
                          )}
                          {canOperate && agent.status === 'paused' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleLifecycle(agent, 'validate')}
                              className={btnPrimary}
                            >
                              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                              Revalider
                            </button>
                          )}
                          {canOperate && agent.status === 'validated' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleLifecycle(agent, 'activate')}
                              className={btnPrimary}
                            >
                              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                              Activer
                            </button>
                          )}
                          {canOperate && agent.status === 'active' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleLifecycle(agent, 'pause')}
                              className={btnGhost}
                            >
                              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Pause className="w-3.5 h-3.5" />}
                              Pause
                            </button>
                          )}
                          {canOperate && agent.status !== 'draft' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRun(agent, true)}
                              className={btnGhost}
                              title="Exécuter une fois en simulation, sans effet réel"
                            >
                              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
                              Tester (simulation)
                            </button>
                          )}
                          {canOperate && agent.status === 'active' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRun(agent, false)}
                              className={btnGhost}
                              title="Exécuter l'agent avec sa configuration (simulation ou réel)"
                            >
                              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Activity className="w-3.5 h-3.5" />}
                              Exécuter
                            </button>
                          )}
                          {canAdmin && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleDeleteAgent(agent)}
                              className={`${btnDanger} ml-auto`}
                              title="Suppression définitive (rôle administrateur requis)"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Supprimer
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ------------------------------- MÉMOIRE ----------------------------- */}
          {tab === 'memory' && (
            <div className="space-y-4">
              {!canOperate ? (
                <div className="rounded-xl border border-slate-600/40 bg-slate-900/60 px-4 py-3 text-xs text-slate-400 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  Consultation seule : l'ajout et la suppression de fiches exigent un rôle opérateur ou administrateur.
                </div>
              ) : (
              <div className="hud-glass-card rounded-2xl p-5">
                <div className="flex items-center gap-2 text-cyan-300 font-hud text-xs uppercase tracking-wider mb-3">
                  <Database className="w-4 h-4" /> Ajouter ou mettre à jour une fiche
                </div>
                <form onSubmit={handleSaveMemory} className="space-y-3">
                  <div className="grid md:grid-cols-3 gap-3">
                    <div>
                      <label className={labelClass} htmlFor="mem-key">Clé</label>
                      <input
                        id="mem-key"
                        value={memKey}
                        onChange={(e) => setMemKey(e.target.value)}
                        maxLength={80}
                        placeholder="serveur.ip_lan"
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label className={labelClass} htmlFor="mem-scope">Portée</label>
                      <select
                        id="mem-scope"
                        value={memScope}
                        onChange={(e) => setMemScope(e.target.value as 'shared' | 'agent')}
                        className={inputClass}
                      >
                        <option value="shared">Partagée (tous les agents)</option>
                        <option value="agent">Personnelle (un agent)</option>
                      </select>
                    </div>
                    <div>
                      <label className={labelClass} htmlFor="mem-agent">Agent propriétaire</label>
                      <select
                        id="mem-agent"
                        value={memAgentId}
                        disabled={memScope !== 'agent'}
                        onChange={(e) => setMemAgentId(e.target.value)}
                        className={`${inputClass} disabled:opacity-50`}
                      >
                        <option value="">— Choisir un agent —</option>
                        {agents.map((a) => (
                          <option key={a.id} value={a.id}>{a.name}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className={labelClass} htmlFor="mem-value">Valeur</label>
                    <textarea
                      id="mem-value"
                      value={memValue}
                      onChange={(e) => setMemValue(e.target.value)}
                      maxLength={2000}
                      rows={2}
                      placeholder="Fait stable et vérifié à mémoriser (les secrets sont masqués automatiquement)."
                      className={inputClass}
                    />
                  </div>
                  <div className="grid md:grid-cols-2 gap-3">
                    <div>
                      <label className={labelClass} htmlFor="mem-tags">Tags (séparés par des virgules, 8 max.)</label>
                      <input
                        id="mem-tags"
                        value={memTags}
                        onChange={(e) => setMemTags(e.target.value)}
                        placeholder="serveur, réseau"
                        className={inputClass}
                      />
                    </div>
                    <div className="flex items-end pb-1">
                      <button type="submit" disabled={memSaving} className={btnPrimary}>
                        {memSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Database className="w-4 h-4" />}
                        Enregistrer la fiche
                      </button>
                    </div>
                  </div>
                  {memFormError && (
                    <div className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-2 text-xs text-red-200">
                      <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                      <span>{memFormError}</span>
                    </div>
                  )}
                </form>
              </div>
              )}

              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <h3 className="font-hud text-sm font-bold text-white uppercase tracking-wider">Mémoire structurée</h3>
                  <p className="text-xs text-slate-400">
                    {memoryError ? 'Lecture indisponible' : `${filteredMemory.length} fiche(s) sur ${memory.length}`}
                  </p>
                </div>
                <div className="relative w-full md:w-72">
                  <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    value={memFilter}
                    onChange={(e) => setMemFilter(e.target.value)}
                    placeholder="Filtrer clé, valeur, tag, agent…"
                    className={`${inputClass} pl-9`}
                  />
                </div>
              </div>

              {memoryError ? (
                <div className="rounded-xl border border-amber-500/35 bg-amber-950/30 px-4 py-3 text-xs text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                  <div className="flex-1">
                    <p>{memoryError}</p>
                    <p className="text-[11px] text-amber-300/80 mt-1">
                      L'autorisation « agents.memory.read » ou « agents.memory.write » peut être désactivée dans les réglages du serveur.
                    </p>
                  </div>
                  <button type="button" onClick={() => void loadAll(apiKey, true)} className={btnGhost}>
                    <RefreshCw className="w-3.5 h-3.5" /> Réessayer
                  </button>
                </div>
              ) : filteredMemory.length === 0 ? (
                <div className="hud-glass-card rounded-2xl p-8 text-center text-sm text-slate-400">
                  {memory.length === 0 ? 'Aucune fiche en mémoire.' : 'Aucune fiche ne correspond au filtre.'}
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredMemory.map((entry) => (
                    <div key={entry.id} className="hud-glass-card rounded-2xl p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm text-cyan-200 break-all">{entry.key}</span>
                            <span
                              className={`${badgeClass} ${
                                entry.scope === 'shared'
                                  ? 'bg-blue-500/15 text-blue-300 border-blue-500/35'
                                  : 'bg-purple-500/15 text-purple-300 border-purple-500/35'
                              }`}
                            >
                              {entry.scope === 'shared' ? 'Partagée' : `Agent · ${entry.agentId || '—'}`}
                            </span>
                            <span className="text-[10px] font-mono text-slate-500">rév. {entry.revision}</span>
                          </div>
                          <pre className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-slate-950/60 border border-cyan-500/10 p-3 text-xs text-slate-200 font-sans">
                            {entry.value}
                          </pre>
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            {entry.tags.map((tag) => (
                              <span
                                key={tag}
                                className="rounded-full bg-slate-800/80 border border-slate-700/60 px-2 py-0.5 text-[10px] text-slate-300"
                              >
                                #{tag}
                              </span>
                            ))}
                            <span className="text-[10px] font-mono text-slate-500 ml-auto">
                              maj {formatDate(entry.updatedAt)}
                            </span>
                          </div>
                        </div>
                        {canOperate && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteMemory(entry)}
                            className={btnDanger}
                            title="Supprimer la fiche (opérateur/admin + agents.memory.write)"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* --------------------- FOURNISSEURS & OUTILS ------------------------ */}
          {tab === 'providers' && (
            <div className="space-y-5">
              <div>
                <h3 className="font-hud text-sm font-bold text-white uppercase tracking-wider mb-1">
                  Fournisseurs gratuits
                </h3>
                <p className="text-xs text-slate-400 mb-3">
                  Bascule automatique selon la configuration (variables d'environnement) et les quotas.
                  {networkAllowlist.length > 0 && (
                    <span className="font-mono"> Liste blanche HTTP agents : {networkAllowlist.join(', ')}</span>
                  )}
                </p>
                <div className="grid md:grid-cols-2 gap-3">
                  {providers.map((provider) => {
                    const docs = safeHttpUrl(provider.docs);
                    return (
                      <div key={provider.id} className="hud-glass-card rounded-2xl p-4">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-hud text-sm font-bold text-white">{provider.label}</div>
                            <div className="text-[11px] font-mono text-slate-500">
                              {provider.id} · {provider.model || 'modèle auto'}
                            </div>
                          </div>
                          <div className="flex flex-col items-end gap-1 shrink-0">
                            <span
                              className={`${badgeClass} ${
                                provider.configured
                                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                                  : 'bg-slate-800/80 text-slate-400 border-slate-600/40'
                              }`}
                            >
                              {provider.configured ? 'Configuré' : 'Non configuré'}
                            </span>
                            {provider.coolingDown && (
                              <span className={`${badgeClass} bg-amber-500/15 text-amber-300 border-amber-500/35`}>
                                Refroidissement {Math.ceil(provider.cooldownRemainingMs / 1000)} s
                              </span>
                            )}
                          </div>
                        </div>
                        {provider.quotaNote && <p className="mt-2 text-[11px] text-slate-400">{provider.quotaNote}</p>}
                        {!provider.configured && provider.missing.length > 0 && (
                          <p className="mt-2 text-[11px] font-mono text-slate-500">
                            Variables manquantes : {provider.missing.join(', ')}
                          </p>
                        )}
                        <div className="mt-2 flex flex-wrap items-center gap-2 text-[10px] font-mono text-slate-500">
                          <span>priorité {provider.priority}</span>
                          {provider.anonymous && <span>· anonyme</span>}
                          {provider.requiresKey && <span>· clé requise</span>}
                          {docs && (
                            <a
                              href={docs}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="ml-auto text-cyan-400 hover:text-cyan-300 underline"
                            >
                              quotas / CGU
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div>
                <h3 className="font-hud text-sm font-bold text-white uppercase tracking-wider mb-1">Outils des agents</h3>
                <p className="text-xs text-slate-400 mb-3">
                  Un outil désactivé côté serveur reste refusé à l'exécution, même s'il est déclaré sur un agent.
                </p>
                <div className="grid md:grid-cols-2 gap-3">
                  {tools.map((tool) => (
                    <div key={tool.id} className="hud-glass-card rounded-2xl p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-hud text-sm font-bold text-white">{tool.label}</div>
                          <div className="text-[11px] font-mono text-slate-500">{tool.id}</div>
                        </div>
                        <div className="flex flex-col items-end gap-1 shrink-0">
                          <span className={`${badgeClass} ${RISK_STYLES[tool.risk] || RISK_STYLES.read}`}>
                            {tool.risk === 'read' ? 'Lecture' : tool.risk === 'write' ? 'Écriture' : 'Destructif'}
                          </span>
                          <span
                            className={`${badgeClass} ${
                              tool.permissionAllowed
                                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                                : 'bg-slate-800/80 text-slate-400 border-slate-600/40'
                            }`}
                          >
                            {tool.permissionAllowed ? 'Autorisé' : 'Désactivé'}
                          </span>
                        </div>
                      </div>
                      <p className="mt-2 text-xs text-slate-300">{tool.description}</p>
                      <p className="mt-2 text-[10px] font-mono text-slate-500">permission : {tool.permission}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* ------------------- CONNECTEURS & PLANIFICATEUR -------------------- */}
          {tab === 'connectors' && (
            <div className="space-y-5">
              <div className="hud-glass-card rounded-2xl p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <div className="flex items-center gap-2 text-cyan-300 font-hud text-xs uppercase tracking-wider">
                    <Clock className="w-4 h-4" /> Planificateur d'agents
                  </div>
                  {scheduler && (
                    <div className="flex flex-wrap gap-1.5">
                      <span
                        className={`${badgeClass} ${
                          scheduler.enabled
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                            : 'bg-red-500/15 text-red-300 border-red-500/35'
                        }`}
                      >
                        {scheduler.enabled ? 'Activé' : 'Désactivé'}
                      </span>
                      <span
                        className={`${badgeClass} ${
                          scheduler.running
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                            : 'bg-slate-800/80 text-slate-400 border-slate-600/40'
                        }`}
                      >
                        {scheduler.running ? 'En marche' : 'Arrêté'}
                      </span>
                    </div>
                  )}
                </div>
                {!scheduler ? (
                  <p className="text-xs text-slate-500">État du planificateur indisponible.</p>
                ) : (
                  <>
                    <div className="text-[11px] font-mono text-slate-400 flex flex-wrap gap-x-4 gap-y-1 mb-3">
                      <span>cycle : {formatDuration(scheduler.tickMs)}</span>
                      <span>dernier tick : {formatDate(scheduler.lastTickAt)}</span>
                      <span>exécutions en attente : {scheduler.pendingRuns}</span>
                    </div>
                    {scheduler.scheduled.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        Aucun agent planifié. Créez un agent avec l'autonomie « Planifiée » (intervalle minimum 5 min.).
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {scheduler.scheduled.map((item) => (
                          <div
                            key={item.id}
                            className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-950/50 border border-cyan-500/10 px-3 py-2 text-xs"
                          >
                            <span className="font-semibold text-slate-200">{item.name}</span>
                            <span className="font-mono text-slate-500">{item.id}</span>
                            <span className={`${badgeClass} ${STATUS_STYLES[item.status] || STATUS_STYLES.draft}`}>
                              {STATUS_LABELS[item.status] || item.status}
                            </span>
                            <span className="font-mono text-slate-400">toutes les {item.intervalMinutes ?? '—'} min</span>
                            <span className="font-mono text-slate-400 ml-auto">
                              prochaine : {formatDate(item.nextScheduledAt)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>

              <div>
                <h3 className="font-hud text-sm font-bold text-white uppercase tracking-wider mb-1">Connecteurs sortants</h3>
                <p className="text-xs text-slate-400 mb-3">
                  Configuration uniquement par variables d'environnement ; les secrets ne sont jamais exposés ici.
                </p>
                {!connectors ? (
                  <p className="text-xs text-slate-500">État des connecteurs indisponible.</p>
                ) : (
                  <div className="grid md:grid-cols-2 gap-3">
                    {connectors.connectors.map((connector) => (
                      <div key={connector.id} className="hud-glass-card rounded-2xl p-4">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-hud text-sm font-bold text-white">{connector.label}</div>
                            <div className="text-[11px] font-mono text-slate-500">{connector.id}</div>
                          </div>
                          <span
                            className={`${badgeClass} shrink-0 ${
                              connector.configured
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                                : 'bg-slate-800/80 text-slate-400 border-slate-600/40'
                            }`}
                          >
                            {connector.configured ? 'Configuré' : 'Non configuré'}
                          </span>
                        </div>
                        <p className="mt-2 text-xs text-slate-300">{connector.description}</p>
                        <div className="mt-2 flex flex-wrap gap-1">
                          {connector.envVars.map((envVar) => (
                            <code
                              key={envVar}
                              className="rounded bg-slate-950/70 border border-slate-700/60 px-1.5 py-0.5 text-[10px] text-slate-400"
                            >
                              {envVar}
                            </code>
                          ))}
                        </div>
                        {!connector.configured && connector.missing.length > 0 && (
                          <p className="mt-2 text-[11px] text-amber-300/90 font-mono">
                            Manque : {connector.missing.join(', ')}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                <p className="mt-3 text-[11px] text-slate-500 font-mono">
                  Autorisation « connectors.notify » :{' '}
                  {connectors?.notifyPermissionAllowed ? 'activée' : 'désactivée'} — un envoi manuel exige opérateur/admin.
                </p>
              </div>

              {!canOperate ? (
                <div className="rounded-xl border border-slate-600/40 bg-slate-900/60 px-4 py-3 text-xs text-slate-400 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  Consultation seule : l'envoi manuel via un connecteur exige un rôle opérateur ou administrateur.
                </div>
              ) : (
              <div className="hud-glass-card rounded-2xl p-5">
                <div className="flex items-center gap-2 text-cyan-300 font-hud text-xs uppercase tracking-wider mb-3">
                  <Send className="w-4 h-4" /> Envoi manuel contrôlé
                </div>
                {configuredConnectors.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    Aucun connecteur configuré. Renseignez les variables d'environnement sur le serveur puis redémarrez-le.
                  </p>
                ) : (
                  <form onSubmit={handleSendConnector} className="space-y-3">
                    <div className="grid md:grid-cols-3 gap-3">
                      <div>
                        <label className={labelClass} htmlFor="connector-target">Connecteur</label>
                        <select
                          id="connector-target"
                          value={effectiveConnectorId}
                          onChange={(e) => setConnectorId(e.target.value)}
                          className={inputClass}
                        >
                          {configuredConnectors.map((connector) => (
                            <option key={connector.id} value={connector.id}>
                              {connector.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="md:col-span-2">
                        <label className={labelClass} htmlFor="connector-message">Message (2000 caractères max.)</label>
                        <textarea
                          id="connector-message"
                          value={connectorMessage}
                          onChange={(e) => setConnectorMessage(e.target.value)}
                          maxLength={2000}
                          rows={2}
                          placeholder="Message à envoyer via le connecteur sélectionné"
                          className={inputClass}
                        />
                      </div>
                    </div>
                    <button
                      type="submit"
                      disabled={sendingConnector || !connectorMessage.trim() || !effectiveConnectorId}
                      className={btnPrimary}
                    >
                      {sendingConnector ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                      Envoyer
                    </button>
                    {connectorResult && (
                      <div
                        className={`rounded-lg border px-3 py-2 text-xs ${
                          connectorResult.ok
                            ? 'border-emerald-500/40 bg-emerald-950/35 text-emerald-200'
                            : 'border-red-500/40 bg-red-950/40 text-red-200'
                        }`}
                      >
                        {connectorResult.text}
                      </div>
                    )}
                  </form>
                )}
              </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};
