#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────
// Le Parrain MCP — entrée HTTP (serveur REMOTE, URL à coller).
//
// Expose le serveur MCP en "Streamable HTTP" pour que ChatGPT / Claude
// s'y connectent via une simple URL (ex: https://leparrain.com/mcp).
//
// Mode STATELESS (un serveur + transport par requête) + réponses JSON
// (enableJsonResponse) → passe proprement derrière Cloudflare/nginx,
// sans complications de buffering SSE.
//
// Lecture publique sans token ; les outils personnels restent réservés aux
// appels authentifiés. Un token fourni mais invalide déclenche le défi OAuth.
// ─────────────────────────────────────────────────────────────

import "./env.js"; // DOIT rester en premier (charge .env avant les autres imports)
import http from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { buildServer } from "./build-server.js";
import { readLedger } from "./ledger.js";
import { validateToken, BACKEND_UNAVAILABLE } from "./backend.js";

const PORT = Number(process.env.PORT || process.env.MCP_HTTP_PORT || 3005);
const MCP_PATH = process.env.MCP_PATH || "/mcp";
// Point d'entrée « connexion obligatoire » : même serveur MCP, mais tout appel
// sans bearer valide reçoit 401 + WWW-Authenticate (certains clients, ex. Grok,
// ne lancent OAuth que sur un 401). /mcp reste anonyme-OK.
const AUTH_PATH = `${MCP_PATH}/auth`;
const allowQueryToken = process.env.MCP_ALLOW_QUERY_TOKEN?.trim().toLowerCase() !== "false";
const authCounts = { bearer: new Map(), query: new Map() };
const bearerDoc = "https://github.com/Wobani034/leparrain-mcp/blob/main/README.md#authentification-bearer";

function recordAuth(mode, rawAgent, bearer, queryToken) {
  // Ne garder que le nom de produit : les commentaires et versions sont libres.
  const product = /^([a-z0-9._-]+)(?:\/|\s|$)/i.exec(rawAgent || "")?.[1];
  let userAgent = product && ![bearer, queryToken].some((value) => value && product.includes(value))
    ? product.slice(0, 64) : "(inconnu)";
  const counts = authCounts[mode];
  if (!counts.has(userAgent) && counts.size >= 256) userAgent = "(autres)";
  const count = (counts.get(userAgent) || 0) + 1;
  counts.set(userAgent, count);
  console.info(JSON.stringify({ event: "mcp_auth", mode, userAgent, count }));
  return userAgent;
}

const PLATFORM_OWNER = process.env.LP_PLATFORM_OWNER || "antoine";
// Base publique pour le défi OAuth (resource_metadata du 401).
const PUBLIC_BASE = (process.env.LP_PUBLIC_BASE || "https://leparrain.com").replace(/\/+$/, "");

// Page affichée à un NAVIGATEUR qui ouvre /mcp à la main (humain). Les clients
// MCP peuvent découvrir l'annuaire sans compte et se connecter pour agir.
const LANDING_HTML = `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Connecteur IA — Le Parrain</title><style>
:root{--bg:#0b1220;--card:#121a2b;--fg:#e8eef9;--muted:#9fb0c9;--primary:#3B82F6;--accent:#00D4FF;--border:#1f2b40}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg);color:var(--fg);font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:1.5rem}
.card{max-width:34rem;background:var(--card);border:1px solid var(--border);border-radius:1rem;padding:2rem}
h1{margin:.2rem 0 .6rem;font-size:1.45rem}
.badge{display:inline-block;font-size:.7rem;letter-spacing:.05em;text-transform:uppercase;color:var(--accent);border:1px solid var(--border);border-radius:999px;padding:.2rem .6rem}
p{color:var(--muted);line-height:1.6}ol{color:var(--muted);line-height:1.8;padding-left:1.2rem}
code{background:#0b1220;border:1px solid var(--border);border-radius:.4rem;padding:.15rem .4rem;color:var(--fg);font-size:.85em}
a.btn{display:inline-block;margin-top:1rem;background:linear-gradient(135deg,var(--primary),var(--accent));color:#04121f;font-weight:600;text-decoration:none;padding:.6rem 1.1rem;border-radius:.6rem}
.foot{margin-top:1.4rem;font-size:.82rem;color:var(--muted)}.foot a{color:var(--accent)}
</style></head><body><div class="card">
<span class="badge">Connecteur IA</span>
<h1>Le Parrain — connecteur pour assistants</h1>
<p>Cette adresse permet à un assistant IA (Claude, ChatGPT) d'interroger l'annuaire de parrainage Le Parrain sans compte. Connectez-vous pour publier vos liens ou accéder à vos données personnelles. Elle n'est pas faite pour être ouverte dans un navigateur — d'où ce message.</p>
<p style="color:var(--fg)"><strong>Pour l'utiliser dans Claude :</strong></p>
<ol><li>Réglages → <strong>Connecteurs</strong> → <em>Ajouter un connecteur personnalisé</em>.</li>
<li>Collez l'adresse <code>https://leparrain.com/mcp</code>.</li>
<li>Explorez les programmes directement. Pour publier ou consulter votre compte, cliquez sur <strong>« Se connecter »</strong>.</li></ol>
<a class="btn" href="https://leparrain.com/connecteur-ia">Comment ça marche</a>
<div class="foot">Vous cherchiez le site ? <a href="https://leparrain.com">leparrain.com</a></div>
</div></body></html>`;

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > 1_000_000) req.destroy(); // garde-fou taille
    });
    req.on("end", () => {
      if (!data) return resolve(undefined);
      try {
        resolve(JSON.parse(data));
      } catch {
        resolve(Symbol.for("invalid-json"));
      }
    });
    req.on("error", () => resolve(undefined));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");

  // Petit endpoint de santé pour vérifier le déploiement.
  if (url.pathname === "/health" || url.pathname === `${MCP_PATH}/health`) {
    return send(res, 200, { ok: true, service: "leparrain-mcp", transport: "http" });
  }

  // Journal PUBLIC des placements boostés — preuve d'équité (« pas du pipo »).
  // Lecture seule. Rejouez le code open-source sur ces entrées pour vérifier.
  if (url.pathname === "/mcp/ledger" || url.pathname === "/ledger") {
    const limit = Math.min(1000, Math.max(1, parseInt(url.searchParams.get("limit") || "200", 10)));
    return send(res, 200, {
      service: "leparrain-mcp",
      doc: "Round-robin pondéré déterministe. Chaque entrée: {seed, slots:[{slug,weight}], featured}. Rejouez pickWeighted(slots, seed+'#0') → doit donner 'featured'. Code: github.com/Wobani034/leparrain-mcp/blob/main/src/boost.js",
      entries: readLedger(limit),
    });
  }

  const requireAuth = url.pathname === AUTH_PATH;
  if (url.pathname !== MCP_PATH && !requireAuth) {
    return send(res, 404, { error: "not_found", hint: `Le endpoint MCP est ${MCP_PATH}` });
  }

  // Préflight CORS (au cas où un client navigateur sonde) — sans auth.
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "authorization, content-type, mcp-protocol-version",
    });
    return res.end();
  }

  // Visite NAVIGATEUR (humain) : page d'explication. Les clients MCP envoient
  // Accept: application/json/event-stream et accèdent aux outils publics.
  if (req.method === "GET" && (req.headers["accept"] || "").includes("text/html")) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(LANDING_HTML);
  }

  // ── Authentification (spec d'auth MCP) ──────────────────────────
  // Token via header `Authorization: Bearer` (OAuth « Se connecter ») OU `?k=`
  // (lien legacy). Sans token, l'appelant est anonyme. Un token fourni mais
  // invalide déclenche le défi OAuth, sans accès aux outils personnels.
  const authz = req.headers["authorization"] || "";
  const bearer = /^Bearer\s+(.+)$/i.exec(authz)?.[1]?.trim() || "";
  const queryToken = url.searchParams.get("k") || "";
  const queryDisabled = !allowQueryToken && !bearer && url.searchParams.has("k");
  const token = bearer || (allowQueryToken ? queryToken : "");
  const attemptedAuth = Boolean(authz) || url.searchParams.has("k");
  const identity = token ? await validateToken(token) : null;
  // LP injoignable : c'est une panne de NOTRE côté, pas un token périmé. On
  // répond 503 (retryable) et SURTOUT pas 401 + WWW-Authenticate, qui ferait
  // jeter la session au connecteur et obligerait à recliquer « Se connecter ».
  if (identity === BACKEND_UNAVAILABLE) {
    res.writeHead(503, { "retry-after": "10", "content-type": "application/json" });
    return res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Le Parrain est momentanément indisponible. Réessayez dans quelques instants.",
        },
        id: null,
      })
    );
  }
  if ((attemptedAuth || requireAuth) && !identity?.user_id) {
    // RFC 9728 : métadonnées par ressource (insertion du chemin après /.well-known/...).
    const meta = `${PUBLIC_BASE}/.well-known/oauth-protected-resource${requireAuth ? AUTH_PATH : ""}`;
    // RFC 6750 : error="invalid_token" seulement si un token a été fourni.
    const err = attemptedAuth ? `, error="invalid_token"` : "";
    res.writeHead(401, {
      "www-authenticate": `Bearer resource_metadata="${meta}"${err}`,
      "content-type": "application/json",
    });
    return res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        error: {
          code: -32001,
          message: queryDisabled
            ? "Le jeton en URL est désactivé. Utilisez l’en-tête Authorization: Bearer <jeton>."
            : "Authentification requise : connectez-vous à Le Parrain.",
        },
        id: null,
      })
    );
  }
  const client = identity?.user_id
    ? recordAuth(bearer ? "bearer" : "query", req.headers["user-agent"], bearer, queryToken)
    : null;
  if (identity?.user_id && !bearer) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Deprecation", "true");
    res.setHeader("Sunset", "Wed, 31 Mar 2027 23:59:59 GMT");
    res.setHeader("Link", `<${bearerDoc}>; rel="deprecation"`);
  }
  const caller = {
    user: identity?.user_id || null,
    email: identity?.email || null,
    emailConfirmed: identity?.email_confirmed || false,
    platformOwner: PLATFORM_OWNER,
    token,
    client,
  };

  // En stateless, seul POST porte du JSON-RPC.
  if (req.method !== "POST") {
    return send(res, 405, {
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method Not Allowed: utilisez POST (mode stateless)." },
      id: null,
    });
  }

  const body = await readJsonBody(req);
  if (body === Symbol.for("invalid-json")) {
    return send(res, 400, {
      jsonrpc: "2.0",
      error: { code: -32700, message: "Parse error" },
      id: null,
    });
  }

  const mcp = buildServer({ caller });
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless
    enableJsonResponse: true, // réponses JSON (CF-friendly)
  });

  res.on("close", () => {
    transport.close();
    mcp.close();
  });

  try {
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch {
    console.error("[leparrain-mcp] erreur interne lors du traitement MCP");
    if (!res.headersSent) {
      send(res, 500, {
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal server error" },
        id: null,
      });
    }
  }
});

server.listen(PORT, "127.0.0.1", () => {
  const address = server.address();
  console.error(
    `[leparrain-mcp] HTTP prêt sur http://127.0.0.1:${address.port}${MCP_PATH} — C'est du sssolide !`
  );
});
