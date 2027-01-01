# Le Parrain MCP

Serveur **MCP (Model Context Protocol)** pour interroger l'annuaire de
parrainage [leparrain.com](https://leparrain.com) directement depuis un
assistant IA (ChatGPT, Claude…), avec **injection automatique du bon lien de
parrainage**.

> **Repo volontairement séparé du Parrain.** Aucun code source ni accès base du
> dépôt principal. Aucun secret n'est commité. Ce dépôt peut être public sans
> rien exposer.

---

## Version 0.3.0

- [Installation guidée](https://leparrain.com/connecteur-ia#connexion) pour Claude, ChatGPT, Codex et les autres clients.
- `/mcp` conserve cinq outils publics. `/mcp/auth` exige OAuth dès l’initialisation.
- `/mcp/openai` décrit aussi les outils personnels avant connexion. Ils répondent par un défi OAuth sans jamais lancer leur traitement tant que la personne n’est pas identifiée. Activer ce mode dans le plugin uniquement après mise à jour des métadonnées sur le site.
- Sept outils de compte supplémentaires : `match_my_programs`, `list_my_announcements`, `list_my_links`, `get_my_opportunities`, `get_program_reviews`, `rate_program_referral`, `report_referral_feedback`.
- Les sept actions qui publient ou envoient des données exigent `confirmed: true` après relecture. Le consentement du contact reste obligatoire en plus. Actualiser le catalogue des outils des clients. Une déclaration du client ne constitue pas à elle seule une preuve d’accord humain.
- Les comparaisons incluent des résultats structurés. Les requêtes personnelles ne sont plus copiées dans la télémétrie. Chaque appel revérifie l’identité, y compris après révocation.
- Le serveur web doit prendre en charge les nouvelles routes et les audiences avant d’activer le paquet mixte. Les comptes d’édition restent séparés.

## Démarrage rapide (POC)

```bash
npm install
cp .env.example .env     # ajustez LP_USER pour simuler un appelant connecté
npm run smoke            # tests de la logique et des garde-fous
npm start                # lance le serveur MCP (transport stdio)
```

Le POC tourne sur un **dataset d'exemple en mémoire** (`LP_DATA_MODE=sample`) :
aucune infra Le Parrain requise.

### Simuler un appelant

| `.env` | Comportement |
|--------|--------------|
| `LP_USER=` (vide) | Appelant **anonyme** → lien plateforme par défaut |
| `LP_USER=marie` | **Connectée**, a déjà publié des liens → ses liens ressortent |
| `LP_USER=zoe` | **Connectée** sans lien → lien plateforme + invitation à créer |

## Outils principaux

| Tool | Rôle |
|------|------|
| `search_programs` | Cherche des programmes, renvoie le lien résolu pour vous |
| `get_program` | Détail d'un programme + lien résolu |
| `get_best_referral` | Donne le lien de parrainage résolu pour une marque |
| `compare_programs` | Compare deux programmes et leurs liens |
| `search_blog` | Cherche dans les articles publiés |
| `create_announcement` | Publie **votre** annonce (compte connecté) |
| `list_pro_programs` | Liste les programmes partenaires acceptant des recommandations (connecté) |
| `recommend_contact` | Transmet un contact consentant après confirmation explicite (connecté) |
| `get_my_commissions` | Suit les commissions de recommandation du compte (connecté) |

Les outils de recommandation n'inscrivent et n'administrent aucun professionnel.
Ils sont réservés à l'utilisateur connecté qui recommande un contact consentant,
et ne renvoient pas les coordonnées du contact après l'envoi.

`suggest_program` n'est pas exposé par le serveur : sa file de modération
actuelle est en mémoire et ne garantit pas la conservation d'une proposition.

La logique de choix du lien (« chaîne de résolution ») est décrite dans
[`PLAN.md`](./PLAN.md).

## Brancher à un client MCP

### Option A — Remote (URL à coller, recommandé)

Serveur en ligne, **aucun fichier à éditer** : collez l'URL dans un connecteur
custom de ChatGPT / Claude.

```
https://leparrain.com/mcp
```

Sans connexion, les cinq outils de découverte en lecture seule sont disponibles :
`search_programs`, `get_program`, `get_best_referral`, `compare_programs` et
`search_blog`. Le lien servi est celui résolu pour un visiteur anonyme.
Les outils personnels, de publication et de transmission de données exigent un
compte Le Parrain connecté par OAuth. Un token fourni mais invalide déclenche
un défi OAuth ; une panne de l'API renvoie une erreur temporaire.
Endpoint de santé : `GET https://leparrain.com/mcp/health`.

Déploiement (serveur Plesk) : process PM2 `leparrain-mcp` (`src/http.js`, port
127.0.0.1:3005), reverse-proxy nginx `location /mcp` dans le `vhost_nginx.conf`
de leparrain.com. Process séparé : **aucun code ni base du Parrain**.

#### Authentification Bearer

Pour un client qui possède déjà un jeton, utilisez l’URL `https://leparrain.com/mcp`
et envoyez le jeton dans l’en-tête `Authorization: Bearer <jeton>`.
Si le client utilisait `?k=`, retirez ce paramètre de son URL.

Le serveur accepte encore `?k=` par défaut (`MCP_ALLOW_QUERY_TOKEN=true`).
La fin de prise en charge annoncée est le 31 mars 2027. Une fois les clients
migrés, définissez `MCP_ALLOW_QUERY_TOKEN=false` et redémarrez le processus
avec ce réglage pour refuser ce mode avec un HTTP 401. La date annoncée
ne change pas automatiquement le réglage. Si les deux modes sont présents,
le serveur utilise le Bearer.

Pour suivre la migration, les événements JSON `mcp_auth` comptent les
requêtes authentifiées par mode (`query` ou `bearer`) et par nom de produit
du User-Agent (64 caractères maximum). Le compteur repart de zéro à chaque
démarrage du processus. Les familles supplémentaires sont regroupées après
256 entrées par mode.

### Option B — Local (stdio)

**Claude Desktop** — `claude_desktop_config.json` :

```json
{
  "mcpServers": {
    "leparrain": {
      "command": "node",
      "args": ["/chemin/absolu/vers/leparrain-mcp/src/server.js"],
      "env": { "LP_DATA_MODE": "sample", "LP_USER": "" }
    }
  }
}
```

**Inspecteur officiel** (pour tester visuellement) :

```bash
npm run inspect
```

## Structure

```
src/
  server.js     # serveur MCP : branche les tools sur le protocole (stdio)
  core.js       # logique métier pure des tools (testable)
  resolver.js   # chaîne de résolution du lien + tirage pondéré
  data.js       # dataset d'exemple (remplacé par l'API en couche 2)
  flavor.js     # la voix du Parrain (clins d'œil The Mask)
test/smoke.js   # tests de la logique pure
landing/        # landing page de présentation
```

## Sécurité

- `.env` est gitignored. Ne commitez **jamais** de clé.
- En production (couche 2), le serveur tape l'**API publique** de leparrain.com
  via `LP_API_KEY` (fournie à l'exécution) — **jamais** d'accès base direct,
  jamais de source du Parrain dans ce repo.

— *Ssssplendide !*

### Retrouver ses parrainages

Livrer d’abord le site avec POST /api/mcp/discovery. L’outil privé match_my_programs envoie 1 à 50 couples domaine et indice validés par le membre dans le corps JSON. Aucun accès à sa messagerie. Aucun argument dans la télémétrie. Les résultats classés séparent les annonces existantes. Les interactions sur 30 jours ne sont pas des gains. Garder la validation habituelle avant publication.
