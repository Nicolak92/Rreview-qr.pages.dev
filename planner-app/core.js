// =====================================================================
//  PLANNER CORE  -  loading, saving, calculations and shared helpers.
//  Screens live in their own files (items.js, kits.js, stock.js, plan.js).
// =====================================================================
(function () {
  const S = window.PLANNER_SETTINGS;
  const P = window.P = {screens: [], actions: {}, data: null, res: null, user: null};

  // ---------- small helpers ----------
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const num = v => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
  const uid = () => Math.random().toString(36).slice(2, 10);
  P.esc = esc; P.num = num; P.uid = uid;

  P.fmt = (v, kind) => {
    if (v === null || v === undefined || v === '') return '-';
    if (kind === 'text' || typeof v === 'string') return v;
    if (!isFinite(v)) return '-';
    if (kind === 'money') return v === 0 ? '-' : S.currency + v.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
    if (kind === 'dec') return v.toFixed(1);
    if (kind === 'pct') return Math.round(v * 100) + '%';
    return v === 0 ? '-' : Math.round(v).toLocaleString();
  };
  P.kind = key => S.formats[key] || '';
  P.label = key => S.labels[key] || key;

  // Colour for a calculated value (red / amber / green)
  P.colour = (key, v) => {
    if (key === 'status') return 'st-' + v;
    if ((key === 'order' || key === 'spareShort' || key === 'shortNow' || key.startsWith('s_')) && v > 0) return 'bad';
    if ((key === 'mosS' || key === 'mosF') && v !== null && isFinite(v)) return v < S.lowStockMonths ? 'bad' : v < S.okStockMonths ? 'warn' : 'good';
    return '';
  };

  // ---------- HTML pieces used by every screen ----------
  // input cell: path says where the value is stored, rr = redraw the screen after change
  //   opts: {wide: true} for a wide text box, {rr: true} to redraw the screen after a change
  P.ic = (path, value, type, opts = {}) => {
    const rr = opts.rr ? ' data-rr="1"' : '';
    if (type === 'check') return `<td><input type="checkbox" data-p="${esc(path)}"${rr} ${value ? 'checked' : ''}></td>`;
    const kind = type === 'number' ? 'type="number" step="any" inputmode="decimal"' : `type="text" class="txt${opts.wide ? ' wide' : ''}"`;
    return `<td><input ${kind} data-p="${esc(path)}"${rr} value="${esc(value)}"></td>`;
  };
  // drop-down cell: options = [[value, label], ...]
  P.sel = (path, value, options, opts = {}) => `<td><select data-p="${esc(path)}"${opts.rr ? ' data-rr="1"' : ''}>${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></td>`;
  // calculated cell: filled in by P.refresh()
  P.cc = (scope, id, key, cls = '') => `<td class="c ${cls}" data-base="${cls}" data-c="${scope}|${id}|${key}"></td>`;
  P.gap = (th) => th ? '<th class="gap"></th>' : '<td class="gap"></td>';
  // first block on most screens: serial no., part no., description (read-only)
  P.idHead = (rows = 1) => `<th class="sticky s0" rowspan="${rows}">#</th><th class="sticky s1 l" rowspan="${rows}">Part No</th><th class="l" rowspan="${rows}">Description</th>`;
  P.idCells = (it, i) => `<td class="sticky s0 muted">${i + 1}</td><td class="sticky s1 l"><b>${esc(it.part)}</b></td><td class="l">${esc(it.desc)}</td>`;
  P.empty = text => `<div class="card muted">${text}</div>`;

  // ---------- filters (search + supplier + status), shared by Items and Planner ----------
  P.filter = {q: '', supplier: '', status: ''};
  P.filterBar = () => {
    const sups = [...new Set(P.data.items.map(it => (it.supplier || '').trim()).filter(Boolean))].sort();
    const f = P.filter;
    return `<div class="filters">
      <input type="search" data-f="q" placeholder="Search part, description or supplier" value="${esc(f.q)}">
      <select data-f="supplier"><option value="">All suppliers</option>${sups.map(s => `<option ${s === f.supplier ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
      <select data-f="status"><option value="">All statuses</option>${['Urgent', 'Order', 'OK'].map(s => `<option ${s === f.status ? 'selected' : ''}>${s}</option>`).join('')}</select>
      <span class="muted" id="fcount"></span>
      <button class="btn small ghost" data-act="clearFilter" id="fclear" style="display:none">Clear filters</button>
    </div>`;
  };
  // Hide rows that don't match. Runs when the filter changes or a screen is drawn,
  // not while typing in a row, so a row never vanishes while you are editing it.
  P.applyFilter = () => {
    const f = P.filter, q = f.q.trim().toLowerCase();
    let shown = 0, total = 0;
    document.querySelectorAll('tr[data-item]').forEach(tr => {
      const it = P.data.items.find(x => x.id === tr.dataset.item);
      if (!it) return;
      total++;
      const st = P.res && P.res.items[it.id] ? P.res.items[it.id].status : '';
      const ok = (!q || [it.part, it.desc, it.supplier].some(v => String(v || '').toLowerCase().includes(q)))
        && (!f.supplier || (it.supplier || '').trim() === f.supplier)
        && (!f.status || st === f.status);
      tr.style.display = ok ? '' : 'none';
      if (ok) shown++;
    });
    const c = document.getElementById('fcount');
    if (c) c.textContent = shown === total ? '' : `Showing ${shown} of ${total}`;
    const b = document.getElementById('fclear');
    if (b) b.style.display = f.q || f.supplier || f.status ? '' : 'none';
  };

  // ---------- data ----------
  P.monthName = i => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + i); return d.toLocaleString('en', {month: 'short', year: '2-digit'}); };

  function blank() {
    return {version: 1, items: [], kits: [], bom: {}, months: [], stock: {}, shipments: [], updated: null};
  }
  // Make sure the data has everything the screens expect (also fixes old saves after settings change)
  function ensure(d) {
    d = Object.assign(blank(), d || {});
    while (d.months.length < S.months) d.months.push({name: P.monthName(d.months.length), on: true, kits: {}});
    d.months.length = S.months;
    while (d.shipments.length < S.shipments) d.shipments.push({name: 'Shipment ' + (d.shipments.length + 1), month: 0, qty: {}});
    d.shipments.length = S.shipments;
    d.kits.forEach(k => { d.bom[k.id] = d.bom[k.id] || {}; });
    d.items.forEach(it => { d.stock[it.id] = d.stock[it.id] || {onhand: 0, open: 0}; });
    return d;
  }
  P.ensure = ensure;

  P.example = function () {
    const d = blank(); d.example = true;
    const kits = [['Starter Candle Kit', 29], ['Deluxe Candle Kit', 49], ['Gift Box Trio', 39], ['Travel Tin Set', 24]];
    kits.forEach(([name, price]) => d.kits.push({id: uid(), name, price}));
    const items = [
      // part, desc, supplier, cost, price, moq, lead, safety, loose, avg, per-kit qty, onhand, open, ship1
      ['WX-500', 'Soy wax 500 g bag', 'WaxCo', 2.4, 6, 50, 21, 7, 20, [1, 2, 1, 1], 140, 120, 0, 40],
      ['WK-10', 'Cotton wicks (10)', 'WickHouse', 0.6, 2.5, 100, 14, 7, 15, [1, 1, 1, 0], 95, 450, 0, 0],
      ['WK-TIN', 'Small wicks for tins', 'WickHouse', 0.3, 1.5, 100, 14, 7, 5, [0, 0, 0, 4], 40, 30, 0, 0],
      ['JR-200', 'Glass jar 200 ml', 'GlassWorks', 0.9, 3, 48, 30, 10, 10, [1, 2, 3, 0], 90, 300, 0, 100],
      ['TN-100', 'Travel tin 100 ml', 'GlassWorks', 0.7, 2.5, 50, 30, 10, 8, [0, 0, 0, 4], 45, 150, 200, 0],
      ['FO-30', 'Fragrance oil 30 ml', 'ScentLab', 1.8, 5, 24, 21, 7, 25, [1, 3, 3, 2], 160, 600, 0, 200],
      ['TH-01', 'Thermometer', 'ToolPro', 1.5, 6, 20, 30, 10, 3, [1, 1, 0, 0], 25, 160, 0, 0],
      ['ST-01', 'Wick centring sticks', 'WickHouse', 0.1, 0.8, 200, 14, 7, 10, [2, 4, 3, 4], 85, 900, 0, 0],
      ['BX-S', 'Kit box small', 'BoxIt', 0.5, 0, 100, 21, 7, 0, [1, 0, 0, 1], 35, 40, 200, 0],
      ['BX-L', 'Kit box large', 'BoxIt', 0.8, 0, 100, 21, 7, 0, [0, 1, 1, 0], 25, 130, 0, 0]
    ];
    items.forEach(r => {
      const id = uid();
      d.items.push({id, part: r[0], desc: r[1], supplier: r[2], cost: r[3], price: r[4], moq: r[5], lead: r[6], safety: r[7], loose: r[8], avg: r[10]});
      d.kits.forEach((k, ki) => { d.bom[k.id] = d.bom[k.id] || {}; if (r[9][ki]) d.bom[k.id][id] = r[9][ki]; });
      d.stock[id] = {onhand: r[11], open: r[12]};
      d.shipments = d.shipments || [];
      if (!d.shipments[0]) d.shipments[0] = {name: 'Shipment 1', month: 1, qty: {}};
      if (r[13]) d.shipments[0].qty[id] = r[13];
    });
    const plan = [[40, 15, 30, 20], [30, 10, 10, 15], [30, 10, 10, 15], [25, 10, 15, 15], [0, 0, 0, 0], [0, 0, 0, 0]];
    for (let m = 0; m < S.months; m++) {
      const q = plan[m] || [0, 0, 0, 0];
      d.months.push({name: P.monthName(m), on: m < 4, kits: Object.fromEntries(d.kits.map((k, ki) => [k.id, q[ki]]))});
    }
    return ensure(d);
  };

  // ---------- calculations (one place for all the maths) ----------
  P.compute = function (d) {
    const r = {items: {}, kits: {}, tot: {orderCost: 0, toOrder: 0, urgent: 0, items: d.items.length}};
    const active = d.months.filter(m => m.on).length;
    const kitTotal = {};
    d.kits.forEach(k => { kitTotal[k.id] = d.months.reduce((s, m) => s + (m.on ? num(m.kits[k.id]) : 0), 0); });
    d.items.forEach((it, idx) => {
      const o = {n: idx + 1};
      let kitNeed = 0;
      d.kits.forEach(k => { const q = num(d.bom[k.id][it.id]) * kitTotal[k.id]; o['k_' + k.id] = q; kitNeed += q; });
      o.loose = num(it.loose) * active;
      o.need = kitNeed + o.loose;
      const st = d.stock[it.id] || {};
      o.onhand = num(st.onhand); o.open = num(st.open);
      o.git = 0;
      d.shipments.forEach((sh, si) => { o['ship_' + si] = num(sh.qty[it.id]); o.git += o['ship_' + si]; });
      o.future = o.onhand + o.git + o.open;
      const shortTotal = Math.max(0, o.need - o.future);
      const moq = num(it.moq);
      o.order = shortTotal > 0 && moq > 0 ? Math.ceil(shortTotal / moq) * moq : shortTotal;
      o.orderCost = o.order * num(it.cost);
      o.spareShort = Math.min(o.loose, shortTotal);
      let cum = 0;
      d.months.forEach((m, mi) => {
        let q = 0;
        if (m.on) { d.kits.forEach(k => { q += num(d.bom[k.id][it.id]) * num(m.kits[k.id]); }); q += num(it.loose); }
        o['m_' + mi] = q; cum += q;
        const arrived = d.shipments.reduce((s, sh) => s + (num(sh.month) <= mi ? num(sh.qty[it.id]) : 0), 0);
        o['s_' + mi] = Math.max(0, cum - (o.onhand + o.open + arrived));
      });
      o.shortNow = Math.max(0, (o.m_0 || 0) - o.onhand);
      o.avg = num(it.avg);
      o.mosS = o.avg > 0 ? o.onhand / o.avg : null;
      o.mosF = active > 0 && o.need > 0 ? o.onhand / (o.need / active) : null;
      o.cost = num(it.cost); o.price = num(it.price);
      o.margin = o.price ? o.price - o.cost : 0;
      o.marginPct = o.price > 0 ? o.margin / o.price : null;
      o.rop = Math.ceil(o.avg / S.daysPerMonth * (num(it.lead) + num(it.safety)));
      o.status = o.shortNow > 0 ? 'Urgent' : (o.order > 0 || (o.rop > 0 && o.future <= o.rop)) ? 'Order' : 'OK';
      r.items[it.id] = o;
      r.tot.orderCost += o.orderCost;
      if (o.status !== 'OK') r.tot.toOrder++;
      if (o.status === 'Urgent') r.tot.urgent++;
    });
    d.kits.forEach(k => {
      let c = 0; d.items.forEach(it => { c += num(d.bom[k.id][it.id]) * num(it.cost); });
      r.kits[k.id] = {kitCost: c, kitMargin: num(k.price) ? num(k.price) - c : 0, total: kitTotal[k.id]};
    });
    r.ships = d.shipments.map(sh => ({units: Object.values(sh.qty).reduce((s, v) => s + num(v), 0)}));
    return r;
  };

  // Fill every calculated cell on the screen
  P.refresh = function () {
    P.res = P.compute(P.data);
    document.querySelectorAll('[data-c]').forEach(el => {
      const [scope, id, key] = el.dataset.c.split('|');
      const src = scope === 'i' ? P.res.items[id] : scope === 'k' ? P.res.kits[id] : scope === 's' ? P.res.ships[id] : P.res.tot;
      const v = src ? src[key] : null;
      el.textContent = P.fmt(v, P.kind(key));
      el.className = 'c ' + (el.dataset.base || '') + ' ' + P.colour(key, v);
    });
  };

  // ---------- storing what the user types ----------
  function setValue(path, val) {
    const d = P.data, [a, b, c, e] = path.split('|');
    const find = (list, id) => list.find(x => x.id === id);
    if (a === 'item') { const it = find(d.items, b); if (it) it[c] = val; }
    else if (a === 'kit') { const k = find(d.kits, b); if (k) k[c] = val; }
    else if (a === 'bom') { d.bom[b] = d.bom[b] || {}; d.bom[b][c] = val; }
    else if (a === 'month') d.months[+b][c] = val;
    else if (a === 'mk') d.months[+b].kits[c] = val;
    else if (a === 'stock') { d.stock[b] = d.stock[b] || {}; d.stock[b][c] = val; }
    else if (a === 'ship') d.shipments[+b][c] = val;
    else if (a === 'sq') d.shipments[+b].qty[c] = val;
  }

  // ---------- saving ----------
  let timer = null;
  function status(text, bad) { const el = document.getElementById('saved'); if (el) { el.textContent = text; el.className = 'saved' + (bad ? ' err' : ''); } }
  P.save = function () {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      status('Saving...');
      try {
        const r = await fetch('/api/planner/data', {method: 'PUT', headers: {'content-type': 'application/json'}, body: JSON.stringify(P.data)});
        const j = await r.json();
        if (j.ok) { P.data.updated = j.updated_at; status('Saved ' + new Date(j.updated_at).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})); }
        else status(j.error || 'Not saved', true);
      } catch (e) { status('Not saved - check your connection', true); }
    }, S.autosaveSeconds * 1000);
  };

  // ---------- page layout and tabs ----------
  let current = location.hash.slice(1) || 'plan';
  P.render = function () {
    const app = document.getElementById('app');
    const scr = P.screens.find(s => s.id === current) || P.screens[0];
    current = scr.id;
    const last = P.data.updated ? 'Last update ' + new Date(P.data.updated).toLocaleDateString() : '';
    app.innerHTML = `
      <div class="top">
        <div><a class="brand" href="/">Toolzweb</a><h1>${esc(S.appName)}</h1></div>
        <div class="who"><span id="saved" class="saved">${esc(last)}</span><span>${esc(P.user.name || P.user.email)}</span><a href="/api/auth/logout">Sign out</a></div>
      </div>
      ${P.data.example ? `<div class="note">This is example data so you can see how it works. <button class="btn small" data-act="startEmpty">Start with an empty planner</button></div>` : ''}
      <div class="tabs">${P.screens.map(s => `<button class="tab ${s.id === scr.id ? 'on' : ''}" data-tab="${s.id}">${esc(s.title)}</button>`).join('')}</div>
      <div id="flash" class="flash"></div>
      <div id="screen">${scr.render()}</div>`;
    P.refresh();
    P.applyFilter();
    if (P.flash) { const fl = document.getElementById('flash'); if (fl) fl.textContent = P.flash; P.flash = ''; }
  };

  function wire() {
    const app = document.getElementById('app');
    app.addEventListener('input', e => {
      if (e.target.dataset.f) { P.filter[e.target.dataset.f] = e.target.value; P.applyFilter(); return; }
      const p = e.target.dataset.p; if (!p) return;
      const t = e.target;
      setValue(p, t.type === 'checkbox' ? t.checked : t.type === 'number' ? (t.value === '' ? '' : num(t.value)) : t.value);
      if (P.data.example) P.data.example = false;
      P.refresh(); P.save();
    });
    app.addEventListener('change', e => { if (e.target.dataset.f) return; if (e.target.dataset.rr) P.render(); else if (e.target.type === 'checkbox' || e.target.tagName === 'SELECT') P.refresh(); });
    app.addEventListener('click', e => {
      const tab = e.target.closest('[data-tab]');
      if (tab) { current = tab.dataset.tab; location.hash = current; P.render(); return; }
      const act = e.target.closest('[data-act]');
      if (act && P.actions[act.dataset.act]) { P.actions[act.dataset.act](act.dataset.arg); }
    });
  }

  // ---------- shared actions ----------
  P.actions.startEmpty = () => {
    if (!confirm('Clear the example data and start empty?')) return;
    P.data = ensure(blank()); P.save(); P.render();
  };
  P.changed = () => { P.data.example = false; P.save(); P.render(); };
  P.actions.clearFilter = () => { P.filter = {q: '', supplier: '', status: ''}; P.render(); };

  // ---------- start ----------
  async function start() {
    const app = document.getElementById('app');
    const err = new URLSearchParams(location.search).get('error');
    if (err) history.replaceState(null, '', '/planner' + location.hash);
    let me = {signedIn: false};
    try { me = await (await fetch('/api/me')).json(); } catch (e) {}
    if (!me.signedIn) {
      // Visitors keep the landing page that came with the page; just show a sign-in error if there was one.
      if (err) app.insertAdjacentHTML('afterbegin', `<div class="err">${esc(err)}</div>`);
      return;
    }
    app.classList.remove('lp');
    P.user = me;
    app.innerHTML = '<p class="muted">Loading your planner...</p>';
    try {
      const j = await (await fetch('/api/planner/data')).json();
      P.data = j.data && j.data.version ? ensure(j.data) : P.example();
      if (j.updated_at) P.data.updated = j.updated_at;
    } catch (e) { app.innerHTML = '<div class="err">Could not load your planner. Please refresh.</div>'; return; }
    wire();
    P.render();
  }
  document.addEventListener('DOMContentLoaded', start);
})();
