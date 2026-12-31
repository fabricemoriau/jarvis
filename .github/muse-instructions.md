# JARVIS — instructions pour Copilot

Tu travailles sur **JARVIS**, serveur personnel auto-hébergé (Debian) + console React + application Android (Compose). Réponds en français, ton sec et précis, sans emoji.

## Stack

- Serveur : monolithe TypeScript/Express `server.ts` (~28 k lignes) + modules `server-platform/` (agents, mémoire, connecteurs, webhooks, outils, garde réseau, auth application). Bundle déployé : `server.full.cjs` (esbuild, `node scripts/build-server.mjs` puis copier `dist-server/server.full.cjs`).
- Console web : React + Vite + TypeScript (`src/`), module Agents dans `src/components/modules/AgentsModule.tsx`, client `src/services/agentsApi.ts`.
- Android : Kotlin/Compose (`android-app/`). `MainActivity.kt` est énorme ; l'état du tableau de bord vit dans la classe `JarvisHudState` (propriétés déléguées), les écrans autonomes sont dans `DocumentsUi.kt`, `DocumentsScreen.kt`, `BotsUi.kt`. **Ne jamais réintroduire de la logique lourde dans la méthode Compose géante** : ART rejette les méthodes trop grosses (`VerifyError`, vécu en 637/638).

## Commandes de vérification

- Tests serveur : `node scripts/run-tests.mjs` (63 tests, doivent rester verts).
- Build serveur : `node scripts/build-server.mjs`.
- Console : `node node_modules\vite\bin\vite.js build`.
- TypeScript : `node node_modules\typescript\bin\tsc --noEmit` — ~90 erreurs **préexistantes** dans `server.ts` ; ne jamais en ajouter.
- Android : `gradle.bat -p android-app assembleDebug --offline` (JDK 21). Version dans `android-app/app/build.gradle.kts`.
- Déploiement Debian : uniquement avec accord explicite du propriétaire, toujours sauvegarder `server.full.cjs` avant remplacement, redémarrer `jarvis.service` (utilisateur systemd) et vérifier `/api/v1/health`.

## Règles de sécurité (non négociables)

- **Aucun secret dans le dépôt** : `.env` ignoré, clés uniquement par variables d'environnement. La clé d'application APK (`JARVIS_APP_KEY`) est embarquée au build via `BuildConfig`, jamais affichée. Ne jamais committer `.gradle/`, `dist-server/`, `data/`, ni de fichiers temporaires.
- Les **agents/bots n'obtiennent jamais de permissions par eux-mêmes** : ils utilisent les permissions JARVIS existantes, listes blanches d'outils et de domaines, mode **simulation par défaut**, quarantaine des sorties IA, confirmation explicite des actions destructives, journalisation sans secret.
- `emails.delete` reste **désactivé** ; aucun test de suppression Gmail sans demande explicite.
- Portail APK : le réseau hors loopback exige la clé d'application (ou un lien de contenu signé HMAC courte durée) ; la clé app n'accède jamais aux routes `/api/v1/agents*` (403).

## État actuel (fin 2026)

- Portail « APK seule » déployé (prod Debian), console React « Agents » livrée, mémoire structurée, webhooks signés, connecteurs sortants.
- Android 642 : documents du téléphone via SAF (sauvegarde serveur général/individuel, suppressions confirmées, visionneuse plein écran), vidéo plein écran immersive, **rapports de bots détaillables avec liens sources ouvrables** (liens structurés serveur + extraction de repli, boutons d'ouverture directe dans les cartes).
- Prod Debian : bots `Zou`/`roger` en `idle`, aucun connecteur configuré, `dist/` React prod non mis à jour (à traiter).

## Points d'amélioration souhaités — tes propositions sont attendues

1. **Réconcilier l'historique Git** : le `main` local a divergé (3 commits locaux / 5 distants) et un ancien commit local contient un secret GCP dans `.gradle/` — proposer une réécriture sûre (sans republier le secret) puis une fusion propre. La branche `sauvegarde-20261230-clean` (basée sur `origin/main`) est la référence publiée.
2. **Découper `server.ts`** en modules `server-platform/` supplémentaires par domaine (bots, documents, média, coffre), sans changer les routes ni le format des réponses.
3. **Réduire les ~90 erreurs TypeScript** préexistantes, fichier par fichier.
4. **Alléger encore l'écran Android** : sortir les onglets restés dans `JarvisHudState.Render()` vers des fichiers dédiés (même patron que `BotsUi.kt`/`DocumentsUi.kt`).
5. **Bots** : accusés de lecture par rapport, digest quotidien des rapports non lus, liens sources garantis même quand l'IA reformule (déjà structurés côté serveur — vérifier les cas limites).
6. **Qualité** : tests manquants sur les routes bots/documents du monolithe, CI GitHub Actions (tests + build serveur + build Android si possible).

Pour chaque proposition : décris le changement, le risque, et comment le vérifier (tests/commandes). Ouvre des issues séparées par thème plutôt qu'un fourre-tout. Ne merge rien toi-même sans relecture du propriétaire.
