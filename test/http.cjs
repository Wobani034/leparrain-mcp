const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fixtureToken = require('node:crypto').randomUUID();
const programs = [
  {
    slug: 'qonto', name: 'Qonto', category: 'Banque', description: 'Compte professionnel.',
    has_referral_link: true, referral_link: 'https://example.com/qonto-ref', is_boosted: true,
  },
  {
    slug: 'boursobank', name: 'BoursoBank', category: 'Banque', description: 'Compte bancaire.',
    has_referral_link: true, referral_link: 'https://example.com/boursobank-ref', is_boosted: true,
  },
];

let usagePosts = 0;
let matches = 0;
const backend = http.createServer(async (req, res) => {
  let status = 200;
  let body;
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/mcp/me') {
    const token = req.headers.authorization;
    if (token === 'Bearer good' || token === `Bearer ${fixtureToken}`) body = { user_id: 'user-1', email: 'test@example.com', email_confirmed: true };
    else if (token === 'Bearer down') { status = 503; body = { error: 'unavailable' }; }
    else { status = 401; body = { error: 'invalid token' }; }
  } else if (url.pathname === '/api/public/programs') {
    const slug = url.searchParams.get('slug');
    body = { programs: slug ? programs.filter((p) => p.slug === slug) : programs };
  } else if (url.pathname === '/api/public/articles') {
    body = { articles: [{ title: 'Comparer les banques', url: 'https://leparrain.com/blog/banques' }] };
  } else if (url.pathname === '/api/mcp/announcements' && req.method === 'GET') {
    assert.equal(req.headers.authorization, 'Bearer good');
    body = { count: 1, announcements: [{ program: 'qonto', title: 'Ma fiche', status: 'PUBLISHED', internal: 'private-test-field' }] };
  } else if (url.pathname === '/api/mcp/discovery') {
    assert.equal(req.method, 'POST');
    assert.equal(url.search, '');
    assert.equal(req.headers.authorization, 'Bearer good');
    let data = '';
    for await (const chunk of req) data += chunk;
    assert.deepEqual(JSON.parse(data), { signals: [{ domain: 'qonto.com', evidence: 'facture' }] });
    matches++;
    body = { results: [{ slug: 'qonto', existing: true, internal: 'private-test-field' }], unmatched: [] };
  } else if (url.pathname === '/api/mcp/me/links') {
    body = { links: {} };
  } else if (url.pathname === '/api/mcp/usage' && req.method === 'POST') {
    usagePosts++;
    body = { ok: true };
  } else {
    status = 404;
    body = { error: 'not found' };
  }
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
});

async function request(base, method, params, authorization, userAgent) {
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  if (authorization) headers.authorization = authorization;
  if (userAgent) headers['user-agent'] = userAgent;
  const response = await fetch(base, {
    method: 'POST', headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }),
  });
  return { status: response.status, headers: response.headers, body: await response.json() };
}

async function withServer(apiBase, tempDir, allowQueryToken, run) {
  const ledgerPath = path.join(tempDir, 'ledger.jsonl');
  const env = { LP_DATA_MODE: 'api', LP_API_BASE_URL: apiBase, LP_LEDGER_PATH: ledgerPath, PORT: '0' };
  if (allowQueryToken !== undefined) env.MCP_ALLOW_QUERY_TOKEN = allowQueryToken;
  // Le serveur de test utilise uniquement sa configuration explicite.
  const child = spawn(process.execPath, [
    '-e', 'process.loadEnvFile = () => {}; import(process.argv[1])', path.join(__dirname, '../src/http.js'),
  ], { cwd: tempDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = once(child, 'close');
  let stdout = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  let stderr = '';
  let base;
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
    const match = stderr.match(/HTTP prêt sur (http:\/\/127\.0\.0\.1:\d+\/mcp)/);
    if (match) base = match[1];
  });

  try {
    for (let i = 0; !base && i < 100; i++) {
      if (child.exitCode !== null) throw new Error(`MCP exited early (code ${child.exitCode})`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(base, 'MCP failed to start');
    await run(base, ledgerPath);
  } finally {
    child.kill('SIGTERM');
    await closed;
    assert.ok(!stdout.includes(fixtureToken) && !stderr.includes(fixtureToken), 'Jeton dans les journaux');
    assert.ok(!stdout.includes('?k=') && !stderr.includes('?k='), 'URL avec jeton dans les journaux');
  }
  return stdout + '\n' + stderr;
}

async function testExistingRoutes(base, ledgerPath) {

    const init = await request(base, 'initialize', {
      protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'http-test', version: '1' },
    });
    assert.equal(init.status, 200);
    assert.ok(init.body.result?.protocolVersion);
    const info = init.body.result.serverInfo;
    assert.equal(info.title, 'Le Parrain');
    assert.equal(info.websiteUrl, 'https://leparrain.com');
    assert.deepEqual(info.icons.map((i) => i.sizes[0]), ['512x512', '64x64']);
    for (const icon of info.icons) {
      assert.equal(icon.mimeType, 'image/png');
      assert.match(icon.src, /^https:\/\/leparrain\.com\/.+\.png$/);
    }

    const anonymous = await request(base, 'tools/list');
    assert.equal(anonymous.status, 200);
    const anonTools = anonymous.body.result.tools.map((tool) => tool.name);
    for (const tool of anonymous.body.result.tools) {
      assert.equal(typeof tool.annotations?.readOnlyHint, 'boolean', `${tool.name} readOnlyHint`);
      assert.equal(typeof tool.annotations?.openWorldHint, 'boolean', `${tool.name} openWorldHint`);
      assert.equal(typeof tool.annotations?.destructiveHint, 'boolean', `${tool.name} destructiveHint`);
      assert.equal(tool.annotations.readOnlyHint, tool.name !== 'search_programs', `${tool.name} logging annotation`);
    }
    for (const tool of ['search_programs', 'get_program', 'get_best_referral', 'compare_programs', 'search_blog']) {
      assert.ok(anonTools.includes(tool), `${tool} must be public`);
    }
    for (const tool of ['suggest_program', 'create_announcement', 'get_my_earnings', 'recommend_contact']) {
      assert.ok(!anonTools.includes(tool), `${tool} must require a user`);
    }

    assert.equal(anonTools.length, 5);
    const mixed = base + '/openai';
    const inventory = (await request(mixed, 'tools/list')).body.result.tools;
    assert.equal(inventory.length, 21);
    const account = inventory.find(t => t.name === 'list_my_announcements');
    assert.deepEqual(account._meta.securitySchemes, [{ type: 'oauth2', scopes: ['mcp'] }]);
    const challenge = await request(mixed, 'tools/call', { name: account.name, arguments: {} });
    assert.equal(challenge.body.result.isError, true);
    assert.match(challenge.body.result._meta['mcp/www_authenticate'][0], /mcp\/openai/);
    const calls = [
      ['search_programs', { query: 'banque' }, 'Qonto'],
      ['get_program', { slug: 'qonto' }, 'qonto-ref'],
      ['get_best_referral', { slug: 'qonto' }, 'qonto-ref'],
      ['compare_programs', { slug_a: 'qonto', slug_b: 'boursobank' }, 'BoursoBank'],
      ['search_blog', { query: 'banques' }, 'Comparer les banques'],
    ];
    for (const [name, args, expected] of calls) {
      const result = await request(base, 'tools/call', { name, arguments: args });
      assert.equal(result.status, 200, `${name}: ${JSON.stringify(result.body)}`);
      assert.match(JSON.stringify(result.body), new RegExp(expected), name);
      if (name === 'compare_programs') {
        assert.equal(result.body.result.structuredContent.a.slug, 'qonto');
        assert.equal(result.body.result.structuredContent.authenticated, false);
      }
    }
    assert.ok(fs.readFileSync(ledgerPath, 'utf8').trim(), 'search_programs writes placement ledger');
    assert.equal(usagePosts, 0, 'anonymous reads do not POST usage records');
    const protectedCall = await request(base, 'tools/call', { name: 'create_announcement', arguments: {} });
    assert.equal(protectedCall.status, 200);
    assert.ok(protectedCall.body.error || protectedCall.body.result?.isError);

    const connected = await request(base, 'tools/list', undefined, 'Bearer good');
    assert.equal(connected.status, 200);
    const connectedTools = connected.body.result.tools.map((tool) => tool.name);
    for (const tool of connected.body.result.tools) {
      assert.equal(typeof tool.annotations?.readOnlyHint, 'boolean', `${tool.name} readOnlyHint`);
      assert.equal(typeof tool.annotations?.openWorldHint, 'boolean', `${tool.name} openWorldHint`);
      assert.equal(typeof tool.annotations?.destructiveHint, 'boolean', `${tool.name} destructiveHint`);
      assert.equal(tool.annotations.readOnlyHint, false, `${tool.name} may write usage logs`);
    }
    for (const name of ['delete_announcement', 'update_announcement', 'recommend_contact']) {
      const tool = connected.body.result.tools.find((entry) => entry.name === name);
      assert.equal(tool.annotations.destructiveHint, true, `${name} can irreversibly change data`);
    }
    for (const tool of ['create_announcement', 'get_my_earnings']) {
      assert.ok(connectedTools.includes(tool), `${tool} must be available to connected users`);
    }
    assert.ok(!connectedTools.includes('suggest_program'), 'in-memory suggestions must not be exposed');
    const match = { name: 'match_my_programs', arguments: { signals: [{ domain: 'qonto.com', evidence: 'facture' }] } };
    assert.ok(!anonTools.includes(match.name));
    assert.equal((await request(mixed, 'tools/call', match)).body.result.isError, true);
    for (const extra of [{ domain: 'x@qonto.com' }, { code: 'private' }, { evidence: 'newsletter' }]) {
      const bad = { ...match, arguments: { signals: [{ ...match.arguments.signals[0], ...extra }] } };
      const rejected = await request(mixed, 'tools/call', bad, 'Bearer good');
      assert.ok(rejected.body.error || rejected.body.result?.isError);
    }
    assert.equal(matches, 0);
    const found = await request(mixed, 'tools/call', match, 'Bearer good');
    assert.equal(matches, 1);
    assert.deepEqual(found.body.result.structuredContent.results, [{ slug: 'qonto', existing: true }]);
    assert.doesNotMatch(JSON.stringify(found.body), /private-test-field/);
    const mine = await request(base, 'tools/call', { name: account.name, arguments: {} }, 'Bearer good');
    assert.equal(mine.body.result.structuredContent.announcements[0].title, 'Ma fiche');
    assert.doesNotMatch(JSON.stringify(mine.body), /private-test-field/);
    for (const name of ['rate_program_referral', 'report_referral_feedback', 'create_announcement',
      'update_announcement', 'delete_announcement', 'request_cashback', 'recommend_contact']) {
      assert.ok(inventory.find(t => t.name === name).inputSchema.required.includes('confirmed'));
    }
    const connectedRead = await request(base, 'tools/call', { name: 'get_program', arguments: { slug: 'qonto' } }, 'Bearer good');
    assert.equal(connectedRead.status, 200);
    for (let i = 0; usagePosts === 0 && i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(usagePosts > 0, 'connected reads POST usage records');

    for (const invalid of ['Bearer bad', 'Basic bad']) {
      const result = await request(base, 'tools/list', undefined, invalid);
      assert.equal(result.status, 401);
      assert.match(result.headers.get('www-authenticate'), /oauth-protected-resource/);
    }
    // /mcp/auth : 401 sans token, avec métadonnées propres à cette ressource.
    const authUrl = `${base}/auth`;
    const noToken = await request(authUrl, 'initialize', {
      protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'http-test', version: '1' },
    });
    assert.equal(noToken.status, 401);
    assert.equal(noToken.headers.get('www-authenticate'),
      'Bearer resource_metadata="https://leparrain.com/.well-known/oauth-protected-resource/mcp/auth"');
    const badToken = await request(authUrl, 'tools/list', undefined, 'Bearer bad');
    assert.equal(badToken.status, 401);
    assert.match(badToken.headers.get('www-authenticate'), /resource_metadata=".*\/mcp\/auth", error="invalid_token"$/);
    const getNoToken = await fetch(authUrl, { headers: { accept: 'text/event-stream' } });
    assert.equal(getNoToken.status, 401);
    const goodAuth = await request(authUrl, 'tools/list', undefined, 'Bearer good');
    assert.equal(goodAuth.status, 200);
    assert.ok(goodAuth.body.result.tools.some((t) => t.name === 'create_announcement'));
    // /mcp inchangé : anonyme toujours OK, sans WWW-Authenticate.
    assert.equal(init.headers.get('www-authenticate'), null);

    const unavailable = await request(base, 'tools/list', undefined, 'Bearer down');
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.headers.get('www-authenticate'), null);
    console.log('  ✓ HTTP MCP: anonymous discovery, protected tools, OAuth challenge, backend outage');
}

async function testAuthModes(apiBase, tempDir, flag) {
  const agent = 'TestMigration';
  const longAgent = 'Client'.repeat(12);
  const logs = await withServer(apiBase, tempDir, flag, async (base) => {
    const queryUrl = `${base}/auth?k=${fixtureToken}`;
    const userAgent = `${agent}/1.0 ${fixtureToken}`;
    const query = await request(queryUrl, 'tools/list', undefined, undefined, userAgent);
    if (flag === 'false') {
      assert.equal(query.status, 401);
      assert.match(query.body.error.message, /Authorization: Bearer/);
      assert.match(query.headers.get('www-authenticate'), /oauth-protected-resource/);
    } else {
      assert.equal(query.status, 200);
      assert.ok(query.body.result.tools.some((t) => t.name === 'create_announcement'));
      const unsupported = await fetch(queryUrl, { headers: { 'user-agent': userAgent } });
      assert.equal(unsupported.status, 405);
      for (const response of [query, unsupported]) {
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(response.headers.get('deprecation'), 'true');
        assert.match(response.headers.get('sunset'), /^Wed, 31 Mar 2027 \d\d:\d\d:\d\d GMT$/);
        assert.match(response.headers.get('link'), /rel="deprecation"/);
        assert.equal(response.headers.get('warning'), null);
      }
    }
    const bearer = await request(`${base}/auth?k=ignored`, 'tools/list', undefined, `Bearer ${fixtureToken}`, userAgent);
    assert.equal(bearer.status, 200);
    assert.ok(bearer.body.result.tools.some((t) => t.name === 'create_announcement'));
    assert.equal(bearer.headers.get('deprecation'), null);
    assert.equal(bearer.headers.get('sunset'), null);
    const otherClient = await request(base, 'tools/list', undefined, `Bearer ${fixtureToken}`, longAgent);
    assert.equal(otherClient.status, 200);
  });
  const events = logs.split('\n').filter((line) => line.includes('"userAgent"')).map((line) => JSON.parse(line.slice(line.indexOf('{'))));
  const counts = (mode, userAgent = agent) => events
    .filter((event) => event.mode === mode && event.userAgent === userAgent)
    .map((event) => event.count);
  assert.deepEqual(counts('query'), flag === 'false' ? [] : [1, 2]);
  assert.deepEqual(counts('bearer'), [1]);
  assert.deepEqual(counts('bearer', longAgent.slice(0, 64)), [1]);
}

async function main() {
  backend.listen(0, '127.0.0.1');
  await once(backend, 'listening');
  const apiBase = `http://127.0.0.1:${backend.address().port}`;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'leparrain-mcp-http-'));
  try {
    await withServer(apiBase, tempDir, undefined, testExistingRoutes);
    for (const flag of [undefined, 'true', 'false']) await testAuthModes(apiBase, tempDir, flag);
    console.log('  ✓ HTTP MCP : transition vers Bearer, compteurs et confidentialité des journaux');
  } finally {
    backend.close();
    await once(backend, 'close');
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
