/**
 * Client de la plateforme d'agents JARVIS (`/api/v1/agents`).
 * Toutes les requêtes portent une clé API à rôle (admin/opérateur/lecteur),
 * fournie par l'utilisateur pour l'onglet courant uniquement (sessionStorage).
 * La clé d'application APK n'ouvre jamais ces routes (403 côté serveur).
 */

export type AgentStatus = 'draft' | 'validated' | 'active' | 'paused';
export type AgentAutonomy = 'manual' | 'idle' | 'scheduled';
export type AgentRole = 'admin' | 'operator' | 'viewer';

export interface AgentLimits {
  maxSteps: number;
  maxToolCalls: number;
  timeoutMs: number;
  maxDailyRuns: number;
  maxOutputChars: number;
}

export interface AgentStats {
  runs: number;
  successes: number;
  failures: number;
  lastRunAt: string | null;
  lastStatus: string | null;
}

export interface AgentRecord {
  id: string;
  name: string;
  slug: string;
  description: string;
  objective: string;
  instructions: string;
  status: AgentStatus;
  autonomy: AgentAutonomy;
  scheduleIntervalMinutes: number | null;
  scheduleTask: string;
  lastScheduledAt: string | null;
  nextScheduledAt: string | null;
  simulation: boolean;
  tools: string[];
  providerPreference: string;
  limits: AgentLimits;
  version: number;
  createdAt: string;
  updatedAt: string;
  validatedAt: string | null;
  stats: AgentStats;
}

export interface AgentToolInfo {
  id: string;
  label: string;
  description: string;
  permission: string;
  permissionAllowed: boolean;
  risk: 'read' | 'write' | 'destructive';
}

export interface AgentProviderInfo {
  id: string;
  label: string;
  kind: string;
  model: string;
  configured: boolean;
  requiresKey: boolean;
  anonymous: boolean;
  priority: number;
  missing: string[];
  coolingDown: boolean;
  cooldownRemainingMs: number;
  quotaNote: string;
  docs: string;
}

export interface AgentSchedulerInfo {
  success: boolean;
  enabled: boolean;
  running: boolean;
  tickMs: number;
  lastTickAt: string | null;
  pendingRuns: number;
  scheduled: Array<{
    id: string;
    name: string;
    status: AgentStatus;
    intervalMinutes: number | null;
    simulation: boolean;
    scheduleTask: string | null;
    lastScheduledAt: string | null;
    nextScheduledAt: string | null;
  }>;
}

export interface AgentConnectorInfo {
  id: string;
  label: string;
  configured: boolean;
  description: string;
  envVars: string[];
  missing: string[];
}

export interface AgentConnectorsPayload {
  success: boolean;
  count: number;
  configured: string[];
  notifyPermissionAllowed: boolean;
  connectors: AgentConnectorInfo[];
}

export interface AgentMemoryEntry {
  id: string;
  scope: 'shared' | 'agent';
  agentId: string | null;
  key: string;
  value: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  revision: number;
  lastRunId: string | null;
}

export interface AgentRunResult {
  success: boolean;
  simulation: boolean;
  reply: string;
  error?: string;
  toolsUsed: string[];
  durationMs: number;
  providerId?: string;
  model?: string;
}

export interface AgentRoleInfo {
  success: boolean;
  role: AgentRole | null;
  overview: string;
}

export interface AgentCreateInput {
  name: string;
  description?: string;
  objective: string;
  instructions?: string;
  tools?: string[];
  autonomy?: AgentAutonomy;
  scheduleIntervalMinutes?: number;
  scheduleTask?: string;
  simulation?: boolean;
  providerPreference?: string;
}

export class AgentsApiError extends Error {
  status: number;
  code: string;
  hint?: string;

  constructor(status: number, code: string, message: string, hint?: string) {
    super(message);
    this.name = 'AgentsApiError';
    this.status = status;
    this.code = code;
    this.hint = hint;
  }
}

interface AgentsRequestInit {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
}

export async function agentsRequest<T = any>(
  apiKey: string,
  path: string,
  init: AgentsRequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    'X-Jarvis-Key': apiKey,
    'X-Jarvis-Client': 'react-ui',
  };
  let body: string | undefined;
  if (init.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(init.body);
  }
  let res: Response;
  try {
    res = await fetch(path, { method: init.method || 'GET', headers, body });
  } catch {
    throw new AgentsApiError(0, 'network_error', 'Serveur JARVIS injoignable.');
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = typeof data?.error === 'string' ? data.error : `Erreur HTTP ${res.status}`;
    throw new AgentsApiError(res.status, String(data?.code || 'http_error'), message, data?.hint);
  }
  return data as T;
}

export function getAgentRole(apiKey: string): Promise<AgentRoleInfo> {
  return agentsRequest<AgentRoleInfo>(apiKey, '/api/v1/agents/_session/roles');
}

export async function fetchAgents(apiKey: string): Promise<AgentRecord[]> {
  const data = await agentsRequest<{ agents: AgentRecord[] }>(apiKey, '/api/v1/agents');
  return Array.isArray(data.agents) ? data.agents : [];
}

export async function createAgent(apiKey: string, input: AgentCreateInput): Promise<AgentRecord> {
  const data = await agentsRequest<{ agent: AgentRecord }>(apiKey, '/api/v1/agents', {
    method: 'POST',
    body: input,
  });
  return data.agent;
}

export function agentLifecycleAction(
  apiKey: string,
  id: string,
  action: 'validate' | 'activate' | 'pause'
): Promise<{ agent: AgentRecord }> {
  return agentsRequest<{ agent: AgentRecord }>(
    apiKey,
    `/api/v1/agents/${encodeURIComponent(id)}/${action}`,
    { method: 'POST', body: {} }
  );
}

export async function deleteAgent(apiKey: string, id: string): Promise<void> {
  await agentsRequest(apiKey, `/api/v1/agents/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function runAgent(
  apiKey: string,
  id: string,
  body: { task?: string; simulation?: boolean } = {}
): Promise<AgentRunResult> {
  return agentsRequest<AgentRunResult>(
    apiKey,
    `/api/v1/agents/${encodeURIComponent(id)}/run`,
    { method: 'POST', body }
  );
}

export function fetchAgentTools(apiKey: string): Promise<{ tools: AgentToolInfo[] }> {
  return agentsRequest(apiKey, '/api/v1/agents/tools');
}

export function fetchAgentProviders(
  apiKey: string
): Promise<{ providers: AgentProviderInfo[]; configured: string[]; networkAllowlist: string[] }> {
  return agentsRequest(apiKey, '/api/v1/agents/providers');
}

export function fetchAgentScheduler(apiKey: string): Promise<AgentSchedulerInfo> {
  return agentsRequest(apiKey, '/api/v1/agents/scheduler');
}

export function fetchAgentConnectors(apiKey: string): Promise<AgentConnectorsPayload> {
  return agentsRequest(apiKey, '/api/v1/agents/connectors');
}

export interface ConnectorSendResponse {
  success: boolean;
  ok?: boolean;
  connectorId?: string;
  status?: number;
  code?: string;
  error?: string;
}

export function sendConnectorMessage(
  apiKey: string,
  connectorId: string,
  message: string
): Promise<ConnectorSendResponse> {
  return agentsRequest(
    apiKey,
    `/api/v1/agents/connectors/${encodeURIComponent(connectorId)}/send`,
    { method: 'POST', body: { message } }
  );
}

export async function fetchAgentMemory(
  apiKey: string,
  filters: { scope?: 'all' | 'shared' | 'agent'; agentId?: string; q?: string; tag?: string; limit?: number } = {}
): Promise<{ entries: AgentMemoryEntry[]; count: number }> {
  const params = new URLSearchParams();
  if (filters.scope && filters.scope !== 'all') params.set('scope', filters.scope);
  if (filters.agentId) params.set('agentId', filters.agentId);
  if (filters.q) params.set('q', filters.q);
  if (filters.tag) params.set('tag', filters.tag);
  params.set('limit', String(filters.limit || 100));
  return agentsRequest(apiKey, `/api/v1/agents/memory?${params.toString()}`);
}

export function saveAgentMemory(
  apiKey: string,
  input: { key: string; value: string; tags?: string[]; scope: 'shared' | 'agent'; agentId?: string }
): Promise<{ entry: AgentMemoryEntry; action: 'created' | 'updated' }> {
  return agentsRequest(apiKey, '/api/v1/agents/memory', { method: 'POST', body: input });
}

export async function deleteAgentMemory(apiKey: string, id: string): Promise<void> {
  await agentsRequest(apiKey, `/api/v1/agents/memory/${encodeURIComponent(id)}`, { method: 'DELETE' });
}
