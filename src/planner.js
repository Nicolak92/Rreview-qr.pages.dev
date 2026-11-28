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
  if (!env.DB) return json({error: 'Database not connected.'}, 500);
  await setup(env.DB);
  if (p === '/planner') {
    // Signed-in users go straight to their planner; everyone else (and Google) sees the landing page.
    let user = null;
    try { user = await currentUser(req, env); } catch (e) {}
    return new Response(page(!user), {headers: {'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-cache'}});
  }
  if (p === '/api/auth/login') return login(env);
  if (p === '/api/auth/callback') return callback(req, env, u);
  if (p === '/api/auth/logout') return logout(req, env);
  if (p === '/api/me') { const user = await currentUser(req, env); return json(user ? {signedIn: true, name: user.name, email: user.email} : {signedIn: false}); }
  if (p === '/api/planner/data') return data(req, env);
  return json({error: 'Not found.'}, 404);
}

// ---------------- The page: landing (for visitors and Google) or app (for signed-in users) ----------------
// The app itself is in the planner-app folder. To make browsers load new versions of those files, raise V.
// The landing page text is below in LANDING: edit the words freely.
const V = 3;
const SITE = 'https://toolzweb.com';
const TITLE = 'Free Kit & Bundle Inventory Planner (BOM) | Toolzweb';
const DESC = 'Free online stock planner for products sold as kits, bundles and spare parts. See what to order, when you run short and what it costs. Sign in with Google.';

const FAQ = [
  ['What is a kit or bundle inventory planner?', 'It is a stock planner for products you sell as a set of parts. You list which parts go into each kit (a bill of materials), and it works out how many of each part you need for the kits you plan to sell, plus any parts you sell on their own.'],
  ['Is the planner free?', 'Yes. The planner is free to use. You sign in with Google so your data is saved online and stays private to you.'],
  ['How is the reorder point worked out?', 'Reorder point = average daily sales × (lead time in days + safety stock in days). Average daily sales is your average monthly sales divided by 30.'],
  ['Does it count stock that is still on the way?', 'Yes. Add up to three shipments of goods in transit and pick the month each one arrives. Each shipment only counts as stock from its arrival month, so the month-by-month shortage stays realistic.'],
  ['Can I sell the same part in a kit and on its own?', 'Yes. Each part has a loose sales per month figure for spare parts sold on their own. The planner adds them to the kit demand and shows a separate spare-parts shortage.'],
  ['Does it round orders up to the minimum order quantity?', 'Yes. If a supplier has a minimum order quantity (MOQ), the order is rounded up to the next full MOQ and the order cost is worked out from your purchase price.'],
  ['Can I use it in Excel?', 'Yes. The Download for Excel button saves your planner as a CSV file that opens in Excel or Google Sheets.'],
  ['Who can see my data?', 'Only you. Your planner is linked to your Google account. We only use your name and email to sign you in.']
];

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ld = o => '<script type="application/ld+json">' + JSON.stringify(o).replace(/</g, '\\u003c') + '</script>';
const IMG = name => `${SITE}/app/img/${name}`;

const SCHEMA = [
  {'@context': 'https://schema.org', '@type': 'WebApplication', name: 'Kit & Bundle Inventory Planner', url: SITE + '/planner',
    description: DESC, applicationCategory: 'BusinessApplication', operatingSystem: 'Any (web browser)', browserRequirements: 'Requires JavaScript',
    isAccessibleForFree: true, inLanguage: 'en', offers: {'@type': 'Offer', price: '0', priceCurrency: 'USD'},
    screenshot: [IMG('planner-results.webp'), IMG('items.webp'), IMG('kits.webp'), IMG('stock.webp')],
    featureList: ['Bill of materials for every kit', 'Month-by-month shortage', 'Goods in transit by arrival month', 'Minimum order quantity rounding', 'Reorder point and safety stock', 'Months of stock', 'Export to Excel (CSV)'],
    publisher: {'@type': 'Organization', name: 'Toolzweb', url: SITE + '/'}},
  {'@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: FAQ.map(([q, a]) => ({'@type': 'Question', name: q, acceptedAnswer: {'@type': 'Answer', text: a}}))},
  {'@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
    {'@type': 'ListItem', position: 1, name: 'Toolzweb', item: SITE + '/'},
    {'@type': 'ListItem', position: 2, name: 'Online Sellers & Supply Chain', item: SITE + '/sellers-supply-chain'},
    {'@type': 'ListItem', position: 3, name: 'Kit & Bundle Inventory Planner', item: SITE + '/planner'}]}
];

const GBTN = (text) => `<a class="gbtn" href="/api/auth/login"><svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z"/><path fill="#FBBC05" d="M10.6 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.5 2.3-6.2 0-11.5-4.2-13.4-9.8l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>${text}</a>`;

const LANDING = `
<header class="lp-nav"><a class="lp-logo" href="/">Toolzweb</a><nav><a href="/sellers-supply-chain">Seller tools</a><a href="/">All tools</a><a class="btn small" href="/api/auth/login">Sign in</a></nav></header>

<section class="lp-hero">
  <p class="lp-eyebrow">Free online tool for online sellers</p>
  <h1>Free Kit &amp; Bundle Inventory Planner</h1>
  <p class="lp-lead">Plan stock for products you sell as <b>kits, bundles and single spare parts</b>. Tell it what goes into each kit, and see what to order, when you will run short, and what it will cost.</p>
  <div class="lp-cta">${GBTN('Start free with Google')}<span class="muted">Free · No credit card · Saved online</span></div>
  <figure class="lp-shot lp-big"><img src="/app/img/planner-results.webp" width="1600" height="390" alt="Kit and bundle inventory planner showing need per kit, supply, order quantity, monthly shortage and stock status in red and green" fetchpriority="high"><figcaption>The Planner screen: one row per part, from kit demand to order quantity and stock health.</figcaption></figure>
</section>

<section class="lp-sec">
  <h2>Why a normal stock sheet breaks when you sell kits</h2>
  <p>When you sell a bundle, one sale uses several parts at once. Some of those parts are in other kits too, and some are sold on their own as spare parts. A simple stock list cannot see that, so you find out you are short of one small part after the kits are already sold.</p>
  <p>This planner works the way replenishment planners do it in real supply chains: it breaks every kit into its parts (a <b>bill of materials</b>), adds the parts sold on their own, then compares the total need with your stock, open orders and shipments on the way, month by month.</p>
</section>

<section class="lp-sec">
  <h2>Who it is for</h2>
  <div class="lp-grid3">
    <div class="lp-card"><h3>Etsy and Shopify sellers</h3><p>Gift sets, craft kits, starter packs and bundles built from the same parts.</p></div>
    <div class="lp-card"><h3>Small product brands</h3><p>Subscription boxes, multipacks and product lines that share packaging or components.</p></div>
    <div class="lp-card"><h3>Parts and spares sellers</h3><p>Businesses that sell complete kits and also replacement parts on their own.</p></div>
  </div>
</section>

<section class="lp-sec">
  <h2>What the planner does</h2>
  <div class="lp-grid3">
    <div class="lp-card"><h3>Bill of materials per kit</h3><p>Set how many of each part go into one kit. Change a kit plan and every part updates.</p></div>
    <div class="lp-card"><h3>Shortage month by month</h3><p>See the month each part runs out, not just the total. Red means short.</p></div>
    <div class="lp-card"><h3>Goods in transit</h3><p>Up to three shipments, each counted only from the month it arrives.</p></div>
    <div class="lp-card"><h3>Order quantity and cost</h3><p>Orders round up to the supplier's minimum order quantity, with the total cost.</p></div>
    <div class="lp-card"><h3>Reorder point and safety stock</h3><p>Worked out from average sales, lead time and safety days for every part.</p></div>
    <div class="lp-card"><h3>Months of stock</h3><p>How long stock lasts at past sales and at your forecast, in red, amber or green.</p></div>
  </div>
</section>

<section class="lp-sec">
  <h2>How it works</h2>
  <ol class="lp-steps">
    <li><div><h3>1. Add your parts</h3><p>Part number, supplier, purchase cost, sales price, minimum order quantity, lead time and safety stock. Margin and reorder point are calculated for you.</p></div>
      <figure class="lp-shot"><img src="/app/img/items.webp" width="1248" height="561" loading="lazy" alt="Items screen with part number, supplier, cost, sales price, margin, minimum order quantity, lead time and reorder point"></figure></li>
    <li><div><h3>2. Build your kits</h3><p>Type how many of each part go into one kit. The planner shows each kit's parts cost and margin.</p></div>
      <figure class="lp-shot"><img src="/app/img/kits.webp" width="1248" height="462" loading="lazy" alt="Kits screen showing a bill of materials grid with parts as rows and kits as columns"></figure></li>
    <li><div><h3>3. Enter stock and shipments</h3><p>Stock on hand, open orders, and what is in each shipment on the way, with its arrival month.</p></div>
      <figure class="lp-shot"><img src="/app/img/stock.webp" width="1248" height="441" loading="lazy" alt="Stock screen with stock on hand, open orders and three goods-in-transit shipments"></figure></li>
    <li><div><h3>4. Plan your kit sales</h3><p>Type how many kits you expect to sell each month. The planner shows what to order and when you will run short.</p></div>
      <figure class="lp-shot"><img src="/app/img/planner-demand.webp" width="1248" height="371" loading="lazy" alt="Monthly kit sales plan with a tick box to include each month"></figure></li>
  </ol>
</section>

<section class="lp-sec">
  <h2>How the planner calculates what to order</h2>
  <ul class="lp-math">
    <li><b>Need per part</b> = (parts per kit × kits planned, for every kit) + loose spare-part sales.</li>
    <li><b>Total future stock</b> = stock on hand + open orders + goods in transit.</li>
    <li><b>To order</b> = need − total future stock, rounded up to the minimum order quantity.</li>
    <li><b>Short by end of month</b> = need up to that month − (stock + open orders + shipments arrived by then).</li>
    <li><b>Reorder point</b> = average daily sales × (lead time + safety stock days).</li>
    <li><b>Months of stock</b> = stock on hand ÷ average monthly sales.</li>
  </ul>
  <p class="muted">Built by a supply chain replenishment planner, based on the spreadsheet method used at work to restock kits and spare parts.</p>
</section>

<section class="lp-sec">
  <h2>Frequently asked questions</h2>
  ${FAQ.map(([q, a]) => `<details class="lp-faq"><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('\n  ')}
</section>

<section class="lp-sec lp-final">
  <h2>Start planning your kit stock</h2>
  <p>Free, private to you, and it comes with example data so you can see how it works first.</p>
  ${GBTN('Start free with Google')}
</section>

<section class="lp-sec">
  <h2>More free tools for sellers</h2>
  <ul class="lp-links">
    <li><a href="/reorder-point-calculator">Reorder Point &amp; Safety Stock Calculator</a></li>
    <li><a href="/landed-cost-calculator">Landed Cost Calculator</a></li>
    <li><a href="/marketplace-fee-profit-calculator">Marketplace Fee &amp; Profit Calculator</a></li>
    <li><a href="/container-load-calculator">Container Load Calculator</a></li>
    <li><a href="/volumetric-weight-calculator">Volumetric Weight Calculator</a></li>
  </ul>
</section>

<footer class="lp-foot">&copy; ${new Date().getFullYear()} Toolzweb · <a href="/">Free online tools</a> · <a href="/blog/">Blog</a></footer>
`;

function page(visitor) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(TITLE)}</title>
<meta name="description" content="${esc(DESC)}">
<link rel="canonical" href="${SITE}/planner">
<meta name="robots" content="index,follow,max-image-preview:large">
<meta name="color-scheme" content="light dark">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Toolzweb">
<meta property="og:title" content="${esc(TITLE)}">
<meta property="og:description" content="${esc(DESC)}">
<meta property="og:url" content="${SITE}/planner">
<meta property="og:image" content="${IMG('og-planner.png')}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${IMG('og-planner.png')}">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;600;700&display=swap">
<link rel="stylesheet" href="/app/style.css?v=${V}">
${visitor ? SCHEMA.map(ld).join('\n') : ''}
<script defer src="/app/settings.js?v=${V}"></script>
<script defer src="/app/core.js?v=${V}"></script>
<script defer src="/app/items.js?v=${V}"></script>
<script defer src="/app/import.js?v=${V}"></script>
<script defer src="/app/kits.js?v=${V}"></script>
<script defer src="/app/stock.js?v=${V}"></script>
<script defer src="/app/plan.js?v=${V}"></script>
</head>
<body>
<div class="wrap${visitor ? ' lp' : ''}" id="app">${visitor ? LANDING : '<p class="muted">Loading your planner...</p>'}</div>
</body>
</html>`;
}
