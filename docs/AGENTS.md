# Plateforme d'agents JARVIS (`/api/v1/agents`)

État au 28/12/2026 — phases 0 à 6 du plan (socle, rôles, orchestrateur, fournisseurs gratuits, outil HTTP contrôlé, webhooks signés, planificateur), connecteurs sortants (webhook, Telegram, Discord, Matrix) et mémoire structurée des agents.
Les interfaces React/Android et les connecteurs entrants e-mail/REST/MCP restent à venir.

## Modules

| Fichier | Rôle |
|---|---|
| `server-platform/atomic-store.ts` | Écriture JSON atomique (fichier temporaire + renommage, 0600), quarantaine des fichiers corrompus, masquage des secrets. |
| `server-platform/net-guard.ts` | Requêtes sortantes contrôlées : liste blanche de domaines, refus des adresses privées/locales (DNS et redirections revérifiés), délai, taille maximale, types texte/JSON uniquement. |
| `server-platform/ai-providers.ts` | Routeur de fournisseurs gratuits : Ollama local (si activé), Gemini, Pollinations anonyme, OpenRouter/Groq/Mistral/Hugging Face par clé. Bascule automatique, refroidissement après quota, clés jamais journalisées. |
| `server-platform/tools.ts` | Outils en lecture seule : `notes_list`, `memory_search`, `agenda_next`, `routines_list` ; `http_fetch` limité par `AGENT_HTTP_ALLOWLIST`. |
| `server-platform/agents.ts` | Modèle d'agent, cycle de vie, orchestration (boucle JSON outil/réponse), simulation, limites, journal, échéances planifiées et audit. |
| `server-platform/webhooks.ts` | Signature HMAC-SHA256 des webhooks entrants : horodatage borné, comparaison à temps constant, anti-rejeu, secrets uniquement en variables d'environnement. |
| `server-platform/scheduler.ts` | Planificateur borné des agents `scheduled` : une exécution par échéance, sans double déclenchement ; ne touche jamais aux bots historiques. |
| `server-platform/connectors.ts` | Connecteurs sortants (webhook JSON signé, Telegram, Discord, Matrix) configurés par variables d'environnement, et outil d'agent `notify`. |
| `server-platform/agent-memory.ts` | Mémoire structurée des agents (`agent-memory.json`) : fiches clé/valeur/tags, portées partagée/personnelle, masquage des secrets, outils `memory_lookup` et `memory_save`. |
| `server-platform/agent-routes.ts` | Routes REST `/api/v1/agents/*` (dont webhook signé, connecteurs, mémoire structurée et statut du planificateur) et contrôle des rôles. |
| `server-platform/app-auth.ts` | Portail d'accès « APK uniquement » : rôles par clés API, clé d'application `JARVIS_APP_KEY`, refus du réseau hors boucle locale sans clé (`JARVIS_APP_GATE`), liens de contenu signés HMAC à durée limitée. |

## Cycle de vie

`draft` → `validate` → `validated` → `activate` → `active` → `pause` → `paused` (→ `validate`).

- Toute modification matérielle (objectif, consignes, outils, limites, fournisseur, simulation, autonomie) repasse l'agent en `draft` : revalidation obligatoire.
- Un agent `draft`, même en simulation, ne s'exécute pas.
- Hors simulation, seul un agent `active` peut agir.
- La simulation est le mode par défaut à la création : aucun outil n'est réellement exécuté.

## Garde-fous

- **Rôles** : `JARVIS_API_KEY` (administrateur, seul à pouvoir supprimer), `JARVIS_OPERATOR_KEY` (créer, modifier, valider, activer, exécuter), `JARVIS_VIEWER_KEY` (lecture). Sans aucune clé, comportement LAN historique (administrateur local). Les trois clés se configurent uniquement par variables d'environnement. `JARVIS_AUTH_SCOPE=agents` limite l'exigence de clé aux routes `/api/v1/agents` (hors webhooks HMAC) pour ne pas couper les clients Android/React historiques ; `all` (défaut) protège toutes les routes `/api/*`.
- **Permissions** : chaque outil exige une autorisation globale JARVIS (`notes.read`, `learning.read`, `agenda.read`, `routines.read`, `agents.network`, `connectors.notify`, `agents.memory.read`, `agents.memory.write`). `connectors.notify` et `agents.memory.write` sont désactivées par défaut : aucune notification sortante ni écriture de mémoire structurée tant qu'elles ne sont pas activées explicitement. Un agent ne possède aucune permission propre et aucune route ne permet de modifier ses autorisations autrement que par la route globale `/api/v1/permissions`.
- **Boucle d'exécution** : le modèle doit répondre par un JSON strict (`tool` ou `final`). Outil hors liste, permission refusée, arguments invalides ou appel identique répété : refus consigné dans le journal, sans exécution. Deux sorties invalides → arrêt (`invalid_model_output`).
- **Sorties non fiables** : toute observation d'outil est encadrée comme non fiable et bornée ; les balises actives des réponses finales sont neutralisées.
- **Limites** : `maxSteps` (1–12), `maxToolCalls` (0–8), `timeoutMs` (5–180 s, défaut 90 s), `maxDailyRuns` (1–500), `maxOutputChars` (300–20 000). Verrou anti-exécution concurrente par agent.
- **Audit** : chaque création, modification, transition et exécution produit une entrée `audit.json` via `auditLog` (sans secret).

## Routes

| Méthode | Route | Rôle minimal |
|---|---|---|
| GET | `/api/v1/agents` | lecteur |
| POST | `/api/v1/agents` | opérateur |
| GET | `/api/v1/agents/:id` | lecteur |
| PATCH | `/api/v1/agents/:id` | opérateur |
| DELETE | `/api/v1/agents/:id` | administrateur |
| POST | `/api/v1/agents/:id/validate` | opérateur |
| POST | `/api/v1/agents/:id/activate` | opérateur |
| POST | `/api/v1/agents/:id/pause` | opérateur |
| POST | `/api/v1/agents/:id/run` | opérateur |
| GET | `/api/v1/agents/:id/runs` | lecteur |
| GET | `/api/v1/agents/tools` | lecteur |
| GET | `/api/v1/agents/providers` | lecteur |
| GET | `/api/v1/agents/scheduler` | lecteur |
| GET | `/api/v1/agents/connectors` | lecteur (état configuré, sans secret) |
| POST | `/api/v1/agents/connectors/:id/send` | opérateur (envoi manuel `{ "message": "…" }`) |
| GET | `/api/v1/agents/memory` | lecteur (permission `agents.memory.read` requise) |
| POST | `/api/v1/agents/memory` | opérateur (permission `agents.memory.write` requise) |
| DELETE | `/api/v1/agents/memory/:id` | opérateur (permission `agents.memory.write` requise) |
| GET | `/api/v1/agents/:id/webhook` | lecteur (statut, sans secret) |
| POST | `/api/v1/agents/webhooks/:id` | signature HMAC (pas de clé API) |

Corps de `POST /run` : `{ "task": "…", "simulation": true|false }` (`simulation` facultatif, sinon valeur de l'agent).

## Webhooks signés (phase 5)

Un webhook entrant déclenche un agent **sans clé API JARVIS**, à condition d'être signé :

- **Secret** (jamais stocké sur disque, jamais renvoyé) : `AGENT_WEBHOOK_SECRET_<ID>` (ex. `AGENT_WEBHOOK_SECRET_AG_VEILLE_NOTES` pour `ag_veille-notes`), sinon `AGENT_WEBHOOK_SECRET` global. 16 caractères minimum, sinon webhook désactivé (`503 webhook_disabled`).
- **En-têtes** : `X-Jarvis-Timestamp` (secondes Unix) et `X-Jarvis-Signature: sha256=<hex>`.
- **Contenu signé** : `<timestamp>.<agentId>.<corps brut>` en HMAC-SHA256.
- **Contrôles** : horodatage dans la fenêtre `AGENT_WEBHOOK_TOLERANCE_SECONDS` (30–900 s, défaut 300), signature à temps constant, anti-rejeu (même signature refusée : `409 replay_detected`), corps brut requis (capturé dans `server.ts`, 256 Ko max). Tout refus est audité (`agent.webhook`, résultat `denied`, sans secret).
- **Mode** : le webhook ne peut jamais imposer le mode réel ; l'agent garde `simulation` tel que configuré. Un agent en simulation validé répond en simulation ; un agent réel doit être `active`.
- **Corps** : `{ "task": "…" }` (3 caractères minimum). Réponse synchrone avec le compte rendu, journalisée avec `trigger=webhook`, `actor=webhook`.

Exemple de signature (Node) :

```js
const ts = String(Math.floor(Date.now() / 1000));
const sig = crypto.createHmac('sha256', process.env.AGENT_WEBHOOK_SECRET)
  .update(`${ts}.${agentId}.${rawBody}`, 'utf8').digest('hex');
// En-têtes : X-Jarvis-Timestamp: ts, X-Jarvis-Signature: `sha256=${sig}`
```

## Planificateur (phase 6)

- Un agent ne peut être planifié que s'il est `active`, `autonomy: "scheduled"` et `scheduleIntervalMinutes` entre 5 et 10 080 (7 jours).
- `scheduleTask` (facultatif, 1 000 caractères max) définit la tâche récurrente ; par défaut l'objectif de l'agent est utilisé.
- À l'activation, `nextScheduledAt` est fixé à maintenant + intervalle (pas de déclenchement immédiat). La pause et toute modification matérielle l'annulent ; une pause exige revalidation puis réactivation.
- Toutes les `AGENT_SCHEDULER_TICK_MS` (5–300 s, défaut 30 s ; `AGENT_SCHEDULER_ENABLED=0` pour désactiver), les échéances atteintes sont réservées puis exécutées avec `trigger=schedule`, `actor=scheduler`. L'échéance est avancée avant l'exécution : aucun double déclenchement.
- La simulation reste respectée et le quota quotidien réel (`maxDailyRuns`) s'applique ; un refus (ex. quota) est audité (`agent.schedule`, résultats `denied`/`failure`).
- Les bots historiques (`jarvis-bots.json`, routes `/api/v1/bots/*`) ne sont ni lus ni modifiés par ce planificateur.

## Connecteurs sortants

Configuration uniquement par variables d'environnement ; aucun secret n'est stocké sur disque, renvoyé par l'API ou écrit dans l'audit.

| Connecteur | Variables | Notes |
|---|---|---|
| `webhook` | `AGENT_CONNECTOR_WEBHOOK_URL`, `AGENT_CONNECTOR_ALLOWLIST`, `AGENT_CONNECTOR_WEBHOOK_SECRET` (facultatif, 16 caractères min) | URL `https://` uniquement, hôte présent dans la liste blanche ; POST JSON `agent.notify` ; signature HMAC `X-Jarvis-Timestamp` / `X-Jarvis-Signature` sur `<timestamp>.<corps>` ; aucune redirection suivie. |
| `telegram` | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Bot API `sendMessage`, un unique salon destinataire (identifiant numérique ou `@salon`), aperçu de liens désactivé. |
| `discord` | `DISCORD_WEBHOOK_URL` | Hôte `discord.com`/`discordapp.com` et chemin `/api/webhooks/` exigés ; mentions de masse désactivées. |
| `matrix` | `MATRIX_HOMESERVER_URL`, `MATRIX_ACCESS_TOKEN`, `MATRIX_ROOM_ID` | `PUT /_matrix/client/v3/rooms/<id>/send/m.room.message/<txn>` ; salon `!id:serveur` ou `#alias:serveur`. |

- Outil d'agent `notify` (permission `connectors.notify`, risque `write`, message 2000 caractères max) : en simulation aucun envoi ; en réel, l'agent doit être `active` et la permission activée. Chaque envoi ou échec est audité (`agent.notify`).
- `POST /api/v1/agents/connectors/:id/send` permet un envoi manuel contrôlé (opérateur/admin) et suit les mêmes contrôles. Messages d'erreur génériques : jetons, URL et en-têtes ne sont jamais renvoyés.
- Les connecteurs entrants e-mail/REST/MCP restent à implémenter ; les webhooks signés (phase 5) couvrent déjà l'entrée HTTP.

## Mémoire structurée des agents

Stockée dans `data/agent-memory.json` (écriture atomique 0600), distincte de la zone d'apprentissage historique (`data/learning.json`, lue par l'outil `memory_search`).

- **Fiche** : `id`, `scope` (`shared` ou `agent`), `agentId` (si personnelle), `key` unique par portée/agent (80 caractères max), `value` (2 000 caractères max), `tags` (8 max, 32 caractères, accents acceptés), dates, révision, auteur et dernier `runId`.
- **Portées** : une fiche `shared` est lue par tous les agents ; une fiche `agent` n'est lisible que par son agent propriétaire (plus partagée). Un agent qui écrit ne peut créer que des fiches personnelles à son propre identifiant : il ne peut ni écrire ni lire les fiches d'un autre agent.
- **Secrets** : les valeurs sont passées par `redactSecrets` (variables d'environnement sensibles connues et motifs de jetons usuels) avant tout enregistrement. L'audit ne contient jamais la valeur.
- **Outils** : `memory_lookup` (permission `agents.memory.read`, vraie par défaut, risque `read`) et `memory_save` (permission `agents.memory.write`, fausse par défaut, risque `write`). En simulation, aucune écriture n'est exécutée.
- **API** : `GET /api/v1/agents/memory?scope=all|shared|agent&agentId=…&q=…&tag=…&limit=…` ; `POST` avec `{ key, value, tags?, scope?: "shared"|"agent", agentId? }` (201 création, 200 mise à jour ; `agentId` doit exister pour une fiche personnelle) ; `DELETE /api/v1/agents/memory/:id`. Chaque création, mise à jour et suppression produit une entrée d'audit `agent.memory` (sans valeur ni secret).
- **Limites** : 2 000 fiches au total (refus `409 memory_limit_reached`), 8 tags maximum, clés `[A-Za-z0-9_.:-]` de 80 caractères maximum. `/api/v1/permissions/reset` remet `agents.memory.write` à faux sans effacer les fiches.

## Fournisseurs gratuits

Ordre par défaut : Ollama local (`AGENT_OLLAMA_ENABLED=1`, désactivé par défaut) → Gemini (`GEMINI_API_KEY`, palier gratuit) → Pollinations anonyme (`openai-fast`, 1 nouvelle réponse toutes les 45 s par réseau) → OpenRouter, Groq, Mistral, Hugging Face (clé + modèle via variables d'environnement).

Limites connues :

- Pollinations anonyme impose 45 s entre deux réponses : un agent multi-tours avec outil peut dépasser le délai par défaut ; un agent qui répond en un tour fonctionne.
- Gemini a pris ~26 s par passage mesuré sur le Debian prod (2 vCPU, 454 Mo).
- Ollama sature sur ce matériel ; il est ignoré 5 min après un échec.
- Les conditions et quotas des fournisseurs gratuits évoluent : à vérifier avant activation. Aucune clé n'est stockée dans le dépôt.

## Accès APK uniquement (`JARVIS_APP_KEY`, `JARVIS_APP_GATE`)

Objectif : le téléphone se connecte sans mot de passe saisi, avec une clé d'application embarquée dans l'APK, tandis que le serveur refuse les autres clients du réseau.

- **Clé d'application** : `JARVIS_APP_KEY` (32 octets aléatoires conseillés, 16 caractères minimum) est distincte des clés API à rôles. L'APK la lit au build (`-PJARVIS_APP_KEY`, `-PJARVIS_API_KEY`, `.env` du dépôt ou variable d'environnement) et l'envoie dans `X-Jarvis-Key`.
- **Portail** : avec `JARVIS_APP_GATE=1`, toute requête `/api/*` venant du réseau (hors boucle locale) sans clé API valide, sans clé d'application ou sans lien signé valide est refusée (`401 app_required`). La boucle locale garde l'interface web du PC serveur ; `/api/v1`, `/api/v1/health`, `/api/health`, `/api/v1/endpoints` et les webhooks signés restent publics.
- **Agents** : la clé d'application n'ouvre jamais `/api/v1/agents/*` (`403 forbidden`) ; ces routes gardent les rôles administrateur/opérateur/lecteur.
- **Liens de contenu signés** : les URL de contenu (vidéos, photos, coffre, documents) renvoyées à l'APK sont signées HMAC-SHA256 (`exp` + `sig`, durée `JARVIS_APP_LINK_TTL_SEC`, 3600 s par défaut, 60 à 86400 s). Elles ne fonctionnent qu'en `GET`/`HEAD` sur une liste blanche de chemins de contenu et n'exposent pas la clé dans l'URL. `GET /api/v1/documents/:id/open-link` fournit le lien signé d'un document ; `/api/v1/vault/items/:id/play` signe sa source vidéo.
- **Limites** : une clé embarquée dans un APK reste extractible (protection de niveau filtrage, pas authentification forte). En HTTP local, le trafic n'est pas chiffré ; passer en HTTPS/Tailscale pour un usage hors du domicile. La boucle locale est supposée non proxifiée (aucun reverse proxy sur le même hôte).

## Console React (onglet Agents)

L'interface web React (`src/components/modules/AgentsModule.tsx`, client `src/services/agentsApi.ts`) expose un onglet **Agents** :

- **Déverrouillage** : saisie d'une clé API à rôle (`admin`, `operator` ou `viewer`), conservée uniquement dans `sessionStorage` de l'onglet courant et effacée par « Verrouiller ». La clé d'application APK n'ouvre pas cette console (`403`).
- **Agents** : liste, création de brouillon (objectif, consignes, outils autorisés, autonomie `manual`/`idle`/`scheduled`, intervalle, fournisseur, simulation cochée par défaut), validation, activation (avec confirmation si l'agent est en mode réel), pause, revalidation, test en simulation, exécution et suppression (rôle administrateur).
- **Mémoire** : ajout/mise à jour de fiches partagées ou personnelles, filtre local, suppression ; les erreurs d'autorisation (`agents.memory.read`/`write`) sont affichées sans contournement.
- **Fournisseurs & outils** : état configuré/refroidissement, quotas, variables manquantes, risque et autorisation de chaque outil.
- **Connecteurs & planificateur** : état du planificateur, agents planifiés à venir, connecteurs configurés et envoi manuel contrôlé (opérateur/admin).
- **Déploiement** : le serveur local sert la console via Vite ; en production, `npm run build` produit `dist/` à copier sur le serveur avec `server.full.cjs`.

## Build et tests

```bash
npm run build:server   # → dist-server/server.full.cjs (esbuild, vite externe, node20)
npm test               # compile tests/**/*.test.ts puis node --test (zéro dépendance ajoutée)
```

Les tests couvrent l'écriture atomique, le masquage des secrets, les fournisseurs gratuits, la garde réseau, le moteur d'agents, les rôles, les webhooks signés, le planificateur, les connecteurs sortants, la mémoire structurée et le portail d'accès APK (63 tests au 29/12/2026).

`JARVIS_STATE_DIR` vaut `<dossier du bundle>/data` : `agents.json`, `agent-runs.json`, `agent-memory.json`, `audit.json`, `permissions.json`.
