// Toolzweb Planner: Google sign-in, sessions and online saving (Cloudflare D1).
// Routes handled here:
//   /planner                 the app page
//   /api/auth/login          send the user to Google
//   /api/auth/callback       Google sends the user back here
//   /api/auth/logout         sign out
//   /api/me                  who is signed in
//   /api/planner/data        GET = load this user's data, PUT = save it
//
// Needs in wrangler.jsonc: a D1 binding called DB and a var GOOGLE_CLIENT_ID.
// Needs in Cloudflare (Settings > Variables and Secrets): a secret GOOGLE_CLIENT_SECRET.

const ORIGIN = 'https://toolzweb.com';
const REDIRECT = ORIGIN + '/api/auth/callback';
const SESSION_DAYS = 30;
const MAX_DATA = 900 * 1024; // about 900 KB of planner data per user

const json = (o, s = 200, extra = {}) => new Response(JSON.stringify(o), {status: s, headers: {'content-type': 'application/json', 'cache-control': 'no-store', ...extra}});
const rand = n => { const b = new Uint8Array(n); crypto.getRandomValues(b); return [...b].map(x => x.toString(16).padStart(2, '0')).join(''); };
const sha = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(x => x.toString(16).padStart(2, '0')).join('');
const cookie = (req, name) => { const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)')); return m ? m[1] : null; };
const setCookie = (name, val, maxAge) => `${name}=${val}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

// Create the tables the first time (safe to run again).
let ready = false;
async function setup(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, google_sub TEXT UNIQUE NOT NULL, email TEXT, name TEXT, created_at TEXT, last_login TEXT)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS planner_data (user_id TEXT PRIMARY KEY, doc TEXT NOT NULL, updated_at TEXT)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id)`)
  ]);
  ready = true;
}

async function currentUser(req, env) {
  const tok = cookie(req, 'tw_session');
  if (!tok) return null;
  const row = await env.DB.prepare(`SELECT u.id, u.email, u.name, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).bind(await sha(tok)).first();
  if (!row || row.expires_at < Date.now()) return null;
  return row;
}

// Blocks other websites from saving into a user's account.
const sameOrigin = req => { const o = req.headers.get('origin'); return !o || o === ORIGIN; };

async function login(env) {
  const state = rand(16);
  const p = new URLSearchParams({client_id: env.GOOGLE_CLIENT_ID, redirect_uri: REDIRECT, response_type: 'code', scope: 'openid email profile', state, prompt: 'select_account'});
  return new Response(null, {status: 302, headers: {location: 'https://accounts.google.com/o/oauth2/v2/auth?' + p, 'set-cookie': setCookie('tw_state', state, 600), 'cache-control': 'no-store'}});
}

async function callback(req, env, u) {
  const back = (msg) => new Response(null, {status: 302, headers: {location: '/planner' + (msg ? '?error=' + encodeURIComponent(msg) : ''), 'set-cookie': setCookie('tw_state', '', 0)}});
  const code = u.searchParams.get('code'), state = u.searchParams.get('state');
  if (u.searchParams.get('error')) return back('Sign-in was cancelled.');
  if (!code || !state || state !== cookie(req, 'tw_state')) return back('Sign-in expired. Please try again.');
  if (!env.GOOGLE_CLIENT_SECRET) return back('Sign-in is not set up yet (missing secret).');
  const r = await fetch('https://oauth2.googleapis.com/token', {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: REDIRECT, grant_type: 'authorization_code'})});
  if (!r.ok) return back('Google sign-in failed. Please try again.');
  const t = await r.json();
  // The ID token came straight from Google over HTTPS, so its contents can be read directly.
  let info;
  try { info = JSON.parse(atob(t.id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch (e) { return back('Google sign-in failed.'); }
  if (info.aud !== env.GOOGLE_CLIENT_ID || !['accounts.google.com', 'https://accounts.google.com'].includes(info.iss) || info.exp * 1000 < Date.now() || !info.sub) return back('Google sign-in could not be checked.');
  const now = new Date().toISOString();
  let user = await env.DB.prepare(`SELECT id FROM users WHERE google_sub = ?`).bind(info.sub).first();
  if (user) await env.DB.prepare(`UPDATE users SET email = ?, name = ?, last_login = ? WHERE id = ?`).bind(info.email || '', info.name || '', now, user.id).run();
  else { user = {id: crypto.randomUUID()}; await env.DB.prepare(`INSERT INTO users (id, google_sub, email, name, created_at, last_login) VALUES (?, ?, ?, ?, ?, ?)`).bind(user.id, info.sub, info.email || '', info.name || '', now, now).run(); }
  const tok = rand(32);
  await env.DB.prepare(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)`).bind(await sha(tok), user.id, Date.now() + SESSION_DAYS * 864e5).run();
  await env.DB.prepare(`DELETE FROM sessions WHERE expires_at < ?`).bind(Date.now()).run();
  const h = new Headers({location: '/planner', 'cache-control': 'no-store'});
  h.append('set-cookie', setCookie('tw_session', tok, SESSION_DAYS * 86400));
  h.append('set-cookie', setCookie('tw_state', '', 0));
  return new Response(null, {status: 302, headers: h});
}

async function logout(req, env) {
  const tok = cookie(req, 'tw_session');
  if (tok) await env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(await sha(tok)).run();
  return new Response(null, {status: 302, headers: {location: '/planner', 'set-cookie': setCookie('tw_session', '', 0)}});
}

async function data(req, env) {
  const user = await currentUser(req, env);
  if (!user) return json({error: 'Please sign in.'}, 401);
  if (req.method === 'GET') {
    const row = await env.DB.prepare(`SELECT doc, updated_at FROM planner_data WHERE user_id = ?`).bind(user.id).first();
    return json({data: row ? JSON.parse(row.doc) : null, updated_at: row ? row.updated_at : null});
  }
  if (req.method === 'PUT') {
    if (!sameOrigin(req)) return json({error: 'Not allowed.'}, 403);
    const text = await req.text();
    if (text.length > MAX_DATA) return json({error: 'Your planner is too big to save.'}, 413);
    try { JSON.parse(text); } catch (e) { return json({error: 'Bad data.'}, 400); }
    const now = new Date().toISOString();
    await env.DB.prepare(`INSERT INTO planner_data (user_id, doc, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET doc = excluded.doc, updated_at = excluded.updated_at`).bind(user.id, text, now).run();
    return json({ok: true, updated_at: now});
  }
  return json({error: 'Method not allowed.'}, 405);
}

// Returns a Response if this request belongs to the planner, otherwise null.
export async function handlePlanner(req, env, u) {
  const p = u.pathname;
  if (p !== '/planner' && !p.startsWith('/api/auth/') && p !== '/api/me' && p !== '/api/planner/data') return null;
  if (p === '/planner') return new Response(PAGE, {headers: {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store'}});
  if (!env.DB) return json({error: 'Database not connected.'}, 500);
  await setup(env.DB);
  if (p === '/api/auth/login') return login(env);
  if (p === '/api/auth/callback') return callback(req, env, u);
  if (p === '/api/auth/logout') return logout(req, env);
  if (p === '/api/me') { const user = await currentUser(req, env); return json(user ? {signedIn: true, name: user.name, email: user.email} : {signedIn: false}); }
  if (p === '/api/planner/data') return data(req, env);
  return json({error: 'Not found.'}, 404);
}

// ---------------- The page shell: the app itself is in the planner-app folder ----------------
// To force browsers to load new versions of the app files, raise V (1, 2, 3...).
const V = 1;
const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kit & Bundle Stock Planner | Toolzweb</title>
<meta name="description" content="Plan stock for kits, bundles and spare parts: what to order, when you run short and what it costs. Free, sign in with Google.">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;600;700&display=swap">
<link rel="stylesheet" href="/app/style.css?v=${V}">
<script defer src="/app/settings.js?v=${V}"></script>
<script defer src="/app/core.js?v=${V}"></script>
<script defer src="/app/items.js?v=${V}"></script>
<script defer src="/app/kits.js?v=${V}"></script>
<script defer src="/app/stock.js?v=${V}"></script>
<script defer src="/app/plan.js?v=${V}"></script>
</head>
<body>
<div class="wrap" id="app"><p class="muted">Loading...</p></div>
</body>
</html>`;
