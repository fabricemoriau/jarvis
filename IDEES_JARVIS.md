# JARVIS-2 — état réel et prochaines étapes

Constat matériel : Ryzen 5 3550H, 7,4 Go de RAM, GTX 1050 3 Go → aucune inférence locale
utile. L'intelligence vient d'une **architecture vérifiable**, pas de la taille d'un modèle.

## Livré le 11/11/2026

### 1. Boucle cognitive `POST /api/v1/think`

Enchaînement réel, chaque étape étant tracée avec son statut et sa durée :

1. **Analyse** — classement déterministe de la demande (calcul, conversion, calendrier,
   heure, météo, devises, traduction, actualités, question factuelle, demande explicative).
2. **Compétence réelle** — calcul, conversion, calendrier, heure, météo (wttr.in), devises
   (frankfurter.dev), traduction, actualités (RSS). Aucune IA, source identifiable.
3. **Mémoire locale** — rappel BM25 des faits retenus par l'utilisateur. Une question
   personnelle (« mon chat », « ma voiture »…) peut être répondue sans IA, avec la date du
   souvenir et la mention explicite de ce qui manque.
4. **Recherche web** — DuckDuckGo / Brave / Bing / Google, avec réponse directe ou phrase
   extraite telle quelle. Les sources sont collectées même quand la synthèse est demandée.
5. **Synthèse IA cloud** — uniquement si aucune réponse n'existe, ou si la question est
   explicative (« explique », « pourquoi », « compare »…). Gemini reçoit les extraits réels
   déjà obtenus et doit citer ses sources.
6. **Vérification** — contrôles explicites : réponse non vide, source identifiable, URL
   valides, résultat calculé présent, sources de grounding, longueur utile, recoupement
   phrase par phrase, nombres présents dans les extraits. Score de confiance calculé à
   partir de ces preuves, jamais inventé.

Réponse : `reply`, `steps`, `checks`, `crossCheck`, `sources`, `confidence`,
`confidenceLabel`, `verified`, `refused`, `caution`, `modelUsed`, `durationMs`.

### 2. Recoupement indépendant des synthèses

Trois contrôles mesurables s'ajoutent au simple comptage de sources :

- **Recouvrement lexical global** : part des mots significatifs de la réponse présents dans
  les extraits réellement obtenus (seuil 12 % sans grounding).
- **Recoupement phrase par phrase** : chaque phrase longue doit partager au moins 15 % de
  ses mots significatifs avec les extraits ; il faut 60 % de phrases étayées.
- **Nombres inventés** : tout nombre affirmé doit exister dans les extraits ou dans la
  question. Un nombre absent plafonne la confiance à 0,40 et bloque la vérification.

Exemple réel (photosynthèse, 11/11/2026) : `overlap` 0,523 ; 3 phrases sur 4 étayées ;
0 nombre inventé ; confiance 0,55, `verified: true`. La phrase non étayée est citée dans le
détail du contrôle, pas masquée.

### 3. Mémoire structurée, corrections et rappel BM25

La zone d'apprentissage (`data/learning.json`) sert de mémoire : chaque entrée est datée,
typée (`fait`, `préférence`, `procédure`), sourcée et versionnée.

- Rappel inchangé côté routes : `POST /api/v1/learning/recall { "query": "…" }` et
  `GET /api/v1/learning?query=…` ; seuil personnel 0,28 et au moins un mot significatif partagé.
- Champs ajoutés : `updatedAt`, `revision`, `polarity` (`positive` / `negative`),
  `supersedes` (les 5 formulations remplacées, pour la traçabilité).
- `POST /api/v1/learning` applique désormais **ADD / UPDATE / NOOP** : doublon exact ignoré,
  valeur contredite remplacée, sinon ajout. La réponse expose `action`, `replaced` et
  `contradiction`.
- `PATCH /api/v1/learning/:id` corrige une connaissance sans changer son identifiant
  (`revision + 1`) et absorbe les entrées qu'elle contredit.
- Détection volontairement conservatrice : même forme de fait (« X s'appelle Y »,
  « j'habite à Z », mesure) avec valeur différente, ou négation inversée sur le même objet.
  « ma voiture est rouge » et « ma voiture est rapide » restent deux faits compatibles.
- Rappel : score BM25 + couverture, puis **fraîcheur** (au maximum 15 % du score). Une entrée
  contredite par un ancien format est signalée, jamais affirmée : JARVIS répond qu'il ne peut
  pas trancher, confiance 0,45, `verified: false`.
- Le fichier est lu en tolérant un BOM UTF-8 (défaut réel trouvé et corrigé pendant les tests).

Matrice réelle du 11/11/2026 (11 écritures) :

| Écriture | Résultat | Comportement vérifié |
|---|---|---|
| « mon chat s'appelle Orion » ×2 | `added` puis `unchanged` | aucun doublon, compteur stable |
| « mon chat s'appelle Luna » | `updated` | Orion remplacé, `revision: 2` |
| « j'aime le thé » puis « je n'aime plus le thé » | `updated` | négation détectée, pas deux faits vrais |
| « j'aime le café » | `added` | sujet différent, aucune fusion abusive |
| « ma voiture est rouge » / « … rapide » | `added` ×2 | attributs compatibles conservés |
| « j'habite à Paris » puis « … Lyon » | `updated` | même sujet, nouvelle valeur |
| « je veux plus de sucre » | `added` | « plus » sans « ne » = positif, pas une négation |

Rappel réel : « mon adresse est-elle à Lyon ? » → souvenir daté « j'habite a Lyon »,
score 0,40, confiance 0,85, et mention honnête « Elle ne mentionne pas : adresse. ».

La route vocale `POST /api/v1/command` consulte aussi la mémoire avant le web : sur le
téléphone, « mon chat se nomme qui ? » répond
`[mémoire locale (data/learning.json)] D'après ma mémoire (fait retenu le 11/11/2026) :
« mon chat se nomme Luna »`. Sans ce branchement, la question partait sur Brave Search alors
que le fait était déjà mémorisé.

Test de contradiction héritée (deux entrées opposées injectées dans le fichier) :
réponse « Je ne peux pas trancher… », confiance 0,45, `verified: false`, contrôle
« Aucune contradiction active » en échec et une leçon réellement écrite.

### 4. Refus explicite

Si le modèle répond « je ne sais pas » (information privée, absence de source), JARVIS :

- marque `refused: true` ;
- remet `confidence` à 0 (aucun fait affirmé) ;
- vide la liste `sources` pour ne pas suggérer un appui inexistant ;
- conserve `verified: true`, car l'honnêteté est vérifiée même sans réponse factuelle.

### 5. Journal, leçons et mesure

- `data/think-journal.jsonl` : une ligne par exécution (route, confiance, sources, durée,
  `crossCheck`).
- `GET /api/v1/think/journal?limit=50`
- `GET /api/v1/think/stats` : total, vérifiées, à revoir, leçons, confiance moyenne, durée
  moyenne, routes.
- `data/think-lessons.jsonl` : chaque exécution non vérifiée, avec les contrôles en échec et
  les notes. Sert à corriger ; ne sert jamais à affirmer un succès.
- `GET /api/v1/think/lessons?limit=50` : compte et répartition par contrôle en échec.
- **Réinjection réelle (Reflexion)** : avant chaque synthèse, les 3 leçons les plus proches
  de la question (recouvrement ≥ 0,25 et au moins 2 mots communs, pondérées par la fraîcheur)
  sont ajoutées au prompt avec leurs contrôles en échec. Le nombre utilisé est exposé dans
  `lessonsUsed`, dans le journal et dans `GET /api/v1/think/stats` (`averageLessonsUsed`).
  Mesure réelle : question « explique la photosynthèse… » → `lessonsUsed: 1`, étape
  « Leçons passées » à `ok`.
- `data/think-benchmark.json` : 30 questions étiquetées avec la route attendue et un contenu
  minimal (`mustContain`) quand il est vérifiable.
- `GET /api/v1/think/benchmark` : liste éditable.
- `POST /api/v1/think/benchmark { "limit": 30, "concurrency": 3 }` : exécution réelle.

### 6. Résultats mesurés le 11/11/2026

- Benchmark complet après la Vague 1 (mémoire + leçons) : **30/30** routes + contenu attendu,
  **durée murale 1,75 s puis 1,87 s** selon les passages, concurrence 3 (`tsc --noEmit` :
  0 erreur).
- Mémoire : 11 écritures testées sans faux doublon ni fusion abusive ; correction
  Paris → Lyon et Orion → Luna vérifiées ; négation du thé correctement fusionnée.
- Leçons : 1 leçon réellement réinjectée sur la question photosynthèse.
- Téléphone (Xiaomi 14T Pro, intent + logcat) : écriture « retiens que mon chat se nomme
  Orion » → `C'est retenu`, puis « … Luna » → `C'est mis à jour … J'ai remplacé Orion`.
  Question « mon chat se nomme qui ? » → réponse mémoire locale, sans web.
- Calculs / conversions / calendrier / heure : 1–40 ms, confiance 0,97–0,99.
- Devises / météo / actualités : 77–525 ms, confiance 0,78–0,90.
- Recherche factuelle : 0,55–3,0 s, confiance 0,70–0,80.
- Test de non-vérification : recherche web désactivée → confiance 0,32, `verified: false`,
  `caution` explicite, et une leçon réellement écrite dans `data/think-lessons.jsonl`.

Limite honnête : le benchmark vérifie la route, la présence de sources, le seuil de confiance
et un fragment de contenu ; il ne prouve pas la vérité de chaque phrase. Le recoupement
lexical réduit les inventions, il ne les élimine pas.

### 7. Vague 2 livrée le 11/11/2026 (décomposition, polarité, CoVe, budgets)

- **Décomposition déterministe** : une demande explicative devient 2–3 requêtes
  complémentaires, sans appel IA supplémentaire. Sur les 10 questions pièges, **10/10** ont
  produit 3 sous-questions et des sources. Exemples réels : « moteur électrique définition /
  fonctionnement / exemples » ; « TCP caractéristiques / UDP caractéristiques ».
- **Budgets de temps** : recherche plafonnée à **7 s** (moteurs non tentés consignés),
  synthèse IA à **20 s** (12 s par tentative), CoVe à **10 s**. C'est ce qui supprime les
  attentes de plusieurs minutes observées avant la Vague 2 (une question avait pris **256,6 s**).
- **Polarité** : contrôle phrase par phrase contre l'extrait le plus proche, avec un seuil
  conservateur (4 mots significatifs communs et ≥ 25 % de recouvrement). Vérifié par
  `POST /api/v1/think/audit` : une phrase niée face à un extrait affirmatif est signalée ; la
  même phrase sans négation ne l'est pas. En exécution réelle, 2 phrases de la réponse
  « virus / bactérie » ont été signalées → confiance plafonnée à 0,45. Ces signalements n'ont
  pas été arbitrés à la main : ils restent des alertes, pas des preuves.
- **Vérification ciblée (CoVe)** : second passage uniquement si `route === 'ai'`, demande
  explicative, pas de refus, confiance < 0,60 et extraits locaux disponibles. Plafonds :
  **0,35** si contradiction, **0,50** si majorité d'affirmations non étayées. Le déclenchement
  a été observé une fois ; le fournisseur a répondu **429 / 503 / 404** selon le modèle, donc
  **aucun verdict CoVe n'a pu être validé**. Le chemin d'échec est tracé et ne bonifie jamais
  la confiance.
- **Moteur Wikipédia + filtre de pertinence** : l'API officielle Wikipédia sert de source
  fiable pour les questions encyclopédiques, avant Bing/Google. Un résultat n'est retenu que
  s'il partage deux mots-clés réels avec la requête, **ou si son titre est lui-même le sujet**
  (« Virus », « Bactérie », « Canberra »). Les mots d'angle ajoutés par la décomposition
  (« causes », « définition », « différence ») et les termes relationnels (« prix », « cours »)
  ne comptent pas comme preuves de pertinence. Les pages génériques renvoyées par des moteurs
  dégradés sont écartées plutôt que citées. Effet mesuré : « capitale de l'Australie » →
  Canberra ; « qui est Victor Hugo » → page Victor Hugo ; « prix du bitcoin » → plus aucune
  page carburant ; « virus / bactérie » → **Virus, Bactérie** en tête (« Resident Evil »,
  qui mentionne les deux mots, est relégué) ; « feuilles en automne » → « Sénescence
  automnale ». Le tri reste celui de chaque sous-question : un reclassement global sur la
  demande d'origine a été essayé puis retiré, car il remontait une page de paronyme
  (« Bleu ciel ») avant le bon article (« Couleur du ciel »).
- **Compétence crypto réelle** : « prix du bitcoin / de l'ethereum » interroge CoinGecko
  (sans clé) et répond avec prix, devise, source et horodatage. Vérifié :
  `Bitcoin (BTC) : 66 267 € (CoinGecko, 2026-11-11T14:30:50Z)`, confiance 0,86.
- **Route d'audit** : `POST /api/v1/think/audit` (autorisation `think.read`) recalcule
  recoupement, phrases non étayées, nombres inventés et conflits de polarité sans réseau ni IA.
- **Chaîne de modèles corrigée** : `gemini-2.5-flash` est retiré (404 pour les nouveaux
  utilisateurs) ; replis `3.8 → 3.7 → 3.5 → flash-latest`. Une erreur de quota, de modèle
  retiré ou d'indisponibilité n'est plus réessayée sans grounding, pour ne pas gaspiller le
  quota restant.

Mesures réelles du 11/11/2026, **à froid** (serveur redémarré, cache vidé), 10 questions
pièges, trois passes sur le même code : **p50 = 1,82 / 2,09 / 2,24 s**,
**p95 = 3,94 / 2,76 / 3,62 s**, **9 à 10 questions sur 10 avec sources**, confiance 0,40–0,45.
La dispersion vient des moteurs gratuits, pas du code : une passe où Bing ne rend qu'un
résultat par question est plus lente et plus pauvre qu'une passe où DuckDuckGo et Wikipédia
répondent. Avant la Vague 2, sur 5 questions mesurées : 5,7 s / 5,4 s / 2,8 s / **30,9 s** /
**256,6 s**.
Benchmark 30/30 rejoué après chaque changement de filtrage : **30/30**.
L'entrée « prix du bitcoin » attend désormais la compétence `crypto_price` (prix réel CoinGecko),
et non une recherche web : le test a été mis à jour parce que la capacité existe réellement.

Limite honnête : ces 1,8 à 2,2 s mesurent le chemin **recherche + repli déterministe**, pas la
synthèse IA. Au moment du test, la clé Gemini était en **quota dépassé (429)** sur 3.6/3.5/3.8 et
`flash-latest`, avec **503** sur 3.8 selon les essais : aucune réponse IA n'a été produite. La
latence typique **avec** synthèse IA reste donc **non mesurée**, et le bénéfice de CoVe reste
**non validé**. Le plafond de 20 s garantit seulement qu'elle ne peut plus durer des minutes.
Les moteurs gratuits ont aussi renvoyé des **429/403** pendant les tests répétés : quand tous
échouent ou que leurs résultats sont hors sujet, JARVIS répond qu'il ne sait pas (1 cas sur 10)
au lieu de citer une page sans rapport.

### 8. Vague 3 livrée le 11/11/2026 (extraits sourcés, sans IA)

- **Objectif** : ne plus seulement lister des liens quand aucune IA n'est disponible. JARVIS
  cite désormais l'introduction réelle d'une page Wikipédia, **mot pour mot**, avec le titre et
  l'URL. Aucune reformulation, donc aucun risque d'invention dans le texte cité.
- **Sélection de la page** : les pages Wikipédia citées par les résultats sont lues par lots,
  puis complétées par la recherche Wikipédia quand les moteurs en citent trop peu (observé avec
  Bing). Le classement utilise la couverture de l'**intro complète** et donne **double poids**
  à un titre qui nomme le sujet. Ce point a corrigé deux erreurs réelles : « Bleu ciel » (nom
  de couleur) était préféré à « Couleur du ciel » (explication), et « Nicolas Copernic » à
  « Rotation de la Terre ».
- **Filtres explicites** : pages d'homonymie écartées (elles listent des sens, elles ne
  répondent pas) ; œuvres écartées (« Tout le bleu du ciel », téléfilm) ; articles de
  nomenclature écartés pour les questions « pourquoi / comment » (« X est un nom de... »).
  La page doit partager au moins un mot-clé réel avec la question.
- **Comparaisons** : « différence entre X et Y » ou « compare X et Y ». Chaque sujet est
  résolu séparément : d'abord parmi les pages déjà citées (« Virus », « Bactérie »), puis par
  recherche Wikipédia pour les sigles (« TCP » → « Transmission Control Protocol », « UDP » →
  « User Datagram Protocol », vérifié directement sur l'API le 11/11). Il faut **deux pages
  distinctes** ; sinon JARVIS ne prétend rien et revient à la liste de liens.
- **Confiance** : 0,55 pour un extrait unique (vérifié : le texte est présent littéralement
  dans la réponse), 0,50 pour deux extraits de comparaison (`verified: false` : la citation est
  exacte, mais la comparaison n'est pas prouvée par les deux pages).
- **Liens de redirection décodés** : les liens Bing `ck/a` et DuckDuckGo `uddg` sont résolus
  vers l'URL réelle avant citation. Une URL illisible est conservée telle quelle, jamais
  inventée.
- **Quota Wikipédia** : l'API a renvoyé **429** pendant les tests répétés (limite partagée par
  l'IP). Le code met alors Wikipédia en pause **60 s** et se rabat immédiatement sur la liste
  de liens, sans réessais coûteux ; la latence reste bornée par le plafond de 4 s des extraits.

Vérifié en exécution réelle le 11/11/2026 (avant que le quota ne bloque) :
« pourquoi le ciel est bleu » → **Couleur du ciel** ; « feuilles en automne » →
**Sénescence automnale** ; « différence virus / bactérie » → **Virus + Bactérie** ;
« explique la photosynthèse » → **Photosynthèse** (la pondération du titre a corrigé le
« Autotrophie » observé avant) ; « moteur électrique » → **Machine électrique**.
Non obtenu : « compare le TCP et l'UDP » (quota 429 pendant la résolution du second sujet) ;
la réponse est alors la liste des liens, sans affirmation.

Mesures à froid (serveur redémarré, cache en mémoire vidé), 10 questions pièges, une passe
par build :

- passe avec extraits actifs : **p50 = 2,42 s, p95 = 3,32 s**, 10/10 sources, **4/10 extraits**,
  3 `verified: true` ;
- après pondération du titre : **p50 = 2,03 s, p95 = 3,58 s**, 10/10 sources, **4/10 extraits** ;
- build final (complément systématique par la recherche Wikipédia) : **p50 = 2,26 s,
  p95 = 2,89 s**, 10/10 sources, **0/10 extraits** — l'API a renvoyé **429** dès la première
  question et le code a mis Wikipédia en pause 60 s, donc basculé sur la liste de liens.

L'écart entre les passes ne vient pas du code de sélection mais du **quota Wikipédia** partagé
par l'IP après des tests répétés. Benchmark 30/30 rejoué après ces changements (une passe
intermédiaire a échoué 28/30 sur deux questions de recherche à cause du même 429, puis la
passe suivante a réussi 30/30).

Limite honnête : la sélection d'extraits reste heuristique. Elle nomme correctement le sujet
quand la page principale est accessible, mais une question formulée avec un synonyme absent
du titre garde une réponse faible : « pourquoi l'eau bout-elle à 100 degrés » cite l'article
**Eau**, pas « Ébullition ». Un extrait cité n'est pas une réponse complète : il ne compare
pas, ne calcule pas et ne conclut pas à la place de l'utilisateur.

### 9. Vague 4 livrée le 11/11/2026 (recherche dans les documents, RAG local)

- **Objectif** : répondre sur *tes* fichiers, pas seulement sur le web. Aucune base
  vectorielle, aucun embedding, aucun envoi de document à un service externe : un index
  **BM25 en mémoire**, comme le rappel de la mémoire.
- **Ce qui est indexé** : les fichiers texte de `data/documents` (deux niveaux) et les notes
  Markdown du projet. Formats acceptés : txt, md, csv, json, yml, html, xml, code
  (ts/js/py/kt/java…), journaux, configuration. Limites : 300 fichiers, 1,5 Mo par fichier,
  4 000 fragments.
- **Découpage** : fenêtres de 14 lignes avec 3 lignes de recouvrement. Chaque fragment garde
  ses numéros de ligne, donc la réponse cite **le fichier et la plage de lignes**.
- **Sécurité** : `.env`, clés, certificats et fichiers de verrouillage sont explicitement
  exclus ; les fichiers binaires sont détectés et écartés. Les formats non textuels (PDF,
  images, archives) ne sont pas indexés et sont signalés dans
  `GET /api/v1/documents/index` (`notIndexed`).
- **Fraîcheur** : l'index se reconstruit automatiquement dès qu'un nom, une taille ou une
  date de fichier change. Aucun index périmé conservé sur disque.
- **Déclenchement volontairement strict** : la compétence ne s'active que sur demande
  explicite (« dans mes documents », « dans mes notes », « cherche dans mes fichiers »).
  Un test réel a montré pourquoi : le déclenchement automatique routait « qui est Victor
  Hugo » vers `IDEES_JARVIS.md`, qui parle de Victor Hugo. Mieux vaut ne pas répondre du
  tout que citer un fichier hors sujet.
- **Réponse** : citation exacte, sans reformulation IA, avec fichier et lignes. Contrôles
  « Passage cité mot pour mot » et « Fichier local vérifié » (le fichier existe réellement).
  Confiance : 0,68 si le meilleur score ≥ 0,55, 0,60 si ≥ 0,35, 0,50 sinon ; sans résultat,
  `verified: false` et refus explicite.

Vérifié en exécution réelle le 11/11/2026 :

- dépôt d'un contrat texte via `POST /api/v1/documents/upload`, puis
  `GET /api/v1/documents/index` → 3 fichiers, 39 fragments ;
- `POST /api/v1/documents/search` « montant du loyer et caution » → le contrat, lignes 1–5,
  score 0,735 ;
- `POST /api/v1/think` « dans mes documents, quel est le montant du loyer ? » →
  `skill: documents`, confiance 0,68, `verified: true`, 19 ms ;
- « dans mes notes, parle-t-on de la caution ? » → même passage, 8 ms ;
- « cherche dans mes documents la recette de la tarte aux pommes » → aucun passage,
  `verified: false`, refus explicite (4 ms) ;
- « qui est Victor Hugo » → route `search`, pas de détournement documentaire.

Limites honnêtes : le PDF n'est pas lu (il faudrait une bibliothèque d'extraction) ; la
recherche est lexicale, donc un synonyme absent du texte ne sera pas trouvé ; l'index est en
mémoire et se reconstruit au redémarrage (quelques millisecondes sur un petit corpus).

### 10. Vague 5 livrée le 11/11/2026 (fil de conversation + routines proactives)

**Fil de conversation court.** Chaque client a droit à 8 échanges conservés dans
`data/conversations.json` (40 clients maximum). Aucune IA ne résume ni ne réécrit ce fil.

- « plus de détails », « développe », « continue » → JARVIS rejoue **mot pour mot** sa réponse
  précédente, en précisant qu'aucune nouvelle recherche ni vérification n'a eu lieu.
- « et lui ? », « et elle ? » → JARVIS cherche un nom propre dans l'échange précédent
  (« New York », « Victor Hugo »), remplace le pronom et relance la recherche. Si aucun
  référent n'est trouvé, il refuse de deviner et demande le nom.
- Le fil est ignoré pour les clients de test (`benchmark`, `rag`, `test`, `e2e`…) et n'est
  jamais utilisé pour inventer un fait.

Vérifié en réel :

- « quelle heure est-il à New York ? » → `city_time`, 8 ms, confiance 0,97 ; puis « et lui ? »
  → `contextReason: pronoun->New York`, route `search`, 905 ms, sources citées ;
- « combien font 15% de 200 ? » → 30 (confiance 0,99) ; puis « plus de détails » →
  réponse précédente rejouée, `contextReplay: true`, aucune nouvelle vérification ;
- même comportement via `POST /api/v1/command` (le chemin utilisé par le téléphone).

**Routines proactives.** Trois types, tous déterministes et stockés dans
`data/routines.json` :

- **Rappel daté** : « rappelle-moi d'appeler le plombier demain à 9h », « dans 30 minutes »,
  « ce soir à 20h », « le 12/12 à 14h ». Heure absente → refus avec exemple (HTTP 422) ;
  heure déjà passée → refus explicite (HTTP 422) ; « demain » sans heure → 9h par défaut,
  annoncé comme tel.
- **Brief du matin** : « chaque matin à 7h30, brief du matin ». Contenu réel : date, météo
  wttr.in, trois titres Google News, rappels des 24 h, et l'état honnête de l'agenda
  (« aucune source d'agenda configurée »). « brief du matin » seul donne le brief immédiat.
- **Veille de sujet** : « surveille le sujet intelligence artificielle toutes les 6 heures ».
  Intervalle minimum 15 minutes, maximum 24 h. La première vérification sert de référence et
  n'envoie rien ; ensuite seuls les nouveaux titres déclenchent une notification.

Le planificateur vérifie les échéances toutes les 30 secondes. À l'échéance, il **met un
message dans la file de notifications** (`/api/v1/mobile/notifications`) : le serveur ne peut
pas réveiller le téléphone, et le dit. `POST /api/v1/routines/run` simule par défaut
(`dryRun: true`) et n'écrit rien ; il faut `dryRun: false` pour une exécution réelle.

Vérifié en réel :

- rappel « dans 2 minutes » créé à 16:39 ; simulation → `notified: false`, routine toujours
  active ; exécution réelle → notification « ⏰ d'appeler le plombier » mise en file,
  routine désactivée, `runCount: 1` ;
- veille « intelligence artificielle » toutes les 6 h → 5 titres de référence, aucune
  notification ; deuxième passage → « aucun nouveau titre », prochaine vérification +6 h ;
- brief à 07:30 créé ; simulation → météo réelle de Paris (15 °C, pluie éparse), trois titres
  Google News, rappel des 24 h, aucune notification ;
- heure manquante → `routine_need_time`, HTTP 422 ; heure passée → `routine_past`, HTTP 422 ;
- « liste mes routines » et « supprime toutes les routines » vérifiés.

Limites honnêtes : aucun agenda connecté, donc aucun rendez-vous inventé ; la veille ne lit
que Google News ; la file de notifications est en mémoire (un redémarrage la vide, les
routines persistent) ; le fuseau est celui du serveur ; l'API n'a toujours pas
d'authentification, donc ces routes doivent rester sur un réseau de confiance.

### 11. Corrections trouvées en rejouant les cas Wikipédia (11/11/2026)

Le rejeu des cas restés bloqués par les 429 a révélé trois défauts réels, tous corrigés :

- **« compare le TCP et l'UDP »** : le sujet était extrait comme `l'udp` (article élidé
  `l'` non reconnu), donc la page « User Datagram Protocol » était rejetée et la comparaison
  échouait. Après correction, la réponse cite deux extraits distincts — *Transmission Control
  Protocol* et *User Datagram Protocol* — avec le contrôle « Extrait cité mot pour mot ».
  Confiance 0,50 et `verified: false` : seule la citation est contrôlée, pas la comparaison
  elle-même.
- **« pourquoi la Terre tourne-t-elle autour du Soleil ? »** : JARVIS citait l'album *Tout
  tourne autour du soleil* de Keny Arkana et le marquait `verified: true`. Le motif d'exclusion
  des œuvres n'acceptait que « est un/une film » ; il gère désormais « est le deuxième album »,
  les ordinaux et les articles définis. La réponse cite maintenant *Orbite de la Terre*.
- **« de quoi parle le film Titanic ? »** : la réponse citait *Avatar (film, 2009)*, page qui
  mentionne Titanic au détour d'une phrase. Pour une question d'œuvre, le titre de la page doit
  nommer l'œuvre demandée ; la réponse cite désormais *Titanic (film, 1997)*.

Quand l'API Wikimedia renvoie HTTP 429, la réponse le dit explicitement (« Extrait Wikipédia
indisponible : l'API a répondu HTTP 429 ») au lieu de laisser croire qu'aucun extrait n'existe.
Le planificateur et les recherches ne martèlent pas l'API : après un 429, elle est mise en
pause une minute. Les cas ci-dessus repassent après une pause ; les pics de test, eux,
provoquent des échecs de moteur (`route: none`) qui ne sont pas des régressions du code.

Hygiène des leçons : le fichier `data/think-lessons.jsonl` contenait 179 lignes, dont une
majorité de doublons issus des passes de test. Il a été dédoublonné à 29 leçons uniques
(sauvegarde intégrale dans `data/backups/lessons/`). À l'écriture, une même question avec les
mêmes contrôles et la même explication n'est plus consignée deux fois dans les 6 heures. Une
passe de benchmark parfaite (30/30) n'ajoute donc plus rien. Vérifié : deux appels identiques
en échec → +1 leçon puis +0.

## Prochaines étapes utiles

1. **Rotation de la clé Gemini exposée** : à faire par l'utilisateur, puis mise à jour de
   `.env` sans affichage. C'est le prérequis pour mesurer la synthèse IA et valider CoVe.
2. **Mesure avec IA disponible** : rejouer les 10 questions pièges et publier p50/p95 réels
   avec `coVe.used = true`, sans réutiliser les chiffres du chemin de repli.
3. **Test de bout en bout depuis le téléphone** : commande vocale « réfléchis à … »,
   vérification de `modelUsed`, `confidence` et de la voix masculine.
4. **Extraits Wikipédia validés le 11/11/2026** : « photosynthèse » → *Photosynthèse*,
   « Terre autour du Soleil » → *Orbite de la Terre*, « compare le TCP et l'UDP » →
   *Transmission Control Protocol* + *User Datagram Protocol*. Les trois cas citent le texte
   mot pour mot. Les pics de test déclenchent encore des 429 ; la réponse l'annonce désormais
   et retombe sur une liste de liens vérifiables (`verified: false`).
5. **Suite du RAG documentaire** : extraire le texte des PDF (bibliothèque à ajouter), et
   permettre d'indexer un dossier choisi hors de `data/documents`. Aujourd'hui seuls les
   formats texte sont lus.
6. **Vague 6 — rendre les routines réellement utiles au quotidien** :
   - **file Companion durable** : aujourd'hui les notifications vivent en mémoire et un
     redémarrage les perd. Les persister (fichier ou SQLite légère) avec un état
     `pending / delivered / acked`, pour qu'une routine échue pendant un redémarrage ne
     disparaisse pas ;
   - **consommation côté téléphone** : l'application Companion doit interroger la file,
     afficher la notification locale puis accuser réception — sans jamais faire croire à un
     push serveur ;
   - **fuseau et heure locale** : planifier dans le fuseau du téléphone, pas dans celui du
     serveur, pour que « 7h30 » soit bien 7h30 pour l'utilisateur ;
   - **authentification de l'API** : une clé partagée ou un jeton limité aux routes sensibles
     (`routines.write`, `code.*`, `settings.*`), car la file et les routines sont aujourd'hui
     accessibles sans authentification sur le réseau local.
7. **Test de bout en bout des routines depuis le téléphone** : créer un rappel par la voix,
   attendre l'échéance, vérifier qu'il arrive dans la file, qu'il est lu, puis qu'il est
   acquitté — chiffres réels uniquement.

## Veille appliquée le 11/11/2026

Idées retenues, avec leurs sources réelles (Vagues 1 à 10 implémentées ; le reste est un
plan, pas un livrable) :

- **Mémoire ADD/UPDATE/NOOP** : [mem0](https://github.com/mem0ai/mem0),
  [papier 2504.19413](https://arxiv.org/abs/2504.19413).
- **Contexte daté, plafonné, corrigeable** : [Letta](https://github.com/letta-ai/letta),
  [Context Constitution](https://github.com/letta-ai/context-constitution).
- **Leçons réinjectées après échec** : [Reflexion](https://arxiv.org/abs/2303.11366).
- **Vérification par questions** (Vague 2) : [Chain-of-Verification](https://arxiv.org/abs/2309.11495).
- **Décomposition et orchestration** (Vague 2) : [microsoft/JARVIS](https://github.com/microsoft/JARVIS),
  [papier 2303.17580](https://arxiv.org/abs/2303.17580), [STORM](https://github.com/stanford-oval/storm).
- **Intentions locales + repli** : [Home Assistant Assist](https://developers.home-assistant.io/docs/voice/overview/).
- **Compétences modulaires** : [Leon](https://github.com/leon-ai/leon).
- **Mémoire privée et secrets masqués** : [isair/jarvis](https://github.com/isair/jarvis).
- **Recherche documentaire citée** : [Khoj](https://github.com/khoj-ai/khoj).
- **Boucle vocale interruptible** (Vague 3) : [Open Interpreter 01](https://github.com/OpenInterpreter/01).

Non copié volontairement : inférence locale (matériel insuffisant), base vectorielle lourde,
frameworks multi-agents, réécriture Rust/Tauri.

## Vague 6 livrée le 11/11/2026 — agenda réel et notes durables

Objectif : un majordome qui **lit un agenda réel** et **prend des notes durables**, sans OAuth,
sans IMAP et sans invention.

### Notes (`data/notes.json`)

- Modèle : `id`, `title`, `body`, `tags`, `client`, `createdAt`, `updatedAt` (1 000 notes max).
- Ordres déterministes : « prends note que… », « note que… », « ajoute une note… »,
  « liste mes notes », « supprime la note 2 / plombier », « qu'est-ce que j'ai noté sur… ».
- Recherche lexicale locale (BM25 simplifié) : titre ×3, étiquette ×2, corps ×1, bonus de
  phrase exacte. Aucun embedding, aucune IA.
- Les `#étiquettes` sont extraites du texte et conservées à part.
- Routes : `GET /api/v1/notes?q=`, `GET /api/v1/notes/search?q=`, `POST /api/v1/notes`,
  `DELETE /api/v1/notes/:id`.
- Permissions : `notes.read` / `notes.write`, activées par défaut car purement locales.

### Agenda (`data/agenda.json` + `data/agenda/*.ics`)

- Rendez-vous locaux : `id`, `title`, `start`, `end`, `location`, `description`, `allDay`,
  `source` (`local` ou `ics`), `sourceFile`, `recurring`, `createdAt` (5 000 max).
- Import `.ics` sans dépendance : `DTSTART`, `DTEND`, `SUMMARY`, `LOCATION`, `DESCRIPTION`,
  `UID`, `RRULE`. Les lignes pliées et les échappements iCalendar sont gérés.
- Récurrences prises en charge : `DAILY`, `WEEKLY`, `MONTHLY`, `YEARLY`, `INTERVAL`,
  `COUNT`, `UNTIL`, `BYDAY` (hebdomadaire), horizon de 365 jours, 500 occurrences max.
  Les règles exotiques (`BYSETPOS`, `BYMONTHDAY`…) ne sont pas inventées : la limite est
  signalée dans la réponse.
- Limite assumée : un `TZID` n'est pas converti ; l'heure murale est lue dans le fuseau du
  serveur. Les dates en `Z` sont bien converties en UTC. Cette limite est annoncée dans
  chaque réponse qui cite un `.ics`.
- Les fichiers `.ics` sont la source de vérité des événements importés : un réimport remplace
  les anciens événements `.ics` et conserve les rendez-vous locaux. Supprimer un événement
  `.ics` par l'API est refusé (409) pour ne pas masquer la source.
- Ordres : « ajoute un rendez-vous chez le dentiste demain à 14h », « mon agenda aujourd'hui /
  demain / cette semaine », « mon prochain rendez-vous », « supprime le rendez-vous… »,
  « importe mon agenda .ics ».
- Routes : `GET /api/v1/agenda?from=&to=`, `POST /api/v1/agenda`, `POST /api/v1/agenda/import`,
  `POST /api/v1/agenda/ics` (`filename` + `content`), `DELETE /api/v1/agenda/:id`.
- Permissions : `agenda.read` / `agenda.write`, activées par défaut.

### Brief du matin

`Agenda du jour` affiche désormais les vrais événements du jour, avec leur origine
(`data/agenda.json` ou fichier `.ics`). « Aucun agenda configuré » n'est dit que si
`data/agenda.json` est vide **et** qu'aucun `.ics` n'existe.

### Défaut corrigé au passage

`parseSchedule` ignorait l'heure dans « dans 2 jours à 9h » : le rappel était créé à l'heure
courante. Désormais le délai fixe le jour et l'heure écrite prime. Vérifié sur un rappel réel
et un rendez-vous réel (`2026-11-13T08:00:00Z`, soit 9h à Paris).

### Vérifications réelles du 11/11/2026

- `tsc --noEmit` : 0 erreur.
- Notes : création, liste, recherche (« budget », « chaudière »), suppression, tags, compteur
  et fichier UTF-8 vérifiés.
- Agenda : création locale, listing aujourd'hui/demain/semaine, prochain rendez-vous,
  import `.ics` (7 occurrences dont 4 récurrentes), événement journée entière, refus de
  suppression d'un événement `.ics`.
- Brief du matin : section « Agenda du jour » alimentée par les événements réels.
- Nettoyage : `notes.json = []`, `agenda.json = []`, aucun `.ics` de test, `learning.json = []`,
  `routines.json = []`, fil de test exclu.

### Ce que la vague 6 ne fait pas

- Aucun OAuth Google Agenda / Outlook, aucun IMAP : pas de clé, pas de compte configuré.
- Aucun push : le brief reste dans la file Companion et le serveur ne réveille pas le téléphone.
- Pas de conversion `TZID`, pas d'expansion complète des `RRULE` exotiques.
- L'API reste sans authentification sur le réseau local (`authRequired: false`), comme le reste
  des routes existantes.

## Vague 7 livrée le 12/11/2026 — diagnostic disque réel

Objectif : répondre à « qu'est-ce qui prend de la place ? » avec des mesures réelles, sans IA,
sans shell arbitraire et sans lire le contenu des fichiers.

### Compétence et route

- Commandes : « combien d'espace libre », « espace disque », « qu'est-ce qui prend de la place
  sur le disque », « les plus gros dossiers / fichiers », « analyse le dossier du projet »,
  « analyse le dossier C:\... » (chemin absolu, entre guillemets si espaces).
- Dossiers connus reconnus sans chemin : téléchargements, documents, bureau, images, projet JARVIS.
- Route : `GET /api/v1/system/disk` (lecteurs), puis `?path=...` ou `?scan=1` pour l'analyse.
- Permission : `system.read`, lecture seule, activée par défaut.
- OpenAPI et racine API passent en version 6.1.0.

### Bornes et sécurité

- Profondeur 1 à 4 (3 par défaut), 20 entrées au maximum, 150 000 entrées analysées,
  8 secondes par défaut.
- Seuls noms, chemins et tailles sont lus ; aucun contenu de fichier, aucune commande shell.
- Les liens symboliques sont ignorés ; aucun privilège administrateur n'est demandé.
- La réponse annonce toujours la profondeur et signale une éventuelle troncature. Une mesure
  bornée n'est jamais présentée comme la taille totale du disque.

### Défaut corrigé au passage

« analyse le dossier du projet » était capté par le préfixe de la boucle cognitive (`analyse`),
donc envoyé aux moteurs de recherche au lieu du diagnostic disque. Le préfixe est désormais
ignoré quand l'ordre porte explicitement sur un disque, un dossier connu ou un fichier.

### Vérifications réelles du 12/11/2026

- `tsc --noEmit` : 0 erreur.
- Lecteur C: : 81 Go libres sur 476 Go, 83 % utilisés.
- Projet JARVIS (profondeur 3) : 231 Mo mesurés, 3 951 entrées, 672 ms.
- Dossier personnel (profondeur 3) : 15 Go mesurés, 7 380 entrées, 578 ms.
- Chemin contenant des espaces, entre guillemets : analysé correctement (37 Ko, 1 entrée).
- « convertis 2 Go en Mo » reste traité par la conversion d'unités, pas par le disque.
- Benchmark maison : 30/30 en `concurrency: 1`.

### Ce que la vague 7 ne fait pas

- Aucune mesure exhaustive du disque : la profondeur et le temps bornent volontairement le scan.
- Aucun accès aux dossiers exigeant des privilèges administrateur.
- Aucune suppression, déplacement ou nettoyage automatique de fichiers.

## Vague 8 livrée le 12/11/2026 — brief du matin fiable

Objectif : qu'aucun rappel manqué et aucune note récente ne disparaissent du brief, sans IA et
sans push.

### Ce qui change

- **Rappels en retard** : les rappels échus pendant les 7 derniers jours apparaissent dans une
  section dédiée, avec leur date réelle et un âge lisible (« 2 h », « 3 j »). Un rappel déjà
  désactivé après remise reste visible et porte la mention « rappel déjà désactivé » : il ne
  s'évapore plus en silence.
- **Notes récentes** : les trois notes les plus récemment modifiées dans les 7 jours sont citées,
  avec leur âge. Aucune note plus ancienne n'est tirée artificiellement dans le brief.
- **Agenda du jour** : inchangé, toujours alimenté par `data/agenda.json` et les `.ics` importés.
- Les textes de création de routine décrivent exactement le contenu réel du brief.

### Vérifications réelles du 12/11/2026

- `tsc --noEmit` : 0 erreur.
- Note de test créée puis brief exécuté : section « Notes récentes » = note citée avec
  « modifiée il y a moins d'une minute ».
- Rappel de test échu puis brief exécuté : section « Rappels en retard » = rappel cité avec
  « en retard depuis moins d'une minute ».
- Rappel de test exécuté en réel (`dryRun: false`) puis brief : même rappel cité avec
  « rappel déjà désactivé » ; une notification a été mise en file, jamais poussée, puis
  acquittée.
- État vide vérifié : « Aucun rappel en retard sur les 7 derniers jours. » et
  « Aucune note modifiée ces 7 derniers jours. »
- Rappel semé à 26 h de retard : cité avec « en retard depuis 26 h » et « rappel déjà
  désactivé ».
- Note semée à 10 jours : correctement exclue du brief.
- Benchmark maison : 30/30 en `concurrency: 1` après la vague 8.
- Nettoyage : `notes.json = []`, `routines.json = []`, file de notifications à 0.

### Ce que la vague 8 ne fait pas

- Aucune résurrection automatique d'un rappel en retard : il est signalé, pas rejoué.
- Aucune synthèse IA du brief.
- Aucun push : le brief reste dans la file Companion, le serveur ne réveille pas le téléphone.
- Fenêtre fixe de 7 jours ; rien n'est conservé au-delà dans le brief.

## Vague 9 livrée le 12/11/2026 — créneaux libres réels

Objectif : répondre à « quand suis-je libre ? » avec un calcul déterministe sur l'agenda réel,
sans IA et sans supposer un emploi du temps.

### Déclencheurs

- « quand suis-je libre demain », « suis-je disponible demain », « à quel moment suis-je libre
  cette semaine ».
- « trouve un créneau de 2 h demain », « mes disponibilités cette semaine », « plages libres ».
- Jour visé : aujourd'hui par défaut, ou demain, après-demain, date ISO, date numérique,
  cette semaine, semaine prochaine.
- « documents disponibles » et « espace libre sur le disque » ne déclenchent pas cette
  compétence : les motifs exigent une formulation de disponibilité personnelle.

### Calcul

- Fenêtre de journée fixe : 08:00–20:00, fuseau du serveur.
- Les événements réels (agenda local et `.ics`) sont fusionnés en intervalles occupés, puis
  soustraits de la fenêtre. Seuls les créneaux d'au moins la durée demandée sont affichés.
- Durée minimale : 30 min par défaut ; « créneau de 2 h », « 1h30 », « 90 minutes » sont lus.
  Une heure n'est interprétée comme durée que dans un contexte explicite, pour ne pas
  confondre « à 14 h » avec quatorze heures.
- Un événement toute la journée rend la journée indisponible et le dit.
- Un événement sans heure de fin bloque 1 h par défaut, et la réponse l'annonce.
- Vue semaine : au plus 7 jours, une ligne compacte par jour.

### Vérifications réelles du 12/11/2026

- `tsc --noEmit` : 0 erreur.
- Deux événements semés demain (10:00–11:00 et 14:00–15:30) : « quand suis-je libre demain »
  renvoie 08:00–10:00, 11:00–14:00, 15:30–20:00.
- « trouve un créneau de 2 h demain » : mêmes plages, minimum annoncé 120 min.
- « trouve un créneau de 5 h demain » : aucun créneau, message explicite.
- Journée sans événement : 08:00–20:00 annoncé, avec la limite « aucun agenda configuré ».
- Événement toute la journée semé : « journée indisponible » pour ce jour.
- Vue semaine : quatre jours réels listés, dont le jour bloqué.
- « quels documents sont disponibles » n'est pas détourné par la disponibilité ; il reste
  traité par la recherche.
- « combien d'espace libre sur le disque » reste traité par le diagnostic disque.
- Benchmark maison : 30/30 en `concurrency: 1` après la vague 9.
- Nettoyage : `agenda.json = []`, file de notifications à 0.

### Ce que la vague 9 ne fait pas

- Aucune prise en compte des fuseaux des invités ni des `TZID` `.ics` non convertis.
- Aucune proposition automatique d'invitation ni de réservation : les créneaux sont affichés.
- Aucune heure de travail personnalisée : la fenêtre 08:00–20:00 est fixe pour l'instant.
- Aucune vérification des déplacements ou des temps de trajet.

## Vague 10 livrée le 12/11/2026 — chevauchements et heure ponctuelle

Objectif : éviter les doubles réservations sans bloquer l'utilisateur, et répondre précisément à
« suis-je libre à 14h ? ».

### Détection réelle des chevauchements

- Toute création de rendez-vous (API `POST /api/v1/agenda` et ordre vocal) compare le nouvel
  intervalle aux événements réels, agenda local et `.ics` confondus.
- La réponse contient `conflicts` et un avertissement nommant les événements qui se chevauchent.
  Rien n'est bloqué, rien n'est déplacé : l'utilisateur décide.
- Un événement sans heure de fin est traité comme une heure bloquée pour la comparaison.

### Heure ponctuelle

- « suis-je libre demain à 14h », « est-ce que 14h est libre demain », « libre demain à 9h30 ».
- Réponse binaire vérifiable : libre, ou occupé avec la liste réelle des événements en cours.
- Une heure n'est lue comme heure ponctuelle que hors contexte de durée : « créneau de 2 h »
  reste une durée.

### Vérifications réelles du 12/11/2026

- `tsc --noEmit` : 0 erreur.
- Premier événement semé (10:00–11:00) : aucun conflit.
- Second événement semé (10:30–11:30) : 1 conflit signalé, nommant le premier ; les deux sont
  enregistrés.
- « suis-je libre demain à 10h30 » : occupé, avec les deux événements réels listés.
- « suis-je libre demain à 12h » : libre selon les données.
- Ordre vocal « ajoute un rendez-vous test vocal demain à 10h45 » : avertissement avec les deux
  conflits, rendez-vous tout de même enregistré.
- Ordre vocal à 16h : aucun avertissement.
- « quand suis-je libre demain » reste une vue de la journée ; « espace libre sur le disque »
  reste le diagnostic disque.
- Benchmark : 30/30 à 19:33 UTC. Une passe à 19:32 a donné 29/30 : « qui est Victor Hugo » est
  revenu en route `none`, moteur de recherche muet à cet instant. Nouvelle passe : 30/30. Aucun
  lien avec l'agenda.
- Nettoyage : `agenda.json = []`, file de notifications à 0.

### Ce que la vague 10 ne fait pas

- Aucune résolution automatique de conflit, aucun déplacement d'événement.
- Aucun contrôle des participants, des salles ni des fuseaux.
- Aucun avertissement sur un chevauchement partiel de journée entière autre que la mention
  « toute la journée ».

## Consolidation du 12/11/2026 — posture et fiabilité des réglages

### Posture « Sarcastic Butler », sans bavardage

L'instruction système contient désormais un bloc **POSTURE** qui prime sur le style choisi :

- « Monsieur » une fois au début ou à la fin, jamais dans chaque phrase ;
- réponse d'abord, développement seulement sur demande explicite ;
- aucun emoji, aucune formule d'ouverture, aucune courtoisie creuse ;
- ton sec et compétent, ironie brève ; elle ne remplace jamais un fait, une source ou une action ;
- action réelle résumée en une ligne : fait, résultat, limite ;
- incertitude annoncée sans habillage (« je ne sais pas », « non vérifié »).

Les tons restent disponibles, mais ils ne peuvent plus imposer une phrase humoristique à chaque
réplique ni une formule de politesse d'ouverture. Le ton par défaut est `classic`.

### Défaut corrigé : la salutation pouvait être écrasée par un rappel

`renameMatch` cherchait `appelle-moi` sans ancrage : la phrase
« rappelle-moi d'appeler le plombier dans 2 minutes » était lue comme
« appelle-moi d'appeler le plombier dans 2 minutes » et écrivait cette phrase dans
`userSalutation`. Trois garde-fous ont été ajoutés :

1. l'ordre de renommage doit commencer la phrase ;
2. la cible doit ressembler à un nom (`isPlausibleSalutation` : 2 à 40 lettres, 3 mots maximum,
   aucun chiffre, aucun verbe d'action, aucune formule de politesse) ;
3. une salutation invalide trouvée dans `personality.json` est remplacée au chargement par
   « Monsieur Fabrice » ; l'API de personnalité refuse aussi une cible invalide (400).

Vérifié réellement : la phrase piège renvoie 422 « pas un réglage reconnu » et laisse la
salutation intacte ; « appelle-moi Monsieur Test » renomme puis « appelle-moi Monsieur Fabrice »
restaure ; « rappelle-moi … » crée bien un rappel, supprimé ensuite.

### OpenAPI et non-régression

- `/api/v1/openapi.json` passe en version 6.0.0 et documente notes et agenda, y compris le refus
  409 d'un événement `.ics`.
- `tsc --noEmit` : 0 erreur.
- Benchmark maison : 30/30 en `concurrency: 1`. Un premier passage avait donné 29/30 à cause
  d'un échec transitoire de l'API de change (route `search` au lieu de `currency`) ; la question
  a été rejouée avec succès puis le benchmark complet relancé.
- Données de test nettoyées : `notes.json = []`, `agenda.json = []`, `routines.json = []`,
  aucun `.ics`, salutation restaurée.

## Application Android 5.1.0 — mode appel continu et prise en main (12/11/2026)

Objectif : se comporter comme un appel téléphonique — le texte s'écrit pendant la phrase, il est
interprété au silence, JARVIS répond à voix haute, puis l'écoute reprend seule.

### Dictée continue (`voice/VoiceConversation.kt`)

- `SpeechRecognizer` natif Android, sans nouvelle dépendance.
- États réels : `IDLE`, `LISTENING`, `THINKING`, `SPEAKING`, `PAUSED`, `UNAVAILABLE`. Chaque
  transition vient d'un rappel du moteur ; aucun état n'est simulé.
- Résultats partiels affichés en direct ; le résultat final part au serveur au silence.
- Reprise d'écoute déclenchée par les rappels réels du moteur TTS (`onStart`/`onDone`/`onError`
  sur `JARVIS_TTS`), avec 300 ms de marge pour libérer le micro.
- Silences et erreurs consécutifs : reprise progressive, puis passage en `PAUSED` après 6 échecs
  (silence), 4 (réseau) ou 6 (inconnu) — jamais de boucle infinie.
- Chien de garde de 25 s : si aucune réponse n'arrive, l'écoute reprend avec un message explicite.
- `ERROR_INSUFFICIENT_PERMISSIONS` coupe le mode et renvoie vers le réglage Android, sans
  prétendre que le micro fonctionne.

### Panneau d'appel et prise en main (`VoiceUi.kt`)

- Panneau « APPEL VOCAL » dans le cockpit : phase colorée, zone de texte (partiel en direct, puis
  phrase retenue et dernière réponse), bouton micro animé (anneaux pendant l'écoute réelle),
  messages d'état, accès au guide.
- Guide de premier lancement en trois étapes : adresse du serveur avec test réel, autorisation
  microphone, explication du mode appel.
- **Enregistrement conditionné à une réponse réelle** : `JarvisApiManager.probeServer()` appelle
  `/api/v1/health` et n'annonce que ce que le serveur a renvoyé (état, version, salutation). Un
  échec affiche le code HTTP ou l'erreur réseau, et l'adresse n'est pas enregistrée.
- État persisté par `onboarding_done_v1` dans `jarvis_prefs` ; guide rouvrable depuis le panneau.
- Permission micro relue toutes les 6 s dans la boucle de statut : un changement fait dans les
  réglages système est pris en compte sans redémarrage.

### Plateforme

- `RECORD_AUDIO` déclaré ; bloc `<queries>` sur `android.speech.RecognitionService` pour rester
  visible du moteur vocal sous Android 11+.
- Version 5.1.0 (`versionCode` 501).

### Vérifié réellement

- `.\gradlew.bat :app:compileDebugKotlin` puis `:app:assembleDebug` depuis la racine du dépôt,
  `ANDROID_HOME=C:\Users\fabri\AppData\Local\Android\Sdk` : `BUILD SUCCESSFUL`.
- APK produit : `android-app/app/build/outputs/apk/debug/app-debug.apk`, 9,02 Mo,
  12/11/2026 20:45.

### Non vérifié

- Comportement réel sur le téléphone : le Xiaomi 14T Pro était verrouillé et en veille (`Dozing`,
  `isKeyguardShowing=true`) au moment du build. Aucune installation n'a été faite hors
  déverrouillage.
- Donc non mesurés : partiels affichés à l'écran, envoi au silence, synchronisation avec la fin de
  la synthèse, reprise d'écoute, et les cas d'échec (micro refusé, serveur injoignable, moteur
  vocal absent, silence prolongé).

## Photothèque réelle - serveur 6.2.0 et application 5.2.1

### Index photo (serveur)

- Index construit sur les fichiers réellement présents dans `data/photos` (sous-dossiers =
  albums) ; les dossiers techniques `.vignettes` et `.corbeille` ne sont pas des albums.
- Date de prise de vue : EXIF `DateTimeOriginal`, sinon `DateTimeDigitized`, sinon
  `DateTime` ; à défaut le nom de fichier (`IMG_AAAAMMJJ_HHMMSS`, capture d'écran,
  horodatage epoch) ; en dernier recours la date du fichier. La source (`exif`, `nom`,
  `fichier`) est renvoyée et affichée photo par photo.
- Appareil lu dans les tags EXIF ; lieu : ville du tag privé Xiaomi `34973` quand il existe,
  sinon coordonnées GPS converties en décimal.
- Vignettes 480 px qualité 72 générées à la demande par `sharp`, mises en cache dans
  `data/photos/.vignettes` (30 jours maximum). L'original reste intact.
- Descriptions conservées dans `data/photos/.annotations-photos.json`. **Aucune description
  simulée** : elle vient de l'IA vision réellement disponible (`GEMINI_MODEL_FALLBACKS`) ou
  d'une saisie manuelle. Si le modèle répond 503, l'endpoint renvoie l'échec réel.
- Suppression = déplacement récupérable dans `data/photos/.corbeille` ; `?purge=1` efface
  définitivement. La restauration retire le préfixe d'horodatage et fait suivre la description.

### Endpoints ajoutés

- `GET /api/v1/photos/search?from=&to=&q=&album=&limit=&offset=&refresh=1`
- `GET /api/v1/photos/:id` (fiche), `GET /api/v1/photos/:id/content?size=thumb|full`
- `PATCH /api/v1/photos/:id` (album, description, tags, takenAt)
- `DELETE /api/v1/photos/:id` (corbeille ; `?purge=1` définitif)
- `GET /api/v1/photos/trash`, `POST /api/v1/photos/restore`
- `POST /api/v1/photos/describe` (IA vision réelle, échec explicite sinon)
- Garde-fou de routage : `/photos/:id` n'avale plus `/photos/albums` ni les autres segments
  réservés (`upload`, `trash`, `search`, `restore`, etc.).

### Ordres vocaux

- Périodes reconnues : aujourd'hui, hier, avant-hier, cette semaine, la semaine dernière, ce
  mois, le mois dernier, cette année, l'année dernière, date ISO, date française
  (`8 novembre 2026`), date numérique, mois seul (`octobre 2026`).
- Descriptif : les mots d'ordre et mots vides sont retirés ; le reste devient la requête
  (`montre les photos de Madrid` → `madrid`). Sans date ni descriptif, la commande liste les
  albums — comportement historique conservé.
- La réponse annonce le nombre réel, la plage de dates, et le nombre de photos décrites ; les
  photos structurées accompagnent la réponse (`details.photos`).

### Application Android 5.2.1 (`versionCode` 503)

- Modèles `JarvisPhoto`, `PhotoSearchResult`, `JarvisTrashItem`, `CommandOutcome`.
- Client : recherche, téléchargement binaire (vignette/original), fiche, mise à jour,
  suppression, corbeille, restauration, description.
- Onglet PHOTOS : formulaire Du / Au / descriptif, bouton CHERCHER, grille de vignettes
  (cache mémoire borné à 48), corbeille repliable avec RESTAURER. Les résultats et le message
  sont placés **au-dessus** du formulaire, sous le titre.
- Visionneuse plein écran : original, date source, dimensions, appareil, lieu, description,
  bouton GALERIE (MediaStore `Pictures/JARVIS`), DÉCRIRE IA, description manuelle, déplacement
  d'album, mise à la corbeille avec confirmation.
- Un ordre vocal `photo_search` bascule réellement sur l'onglet PHOTOS et affiche les
  vignettes renvoyées par le serveur.
- Un JSON `null` ne s'affiche plus comme la chaîne « null » : libellé de recherche, description,
  appareil, lieu et nom passent par un filtre `cleanString`.
- Garde d'automatisation : un ordre d'intent identique n'est exécuté qu'une fois par minute
  (le doublon venait d'un `am start` livré deux fois sur l'activité déjà ouverte).

### Vérifié réellement

- `tsc --noEmit` : aucune erreur. Serveur redémarré sur 3001, `healthy`.
- Index : 41 photos / 41 scannées / 0 décrite. `from=2026-11-08&to=2026-11-09` → 5 photos ;
  `q=madrid` → 34 ; `q=plage` → 0.
- Vignette : HTTP 200, `image/jpeg`, 24 912 octets ; original : 2 568 185 octets.
- Ordres serveur : « photos de Madrid » → `photo_search`, 34 résultats ; « 8 novembre 2026 »
  → 5 ; « cette semaine » → 2.
- Cycle complet sur une photo de test déchargée puis supprimée : envoi (1/1), description
  manuelle, corbeille, restauration avec nom et description conservés, purge définitive,
  annotations nettoyées.
- Compilation Android : `BUILD SUCCESSFUL`, APK 5.2.1 produit et installé sur le
  Xiaomi 14T Pro.
- Test réel sur le téléphone : ordre `'montre les photos de Madrid'`, une seule trace
  `[AUTOMATION]` (garde active), log `photo_search : 34 vignette(s) reçue(s) du serveur,
  total=34` ; dump UI avec le libellé « madrid », le message « 34 photo(s)… » et les tuiles
  datées (`10/11/2026 IMG_20261110_160016.jpg`, `09/11/2026`, `08/11/2026`…).
- Visionneuse ouverte réellement (automatisation debug `--ei photo 1`) : dump UI avec
  `Date source : exif • 1816×2604 • 1,9 Mo • Xiaomi Xiaomi 14T Pro`, `Lieu : Madrid`,
  boutons GALERIE / DÉCRIRE IA / description / corbeille.
- Sauvegarde galerie réelle : log `galerie OK : Photo enregistrée dans la galerie :
  Pictures/JARVIS/IMG_20261110_160016.jpg` et fichier présent sur le téléphone
  (`/sdcard/Pictures/JARVIS`, 2 015 943 octets).

### Non vérifié

- Description automatique : les modèles vision ont répondu `503 UNAVAILABLE` à chaque essai
  (`gemini-3.6/3.8/3.7/3.5-flash`, `gemini-flash-latest`) et `404` pour `gemini-2.5-flash`.
  Donc la recherche par descriptif ne trouve pour l'instant que les photos décrites à la main.
- Affichage du correctif `cleanString` sur la ligne de description : compilation et
  installation faites, capture UI refaite impossible sur le moment (une autre application
  était au premier plan et le dump uiautomator a échoué). Le code ne peut plus produire
  « null » : `optString` est filtré avant construction du modèle.
- Accès direct du téléphone au port 3001 : à l'époque seul `adb reverse tcp:3000 tcp:3001`
  fonctionnait. Corrigé le 13/11/2026 (voir la section « Liaison réseau » ci-dessous).

## Liaison réseau — 13/11/2026

### Constat

- Le serveur ne tournait plus du tout ce matin : aucun processus `bun` en écoute.
- Il avait été lancé sur `PORT=3001`, alors que l'APK cherche par défaut le port `3000`
  (`JARVIS_PORT` et `JARVIS_LAN_URL`) : le Wi-Fi direct ne pouvait donc pas fonctionner,
  seul `adb reverse tcp:3000 tcp:3001` masquait le problème.
- Le téléphone n'est pas membre du tailnet : le PC est sur Tailscale
  (`100.79.181.62`, compte `fabrice.moriau@`), le téléphone n'a ni application ni session.
  En données mobiles, `192.168.1.118` est une adresse privée non routable : la connexion
  hors Wi-Fi est donc impossible sans tunnel.

### Corrections appliquées

- Serveur relancé sur le port `3000` (valeur par défaut du code), en écoute sur `0.0.0.0`.
- `gradle.properties` : ajout de `JARVIS_TAILSCALE_URL=http://100.79.181.62:3000`, donc
  l'APK embarque désormais les deux adresses (LAN et Tailscale).
- `JarvisApiManager.resolveEndpoint` journalise l'endpoint réellement retenu et, en cas
  d'échec, la liste complète des candidats testés.
- APK `5.2.2` (`versionCode` 504) compilé et installé.

### Vérifié réellement

- Depuis le téléphone en Wi-Fi, `GET http://192.168.1.118:3000/api/v1/health` répond
  `HTTP 200` (test `toybox nc` + requête HTTP brute).
- Sans `adb reverse`, au lancement : `endpoint retenu : LAN http://192.168.1.118:3000`.
- Avec `adb reverse`, l'endpoint USB gagne : `endpoint retenu : ADB / USB http://127.0.0.1:3000`.
- Découverte serveur : `http://192.168.1.118:3000, http://100.79.181.62:3000`.
- Tailscale installé sur le téléphone (`xiaomi-14t-pro`, `100.90.185.113`) : le pair apparaît
  dans `tailscale status` sur le PC.
- Hors Wi-Fi (`wifi_on=0`, données mobiles), sans `adb reverse` :
  `endpoint retenu : Tailscale http://100.79.181.62:3000`, puis ordre réel
  `montre les photos de Madrid` → `34 vignette(s) reçue(s) du serveur, total=34`, avec une
  connexion TCP établie depuis `100.90.185.113` côté serveur.

### Reste à faire (hors Wi-Fi)

- Si Tailscale réattribue une adresse au serveur, mettre à jour `JARVIS_TAILSCALE_URL`
  dans `gradle.properties` et recompiler.
- Ne pas exposer l'API directement sur Internet : elle n'a pas d'authentification.
- Le serveur ne redémarre pas tout seul après un redémarrage du PC : corrigé le 13/11/2026
  par le watchdog et la tâche planifiée (voir la section « Relance automatique » ci-dessous).

## Relance automatique — 13/11/2026

### Ce qui tourne

- Script : `scripts/jarvis-server-watchdog.ps1`. Boucle toutes les 15 s : vérifie qu'une
  écoute existe sur le port `3000` ; si un `bun server.ts` existe sans écoute depuis plus de
  120 s, il le remplace ; sinon il lance `bun server.ts` dans le dépôt.
- Une seule instance possible : verrou exclusif sur
  `%TEMP%\opencode\jarvis-watchdog.lock` (échec d'ouverture = sortie immédiate).
- Sorties du serveur : `%TEMP%\opencode\jarvis-server.out.log` et
  `jarvis-server.err.log` (le `.err` était vide au dernier contrôle).
- Tâche planifiée : `JARVIS Server Watchdog`, déclencheur « à l'ouverture de session » de
  l'utilisateur, `powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File`.
  Réglages : `MultipleInstances IgnoreNew`, redémarrage 3 fois à 1 minute d'intervalle,
  `ExecutionTimeLimit` illimité (`PT0S`), pas d'arrêt sur batterie.

### Vérifié réellement

- Serveur tué (pid 19764) alors que seul le watchdog manuel tournait : réécoute en moins de
  18 s, `health=healthy photos=41`.
- Second arrêt volontaire (pid 18372) : mort confirmée, puis `health=healthy photos=41`
  après relance.
- Watchdog manuel arrêté, tâche lançée par `Start-ScheduledTask` : watchdog réel unique
  (`pid 5196`, parent `svchost.exe` = Planificateur de tâches), `LastTaskResult 267009`
  (`0x41301` = tâche en cours d'exécution).
- Serveur tué (pid 14096) en ne laissant que le watchdog de la tâche : nouvelle écoute
  `pid 10220`, `health=healthy photos=41`. Un seul processus `bun server.ts`.

### Limite assumée

- Déclencheur « à l'ouverture de session » : rien ne tourne avant qu'un utilisateur ouvre
  une session après un redémarrage du PC. Pour un démarrage avant session il faudrait un
  service Windows (droits administrateur), non fait.
- La tâche ne surveille pas Tailscale : si le PC n'est pas connecté au tailnet, le serveur
  tourne mais reste injoignable hors Wi-Fi.
- Test de fermeture puis réouverture de session non effectué (pas de logoff volontaire) :
  le déclencheur est vérifié par sa configuration (`MSFT_TaskLogonTrigger`,
  `PCFABRICE\fabri`), le démarrage manuel de la tâche est vérifié en réel.

## Performance mesurée — 13/11/2026

Objectif : réduire la latence réelle et la charge synchrone du serveur, avec des chiffres
avant/après sur la même machine et les mêmes 41 photos. Mesure : `scripts/bench-api.mjs`,
requêtes séquentielles puis rafale de 20 requêtes simultanées, `bun` côté client.

### Résultats

| Route | Avant p50 / p95 | Après p50 / p95 |
| --- | --- | --- |
| `GET /api/v1/health` | 7,0 / 9,5 ms | 2,0 / 3,4 ms |
| `GET /api/v1/photos/search?q=madrid` | 5,5 / 7,3 ms | 1,1 / 1,8 ms |
| `GET /api/v1/think/stats` | 5,6 / 9,4 ms | 1,0 / 2,0 ms |

Rafale 20 requêtes simultanées :

- `health` : 128 ms au total (p50 66,3 / p95 121,7 ms) → 37 à 50 ms selon les passages
  (p50 19,2 / p95 34,6 ms sur le dernier passage).
- `photos/search` : 106 ms (p50 55,7 / p95 100,4 ms) → 18 à 22 ms
  (p50 10,2 / p95 17,2 ms sur le dernier passage).

Transfert de la liste de 34 photos : **15 181 octets → 2 207 octets en gzip (−85 %)**,
contenu JSON identique après décompression.

### Corrections appliquées

- **Cache réseau 30 s** : `os.networkInterfaces()` coûtait 4,1 ms mesurés et était appelé à
  chaque healthcheck. `getNetworkEndpointsCached()` / `detectLanIp()` réutilisent la valeur ;
  `invalidateNetworkCache()` existe pour forcer une relecture.
- **Index photo sans parcours disque par requête** : la vérification de fraîcheur faisait un
  `readdir` + 41 `statSync` (~3,4 ms) à chaque recherche. Revalidation limitée à une fois
  toutes les 2 s (`PHOTO_INDEX_REVALIDATE_MS`), avec invalidation immédiate après chaque
  mutation interne (upload, PATCH, suppression, restauration).
- **Index photo persisté** (`.index-photos.json`, ignoré par Git via `data/`) : au
  redémarrage, la première recherche recharge 41 entrées en ~5 ms au lieu de refaire les
  lectures EXIF (395 ms à chaud, 2 349 ms disque froid mesurés). La signature est revérifiée
  au premier appel ; toute différence déclenche une reconstruction réelle.
- **Compression gzip des réponses JSON** (zlib, sans dépendance) : uniquement si le client
  annonce `gzip` et si le corps dépasse 1 Ko. Les vignettes et photos binaires ne sont pas
  touchées ; `Vary: Accept-Encoding` est envoyé.
- **Cache JSONL** pour les journaux de réflexion : clé `mtime + taille`, invalidé à chaque
  écriture. `/think/stats` ne relit plus tout le journal à chaque appel.
- **`GET /api/v1/metrics`** : p50/p95/max/moyenne réels par route (200 échantillons bornés
  par route, 200 routes maximum), mémoire résidente, uptime, état des caches et compteurs de
  compression. Aucune donnée personnelle. OpenAPI passé en `6.4.0` avec la configuration
  manuelle de messagerie.
- **Vignettes bornées** : au plus 3 générations `sharp` simultanées (`peakActive=3`), doublons
  dédupliqués et comptés. Huit demandes de la même vignette passent de 220 ms à 108-117 ms.
- **Mémoire de génération maîtrisée** : `sharp.concurrency(1)` et cache borné
  (`memory: 64 Mo`, `files: 0`, `items: 64`). Sur 20 vignettes simultanées, RSS max
  482-500 Mo contre 568-579 Mo avant, temps de génération inchangés (409-483 ms pour 12
  vignettes). Mesure : `scripts/bench-thumbs.mjs`.

### Vérifié réellement

- `tsc --noEmit` : 0 erreur ; serveur redémarré par le watchdog, `health=healthy`, 41 photos.
- `scripts/verify-perf.mjs` : 11 contrôles OK (métriques, recherche Madrid = 34, albums = 41,
  vignette JPEG 24 102 octets, photo pleine 2 015 943 octets, gzip identique, caches actifs).
- Fraîcheur de l'index : fichier externe ajouté dans un album temporaire → visible après la
  fenêtre de 2 s (`scanned=42`) ; PATCH de description visible immédiatement ; suppression
  définitive immédiate (`scanned=41`). Album et fichier de test supprimés ensuite.
- Téléphone en USB (`adb reverse`) : ordre « montre les photos de Madrid » →
  `34 photo(s)`, `photo_search : 34 vignette(s) reçue(s) du serveur, total=34`, avec
  `gzipResponses` en hausse côté serveur : l'application Android décompresse bien les
  réponses compressées. `adb reverse` retiré après le test.
- Redémarrage à froid avec index persisté : journal `Index photo prêt : 41 entrée(s) en
  5,3 ms` ; première requête à 438 ms (compilation JIT de la route), suivantes à 2,5-6,9 ms.

### Limites assumées

- Un changement de fichiers photo fait **hors du serveur** peut rester invisible jusqu'à 2 s ;
  les mutations passant par l'API sont immédiates.
- L'index persisté peut être périmé après un arrêt brutal : la vérification de signature au
  premier appel le corrige, au prix d'une reconstruction complète.
- La rafale varie selon la machine (37-50 ms pour 20 health) ; les chiffres sont des mesures,
  pas des garanties.
- Les métriques sont en mémoire : elles repartent à zéro à chaque redémarrage.
- Pas de compression pour les corps < 1 Ko : le gain serait inférieur au coût.

## Configuration manuelle des boîtes mail — 13/11/2026

Objectif : n'importe quelle boîte IMAP/SMTP, sans Gmail codé en dur et sans passer par un
fichier JSON à éditer à la main.

### Serveur

- `GET /api/v1/emails/config` renvoie une **liste blanche** : adresse, hôtes, ports,
  `imapSecure`, `smtpSecure`, `passwordSet`. Le mot de passe et le chemin de stockage ne
  sortent jamais de l'API.
- `POST /api/v1/emails/config` accepte un fournisseur quelconque, valide l'adresse (regex),
  les hôtes (lettres, chiffres, points, tirets) et les ports (1-65535) **avant toute
  écriture** : une requête invalide renvoie 400 sans modifier la configuration en mémoire ni
  le fichier. `clearAppPassword` efface le secret.
- `POST /api/v1/emails/test-connection` fait une **authentification réelle** : connexion IMAP,
  login, ouverture de INBOX, puis `transporter.verify()` SMTP — aucun courriel envoyé. Le
  corps peut porter un brouillon non enregistré : on teste avant de sauvegarder. Échec = 502
  avec un statut par étape (`AUTHENTIFIÉ`, `IDENTIFIANTS REFUSÉS`, `INJOIGNABLE`,
  `SANS MOT DE PASSE`).
- La synchronisation IMAP et l'envoi SMTP honorent `imapSecure` (993 TLS direct ou
  143 + STARTTLS) et `smtpSecure` (465 SSL ou 587 + STARTTLS).
- OpenAPI `6.4.0` documente les deux routes.

### Application Android

- `data/EmailPresets.kt` : 11 profils (Gmail, Outlook, Yahoo, iCloud, Orange, Free, SFR,
  La Poste, OVH, Proton, Autre) avec détection automatique par domaine ; hôtes et ports
  restent éditables.
- `EmailSetupDialog` : choix du fournisseur, adresse, mot de passe, hôtes et ports IMAP et
  SMTP séparés, interrupteurs TLS/SSL, boutons TESTER, ENREGISTRER, FERMER et « effacer le
  mot de passe enregistré ». Un champ mot de passe vide signifie « conserver celui du
  serveur » : le secret n'est jamais réaffiché.
- `saveEmailConfig(draft, clearPassword)` et `testEmailConnection(draft)` transmettent le
  brouillon ; le test affiche le détail par étape renvoyé par le serveur.
- `PhotoThumbDiskCache` branché dans `PhotoThumbnail` : lecture disque avant réseau, écriture
  après téléchargement, purge LRU à 400 fichiers / 64 Mo.

### Vérifié réellement

- `tsc --noEmit` : 0 erreur ; serveur redémarré par le watchdog, `health=healthy`.
- `GET /emails/config` : `imapSecure=true`, `smtpSecure=false`, `passwordSet=false`, aucun
  autre champ que la liste blanche.
- Hôte invalide (`imap gmail.com`) → 400 ; port `70000` → 400 ; après refus, l'adresse et le
  port restent `fabrice.moriau@gmail.com` / `993`, y compris dans `data/jarvis-email.json`.
- Brouillon Orange (`imap.orange.fr:993` TLS, `smtp.orange.fr:465` SSL) : ports réellement
  joignables, réponse 502 `SANS MOT DE PASSE` sur les deux, `draft=true`.
- Enregistrement idempotent sans mot de passe → 200, `configured=false`, champs exposés
  exactement ceux attendus.
- Compilation Android : `BUILD SUCCESSFUL in 35s`, APK `app-debug.apk` produite.

### Limites assumées

- Aucun identifiant réel fourni : **l'authentification réussie n'a pas été prouvée**, seul
  le mécanisme et les refus le sont.
- Pas d'OAuth : les comptes Outlook personnels refuseront le mot de passe simple.
- Gmail, Yahoo et iCloud exigent un mot de passe d'application ; Proton exige Proton Mail
  Bridge sur le serveur.
- Le cache disque des vignettes est compilé mais **pas encore mesuré sur le téléphone**.

## Multi-comptes mail et correctif vocal — 13/11/2026

### Serveur 6.5.0

- `data/jarvis-email.json` passe au format v2 :
  `{ version: 2, primaryAccountId, storagePath, accounts: [...] }`. Le format v1 plat est
  migré automatiquement au démarrage, puis réécrit en v2. Douze comptes maximum.
- Chaque compte porte son propre couple IMAP/SMTP (`imapHost`, `imapPort`, `imapSecure`,
  `smtpHost`, `smtpPort`, `smtpSecure`), son mot de passe, un libellé et un identifiant
  stable dérivé de l'adresse (`fabrice-moriau-gmail-com`).
- Nouvelles routes : `GET|POST /api/v1/emails/accounts`, `DELETE /emails/accounts/:id`,
  `POST /emails/accounts/:id/primary`, `POST /emails/accounts/:id/test-connection`.
  `GET /emails`, `POST /emails/sync` et `POST /emails/send` acceptent `accountId`
  (compte principal par défaut). `/emails/config` reste un alias du compte principal.
- Validation intégrale avant écriture : adresse, hôtes, ports 1-65535. Un refus (400) ne
  modifie ni la mémoire ni le fichier. Doublon adresse + hôte IMAP → 409.
- `passwordSet` est le seul indicateur de secret exposé ; `appPassword` ne sort jamais.
- Cache IMAP séparé par compte ; la suppression d'un compte retire son cache seulement.
- OpenAPI `6.5.0` documente les quatre routes et les paramètres `accountId`.

### Application Android 5.3.2 (`versionCode` 507)

- Onglet MAILS : sélecteur de comptes (chips), statut réel du compte affiché (source IMAP
  ou démonstration, nombre de messages, dernière synchronisation, note du serveur).
- Onglet RÉGLAGES : liste des comptes enregistrés avec `MDP OK` / `SANS MDP`, hôtes et
  ports, boutons MODIFIER, PRINCIPAL, SUPPRIMER (confirmation explicite) et AJOUTER UN
  COMPTE MAIL.
- `EmailSetupDialog` distingue création et modification, ajoute un champ « Nom du compte »
  et n'affiche « effacer le mot de passe » que si un secret existe côté serveur.
- Synchronisation (rafraîchissement, bouton, synchro complète) ciblée sur le compte
  sélectionné.

### Correctif vocal 5.3.1 (`versionCode` 506)

- `VoiceForegroundService` déclaré au manifeste avec les permissions micro et service de
  premier plan : la dictée continue n'est plus coupée par le système en arrière-plan.
  Installé et vérifié sur l'appareil (service actif, aucune erreur `silencing record`).

### Vérifié réellement

- Migration v1 → v2 constatée : `version 2`, compte principal conservé, 14 clés par compte,
  mot de passe vide non exposé.
- Création d'un compte Orange → 201 ; doublon → 409 ; hôte invalide → 400 ; port `70000`
  → 400 ; état inchangé après refus.
- `GET /emails?accountId=...` renvoie le bon compte ; `POST /emails/sync` sans mot de passe
  → 503 ciblé ; `test-connection` par compte → 502 `SANS MOT DE PASSE` sur IMAP et SMTP ;
  compte inconnu → 404.
- Bascule du compte principal → 200 ; alias `/emails/config` suit le principal ; suppression
  du compte test → 200, retour au seul compte Gmail, cache retiré.
- `tsc --noEmit` : 0 erreur. Android : `BUILD SUCCESSFUL`, APK 5.3.2 installée sur le
  téléphone (`versionCode=507`), application lancée sans erreur, et le passage sur l'onglet
  RÉGLAGES déclenche bien `GET /emails/accounts` et `GET /emails/config` côté serveur.

### Limites assumées

- Aucun mot de passe d'application fourni : la synchronisation réelle et l'envoi restent
  impossibles, donc l'affichage des comptes est vérifié mais pas une boîte réellement synchrone.
- La vérification visuelle de l'écran est bloquée par le verrouillage HyperOS et
  l'interdiction d'injection d'événements ; la preuve se limite aux appels serveur observés
  et à l'absence de plantage.
- Outlook personnel (OAuth), Proton (bridge) restent hors périmètre.

## Diagnostic d'authentification mail et écran RÉGLAGES défilable - 13/11/2026

### Serveur : refus traduits, pas seulement relayés

`emailAuthDiagnosis()` classe la réponse réelle du fournisseur avant de la rendre :

- `534-5.7.9` / « Application-specific password required » → statut
  **MOT DE PASSE D'APPLICATION REQUIS** avec la procédure Google (validation en deux étapes,
  puis mot de passe d'application « Mail »). C'est le cas de `fabrice.moriau@gmail.com`.
- IMAP désactivé → **IMAP DÉSACTIVÉ** et le chemin exact du réglage Gmail.
- `5.7.8` / « Invalid login » → **IDENTIFIANTS REFUSÉS**, réponse brute conservée.

Détails de mise en œuvre :

- Le diagnostic est appliqué aux `catch` IMAP et SMTP de `performEmailConnectionTest`.
- imapflow renvoie parfois un simple `Command failed` : si SMTP a diagnostiqué un mot de passe
  d'application manquant, le même diagnostic est recopié sur IMAP (même cause réelle).
- Le message d'erreur global déduplique les contrôles identiques : une seule consigne, suivie
  des deux hôtes (`IMAP imap.gmail.com:993 + SMTP smtp.gmail.com:587`).
- `POST /emails/sync` renvoie lui aussi cette consigne, ou, quand IMAP reste muet, le renvoi
  explicite vers TESTER dans l'application.

### Application 5.3.4 (`versionCode` 509)

- 5.3.3 : l'écran RÉGLAGES est défilable (`verticalScroll`) — les cartes empilées dépassaient la
  hauteur et masquaient la carte mail, donc le champ mot de passe.
- 5.3.4 : sous le champ « Mot de passe », une consigne s'affiche selon l'hôte IMAP saisi :
  Gmail (mot de passe d'application obligatoire) ou Outlook (OAuth, exception mot de passe
  d'application).

### Vérifié réellement

- `POST /emails/accounts/fabrice-moriau-gmail-com/test-connection` → 502
  `MOT DE PASSE D'APPLICATION REQUIS — … (IMAP imap.gmail.com:993 + SMTP smtp.gmail.com:587)`
  au lieu du message dupliqué précédent.
- `POST /emails/sync?accountId=fabrice-moriau-gmail-com` → 401 avec renvoi explicite vers TESTER.
- `tsc --noEmit` : 0 erreur ; serveur relancé par le watchdog, `health=healthy`.
- Android : `BUILD SUCCESSFUL`, APK 5.3.4 produite.

### Limite assumée

- Ces messages expliquent le refus, ils ne le contournent pas : sans mot de passe d'application
  réel, aucune synchronisation Gmail n'est possible. Outlook personnel (OAuth) reste hors
  périmètre malgré le message d'aide.

## Bots internes pilotés par JARVIS - 13/11/2026

Objectif : JARVIS ne répond plus seulement ; il délègue à des rôles persistants qui
travaillent sur les données locales et lui rendent un rapport. Aucun processus séparé, aucun
shell : un bot est un mandat borné exécuté dans le serveur.

### Modèle réel

`data/jarvis-bots.json` (v1) conserve pour chaque bot : `id`, `name`, `role`, `mission`,
`instructions`, `tools`, `enabled`, `autonomy` (`off` | `daily`), `createdAt`, `updatedAt`,
`stats` (`runs`, `failures`, `lastRunAt`, `lastStatus`, `lastAutoRunAt`).
`data/jarvis-bot-messages.json` conserve le journal JARVIS ↔ bot, plafonné à 600 messages.

Un passage de bot (`runBot`) :

1. filtre les outils du bot par permission réellement active ;
2. lit chaque outil local (instantané réel, jamais de valeur inventée) ;
3. envoie au modèle cloud les consignes du bot + le fil récent + ces instantanés ;
4. enregistre la demande de JARVIS et le rapport du bot ;
5. met à jour les statistiques et, si demandé, pousse une notification Companion.

Si aucun modèle ne répond, le rapport est produit à partir des seules données locales et le
dit explicitement (`model: local (sans IA)`, HTTP 502). Aucune synthèse n'est inventée.

### Outils disponibles (bornés et soumis aux permissions existantes)

| Outil | Contenu lu | Permission |
| --- | --- | --- |
| `memory` | mémoire durable (BM25, 3 entrées) | `learning.read` |
| `notes` | carnet local (3 notes) | `notes.read` |
| `agenda` | rendez-vous des 7 prochains jours | `agenda.read` |
| `routines` | rappels et routines planifiées | `routines.read` |
| `photos` | compteurs et correspondances d'index | `photos.read` |
| `mail` | comptes et volumes, **aucun contenu** | `emails.read` |

### Routes

- `GET /api/v1/bots` — registre, outils autorisés, limites, état du planificateur.
- `POST /api/v1/bots` — `{ name, role, mission, instructions?, tools?, autonomy? }` ; 409 si
  doublon ou plus de 12 bots.
- `PATCH|DELETE /api/v1/bots/:id`.
- `POST /api/v1/bots/:id/messages { content }` — délégation réelle, réponse du modèle.
- `POST /api/v1/bots/:id/run` — passage autonome immédiat.
- `GET /api/v1/bots/:id/messages?limit=30`.
- `GET /api/v1/bots/reports?pending=1` + `POST /api/v1/bots/reports/ack { ids }` — la
  communication montante : ce que les bots rapportent à JARVIS, avec acquittement.
- `GET /api/v1/health` expose `bots.count/enabled/autonomous/pendingReports/scheduler`.

Permissions ajoutées, actives par défaut : `bots.read`, `bots.write`, `bots.delegate`
(cette dernière conditionne tout appel réel au modèle). Une désactivation renvoie 403 avec le
libellé exact.

### Ordres vocaux et texte

- « crée un bot Archiviste qui surveille mes notes et signale les doublons »
- « liste mes bots »
- « demande au bot Archiviste de vérifier mes rendez-vous des sept prochains jours »
- « lance le bot Archiviste »
- « active / désactive le bot Archiviste »
- « quels sont les rapports des bots ? » (lit la file en attente)
- « supprime le bot Archiviste »

Traités avant les routines et la recherche web, pour qu'une délégation ne soit pas détournée.

### Planificateur

`startBotScheduler()` vérifie toutes les 5 minutes. Seuls les bots `enabled` + `autonomy=daily`,
jamais exécutés depuis 20 h, partent en passage autonome ; **un seul bot par tick** pour éviter
une rafale d'appels cloud sur un serveur modeste. Le rapport part dans la file Companion.

### Communication de JARVIS vers les bots, et retour

- Ordre texte/vocal → `handleBotOrder` → `runBot` → réponse immédiate.
- Passage autonome → notification Companion + rapport en attente.
- `GET /api/v1/bots/reports?pending=1` liste ce que les bots ont rapporté ; l'acquittement
  évite de le répéter.
- Le brief du matin contient désormais une rubrique « Bots » avec les trois derniers rapports
  non acquittés de moins de 24 h.

### Vérifié réellement

- Création `Archiviste` → 201 avec id `archiviste` ; doublon → 409 ; champs courts → 400.
- Délégation réelle : HTTP 200, `model=gemini-3.6-flash`, 1,4 s puis 1,9 s, outils
  `memory, notes, agenda` réellement lus, rapport honnête (« aucune note trouvée »).
- Passage autonome : HTTP 200, rapport produit, notification « Bot Archiviste » mise en file.
- Planificateur réellement déclenché : bot `daily`, tick observé, rapport « Passe autonome »
  enregistré sans appel API manuel, `lastAutoRunAt` renseigné.
- Brief du matin : rubrique « Bots » alimentée par les rapports non acquittés.
- `pendingReports` = 2, acquittement de 2 rapports → `pending=0`.
- Ordres : `bot_list`, `bot_created`, `bot_delegated` (200), `bot_disabled`, `bot_enabled`,
  `bot_reports`, `bot_deleted` ; suppression retire aussi les messages du bot.
- Permission `bots.delegate` désactivée → 403 explicite ; réactivée → 200.
- Statistiques persistées : `runs=1` et `createdAt` identiques avant/après redémarrage.
- `tsc --noEmit` : 0 erreur ; OpenAPI `6.6.0` avec les 5 chemins `/bots` ; `health=healthy`.

### Limites assumées

- Un bot n'exécute aucune action système : il lit et rédige. Pas de shell, pas d'envoi de
  courriel, pas d'écriture de notes par un bot.
- Le coût est réel : chaque passage consomme un appel au modèle cloud ; d'où la limite de
  12 bots, un seul passage autonome par tick et `autonomy=off` par défaut.
- Aucune interface Android dédiée : la gestion passe par l'API, les ordres texte/vocaux et
  les notifications. L'onglet RÉGLAGES n'affiche pas encore le registre.

## Médiathèque et vidéos - 14/11/2026

### Serveur 6.8.0

- Vidéos servies **sans transcodage** : `GET /api/v1/media/videos/:id/stream` répond en
  `206 Partial Content` avec `Content-Range`, `GET /api/v1/media/videos/:id/play` sert une page
  HTML5. Aucun ffmpeg sur cette machine (Ryzen 5 3550H) : c'est le téléphone ou le PC qui décode.
- Réception **en flux direct** : `POST /api/v1/media/videos/upload?name=fichier.mp4&album=Telephone`
  écrit le corps binaire au fil de l'eau (`application/octet-stream`) dans `data/videos/<album>/`,
  via un fichier `.incoming` puis un renommage anti-collision. Pas de base64, pas de mise en
  mémoire, donc pas de plafond lié à `express.json`.
- Bornes réelles : 2 Go par fichier (`JARVIS_VIDEO_UPLOAD_MAX_BYTES`, plafond 4 Go), refus
  `413` au-delà, `415` hors extensions vidéo, `400` sans nom ou transfert interrompu,
  `507` si l'espace libre moins 256 Mo ne suffit pas.
- Permission dédiée `media.upload` (activée), exposée par `health`, `/api/v1` et
  `/api/v1/media/summary` avec `read`, `organize` et `publish`.
- Ordres déterministes : `synchronise mes photos / mes vidéos / mes photos et mes vidéos`
  renvoient `media_sync_phone` (`details.kind` = `photos`, `videos` ou `both`) au lieu d'une
  recherche photo absurde. La formulation « synchroniser la vidéo et l'audio » reste une
  recherche web : c'est du montage, pas un ordre média.
- Publication et téléchargement : refus explicites (`media_publish_unavailable`,
  `media_download_refused`), aucune promesse d'envoi sans OAuth.

### Application Android 5.4.0 (`versionCode` 510)

- Carte « VIDÉOTHÈQUE DU SERVEUR » dans l'onglet PHOTOS : SYNCHRONISER VIDÉOS, LISTE DES VIDÉOS,
  LIRE (Intent VIEW sur la page de lecture servie par JARVIS).
- Envoi en flux (`uploadVideoStream`, `HttpURLConnection`, progression limitée à un affichage
  toutes les 300 ms), vidéos déjà présentes ignorées par nom, 12 vidéos récentes par passage.
- Permission `READ_MEDIA_VIDEO` demandée au moment de l'envoi ; un refus est affiché, jamais
  contourné.
- Un ordre vocal ou texte `media_sync_phone` bascule sur PHOTOS et déclenche réellement la
  synchronisation. Pour `both`, les vidéos passent d'abord, les photos ensuite (jamais en
  parallèle).

### Vérifié réellement

- Upload de 2 Mo : `201` avec identifiant, fichier présent, `206` en lecture Range,
  page `play` en `200` ; `.incoming` vide après l'envoi ; fichier et dossier de test supprimés.
- Refus : `415` sur `.txt`, `400` sans nom. `tsc --noEmit` : 0 erreur, `health=healthy
  version=6.8.0`, `media={photos:60, videos:0, upload:true}`.
- Tri réel réversible et ordres média (`media_plan`, `media_applied`, `media_undo`,
  `media_list`, `media_play`) déjà validés en 6.7.0.

### Limites assumées

- Le serveur ne lit jamais la pellicule : seule l'application peut envoyer les fichiers.
- Aucune durée, miniature ni métadonnée vidéo : ffprobe est absent. La date vient du nom ou du
  `mtime`.
- L'envoi réel depuis le téléphone reste à vérifier après installation de l'APK 5.4.0.

## Coffre-fort chiffré - 15/11/2026

### Serveur 6.9.0

- Module autonome dans `server.ts`, section `COFFRE-FORT CHIFFRÉ (AES-256-GCM)`.
- Contenu chiffré au repos : `AES-256-GCM`, en-tête `JARV1` + IV (12 o) + tag (16 o).
- Clé de 32 octets : `data/coffre/.cle` (mode `0600`, créée une fois) ou `JARVIS_VAULT_KEY`
  (hex 64, ou phrase étirée par scrypt). La clé n'est jamais renvoyée par l'API.
- Index chiffré `data/coffre/index.vault` : sans la clé, aucun nom de fichier n'est lisible.
- Aucun service statique, aucun chemin disque exposé : seule l'API déchiffre, après permission.
- Scellement = copie chiffrée ; l'original reste dans la médiathèque. Plafond 500 éléments,
  envoi direct 2 Go (variable `JARVIS_VAULT_UPLOAD_MAX_BYTES`, plafond 4 Go), marge disque 256 Mo.
- Permissions : `vault.read` et `vault.write` actives, `vault.delete` désactivée par défaut.

### Routes

- `GET /api/v1/vault/summary` : compteurs, volume, type de chiffrement, source de la clé.
- `GET /api/v1/vault/items` : liste (nom, genre, taille, SHA-256, date de scellement).
- `GET /api/v1/vault/items/:id/content` : déchiffrement en flux, `Content-Disposition` ASCII
  + `filename*=UTF-8''`.
- `GET /api/v1/vault/items/:id/play` : page HTML5 pour une vidéo du coffre.
- `POST /api/v1/vault/upload` : envoi direct, nom par `?name=` ou `X-Jarvis-Filename`.
- `POST /api/v1/vault/seal` : scelle une photo ou une vidéo déjà sur le serveur.
- `DELETE /api/v1/vault/items/:id?confirm=1` : refusé tant que `vault.delete` est fausse.

### Ordres vocaux et texte

- « enregistre <photo ou vidéo> dans le coffre-fort » → `vault_sealed` (copie chiffrée).
- « liste le coffre-fort » → `vault_list`.
- « sors <nom> du coffre-fort » → `vault_open` avec lien de déchiffrement.
- « supprime <nom> du coffre-fort » → `vault_delete_denied` (403) tant que la permission est off.
- Extraction du nom : mots vides retirés (`VAULT_SKIP_WORDS`), comparaison sans accents,
  puis correspondance exacte, par jetons, ou approchée.

### Vérifié réellement

- `liste le coffre-fort` : `200`, 2 éléments, 1,1 Mo.
- `sors 1000013284` : `200`, contenu 138 686 octets, SHA-256 identique
  (`984eff7f0ab3d2720071b2dbd59b62d382329323ea0cc9d41c576f05e78ee373`).
- `sors TEST_COFFRE_20261114` : `200`, 1 048 576 octets, SHA-256 identique.
- `supprime 1000013284` : `403 vault_delete_denied`, élément intact.
- Nom inconnu : `422`, aucun scellement. `enregistre 1000013284` : `vault_sealed`, 135 Ko.
- Index et blobs sans nom en clair ; persistance après redémarrage (3 éléments retrouvés).
- `tsc --noEmit` : 0 erreur.

### Application Android 5.4.1 (`versionCode` 511)

- Parole plus fluide : URL, balisage et blocs de code ne sont plus lus (« lien à l'écran »),
  phrases enfilées une par une, réponse parlée plafonnée à 400 caractères.
- Prise en main : quatre ordres prêts à l'emploi sous le champ de saisie (état du serveur,
  brief du jour, liste du coffre-fort, rangement des photos).

### Limites assumées

- Une seule clé locale : perdue, le coffre est définitivement illisible (aucune sauvegarde de clé).
- La clé protège contre la lecture directe du disque, pas contre un contrôle total du processus.
- Pas d'interface Android dédiée au coffre : les liens de déchiffrement s'ouvrent dans le
  navigateur ou une pièce jointe. Aucune lecture Range sur le contenu du coffre.
- Deux éléments de test subsistent dans le coffre (une photo en double, un fichier de 1 Mo) :
  leur destruction exige d'activer `vault.delete` le temps de l'opération.

## Connexion sans USB et audit des chiffres - 15/11/2026

### Constat sur la panne signalée

- À 19 h 59, aucun processus n'écoutait sur le port 3000 : le serveur était arrêté.
- `adb reverse --list` était vide : le mapping USB se perd à chaque redémarrage du démon.
- L'APK 5.4.0 ne connaissait que `http://127.0.0.1:3000` et `http://192.168.1.118:3000` :
  une adresse LAN figée, inutilisable si le bail DHCP change.
- Une fois le serveur relancé, le LAN fonctionnait réellement : connexion TCP
  `192.168.1.81:52576 → 192.168.1.118:3000` établie, sans `adb reverse`.

### Correctif : découverte LAN par UDP (serveur 6.9.1)

- Le serveur écoute `udp/3001`. Sonde attendue : `JARVIS_DISCOVER_V1`.
- Réponse JSON courte : `jarvis`, `port`, `lan`, `tailscale`, `probe`. Ni clé, ni contenu.
- `/api/v1/endpoints` publie `discovery.udpPort` et `discovery.probe`.
- Aucune exposition Internet : diffusion limitée au réseau local.

### Application 5.4.2 puis 5.4.4 (`versionCode` 514)

- Ordre de résolution : adresse manuelle, dernier endpoint joignable, LAN, Tailscale,
  endpoints découverts, puis USB.
- 5.4.2 tentait une sonde UDP quand toutes les adresses HTTP échouaient.
- 5.4.3 a ajouté la permission `CHANGE_WIFI_MULTICAST_STATE` et un verrou multicast.
- Résultat réel : HyperOS refuse toujours la diffusion (`EPERM` sur `sendto`).
  Le verrou multicast ne corrige rien sur ce téléphone ; la piste UDP est close.
- 5.4.4 : dernier recours par balayage du `/24` Wi-Fi, port 3000 uniquement,
  48 adresses en parallèle, 400 ms par essai, une fois toutes les 30 s.
- La dernière adresse gagnante est mémorisée dans les préférences de l'app.

### Démarrage automatique du serveur

- Tâche planifiée refusée : `Register-ScheduledTask` exige des droits administrateur.
- Solution retenue : `scripts/jarvis-au-demarrage.vbs` dans le dossier Démarrage,
  qui lance `scripts/start-jarvis.ps1` sans fenêtre.
- Le script vérifie le port 3000 avant de démarrer : aucun doublon possible.
- Testé : serveur arrêté, relancé seul en 14 s, un seul écouteur, version 6.9.1.

### Correctif : audit des affirmations chiffrées (serveur 6.9.1)

- Nouveau contrôle `Chiffres présents dans les sources` : toute valeur à unité
  (%, €, km, ans, Mo…) est confrontée au texte réel des extraits et résultats.
- Une valeur absente des sources passe le contrôle en échec : `verified=false`,
  prudence jointe, aucune présentation comme certaine.
- Sans texte de preuve (moins de 80 caractères), aucun verdict n'est rendu.
- Nouveau contrôle `Affirmation absolue sourcée` : « 100 % », « sans aucun doute »,
  « garanti » ou « toujours vrai » sans aucune source font échouer la vérification.

### Vérifié réellement

- UDP en unicast et en diffusion depuis le PC : réponse JSON complète.
- UDP au départ du téléphone via `nc` (shell) : réponse reçue ; depuis l'app : `EPERM`.
- `scripts/verify-perf.mjs` : 12/12, dont le contrôle « découverte UDP répond ».
- `/api/v1/think` réel : `Chiffres présents dans les sources` = 1 valeur retrouvée,
  `verified=true`, confiance 0,625 ; `tsc --noEmit` = 0 erreur.
- Balayage LAN : avec un serveur d'essai sur `192.168.1.81:3000` et le vrai serveur arrêté,
  l'app a journalisé `Balayage LAN : http://192.168.1.81:3000` puis
  `endpoint retenu : LAN (balayage)`.
- Retour au vrai serveur : `endpoint retenu : LAN http://192.168.1.118:3000` en moins de 12 s.
- APK 5.4.4 (`versionCode` 514) installé.

### Limites assumées

- Le balayage suppose un `/24` et un réseau Wi-Fi sans isolation client.
- L'audit chiffré ne couvre que les nombres portant une unité ; un nombre nu reste non jugé.
- Le démarrage automatique dépend de l'ouverture de session : pas de service système
  sans droits administrateur.

## Sauvegarde de la clé du coffre - 15/11/2026

### Problème traité

- Le coffre repose sur une clé locale de 32 octets (`data/coffre/.cle`).
- Perdue, tous les documents, photos et vidéos scellés deviennent illisibles.
- Aucune sauvegarde n'existait. Aucun secret ne doit transiter par le chat.

### Outil livré

- `scripts/sauvegarde-cle-coffre.mjs`, exécutable avec `node`.
- `--sauvegarde <fichier.jrv>` : conteneur de 83 octets, AES-256-GCM,
  clé dérivée par scrypt (N=32768, r=8, p=1), sel et IV aléatoires.
- `--restaure <fichier.jrv> [--force]` : refuse d'écraser une clé existante
  sans `--force`, refuse un conteneur altéré ou une mauvaise phrase.
- Phrase de passe saisie en mode masqué, 12 caractères minimum, saisie deux fois.
- La clé n'est jamais affichée : seul le conteneur chiffré est écrit.

### Vérifié réellement

- 10 contrôles sur une fausse clé de 32 octets, sans toucher la vraie clé :
  sauvegarde acceptée, conteneur de 83 octets, aucune clé en clair dedans,
  écrasement refusé, mauvaise phrase refusée, restauration identique octet par octet,
  écrasement de clé refusé sans `--force`, restauration forcée acceptée,
  conteneur altéré refusé, vraie clé intacte.

### Mode d'emploi

1. `node scripts/sauvegarde-cle-coffre.mjs --sauvegarde D:\sauvegardes\jarvis-cle.jrv`
2. Noter la phrase de passe sur papier, hors de portée du fichier.
3. Copier le fichier sur un support distinct (clé USB, disque externe).
4. Restauration : `node scripts/sauvegarde-cle-coffre.mjs --restaure D:\sauvegardes\jarvis-cle.jrv`

### Limites assumées

- Phrase de passe oubliée : la sauvegarde est inutilisable. Aucune récupération possible.
- Pas de sauvegarde automatique : elle exigerait de stocker la phrase de passe,
  ce qui annulerait la protection.
- `JARVIS_VAULT_CLE` sert uniquement aux tests et ne doit jamais être défini en usage réel.

## Connexion hors Wi-Fi (réseau mobile) - 16/11/2026

### Causes constatées

- L'APK 5.4.4 était compilé sans aucune adresse Tailscale : `JARVIS_TAILSCALE_URL` valait `""`.
  Hors Wi-Fi, l'application ne pouvait donc joindre que d'anciennes adresses LAN et l'USB.
- Le nœud Tailscale du téléphone (`xiaomi-14t-pro`) était hors ligne depuis un jour.
- Aucune interface `tun0` sur le téléphone : le VPN Tailscale n'était pas actif.
- `always_on_vpn_app` valait `null` : aucun VPN permanent.
- Le serveur, lui, répondait déjà sur `http://100.79.181.62:3000` et sur
  `http://pcfabrice.tail72afb5.ts.net:3000`.

### Correctif application 5.4.6 (`versionCode` 516)

- Deux adresses Tailscale embarquées : MagicDNS `pcfabrice.tail72afb5.ts.net`
  et IP `100.79.181.62`. Les deux sont testées en parallèle.
- Détection du réseau cellulaire actif, sans Wi-Fi.
- En cellulaire : Tailscale en tête, adresses LAN écartées, aucune sonde UDP,
  aucun balayage du `/24` — ces détours ne menaient à rien et coûtaient des secondes.
- Un endpoint LAN encore en cache n'est plus retesté sur réseau mobile.
- Message d'erreur explicite hors Wi-Fi : « activez Tailscale sur le téléphone ».

### Vérifié réellement

- `pcfabrice.tail72afb5.ts.net` résout bien vers `100.79.181.62`.
- `/api/v1/health` répond `healthy` par MagicDNS et par IP Tailscale depuis le PC.
- Pare-feu : `bun.exe` autorisé en entrée sur le profil Private ;
  l'interface Tailscale est classée Private. Aucun blocage attendu.

### Mesures réelles en 4G (Wi-Fi coupé) - 16/11/2026

- Tailscale actif : `tun0` = `100.90.185.113`, ping vers `100.79.181.62` sans perte.
- Le serveur voit les requêtes du téléphone avec l'IP source `100.90.185.113`.
- APK 5.4.7 : 35 requêtes `200` en 90 s, aucun échec après le démarrage.
  Chemins réels : `/vault/summary`, `/vault/items`, `/mobile/ping`,
  `/mobile/notifications`, `/endpoints`.
- Un seul `endpoint retenu : Tailscale (IP)` sur toute la session.
- Retour en Wi-Fi : `endpoint retenu : LAN http://192.168.1.118:3000`,
  requêtes vues avec l'IP source `192.168.1.81`.

### Correctif 5.4.7 (`versionCode` 517) : faux « injoignable »

- Cause : chaque requête revérifiait la santé de l'endpoint avec 5 s de délai.
  Sur réseau mobile, ce contrôle échouait parfois et jetait une adresse valable.
  Le tunnel, lui, répondait à `nc` pendant que l'app se déclarait hors ligne.
- Endpoint retenu utilisé 60 s sans revérification (`ENDPOINT_TRUST_MS`).
- Délai de connexion porté de 5 s à 8 s.
- Seconde chance automatique sur les GET uniquement ; jamais sur les POST,
  pour ne pas dupliquer un envoi ou un ordre.
- L'IP Tailscale est testée avant MagicDNS : HyperOS ne résout pas toujours ce nom
  hors Wi-Fi (`UnknownHostException` constatée).

### Correctif 5.4.8 (`versionCode` 518) : priorité LAN et veille

- En Wi-Fi, l'ordre devient : manuel, LAN, dernier connu, Tailscale, découverte.
  Le LAN passe avant le tunnel : plus rapide, sans dépendance VPN.
- Permission `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` déclarée.
- Onglet 4 : bloc « BATTERIE ET ARRIÈRE-PLAN » avec bouton
  « AUTORISER SANS RESTRICTION » ; repli sur la liste système si l'écran direct échoue.
  L'état est relu 2,5 s après le retour, puis à chaque ouverture de l'onglet.
- Exemption accordée sur le téléphone et vérifiée :
  `dumpsys deviceidle whitelist` contient `com.jarvis.homeserver` (uid 10699).

### Reste à faire

- Activer « VPN toujours actif » pour Tailscale dans les paramètres Android :
  sans cela, un VPN coupé en veille provoquera encore une coupure.
- HyperOS peut exiger en plus « Démarrage automatique » pour JARVIS.

## Réponse hors serveur et recherche depuis le téléphone - 16/11/2026

### Symptôme

- Serveur injoignable : JARVIS ne répondait rien, ou seulement « Échec de la transmission ».

### Causes réelles

- Dans `executeOrder`, le message d'échec était prononcé juste après la réponse de secours :
  il écrasait la vraie réponse.
- L'APK ne contenait aucune `GEMINI_API_KEY` (`GEMINI_API_KEY` vide dans `BuildConfig`) :
  le seul repli hors serveur consistait à ouvrir Google dans le navigateur, donc rien dans JARVIS.
- Aucun moteur n'était interrogé depuis le téléphone lui-même.

### Correctif 5.4.9 (`versionCode` 519)

- `JarvisApiManager.searchDirect` : DuckDuckGo HTML, puis DuckDuckGo Lite, puis Wikipédia FR.
  Aucune clé, aucun serveur. Trois sources réelles citées avec titres, extraits et liens.
- Recherche tentée pour toute recherche explicite et toute question ; échec explicite si tout tombe.
- Gemini direct reste en second, navigateur en dernier recours.
- Le message « Échec de la transmission » n'est plus prononcé quand la réponse de secours a parlé.
- Onglet 4 : texte de la carte recherche mis à jour.

### Vérifié réellement

- Serveur arrêté, ordre envoyé par intent : `cherche la meteo a Paris`.
- Logcat : `recherche directe OK : DuckDuckGo, 3 source(s)`.
- Trois résultats réels affichés : meteo-paris.com, meteofrance.com, lachainemeteo.com,
  avec extraits et liens.
- Serveur relancé ensuite : `healthy`.
- Test en 4G, Wi-Fi coupé, serveur injoignable : « qui a gagné la coupe du monde 2018 » →
  `recherche directe OK : DuckDuckGo, 3 source(s)`, résultats Wikipédia et Le Monde,
  extrait réel sur la victoire 4-2 des Bleus.
- Retour en Wi-Fi : `endpoint retenu : LAN http://192.168.1.118:3000`.
- Serveur coupé 25 s puis relancé : l'app s'est réattachée seule au LAN,
  `/api/v1/health`, `/api/v1/endpoints` et `/mobile/notifications` en `200`.
- Onglet 5 ouvert par intent : `/vault/summary` et `/vault/items` en `200`.
  Serveur : 3 éléments, 1,3 Mo, AES-256-GCM, index chiffré, suppression désactivée.

### Cause réseau découverte au passage

- Le téléphone utilisait « DNS privé » = `dns.adguard.com` (DoT) **et** Tailscale.
  Résultat : tous les noms échouaient (`PrivateDnsBroken`, `unknown host`), y compris
  `www.google.com` et `html.duckduckgo.com`.
- Tailscale arrêté : la résolution revient immédiatement. Le conflit est donc
  Private DNS (DoT) contre DNS de Tailscale, pas la connexion Internet.
- `adb shell settings put global private_dns_mode` est refusé
  (`WRITE_SECURE_SETTINGS` absent) : le réglage doit être changé à la main
  dans Paramètres → Réseau et Internet → DNS privé → Automatique.

## Autonomie réelle : file hors ligne et surveillance serveur

### Vérifié réellement

- Serveur réellement arrêté : watchdog stoppé, port 3000 fermé, `health` injoignable.
- Ordre `ouvre les réglages` envoyé par intent.
- Logcat : `[ATTENTE] Hors-ligne. Ordre enregistré (1 en attente).`
- `shared_prefs/jarvis_offline_queue.xml` : une entrée réelle, identifiant et date.
- Processus tué (`am force-stop`) : l'entrée reste sur disque.
- App relancée après retour du serveur : `1 ordre(s) restauré(s) depuis le stockage`,
  puis `[REPRISE] ouvre les réglages → Autorisation accordée…`.
- Serveur : ordre présent dans `data/conversations.json`, file vidée.
- Correction 5.5.2 (522) : la réponse rejouée est aussi écrite dans `results`,
  donc plus de perte si l'app est fermée juste après.

### Surveillance du serveur

- `bun server.ts` est surveillé par `scripts/jarvis-server-watchdog.ps1`,
  lancé par la tâche planifiée `JARVIS Server Watchdog` (parent `svchost.exe`, état `Running`).
- Verrou `jarvis-watchdog.lock` : une seule instance surveille, les doublons sortent aussitôt.
- Test réel : `bun` tué → relancé seul en 18 s, `healthy`, uptime remis à zéro.
- Conséquence : tuer le serveur ne suffit pas à le laisser arrêté. Pour tester
  « serveur coupé », il faut aussi arrêter le watchdog.

### Défaut restant

- Le démarrage complet du serveur prend environ une minute (Vite en mode dev).
  Une app relancée juste après un redémarrage doit donc patienter avant le rejeu.

## Réseau mobile et météo hors serveur (17/11)

### Mesures réelles du réseau mobile

- SFR LTE, données actives, 0 % de perte, 48 ms, résolution DNS correcte, signal 4/5.
- Deux sessions : `ccmni1` (IMS, IPv6) et `ccmni3` (données, IPv4 10.38.57.22). Rien d'anormal.
- « DNS privé » reste sur `dns.adguard.com` (DoT) : c'est le vrai risque avec Tailscale.
  Réglage manuel obligatoire, `adb` n'a pas `WRITE_SECURE_SETTINGS`.

### Corrections livrées

- 5.5.2 : la réponse rejouée est aussi écrite dans `results`. Vérifié sur un ordre
  réellement mis en file le matin, puis relu au lancement suivant.
- 5.5.3 : une demande de météo sans verbe (« météo pour demain ») n'est plus mise en file.
- 5.5.3 à 5.5.6 : météo directe par `wttr.in` quand le serveur est coupé.
  Vérifié : `Météo à Nice aujourd'hui : 9 à 15 °C, bruine légère, pluie 55 %, vent 10 km/h.`
- 5.5.6 : `lang_fr` de `wttr.in` est un tableau JSON ; sans cela la condition sortait
  en anglais (`light drizzle`).
- 5.5.5 : en 4G, plus de candidat USB/LAN ; hors ligne, une tentative toutes les 20 s
  au lieu de 6 s ; alerte rouge dès que DNS privé nommé et Tailscale sont actifs.

### À traiter

- Mode appel continu : une phrase ambiante a été prise pour un ordre
  (« service quelle météo pour aujourd'hui »).
- Serveur complet : environ une minute avant d'être prêt (Vite en mode dev).

### Blocage de `POST /api/v1/command` - 17/11/2026

**Cause réelle, mesurée.** Le téléphone croyait le serveur hors ligne parce que la route
pendait. Deux origines, isolées par une instrumentation temporaire depuis retirée :

- `planWithGemini` appelait Gemini sans délai maximal. Quota gratuit épuisé (429,
  limite 20/jour, « retry in ~12 h ») : le SDK réessayait en tâche de fond pendant
  10 à 25 s avant d'abandonner. C'est la source des longues attentes.
- `runWebSearch` enchaînait les moteurs sur un budget interne de 7 s, sans plafond
  dur côté route.

**Corrections.** Congé local de 10 min après 429, 30 s après 503 : plus aucun appel
Gemini pendant le congé, donc plus de retry sur un quota épuisé. Chaque appel Gemini
borné à 5 s. Recherche web bornée à 9 s dans la route, avec réponse `504` explicite
plutôt qu'une attente sans fin. Le plafond général de 40 s envoie lui aussi une vraie
réponse `504` : le `res.json` d'origine est capturé avant le garde anti-double-envoi.

**Vérifié le 17/11/2026.** Un seul 429 journalisé, puis congé de 600 s.
Batterie de 10 ordres : tous `200`, maximum 3,9 s. Ordre envoyé depuis le téléphone
en Wi-Fi : `200` en 793 ms, réponse affichée, aucun `[ERREUR]` et aucune mise en file.
`verify-perf.mjs` : 12/12. Le filet de 40 s a été prouvé avec une seconde instance
sur le port 3011 et `JARVIS_COMMAND_DEADLINE_MS=1000` : réponse `504` en 3 s,
serveur principal resté `healthy`. Cette variable permet de tester le délai sans
toucher au code ; défaut 40 000 ms.

Le dernier ordre de test en file (`test singleTop 6642`) a été rejoué automatiquement
au redémarrage de l'app : `200` en 911 ms, file ensuite vide. Aucune purge manuelle.
Surveillance de 12 ordres : 12 réponses `200`, maximum 1,8 s, aucun `504`, aucun
POST au-delà de 40 s, aucun `[ERREUR]` sur le téléphone.

### Repli sur erreur serveur 503/504 - 17/11/2026

**Défaut.** Un `503` du serveur était intercepté dans `JarvisApiManager` et transformé
en appel `/api/chat` de 15 s. Le téléphone perdait le bénéfice de ses propres moteurs.

**Corrections.**

- 5.5.10 (530) : le `503`/`504` déclenche le repli recherche dans `MainActivity`,
  sans mise en file.
- 5.5.11 (531) : `503`/`504` retirés du repli `/api/chat` dans `JarvisApiManager` :
  l'erreur remonte désormais jusqu'à `MainActivity`.
- 5.5.12 (532) : quand le serveur est joignable mais muet, le message local ne
  prétend plus qu'un ordre a été mis en file.

**Vérifié.** Serveur `503` en 397 ms (recherche web désactivée pour le test), puis
recherche directe DuckDuckGo en 1,1 s : 3 sources réelles, « Tokyo est l'actuelle
capitale du Japon ». Aucun `/api/chat`, aucune mise en file. Permission `search.web`
rétablie juste après. Contrôle suivant : `200` en 836 ms, réponse affichée.

**À noter.** ART affiche un avertissement `Method exceeds compiler instruction limit`
sur `JarvisHudDashboard` : non bloquant, aucun plantage observé.

### Connexion hors câble USB - 18/11/2026

**Défaut.** Au retour Wi-Fi après une période 4G, le cache d'endpoint restait « frais »
sur Tailscale. La priorité LAN n'était jamais réappliquée : après 110 s de Wi-Fi,
l'app continuait d'émettre depuis `100.90.185.113` au lieu de `192.168.1.79`.

**Correction 5.5.13 (533).** `lastCellular` suit le transport. Si `lastCellular == true`
et que la cellule disparaît, `cachedEndpoint` est vidé, `cachedAt = 0L`, et la liste
d'endpoints remet le LAN en tête. Journal : `Retour Wi-Fi : cache endpoint invalidé,
priorité LAN`.

**Vérifié, aller-retour complet.**

- Wi-Fi : `endpoint retenu : LAN http://192.168.1.118:3000` en 3 s.
- Wi-Fi coupé : `endpoint retenu : Tailscale (IP) http://100.79.181.62:3000` en 21 s ;
  ping tailnet 41,9–47,8 ms, 0 % de perte ; serveur en `200` depuis `100.90.185.113`.
- Wi-Fi rétabli : invalidation puis `endpoint retenu : LAN http://192.168.1.118:3000`
  en 68 ms.
- Ordre réel en 4G (`ordre reel 4g 6629`) : `/api/v1/command` `200` en 1549 ms,
  réponse DuckDuckGo affichée sur le téléphone.
- `adb reverse --list` vide : aucun trafic via `127.0.0.1`. Le câble reste branché
  pour adb, mais il ne sert plus au transport.

**Tailscale.** Le PC signale `Tailscale failed to set the DNS configuration of your
device : The process cannot access the file because it is being used by another
process.` Aucun effet mesuré : la bascule 4G et le retour LAN fonctionnent. À surveiller.

**Récidive du 18/11 au soir.** JARVIS redevenu injoignable en 4G. Cause : l'application
Tailscale du téléphone avait été arrêtée. Aucune interface `tun1`, ping du tailnet à
100 % de perte, alors que le PC et le serveur restaient sains. Simple reconnexion de
Tailscale sur le téléphone : `tun1 100.90.185.113`, ping 49–124 ms, endpoint Tailscale
retenu, ordre réel `200` en 1428 ms. À vérifier en premier lors d'un incident 4G :
présence de `tun1` sur le téléphone.

### Mise en service Gmail - 18/11/2026

**État initial.** Trois comptes enregistrés : Gmail principal, Gmail France Maison
Sécurité, Outlook Assistant. Le principal seul avait un mot de passe, jamais testé.

**Obstacles, dans l'ordre.**

- Le mot de passe courant du compte Google était utilisé : refus `534 5.7.9
  InvalidSecondFactor`. Google exige un mot de passe d'application, créé depuis
  `myaccount.google.com/apppasswords` avec la validation en deux étapes active.
- Un mot de passe d'application a été collé dans le chat. Il a été déclaré compromis
  et révoqué. Règle rappelée : aucun secret dans le chat, saisie dans l'app uniquement.
- Le serveur ne retirait pas les espaces des codes affichés en 4 groupes de 4,
  malgré la consigne « espaces tolérés ». Correction : normalisation uniquement
  pour ce format précis, sans abîmer un mot de passe contenant de vrais espaces.
- Une fois le bon code enregistré, IMAP s'authentifiait (315 messages) mais SMTP
  échouait avec `Right side of assignment cannot be destructured` dans `node:tls`.
  Bug de Bun sur le démarrage TLS du port 587.

**Résolution.** SMTP Gmail passé en SSL direct, port `465`, `smtpSecure = true`.
Test complet : IMAP `AUTHENTIFIÉ`, SMTP `AUTHENTIFIÉ`. Synchronisation réelle :
`source=imap`, 10 messages lus, 315 dans INBOX. Aucun courriel envoyé.

**Corrections complémentaires.**

- 5.5.14 (534) : préréglage Gmail en SMTP `465` / SSL pour les comptes futurs.
  Installée et vérifiée sur le téléphone.
- Le cache IMAP n'était qu'en mémoire : après chaque redémarrage du serveur,
  l'app retombait sur les 3 courriels de démonstration. Persistance ajoutée dans
  `data/jarvis-email-cache.json`, sans aucun secret. Après redémarrage :
  `source=imap`, 10 messages, 316 dans INBOX.
- Les réponses locales « 3 courriels stockés, aucune boîte synchronisée » étaient
  fausses. Les deux règles (`/api/v1/command` et repli du modèle local) lisent
  désormais l'état IMAP réel du compte principal.

**Vérifié.** Ordre vocal « combien de courriels » :
`10 courriel(s) réels synchronisés depuis fabrice.moriau@gmail.com (316 dans INBOX)`.
Serveur `healthy`. Rien n'a été commité.

**Cas de l'alias Google — France Maison Sécurité.** `francemaisonsecurite@gmail.com`
est une adresse associée au même compte Google que `fabrice.moriau@gmail.com`.
Le même mot de passe d'application est valable, mais Google refuse l'alias comme
identifiant IMAP/SMTP : `535 5.7.8 Username and Password not accepted`. Preuve :
le test avec le même secret et l'adresse principale réussissait.

**Correction serveur.** Nouveau champ `authUser` par compte : identifiant réel
auprès du fournisseur, distinct de l'adresse affichée. Utilisé par IMAP, SMTP,
l'envoi et la synchronisation. Vide par défaut, donc aucun changement pour les
comptes normaux. Aucun secret concerné.

**Vérifié.** Compte France Maison : `authUser=fabrice.moriau@gmail.com`,
IMAP et SMTP `AUTHENTIFIÉ`, synchronisation `source=imap`, 10 messages lus,
317 dans INBOX. Le téléphone continue d'afficher l'adresse alias.

### Ordre « montre moi mes mail » — 5.5.15 (535)

Le serveur renvoyait bien `action=email_list`, mais `MainActivity` ne gérait pas
cette action : JARVIS répondait à voix haute sans ouvrir l'onglet MAILS. Correction
dans `executeOrder` : l'action `email_list` force `selectedTab = 1`, appelle
`loadEmailAccounts()` puis `loadInbox()`.

**Vérifié.** Installée sur le téléphone. Ordre « montre moi mes mail » : réponse
`10 courriel(s) réels synchronisés depuis fabrice.moriau@gmail.com (316 dans INBOX)`
puis log `[MAILS] Boîte affichée : 10 message(s).` Aucun crash. Rien commité.

### Lot 1 — mémoire hybride légère (serveur, 18/11)

Porté depuis `DavidLiuXh/jarvis-personal-ai`, mais **aucune inférence locale ajoutée**
(matériel : Ryzen 5 3550H, 7,4 Go RAM, GTX 1050 3 Go). Pas d'embedding, pas de
cross-encoder, pas de service externe. Le rappel fusionne deux rangs **lexicaux**
indépendants avec un RRF (`k = 60`) : BM25 avec idf, et couverture des mots.
Le score final borne 70 % RRF, 15 % importance, 10 % fraîcheur, 5 % usage.
`importance`, `accessCount` et `lastAccessedAt` sont persistés dans `learning.json`
et migrés à la lecture pour les anciennes entrées. Mise à jour des compteurs en
`setImmediate`, hors du chemin de réponse.

**Confiance.** Chaque souvenir est classé `verified` ou `uncertain`. Le contexte
Gemini sépare `<verified_memories>` et `<possibly_relevant_memories>` ; ces dernières
sont explicitement déclarées comme pistes, jamais comme faits. Nouveaux champs
visibles dans `GET /api/v1/learning` et `POST /api/v1/learning/recall`.

**Vérifié.** Fait technique temporaire ajouté puis retiré : rappel correspondant
`score 0,935`, `rrfScore 1`, `confidence verified`, `importance 9` respectée.
Rappel sans rapport : 0 résultat, aucun faux positif. Batterie `verify-perf.mjs`
12/12. Emails intacts : 2 comptes configurés, `source=imap`, 10 messages.
Serveur `healthy`. Rien commité.

### Lot 2 — tâches détachées (serveur, 18/11)

Le serveur possédait déjà des routines planifiées (`data/routines.json`, tick 30 s,
rappels, brief, veille) et une file Companion. Il manquait le cas d'une demande
longue qui bloque la conversation. Ajout d'une file persistante `data/tasks.json` :

- `POST /api/v1/tasks` répond `202` immédiatement avec un identifiant ; les préfixes
  `bg:`, `async:`, `background:`, `arriere-plan:` sont normalisés ;
- une seule tâche lourde à la fois, sans parallélisme, choix imposé par le matériel ;
- exécution via `/api/v1/think`, timeout 10 min, annulation des tâches en attente ;
- résultat déposé dans la file Companion, puis consultable par `GET /api/v1/tasks/:id` ;
- reprise propre après redémarrage : une tâche `running` redevient `queued`.

Aucun processus externe, aucun agent Python, aucun canal WeChat/Feishu, aucune
inférence locale. Les limitations du dépôt source sont donc évitées.

**Vérifié.** Cycle complet mesuré : accusé `202`, bascule `running` en 400 ms,
tâche `done` en 1128 ms avec recherche web réelle, notification déposée puis accusée.
Batterie `verify-perf.mjs` 12/12, serveur `healthy`. La tâche de test reste dans la
file : aucune purge sans accord. Rien commité.

### Lot 3 — correctifs mobile : voix, mémoire locale, rejeu (18/11)

Inventaire factuel terminé (aucune modification pendant l'analyse). La majorité des
quatre capacités demandées existait déjà. Corrections réelles apportées :

- **Voix** : `VoiceConversation.kt` passait la chaîne `"fr-FR"` à
  `EXTRA_ONLY_RETURN_LANGUAGE_PREFERENCE`, qui attend un **booléen**. Corrigé à `true`.
  Risque d'échec d'initialisation du recognizer sur certains appareils écarté.
- **Rejeu hors ligne** : `MainActivity` et `JarvisSyncWorker` lisaient la même file
  sans verrou. Ajout dans `OfflineQueue` d'un verrou JVM, de réservations
  (`claim`/`release`/`unclaim`) et d'écritures `commit()` synchrones. Un ordre ne peut
  plus être exécuté deux fois. Aucune perte : un échec de transport libère la
  réservation et laisse l'ordre en file.
- **Mémoire locale** : l'historique de l'écran (20 échanges) n'était qu'en mémoire.
  Persistance ajoutée dans `jarvis_history`, chargée au démarrage, écrite via un
  helper unique `recordExchange`. Aucun secret, aucune pièce jointe. Le miroir
  sémantique reste côté serveur dans `learning.json`.

Le second chemin de dictée (`speechLauncher`) utilise l'activité système
`ACTION_RECOGNIZE_SPEECH` : il dispose de sa propre autorisation micro et ne dépend
donc pas de `micGranted`. Le verrouiller aurait été une régression, pas un correctif.

**Vérifié.** `:app:assembleDebug` réussi, `EXIT=0`, APK 9,5 Mo produit.
Serveur `healthy`. Aucune installation sur le téléphone. Rien commité.

### Lot 4 — liaison réseau et persistance (19/11)

Signalement : connexion mobile/Wi-Fi défaillante, tout déconnecté du serveur.

Diagnostic factuel, sans modification préalable :
- Serveur local `healthy`, batterie 12/12, watchdog `Ready`.
- PC joignable en `192.168.1.118` et `100.79.181.62` :3000. Téléphone joignable
  sur les deux réseaux.
- **Cause réelle** : l'application JARVIS n'était **pas en cours d'exécution**.
  HyperOS l'avait tuée après le passage d'une autre application au premier plan.
  Aucun service de premier plan actif, malgré l'exemption batterie accordée.

Test contrôlé du basculement (Wi-Fi coupé 30 s puis réactivé) :
- Wi-Fi off : `MOBILE[LTE]` + `VPN:com.tailscale.ipn` → `endpoint retenu :
  Tailscale (IP) http://100.79.181.62:3000`.
- Wi-Fi on : `Retour Wi-Fi : cache endpoint invalidé, priorité LAN` →
  `endpoint retenu : LAN http://192.168.1.118:3000`.

**Le basculement réseau fonctionne.** Le défaut venait uniquement du cycle de vie
de l'application.

Correctif livré en 5.5.18 / versionCode 538 :
- `JarvisLinkService` : service de premier plan de type `dataSync`, sans micro,
  ping toutes les 60 s, `START_STICKY`. Maintient le processus et la liaison quand
  une autre application prend le premier plan. Notification d'importance minimale.
  Le service micro reste réservé au mode appel, inchangé.
- `BootReceiver` : `BOOT_COMPLETED` et `MY_PACKAGE_REPLACED` réplanifient
  `JarvisWorkScheduler`. Android 12+ interdisant le démarrage d'un service de
  premier plan depuis le boot, WorkManager est utilisé, autorisé.
- `MainActivity.onCreate` démarre le service de liaison quand l'app est visible.

**Vérifié.** Build `EXIT=0`. 5.5.18 installée (`versionCode=538`). Service actif,
pid `5116` stable avant et après passage en arrière-plan. Wi-Fi réactivé.
Aucun secret manipulé. Rien commité.

### Lot 5 — esthétique et appel téléphonique (19/11)

Choix validés : refonte sobre, appel téléphonique via clavier (jamais d'appel automatique).

- **En-tête refondu** (`MainActivity.kt`) : identité J.A.R.V.I.S. sur carte discrète,
  horloge locale live, date française, pastille d'état de liaison. Contrastes relevés
  (`#94A3B8` au lieu de `#64748B` pour le secondaire), hiérarchie et espacements corrigés.
  Aucune dépendance réseau pour l'horloge.
- **Appel téléphonique** (`CallUi.kt`) : `CallPanel` avec saisie d'un nom ou d'un
  numéro, bouton APPELER, bouton d'autorisation des contacts.
  - `resolveContact` : numéro de 6 chiffres minimum utilisé tel quel ; sinon recherche
    dans `ContactsContract` par nom, uniquement si `READ_CONTACTS` est accordée.
  - `dialNumber` : `ACTION_DIAL` avec `tel:` encodé. **Aucun appel n'est passé** :
    le clavier téléphonique s'ouvre prérempli, l'utilisateur valide.
  - Ordre vocal/texte : « appelle untel », « appeler untel », « numéro untel ».
    Traitement local, hors file hors-ligne et hors serveur. Les journaux ne conservent
    que les deux premiers chiffres du numéro.
  - Permission `READ_CONTACTS` ajoutée au manifeste, demandée à l'usage seulement.

**Vérifié.** Build `EXIT=0`. 5.5.19 installée (`versionCode=539`). Processus `14224`
actif, service `JarvisLinkService` actif, aucun crash. Le contrôle visuel de l'écran
est reporté : le panneau de notifications était ouvert sur l'appareil au moment du dump.
Rien commité.

### Lot 6 — Messenger et domotique Alexa (19/11)

Choix validés : annuaire de liens publics pour Messenger, transmission vocale à
l'application Alexa locale. Aucun compte, aucun token, aucune API exposée.

- **Annuaire Messenger** (`MessengerUi.kt`) : `MessengerDirectory` persiste dans
  `SharedPreferences` (`jarvis_messenger`, 50 contacts max). Un contact = nom lisible +
  lien public `messenger.com/t/<id>`. `normalizeUrl` accepte un lien complet ou un
  identifiant public. `MessengerPanel` propose ajout, ouverture et suppression.
  Aucun mot de passe, aucun jeton, aucune donnée envoyée au serveur.
- **Domotique Alexa** (`AlexaUi.kt`) : `askAlexa` tente l'activité « Ask Alexa » de
  `com.amazon.dee.app` via `ACTION_PROCESS_TEXT`, puis le lanceur de l'application,
  puis l'assistant système avec le texte. `AlexaPanel` affiche le retour.
- **Cockpit scrollable** : `verticalScroll(rememberScrollState())` ajouté à
  `CockpitTabContent`, qui accueille désormais les panneaux Appel, Messenger et Alexa.
- **Routage des ordres** : « messenger <nom> » ouvre la conversation de l'annuaire ;
  « alexa <demande> » et « domotique <demande> » transmettent à l'application locale.
  Ces ordres sont traités localement, hors file hors-ligne et hors serveur.

**Vérifié.** Build `EXIT=0`. 5.5.20 installée (`versionCode=540`). Processus `15634`
puis `18648` actifs, service `JarvisLinkService` actif, aucun crash. Présence à l'écran
confirmée par dump UI : `J.A.R.V.I.S.`, `v5.5.20`, `LIAISON ACTIVE`, `APPELER`,
`ANNUAIRE MESSENGER`, `DOMOTIQUE ALEXA`. Routage confirmé par journaux réels :
`[MESSENGER] Aucun contact Messenger pour « InconnuTest20 »` (annuaire vide, réponse
honnête) et `[ALEXA] Assistant ouvert avec : « allume la lampe du salon test20 »`.
L'application Alexa est désactivée sur l'appareil (`enabled=0`) : le repli assistant
système a été pris, ce qui est le comportement prévu. L'ajout tactile d'un contact
n'a pas pu être finalisé : l'écran repasse en veille (AOD) pendant les manipulations.
Rien commité.

### Lot 7 — esthétique et prise en main (20/11)

Choix validés : refonte sobre approfondie, guide en étapes avec preuves.

- **Socle visuel** (`Design.kt`) : `JarvisTheme` (palette, bordures, accents),
  `SectionCard`, `Badge`, `JarvisButton`, `StatusPill`, `jarvisFieldColors`.
  Tout panneau passe désormais par les mêmes composants.
- **En-tête** : carte identitaire compacte, horloge locale, date française, pastille
  de liaison `StatusPill`. **Navigation** : barre segmentée à pastilles au lieu de
  `ScrollableTabRow`, contrastes relevés.
- **Panneaux unifiés** : `CallPanel`, `MessengerPanel`, `AlexaPanel` refondus sur
  `SectionCard` / `JarvisButton` ; espacements et accents cohérents.
- **Guide de prise en main** (`OnboardingDialog`) : six étapes — Liaison,
  Microphone, Voix, Appel, Messenger, Alexa — avec barre de progression et
  pastille `VÉRIFIÉ` / `À CONFIGURER` fondée sur un état réel (sonde serveur,
  permission micro, phase vocale, permission contacts, nombre de contacts,
  détection Alexa). Boutons PRÉCÉDENT / SUIVANT / COMMENCER.

**Vérifié.** Build `EXIT=0`, 5.5.23 installée (`versionCode=543`). Le guide est
rouvrable depuis le panneau d'appel. Le contrôle visuel de l'écran est limité :
le téléphone repasse en veille (AOD) pendant les dumps.

### Lot 8 — fiabilité de la liaison (20/11)

Constat : la liaison était instable et ne revenait pas, sur Wi-Fi comme sur
données mobiles. Deux causes réelles.

- **Cause 1 — VPN.** L'application Tailscale du téléphone était désactivée
  (`enabled=0`) : sur données mobiles, aucune voie vers le serveur LAN. Elle a
  été réactivée (`pm enable com.tailscale.ipn`) et connectée (`tun1` en
  `100.90.185.113`, nœud `pcfabrice` en `100.79.181.62`).
- **Cause 2 — service de liaison tué.** Le `JarvisSyncWorker` tentait de démarrer
  `JarvisLinkService` depuis l'arrière-plan ; HyperOS gelait le processus avant
  `startForeground`, d'où `ForegroundServiceDidNotStopInTimeException`, puis
  `Killing ... (adj 945): normal_mem_pressure`. Ce démarrage est supprimé : le
  service de liaison ne démarre que depuis l'activité.
- **Sonde réelle** : `JarvisApiManager.ping()` interroge la santé de l'endpoint
  retenu au lieu de renvoyer le cache ; il passe sur `Dispatchers.IO` (corrige
  le `NetworkOnMainThreadException`). `CONNECT_TIMEOUT_MS` 8 s → 4 s,
  `ENDPOINT_TRUST_MS` 60 s → 30 s.
- **Reconnexion** : la boucle de l'application sonne d'abord, force la
  résolution en cas d'échec, puis réessaie hors ligne toutes les 8 s au lieu de
  20 s. `JarvisLinkService` relance sa boucle si elle est inactive et force une
  résolution en cas d'échec. `android:stopWithTask="false"` ajouté.

**Vérifié sur l'appareil.**
- Wi-Fi : `endpoint retenu : LAN http://192.168.1.118:3000`, `ping liaison = true`.
- Wi-Fi coupé : `injoignable 192.168.1.118`, puis `endpoint retenu : Tailscale (IP)
  http://100.79.181.62:3000`, `ping liaison = true` sur données mobiles.
- Wi-Fi rétabli : `Retour Wi-Fi : cache endpoint invalidé, priorité LAN`, retour
  sur LAN. Service `JarvisLinkService` actif, pid stable.
- Aucun commit, aucun secret affiché.

### Lot 9 — sauvegarde photo vocale et agent généraliste (22/11)

Le serveur ne lit jamais MediaStore : il prépare l'ordre, l'application Android
exécute et rend compte du nombre réellement écrit.

- **Portées vocales** : « sauvegarde toutes mes photos » (`all`), « sauvegarde les
  photos du jour » (`today`), « sauvegarde cette photo » (`single`). Le serveur
  répond `action: photos_backup` avec `details.scope` ; l'application énumère
  MediaStore, lit par lots, découpe les envois et compte les réponses réelles.
- **Android** : `runPhotoBackup(scope)`, `startPhotoBackup(scope)`, permission
  `READ_MEDIA_IMAGES`, `photoUrisForBackup`, `chunkUploadsByBase64Size`, gestion
  des actions `photos_backup` et `agent_phone_action`.
- **Agent** : `POST /api/v1/agent`, `GET /api/v1/agent/tools`, huit outils réels
  (`server_status`, `photo_albums`, `search_photos`, `email_count`, `email_list`,
  `git_status`, `web_search`, `phone_photo_backup`). Gemini choisit les outils ;
  repli déterministe si l'IA est absente. Aucun outil destructif, aucun commit,
  aucun envoi de courriel.
- **Réponse libre** : une demande hors outils reçoit une réponse générale, comme
  un assistant de conversation. La date du jour est injectée pour les expressions
  relatives (« le mois dernier »).
- **Routage** : l'agent passe après l'horloge, la mémoire et la liste blanche,
  pour ne pas détourner « quelle heure est-il » ni « état du serveur ». Les
  formules « donne-moi / montre-moi » ne sont plus prises pour des questions
  personnelles.
- **Lots photo** : le découpage respecte deux limites, 18 Mo de base64 et 20
  photos par appel ; sans la seconde, les captures d'écran auraient été rejetées.
- **Modèles de secours** : l'agent essaie jusqu'à trois modèles Gemini avant de
  retomber en déterministe.

**Vérifié.** `tsc` exit 0. Tests serveur : `all`, `today`, `single` renvoient
`photos_backup` avec la bonne portée ; outils agent `count=8` ; réponses réelles
sur `server_status`, `email_list`, `search_photos`, `web_search`,
`phone_photo_backup`. Build Android `EXIT=0`, 5.5.25 installée (`versionCode=545`).
Reste à faire : test vocal réel sur le téléphone et comptage serveur.

### Lot 10 — liaison persistante après Android 15 (22/11)

Constat sur l'appareil : le processus JARVIS était mort, le service absent, et
Tailscale sans interface `tun`. Deux causes distinctes.

- **Cause 1 — plafond Android 15.** Un service de premier plan `dataSync` est
  limité à 6 h par 24 h. Après la limite, le système arrête le service et ne le
  relance pas tant que l'application n'est pas rouverte. Le service passe en
  `specialUse` (permission `FOREGROUND_SERVICE_SPECIAL_USE`, propriété
  `PROPERTY_SPECIAL_USE_FGS_SUBTYPE`), sans plafond horaire.
- **Cause 2 — Tailscale tué.** Le VPN n'était plus connecté (`tun1` absent), donc
  aucune route vers le serveur sur données mobiles. Tailscale est de nouveau dans
  la liste blanche batterie ; l'activation du VPN permanent reste à faire dans
  les réglages Android, car HyperOS refuse l'écriture `always_on_vpn_app` par adb.
- **Démarrage** : `BootReceiver` démarre explicitement le service `specialUse` au
  boot, en plus de WorkManager. `START_STICKY` et `stopWithTask=false` conservés.

**Vérifié.** `JarvisLinkService` actif, `isForeground=true`,
`types=0x40000000` (`specialUse`), `ping liaison = true` sur Wi-Fi. Le service a
survécu à l'extinction de l'écran et au redémarrage du serveur. Le test sur
données mobiles exige que Tailscale soit reconnecté.

### Lot 11 — agent complet et sources Android reconstituées (24/11)

- **Agent** : 17 outils réels au lieu de 8. Ajout de `notes_create`, `notes_search`,
  `agenda_list`, `agenda_add`, `routines_list`, `routine_create`, `memory_search`,
  `memory_add`, `run_skill`. Aucun outil destructif, aucun commit, aucun envoi de
  courriel.
- **Endpoint conversationnel** : `POST /api/v1/agent` force le mode agent, sans
  dépendre de la liste de verbes qui protège `/api/v1/command`. Le fil local
  (8 échanges par client) est injecté dans le prompt et résout « et demain ? »,
  « la même chose » et « lui ».
- **Repli sans IA** : intentions déterministes, ordres notes/agenda, routines,
  mémoire, compétences locales, puis recherche web. Un ordre nouveau reçoit une
  réponse réelle même quand Gemini est indisponible.
- **Temporalité** : « demain », « après-demain », « cette semaine », « la semaine
  prochaine » filtrent l'agenda. Les jours de la semaine sont interprétés comme le
  prochain jour nommé : « vendredi à 10h » donne le 27/11, jamais le jour même.
- **Android** : les quatre sources absentes du dépôt (`OfflineQueue`,
  `PhotoThumbDiskCache`, `EmailPreset`, `EmailPresets`) sont reconstituées d'après
  leurs usages réels. Cause racine : la règle `.gitignore` `data/` ignorait aussi
  le paquet Kotlin `com.jarvis.homeserver.data` ; elle devient `/data/`, limitée
  aux données d'exécution du serveur.
- **Fiabilité mobile** : la file hors-ligne réserve chaque ordre avant envoi,
  libère une réservation de plus de 2 minutes après un processus tué, et borne
  file et résultats. Le cache de vignettes est plafonné à 200 Mo et purgé après
  30 jours.
- **Réponse libre vocale** : `/api/v1/command` envoie les questions (`?`,
  qui/que/comment/pourquoi…) à l'agent forcé, après l'horloge, la mémoire, les
  notes et la liste blanche. Une question générale reçoit donc une réponse
  rédigée, pas seulement une liste de liens.
- **Questions sur les notes** : « d'après mes notes, où est la box ? » répond
  localement via `note_answer`, avant les compétences génériques, sans IA et sans
  recherche web.
- **Version** : `5.5.26`, code `601`, installée sur le téléphone en remplacement du
  `6.0.0` dégradé.

**Vérifié.** `tsc --noEmit` exit 0. Tests serveur : notes, agenda, rappel, mémoire,
préférences, météo, photos, recherche web ; questions libres (« Les Misérables »,
capitale de l'Australie) via `/command` et `/agent` ; suivi « et demain ? » et
« et après-demain ? » sur l'agenda. Build Android `BUILD SUCCESSFUL`, APK installé,
`JarvisLinkService` actif avec `isForeground=true` et `types=0x40000000`
(`specialUse`), liaison LAN établie sur `http://192.168.1.118:3000`. Aucun commit,
aucun push, aucun secret affiché.

### Lot 12 — chien de garde mobile (25/11)

- **Cause** : HyperOS tue le processus JARVIS malgré le service `specialUse`
  (`OneKeyClean` à 21:55, `normal_mem_pressure` à 04:25). `START_STICKY` ne suffit
  pas : le système ne relance pas toujours un service tué en arrière-plan.
- **Alarme** : `JarvisWatchdog` planifie une alarme `RTC_WAKEUP` inexacte toutes
  les 15 minutes via `setAndAllowWhileIdle`, sans permission d'alarme exacte.
  `JarvisWatchdogReceiver` replanifie d'abord, puis relance `JarvisLinkService`
  seulement s'il est mort (`isRunning`).
- **Points de replanification** : démarrage de l'application, création du service,
  `onTaskRemoved`, fin de `JarvisSyncWorker`, `BOOT_COMPLETED`,
  `MY_PACKAGE_REPLACED`, `USER_PRESENT`, `QUICKBOOT_POWERON`. Une alarme perdue est
  ainsi recréée au premier événement venu.
- **Déverrouillage** : `USER_PRESENT` est ajouté au `BootReceiver` ; il arrive à
  chaque déverrouillage et relance le service sans intervention.
- **Version** : `5.5.27`, code `602`.

**Vérifié.** Build `BUILD SUCCESSFUL`, APK installé. Alarme planifiée dans
`dumpsys alarm` (`*walarm*:com.jarvis.homeserver.action.WATCHDOG`, fenêtre
d'environ 11 minutes). Processus tué par `run-as ... kill -9`, puis broadcast
`run-as ... am broadcast --user 0 -a com.jarvis.homeserver.action.WATCHDOG` : processus recréé, service
`isForeground=true`, `types=0x40000000`, `ping liaison = true`. Un broadcast
`adb shell am broadcast` simple reste refusé (receiver non exporté), c'est attendu.
Tailscale reste déconnecté : le test données mobiles attend un déverrouillage réel.

### Lot 13 — reconnexion permanente (25/11)

- **Cause mesurée** : HyperOS a tué JARVIS par `OneKeyClean` à 14:17:15 ; le
  chien de garde de 15 minutes ne l'a relancé qu'à 14:33:16, soit 16 minutes
  hors ligne. Ce n'est pas un défaut de résolution d'adresse, c'est un délai de
  relance après un kill système.
- **Chien de garde** : intervalle ramené de 15 à 5 minutes. En veille profonde,
  Android espace les alarmes `setAndAllowWhileIdle` à une fois par neuf minutes
  au plus ; le délai maximal réel tombe donc autour de 9 minutes, jamais 16.
- **Résolution rapide** : les candidats sont testés séquentiellement dans
  l'ordre de priorité, avec 2 s pour le LAN et 4 s pour le reste. Le premier qui
  répond gagne ; un LAN mort ne bloque plus les autres candidats.
- **Adresses mortes** : les liens-locaux `169.254.x` sont filtrés de la
  découverte UDP et de `/api/v1/endpoints`. La réponse du serveur remplace la
  liste découverte au lieu de la compléter, donc une ancienne adresse ne
  survit pas à un changement de réseau.
- **Tailscale** : les candidats Tailscale sont ignorés quand `tun1` est absent.
  Sur réseau mobile, si le tunnel est arrêté, JARVIS envoie au plus une fois
  toutes les 5 minutes le broadcast explicite `com.tailscale.ipn.CONNECT_VPN`
  au receiver `com.tailscale.ipn.IPNReceiver`. Aucune interface, aucun secret.
- **Version** : `5.5.28`, code `603`.

**Vérifié.** Build `BUILD SUCCESSFUL`, APK installé, service `isForeground=true`,
`types=0x40000000`. Alarme planifiée à 5 minutes (`origWhen` à +5 min, fenêtre
de 3 min 45 s). Bascule Wi-Fi → données mobiles : endpoint Tailscale retenu et
`ping liaison = true` en environ 2 s. Retour Wi-Fi : cache invalidé et endpoint
LAN en 300 ms. Tailscale déconnecté par broadcast pendant le test mobile :
`tun1` est revenu seul, puis `ping liaison = true`. La sauvegarde complète des
photos est terminée : 1 638/1 638 traitées, 0 échec, 1 519 fichiers uniques
(3,64 Go) ; les 119 noms en double du téléphone ont des tailles identiques, donc
aucune photo perdue.

### Lot 14 — passerelle « Bureau » distante (26/11)

- **Séparation stricte** : JARVIS reste seul sur le port 3000 et garde son
  interface. Le Bureau distant vit sur le port 3002, avec son propre mot de
  passe, son propre cookie et un visuel graphite/ambre distinct. Ollama a sa
  page séparée dans ce portail ; son prompt système rappelle qu'il n'est pas
  JARVIS. Aucun mélange d'état, de session ni de conversation.
- **Authentification** : mot de passe lu dans `.env` (`BUREAU_PASSWORD`), jamais
  affiché ni journalisé. Cookie `bureau_session` signé HMAC-SHA256
  (`BUREAU_SECRET`), 12 h, `HttpOnly`, `SameSite=Strict`. Six échecs en 10
  minutes bloquent l'adresse 15 minutes. Toute écriture exige l'en-tête
  `X-Bureau: 1`, ce qui bloque les formulaires forgés depuis un autre site.
- **Fichiers et applications** : liste, téléchargement et envoi jusqu'à 2 Go
  dans les dossiers autorisés ; applications lancées uniquement depuis une
  liste blanche ; capture d'écran PNG ; diagnostics en liste blanche exécutés
  par PowerShell avec sortie UTF-8.
- **Écran distant** : TightVNC 2.8.90 extrait sans administrateur par
  `msiexec /a`, lancé en mode application (`tvnserver.exe -run`), écoute
  vérifiée sur `127.0.0.1:5900` uniquement, sans mot de passe VNC puisque la
  boucle locale et l'authentification du portail suffisent. noVNC 1.7.0 relaie
  le RFB par WebSocket authentifié `/ws/vnc` ; une connexion sans session est
  refusée en 401. Bouton « Taille réelle » pour lire sans mise à l'échelle,
  glissement pour déplacer la vue, retour par « Ajuster ».
- **Mobile** : sous 760 px, les onglets se replient sur trois rangées au lieu
  de défiler horizontalement, donc aucun accès caché. Le bouton d'écran
  « Taille réelle » rend le bureau lisible en portrait ; le mode ajusté montre
  l'écran entier.
- **Ollama** : interrogé seulement via `127.0.0.1:11434`, modèle
  `qwen2.5:1.5b`, page dédiée avec état du moteur, modèles et GPU. Aucun accès
  Ollama n'est exposé directement sur le réseau.
- **Disponibilité** : raccourci Startup `Bureau JARVIS.lnk` et chien de garde
  `scripts/bureau.ps1` ; le portail est relancé seul 5 secondes après un arrêt,
  journal dans `data/bureau.log`, processus lancé par WMI pour survivre à la
  fermeture du shell.
- **Fichiers** : `gateway.ts`, `gateway/public/*`, `scripts/bureau.ps1` ;
  lien « BUREAU » ambré dans `HeaderHUD.tsx` vers `<hôte>:3002`.

**Vérifié.** Sans session, la page redirige vers `/login` et un mauvais mot de
passe reçoit 401 ; le bon mot de passe pose le cookie et les pages `/`,
`/ollama`, `/screen`, `/novnc/core/rfb.js` répondent 200. Un cookie falsifié
reçoit 401, un cookie malformé ou une signature multioctet aussi, sans erreur
serveur ; une origine étrangère 403, un dossier ou fichier hors périmètre 403,
une écriture sans `X-Bureau: 1` 403, une application inconnue 404. Le lancement
réel du Bloc-notes par l'API a créé un processus, refermé ensuite. Statut
système réel (Windows 11 Famille, Ryzen 5 3550H, 7,4 Go, disques, IP,
processus), capture PNG valide, envoi puis téléchargement d'un fichier
identiques, diagnostics `identity` et `volumes` exécutés. Ollama répond en
6,4 s (`qwen2.5:1.5b`, environ 51 jetons/s) et annonce qu'il est Ollama, pas
JARVIS. WebSocket VNC authentifié : bannière `RFB 003.008` ; WebSocket anonyme :
401. Portail joignable depuis le téléphone en LAN `192.168.1.118:3002` et en
Tailscale `100.79.181.62:3002`. Rendu des cinq pages contrôlé dans Edge headless
en 1366×900 et 390×844, sans débordement horizontal, tous les onglets visibles ;
le mode « Taille réelle » de l'écran agrandit puis laisse déplacer la vue.
`bun run lint` et `bun run build` réussis, `dist` reconstruit et servi par
JARVIS. Le chien de garde est rattaché à `WmiPrvSE.exe`, donc indépendant du
shell, et le raccourci Startup pointe bien vers `scripts/bureau.ps1`.

### Lot 15 — « ouvre mon PC virtuel » (26/11)

- **Ordre déterministe** : le serveur reconnaît « ouvre mon PC », « ouvre mon
  ordinateur », « ouvre le bureau distant », « lance le bureau virtuel » avant
  toute IA ou recherche web. Les mots « dossier », « fichier », « explorateur »
  et « poste » sont exclus pour ne pas détourner une demande de fichiers.
- **URL contextuelle** : l’adresse du portail est construite depuis l’en-tête
  `Host` de la requête et `BUREAU_PORT` (3002). Elle suit donc automatiquement
  le réseau utilisé, LAN ou Tailscale, sans adresse codée en dur.
- **Application** : le serveur renvoie `action: open_remote_pc` avec
  `details.url`. Android ouvre le navigateur du téléphone ; l’interface web
  ouvre un onglet, avec navigation directe si le navigateur bloque l’ouverture.
- **Sécurité** : aucune commande shell, aucun secret transmis. Le portail
  conserve sa propre authentification et son propre espace.
- **Version** : `5.5.29`, code `604` (APK installé sur le téléphone).

**Vérifié.** `/api/v1/command` renvoie `open_remote_pc` avec
`http://127.0.0.1:3002` en local et `http://192.168.1.118:3002` via le LAN ;
`/api/jarvis/chat` renvoie la même action. « ouvre mes photos » reste traité
par la médiathèque, « bonjour » par l’identité, et « ouvre le dossier Bureau »
n’ouvre pas le portail. `bun run lint`, `bun run build` et
`gradlew :app:assembleDebug` réussis. Sur le téléphone (5.5.29, code 604),
l’ordre « ouvre mon PC virtuel » ouvre réellement Chrome sur
`http://192.168.1.118:3002` (journal `JarvisBureau`), même pipeline que la
voix. Écran verrouillé : le navigateur s’ouvre derrière l’écran de verrouillage,
il suffit de déverrouiller pour voir le portail.

### Lot 16 — PC Debian dans le portail (27/11)

- **Serveur réel** : `fabrice-debian`, Debian 13, Pentium 4, 454 Mo de RAM,
  XFCE et LightDM déjà installés. Tailscale `100.67.0.126`, SSH par clé.
- **Accès VNC** : `x11vnc` attaché à l’écran `:0`, écoute uniquement sur
  l’adresse Tailscale. `nftables` bloque le port 5900 sur toute autre
  interface ; l’IPv6 publique testée est fermée.
- **Portail** : page `/debian` et relais authentifié `/ws/vnc-debian` vers
  `100.67.0.126:5900`. Le login honore `next` pour revenir directement sur la
  page demandée. Lien « PC Debian — serveur » dans le portail.
- **Commande** : `open_remote_pc` renvoie désormais
  `http://<hôte>:3002/debian` ; Android et le web ouvrent le bureau Debian,
  plus le bureau du PC Windows.
- **Administration** : `fabrice` ajouté au groupe `sudo` (`sudo:x:27:fabrice`),
  pour installer les logiciels depuis la session XFCE.
- **Limite** : 454 Mo de RAM, pas de VM imbriquée ; le serveur lui-même sert
  de PC. Firefox sera lent, les outils légers passeront.

**Vérifié.** Connexion noVNC de bout en bout dans Edge headless : login,
redirection `/debian`, état « bureau Debian connecté », capture du greeter
LightDM. `open_remote_pc` renvoie `/debian` en local, via LAN et via le chat.
Android 5.5.29 ouvre Chrome sur `http://192.168.1.118:3002/debian`. Port 5900
fermé en IPv6 publique, ouvert sur Tailscale. `bun run lint` réussi.

### Lot 17 — JARVIS sur la tablette (27/11)

- **Matériel** : Huawei MediaPad M5 `SHT-W09`, Android 9 (SDK 28), ADB USB.
- **Version** : APK `5.5.29`, code `604`, installé et lancé.
- **Réseau** : endpoint LAN `http://192.168.1.118:3000`, liaison établie ;
  microphone accordé.
- **Commande** : « ouvre mon PC virtuel » ouvre Chrome sur `/debian`
  (journal `JarvisBureau`).
- **À surveiller** : EMUI tue les services en arrière-plan ; autoriser JARVIS
  à démarrer automatiquement et à tourner en arrière-plan.

**Vérifié.** `adb devices` voit la tablette, `dumpsys package` confirme 604,
logcat affiche « Liaison établie » et l’ouverture de
`http://192.168.1.118:3002/debian`.

## Principe non négociable

JARVIS ne doit jamais confondre « j'ai compris » avec « j'ai vérifié ».

### Lot 18 — Position GPS et localisation mobile (27/11)

- Acces GPS : l'app Android utilise LocationManager (pas de Google Play Services, compatible Huawei). Permissions ACCESS_FINE_LOCATION et ACCESS_COARSE_LOCATION.
- Commandes vocales/ecrites : ou suis-je ?, trouve l'adresse de X, cree un point GPS [nom], mes points GPS, supprime le point [nom].
- Geocodage : Nominatim (OpenStreetMap, pas de cle API). 1 requete/seconde. Reverse geocoding : coordonnees -> adresse.
- Memoire dediee : data/locations.json avec structure { id, name, lat, lon, address, createdAt, updatedAt }. Chaque point est un fait date.
- Endpoints serveur : POST /api/v1/location (reception position), GET /api/v1/location (derniere position), POST /api/v1/location/geocode (adresse -> coordonnees), POST /api/v1/location/reverse (coordonnees -> adresse), POST /api/v1/location/point (creer point), GET /api/v1/location/points (lister), DELETE /api/v1/location/points/:id (supprimer).
- Permissions : location.read (defaut true), location.write (defaut true).
- Limites : permission GPS doit etre accordee manuellement dans les reglages Android (HyperOS ne permet pas pm grant via ADB). Nominatim rate limit 1 req/s.

Verifie. APK compile et installe sur le telephone. Commandes testees : trouve l'adresse de Tour Eiffel Paris -> geocodage reussi (48.85826, 2.29450). mes points GPS -> liste vide (aucun point cree, permission GPS non accordee). Server.ts lint reussi, sante serveur healthy. Endpoints testes de bout en bout.

### Mise a jour GPS - precision amelioree (27/11)

- Timeout 10s -> 60s pour laisser le temps au GPS de verrouiller les satellites.
- Double provider GPS + reseau en parallele, retourne la position la plus precise.
- Attente accuracy < 10m avant de retourner ; sinon meilleure disponible apres timeout.
- Fallback sur derniere position connue (GPS, reseau, passif).
- Affichage nombre de satellites verrouilles et avertissement si precision faible (>= 20m).
- Commande 'ou suis-je ?' affiche 'Position indisponible' si aucun fix (phone interieur).
- L'utilisateur doit aller a l'exterieur ou pres d'une fenetre pour un fix GPS.

### Lot 19 - Intelligence locale mobile (02/12)

- Nouveau PhoneIntentEngine.kt : ordres Android surs executes sans serveur ni latence.
- Intentions : heure/date, calcul arithmetique (analyseur interne, pas d'eval), reveil, minuteur, lampe torche, volume/silence, batterie, itineraire GPS, SMS pre-rempli (jamais envoye), ouverture d'application installee, liste des capacites.
- Navigation locale entre onglets : "ouvre les mails", "montre les videos", "ouvre le coffre", ciblage strict du nom d'onglet.
- Repli : toute intention non reconnue renvoie null et suit le chemin serveur existant.
- Manifest : queries MAIN/LAUNCHER pour lister les applications sur Android 11+.
- Verifie : :app:compileDebugKotlin et :app:assembleDebug = BUILD SUCCESSFUL. APK debug non installe.
- Non verifie : execution reelle des intentions sur le telephone (necessite installation avec accord).
- Correctif 02/12 : permission normale `com.android.alarm.permission.SET_ALARM` ajoutee au manifeste. Sans elle, ACTION_SET_ALARM et ACTION_SET_TIMER echouaient sur le Huawei (ActivityNotFound).
- Verifie sur telephone (APK installe, v5.5.29+) : heure, date, `calcule 2 fois 3` = 6, batterie 100 %, ouverture YouTube, onglets mails/videos, reveil 7 h enregistre dans dumpsys alarm, minuteur lance.
- Verifie serveur : `combien de photos` sans prefixe d'echec ; coffre et suppression video refusent proprement une cible inexistante.
### Lot 20 - Changement de FAI (07/12)

- Nouveau FAI : Free. IP LAN du PC desormais 192.168.1.187 (avant .118).
- Verifie : JARVIS /api/health = healthy, port 3000 en ecoute sur 0.0.0.0, node annonce 192.168.1.187, Ollama Debian toujours configure.
- Aucune IP codee en dur dans l'APK : recherche UDP / balayage /24 / Tailscale. Les anciennes mentions .118 dans ce document sont historiques.
- A verifier sur telephone : si un override serveur a ete saisi a la main dans les reglages, le remplacer par http://192.168.1.187:3000 ou le effacer.
- Correctif 07/12 : pare-feu Windows ouvert en entrant sur 3000/TCP, 3001/UDP (decouverte) et 3002/TCP, profil Prive apres passage de la carte Ethernet en Prive. Verifie depuis le telephone : LAN 3000 et 3002 joignables.
- APK : defaut LAN mis a jour de 192.168.1.118 vers 192.168.1.187 (build.gradle.kts + exemple VoiceUi). Verifie apres installation : `endpoint retenu : LAN http://192.168.1.187:3000`, liaison et ordre serveur OK.
### Lot 21 - Etude GitHub et routage (07/12)

- Etude de projets opensource : friday-mobile (commandes locales d'abord, honnetete sur l'action reelle), JarvisAI (offline-first + repli cloud), jarvis-voice (workflows deterministes, memoire, outils).
- Principe retenu : Bucher les phrases du quotidien en local ou deterministe, garder l'IA pour les exceptions, toujours dire qui a repondu.
- Correctif serveur : les ordres d'ouverture de contenu (fichier, note, video, rendez-vous...) ne modifient plus une permission par confusion de mots. Verifie apres redemarrage : `ouvre le fichier notes.txt` n'active plus `notes.read`.
- A noter : sans intention deterministe, l'ordre tombe dans la recherche web ; prochaine etape, replies deterministes pour notes/agenda avec cible.
- Ouverture deterministe : « ouvre la note X » et « ouvre le rendez-vous X » repondent depuis data/notes.json et data/agenda.json (recherche par numero, titre, corps ou lieu), avant toute recherche web.
- Reglages : une cle technique citee (« active notes.read ») reste un reglage, mais « ouvre le fichier notes.txt » n'active plus rien (garde-fou elargi).
- APK : « ouvre la note/un rendez-vous X » n'est plus capture par l'ouverture d'application ; le serveur traite la demande. « ouvre Notes » reste local.
- Verifie : note 2, note 1, rendez-vous dentiste ; desactivation puis reactivation de notes.read ; lint 0 ; APK debug compile.
- Documents : « ouvre le fichier/document X » repond depuis data/documents avec extrait reel, ou liste les fichiers presents, au lieu d'une recherche web. Les secrets evidents sont masques dans les extraits.
- Verifie : notes.txt temporaire ouvert puis supprime, fichier inconnu refuse en 422, redaction « Mot de passe •••• ».
- Verifie lecture reelle : 1518 photos (3.55 Go), 13 videos (339.3 Mo), 2 notes, 3 rendez-vous ; suppression video inconnue 404 ; scellement inconnu 404.
- APK inchange depuis 5.5.29 (correctif d'ouverture de note inclus) : aucune nouvelle installation necessaire.
### Lot 22 - Reponses incoherentes (07/12)

- Cause principale : des ordres d'action non couverts tombaient dans la recherche web (« ouvre » => filemagic.com).
- Serveur : garde-fou `clarify` pour tout verbe d'action sans cible/outil ; « ouvre » ne renvoie plus de page web.
- Serveur : « ouvre mes notes » liste le carnet (et non les fichiers du projet) ; « ouvre mes photos/videos/la galerie » liste la mediatheque ; « ouvre les reglages » ne modifie plus settings.write.
- APK : possessifs retires pour la navigation (« mes photos », « mes mails ») ; « galerie/pellicule » mappes sur Photos ; plus de prefixe « Aucune action executee » sur `clarify`.
- Verifie sur telephone : ouvre mes notes -> liste ; ouvre mes photos/reglages -> onglet local ; ouvre -> clarification propre ; ouvre la note plombier -> note 2.
### Lot 23 - Refus lisibles et petits ordres (07/12)

- Serveur : politesses locales (`merci`, `ca va`, `au revoir`, `aide`) sans recherche web.
- Serveur : « envoie un mail a X » ne liste plus la boite ; refus explicite si `emails.send` est coupe, sinon demande adresse/objet/texte.
- Serveur : suppression de photo par nom unique -> corbeille recuperable ; une date ambigue (plusieurs photos) est refusee sans toucher aux fichiers.
- Serveur : index photo mis a jour sans relire l'EXIF des 1518 fichiers (fin des timeouts de 40 s apres suppression).
- APK 5.5.31 : un 403/422 affiche la phrase du serveur, plus le JSON brut.
- Verifie sur telephone : merci -> reponse locale ; mail -> refus lisible ; supprime la photo -> demande de cible ; ouvre mes photos -> onglet PHOTOS.
### Lot 24 - Routage fin et rapidite (07/12)

- Serveur : l'heure et la date passent avant l'IA (fini les 20 s pour « quel jour sommes-nous »).
- Serveur : un verbe d'action non couvert renvoie une clarification immediate, sans recherche web ni IA lente.
- Serveur : recherche photo par lieu ou date (« photos de Madrid » -> 987, « photos du 25/11 » -> 287) au lieu du resume global.
- Serveur : « ouvre la galerie » liste les albums ; « prends une photo » et « envoie sur WhatsApp » sont refuses honnetement.
- Serveur : « ouvre le coffre » liste le contenu ; un fichier deja scelle n'est plus duplique.
- APK 5.5.32 : les recherches photo et « deja scelle » s'affichent sans prefixe « Aucune action executee ».
- Verifie sur telephone : photos du 25/11 -> 287 ; prends une photo -> refus lisible ; ouvre le coffre -> onglet local.
### Lot 25 - Identité, mémoire et rendez-vous (07/12)

- Serveur : « tu es qui », « bonjour monsieur », « salut JARVIS » donnent la présentation, plus de recherche Wikipédia.
- Serveur : « liste mes rendez-vous » énumère les 3 rendez-vous connus, pas seulement aujourd'hui.
- Serveur : une question personnelle sans souvenir fiable (« nom de mon chat », « qui est Paul ») répond qu'elle ne sait pas, sans recherche web ni invention.
- Serveur : « rappelle-moi qui est Paul » interroge la mémoire ; seul « rappelle-moi de … » crée une routine.
- Vérifié sur téléphone (APK 5.5.32 inchangé) : identité, mémoire absente et liste des rendez-vous lisibles.
- Aucun APK nouveau : changements côté serveur seulement.
### Lot 26 - IP, documents, vidéo, coffre et agenda (07/12)

- Serveur : « quel est mon IP » répond avec LAN/Tailscale, sans mémoire ni web.
- Serveur : « liste/combien de documents » liste réellement data/documents ; « ouvre le fichier IDEES_JARVIS.md » ouvre aussi les .md indexés du projet.
- Serveur : « montre la dernière vidéo » joue la plus récente ; « dernière photo » idem.
- Serveur : « sors la vidéo du coffre » sélectionne la vidéo scellée (plus de réponse ambiguë sur les doublons).
- Serveur : « prochaine réunion » reconnu ; « montre mon agenda » reste sur aujourd'hui.
- Vérifié localement après redémarrage du serveur (PID 21184). Aucun APK nouveau.
### Lot 27 - Vérif connexion et coffre (08/12)

- Vérifié : API 3000 (LAN + Tailscale) et portail 3002 répondent.
- Serveur : suppression coffre par type (« supprime la vidéo du coffre ») cible l'élément ; refus clair si `vault.delete` est désactivé. Rien supprimé.
- Doublon coffre conservé, routine d'essai conservée (en attente d'instruction explicite).
### Lot 28 - Accusés de réception et doublon coffre (08/12)

- Coffre : doublon de test retiré (1 copie conservée), `vault.delete` remis à désactivé.
- Serveur : « je vais regarder », « ok », « d'accord », « oui/non » répondent localement sans web ni timeout.
- Serveur : une phrase personnelle sans vrai point à rappeler ne déclenche plus la mémoire/web.
- Connexion APK : LAN/Tailscale vérifiés côté serveur ; test réel à faire sur le téléphone.
### Lot 29 - Fluidité voix/ping + APK 5.5.33 (08/12)

- Serveur : réponses locales courtes pour présence/connexion (« connecté ? », « tu m'entends ? », « réveillé ? ») et accusés (« ok », « je suis là », « réponds »), sans web ni timeout.
- Serveur : `/api/chat` reçoit les mêmes réponses rapides présence/accusé.
- APK 5.5.33 (`versionCode 608`) : `vault_open`, `conversation_context`, `routine_*` traités comme réponses informatives (plus de faux « Aucune action exécutée »).
- Build/install vérifiés sur `KVRGNVS4UC65FEQ4` (debug APK).
### Lot 30 - Voix naturelle et médiathèque Debian (13/12)

- Serveur : champ `spoken` (version parlable de chaque réponse) ; unités, horaires, URL, puces, parenthèses convertis pour la voix, texte affiché inchangé.
- Serveur : consignes de variété des ouvertures et de naturel oral (deux phrases max, chiffres en mots).
- APK 5.5.36 (`versionCode 611`) : normalisation vocale élargie, phrases regroupées en blocs (prosodie), pitch `0,93` / débit `0,98`, audio « assistant », reprise d'écoute 450 ms.
- Debian : photos et vidéos rapatriées depuis le PC dev — 1 583 photos (3,67 Go) et 13 vidéos (339 Mo), index reconstruit.
- Vignettes 480 px générées sur le PC (Debian sans sharp) et copiées : 1 581 fichiers, quelques dizaines de Ko au lieu de l'original.
- Deux HEIC non décodables localement (HEVC absent) : vignette = original, 564 Ko chacun, acceptable.
- Vérifié : `/api/v1/command` « montre mes photos » → `media_summary`, 1 583 photos ; vignette 12–24 Ko contre 2,4–5 Mo en pleine taille.
- Visionneuse : les originaux 50 Mpx saturaient le décodage du téléphone. Ajout de `size=view` (aperçu 1600 px, 220 Mo au total) et décodage échantillonné plafonné à 2048 px ; la galerie conserve l'original.
- APK 5.5.37 (`versionCode 612`) : visionneuse sur `size=view`, repli automatique sur l'original, journalisation taille reçue / dimensions affichées.
### Lot 31 - Messagerie : diagnostic connexion (13/12)

- État réel Debian : un compte Gmail (`fabrice.moriau@gmail.com`, IMAP 993 sécurisé, SMTP 587), structure valide mais **aucun mot de passe d'application** → liste en démonstration, `configured:false`.
- Réseau vérifié depuis Debian : `imap.gmail.com:993` et `smtp.gmail.com:587` joignables ; le test renvoie « SANS MOT DE PASSE — port joignable ».
- Permissions : lecture et synchronisation autorisées ; envoi et suppression désactivés.
- Serveur : la surveillance IMAP redémarre désormais après création, modification, changement de compte principal ou suppression, sans redémarrage du service.
- Diagnostic : le secret enregistré n'a pas la forme d'un mot de passe d'application Google (16 caractères). Google refuse IMAP/SMTP ; test renvoie 535.
- Reste à faire côté utilisateur : créer un mot de passe d'application Google (2FA active) et le saisir dans l'application (jamais dans le chat).

### Lot 32 - Vidéos : lecture mini/plein écran (14/12)

- Cause : le lecteur intégré et l'ouverture externe visaient `/play` (page HTML). `VideoView` attend un flux média.
- Vérifié serveur : `/api/v1/media/videos/:id/stream` renvoie `206 video/mp4` avec `Range`.
- Correctif APK 5.5.38 (`613`) : lecture intégrée sur `/stream` avec en-tête d'accès, bouton « Ouvrir dans le lecteur du téléphone », ouverture externe `video/*` avec repli navigateur.
- APK 5.5.39 (`614`) installée : bouton « PLEIN ÉCRAN » (dialog plein écran, contrôles médias, bouton fermer).