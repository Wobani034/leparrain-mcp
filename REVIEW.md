# REVIEW.md

Règles de relecture pour `/code-review`. Le contexte du dépôt reste dans `README.md` et `PLAN.md` : ce fichier ne le répète pas. Les règles ci-dessous sont **bloquantes** sauf mention contraire.

## Bloquant propre à leparrain-mcp

- Dépôt public : aucun secret, aucune source ni donnée interne du dépôt Le Parrain, aucun accès direct à la base. Le serveur passe uniquement par l'API publique de leparrain.com avec `LP_API_KEY` fournie à l'exécution.
- Aucune clé, aucun jeton, aucun nom d'utilisateur réel dans les tests, exemples ou fixtures (le mode `sample` reste fictif).
- Les outils de découverte restent en lecture seule et accessibles sans compte. Les outils personnels, de publication ou de transmission d'un contact exigent la connexion OAuth ; `recommend_contact` demande une confirmation explicite et ne renvoie jamais les coordonnées du contact.
- `suggest_program` n'est pas exposé tant que sa file de modération n'est pas persistante.
- Authentification par `Authorization: Bearer`. Le paramètre `?k=` est toléré jusqu'au 31 mars 2027 : ne jamais l'étendre ni journaliser sa valeur.
- Le lien de parrainage servi suit la chaîne de résolution de `PLAN.md` : une PR qui la modifie le dit et ajoute des tests dans `test/smoke.js`.
- Déploiement (processus PM2 `leparrain-mcp`, nginx `/mcp`) : validation d'Antoine avant toute mise en ligne.

## Bloquant : sécurité et déploiement

- Aucun secret en dur (clé API, token, mot de passe, URL privée avec jeton) dans le code, un skill, un prompt ou un message. Les identifiants vivent dans `.env`, jamais suivi par Git ; `.env.example` ne contient que des valeurs factices.
- Aucun push ni déploiement en production d'un changement majeur ou risqué sans la validation explicite d'Antoine. Risqué : migration de base ou de schéma, authentification, sessions, paiement, suppression ou réécriture de données, DNS, SSL, nginx, Plesk, montée de version majeure. Le plan, les tests faits et le retour arrière doivent figurer dans la PR.
- Aucun script ni navigation automatisée ne suit les liens d'un back-office tiers pour le cartographier. Toute interaction avec une interface d'administration tierce passe par une liste blanche explicite d'URL, jamais par un préfixe large ni une liste d'exclusion. Segments interdits : `delete`, `remove`, `endis`, `disable`, `off`, `suspend`, `reset`, `logout`.
- Toute facture se crée uniquement dans Qonto. Aucun PDF de facture généré par script, même en « projet ».

## Rédaction française

Tout texte visible (interface, pages, emails, articles) suit le skill `charte-redaction-fr`. À refuser :
- un espace entre un nombre et `€` ou `%` (`380 000€`, `5%`, jamais `380 000 €`) ;
- un tiret cadratin (—) ou demi-cadratin (–) dans un texte publié ;
- « on » comme sujet, tutoiement, anglais non défini sur un site FR ;
- les tics bannis de la charte (« n'hésitez pas à », « incontournable », « il est essentiel de »…) et les superlatifs sans preuve ;
- une statistique, une citation ou une URL inventée ; un `<a href>` existant supprimé lors d'une réécriture ;
- une promesse de résultat (financier, fiscal, juridique, SEO).

## Conventions de code et de dépôt

- Node.js en CommonJS (`require` / `module.exports`), pas d'ESM. Un `launcher.js` par tâche.
- Dépendances en plage semver (`"^16"`) : ni version figée sans justification, ni `"latest"`. Si une dépendance casse, corriger le code, pas la version.
- Valeurs de listes déroulantes en base, pas en dur dans les formulaires.
- Pas de copies « X 2 », « copie », `.backup` ou `-old` : Git est l'historique. Pas de fichier parasite à la racine.
- Branches courtes : au-delà de 20 commits d'avance ou 14 jours sans fusion, réconcilier ou fermer.
