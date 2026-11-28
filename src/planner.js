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

// ---------------- The page (part one: sign-in + saving test) ----------------
const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kit & Bundle Stock Planner | Toolzweb</title>
<meta name="description" content="Plan stock for kits, bundles and spare parts. Sign in with Google and your planner is saved online.">
<meta name="robots" content="noindex">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;600;700&display=swap">
<link rel="stylesheet" href="/assets/site.css">
<style>
.pl{max-width:720px;margin:0 auto;padding:24px 16px}
.pl .card{background:#fff;border-radius:14px;padding:24px;box-shadow:0 2px 12px rgba(7,20,46,.08);margin-bottom:16px}
.pl h1{margin:0 0 6px}
.gbtn{display:inline-flex;align-items:center;gap:10px;background:#fff;border:1px solid #c6c9d0;border-radius:24px;padding:10px 20px;font:600 15px Poppins,Arial,sans-serif;color:#1f1f1f;text-decoration:none;cursor:pointer}
.gbtn:hover{background:#f6f8fb}
.btn{background:#1f6feb;color:#fff;border:0;border-radius:8px;padding:10px 18px;font:600 14px Poppins,Arial,sans-serif;cursor:pointer}
.btn.ghost{background:#eef3fc;color:#07142e}
.muted{color:#5b6475;font-size:14px}
.err{background:#fdecec;color:#9b1c1c;padding:10px 14px;border-radius:8px;margin-bottom:12px}
.ok{color:#1e7d32;font-weight:600}
textarea{width:100%;min-height:80px;border:1px solid #c6c9d0;border-radius:8px;padding:10px;font:14px Arial,sans-serif;box-sizing:border-box}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:10px}
</style>
</head>
<body>
<nav class="top" aria-label="Main"><a class="brand" href="/"><span>Toolzweb</span></a><div class="links"><a href="/">All tools</a></div></nav>
<main class="pl">
  <div id="msg"></div>
  <section class="card">
    <h1>Kit & Bundle Stock Planner</h1>
    <p class="muted">Plan stock for kits, bundles and spare parts. Sign in with Google and your planner is saved online, on any device.</p>
    <div id="out" style="display:none">
      <a class="gbtn" href="/api/auth/login">
        <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z"/><path fill="#FBBC05" d="M10.6 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.5 2.3-6.2 0-11.5-4.2-13.4-9.8l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>
        Sign in with Google</a>
      <p class="muted" style="margin-top:12px">We only use your name and email to keep your planner private to you.</p>
    </div>
    <div id="in" style="display:none">
      <p>Signed in as <b id="who"></b></p>
      <a class="btn ghost" href="/api/auth/logout" style="text-decoration:none">Sign out</a>
    </div>
  </section>
  <section class="card" id="test" style="display:none">
    <h2 style="margin-top:0">Saving test</h2>
    <p class="muted">The full planner screens are coming next. For now, type something, save it, then refresh the page or open it on your phone: it should still be here.</p>
    <textarea id="note" placeholder="Type a test note..."></textarea>
    <div class="row"><button class="btn" id="save">Save online</button><span id="st" class="muted"></span></div>
  </section>
</main>
<script>
(function(){
  var $=function(i){return document.getElementById(i)};
  var e=new URLSearchParams(location.search).get('error');
  if(e){$('msg').innerHTML='<div class="err"></div>';$('msg').firstChild.textContent=e;history.replaceState(null,'','/planner')}
  fetch('/api/me',{credentials:'same-origin'}).then(function(r){return r.json()}).then(function(m){
    if(!m.signedIn){$('out').style.display='block';return}
    $('in').style.display='block';$('who').textContent=(m.name||'')+' ('+m.email+')';$('test').style.display='block';
    fetch('/api/planner/data').then(function(r){return r.json()}).then(function(d){
      if(d.data&&d.data.note!=null){$('note').value=d.data.note;$('st').textContent='Last saved '+new Date(d.updated_at).toLocaleString()}
    });
  }).catch(function(){$('out').style.display='block'});
  $('save').onclick=function(){
    $('st').textContent='Saving...';
    fetch('/api/planner/data',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({note:$('note').value})})
      .then(function(r){return r.json()}).then(function(d){
        if(d.ok){$('st').className='ok';$('st').textContent='Saved '+new Date(d.updated_at).toLocaleTimeString()}
        else{$('st').className='muted';$('st').textContent=d.error||'Could not save.'}
      }).catch(function(){$('st').textContent='Could not save. Check your connection.'});
  };
})();
</script>
</body>
</html>`;
