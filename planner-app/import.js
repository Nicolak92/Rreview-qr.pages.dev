// =====================================================================
//  IMPORT  -  add or update items by pasting from Excel or uploading a CSV.
//  Rows are matched by Part No: an existing part is updated, a new one is added.
//  Kits import can be added here later.
// =====================================================================
(function () {
  const P = window.P;

  // Columns the import understands. "names" = header words that mean this column (lower case).
  const COLS = [
    {key: 'part',     label: 'Part No',             names: ['part no', 'part', 'part number', 'sku', 'item', 'item code', 'code']},
    {key: 'desc',     label: 'Description',         names: ['description', 'desc', 'name', 'item name', 'product']},
    {key: 'supplier', label: 'Supplier',            names: ['supplier', 'vendor']},
    {key: 'cost',     label: 'Purchase cost',       names: ['purchase cost', 'cost', 'unit cost', 'buy price'], num: true},
    {key: 'price',    label: 'Sales price',         names: ['sales price', 'price', 'sell price', 'selling price'], num: true},
    {key: 'moq',      label: 'Min order qty',       names: ['min order qty', 'moq', 'minimum order quantity', 'min order'], num: true},
    {key: 'lead',     label: 'Lead time (days)',    names: ['lead time (days)', 'lead time', 'lead'], num: true},
    {key: 'safety',   label: 'Safety stock (days)', names: ['safety stock (days)', 'safety stock', 'safety', 'safety days'], num: true},
    {key: 'loose',    label: 'Loose sales / month', names: ['loose sales / month', 'loose sales', 'loose', 'spare parts sales'], num: true},
    {key: 'avg',      label: 'Avg monthly sales',   names: ['avg monthly sales', 'average monthly sales', 'avg sales', 'monthly sales'], num: true},
    {key: 'onhand',   label: 'Stock on hand',       names: ['stock on hand', 'stock', 'on hand', 'qty on hand'], num: true, stock: true},
    {key: 'open',     label: 'Open orders',         names: ['open orders', 'open order', 'on order'], num: true, stock: true}
  ];
  const MAX_ROWS = 2000;

  let state = {open: false, preview: null, error: ''};

  // ---------- reading the pasted text or file ----------
  function splitRows(text) {
    const first = text.split(/\r?\n/).find(l => l.trim()) || '';
    const delim = first.includes('\t') ? '\t' : (first.split(';').length > first.split(',').length ? ';' : ',');
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') q = false;
        else cell += ch;
      } else if (ch === '"' && cell === '') q = true;
      else if (ch === delim) { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += ch;
    }
    row.push(cell); rows.push(row);
    return {rows: rows.filter(r => r.some(c => c.trim() !== '')), delim};
  }

  // "1.234,50" / "1,234.50" / "$12" / "12 €" -> number
  function toNum(v, delim) {
    let s = String(v).replace(/[^\d.,-]/g, '');
    if (!s) return '';
    if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    else if (s.includes(',')) s = (delim === ';' || /,\d{1,2}$/.test(s)) ? s.replace(',', '.') : s.replace(/,/g, '');
    const n = parseFloat(s);
    return isFinite(n) ? n : '';
  }

  function parse(text) {
    const {rows, delim} = splitRows(text);
    if (!rows.length) return {error: 'Nothing to import. Paste rows or choose a file.'};
    // Find the column for each field from the header row; if there is no header, use the template order.
    const head = rows[0].map(h => h.trim().toLowerCase());
    let map = {};
    COLS.forEach(c => { const i = head.findIndex(h => c.names.includes(h)); if (i >= 0) map[c.key] = i; });
    let body = rows.slice(1);
    if (map.part === undefined) {
      if (Object.keys(map).length) return {error: 'Could not find a "Part No" column. Check the first row has the column names, or use the template.'};
      map = {}; COLS.forEach((c, i) => { map[c.key] = i; }); body = rows;
    }
    if (body.length > MAX_ROWS) return {error: `Too many rows (${body.length}). Import up to ${MAX_ROWS} at a time.`};
    // While the planner still shows the example data, the import replaces it, so nothing counts as an update.
    const byPart = new Map(P.data.example ? [] : P.data.items.map(it => [String(it.part).trim().toLowerCase(), it]));
    const seen = new Set();
    const out = body.map(r => {
      const rec = {};
      COLS.forEach(c => { if (map[c.key] !== undefined && r[map[c.key]] !== undefined) { const raw = r[map[c.key]].trim(); if (raw !== '') rec[c.key] = c.num ? toNum(raw, delim) : raw; } });
      const key = String(rec.part || '').toLowerCase();
      let action = !rec.part ? 'skip' : seen.has(key) ? 'dup' : byPart.has(key) ? 'update' : 'new';
      seen.add(key);
      return {rec, action};
    });
    return {rows: out, cols: COLS.filter(c => map[c.key] !== undefined)};
  }

  // ---------- applying the import ----------
  function apply(pre, clearExample) {
    const d = P.data;
    if (clearExample) { const keep = P.ensure({}); Object.assign(d, keep); }
    const byPart = new Map(d.items.map(it => [String(it.part).trim().toLowerCase(), it]));
    let added = 0, updated = 0;
    pre.rows.forEach(({rec, action}) => {
      if (action === 'skip' || action === 'dup') return;
      let it = byPart.get(String(rec.part).toLowerCase());
      if (!it) {
        it = {id: P.uid(), part: '', desc: '', supplier: '', cost: '', price: '', moq: '', lead: '', safety: '', loose: '', avg: ''};
        d.items.push(it); d.stock[it.id] = {onhand: 0, open: 0};
        byPart.set(String(rec.part).toLowerCase(), it); added++;
      } else updated++;
      COLS.forEach(c => {
        if (rec[c.key] === undefined || rec[c.key] === '') return; // empty cells never wipe existing values
        if (c.stock) { d.stock[it.id] = d.stock[it.id] || {onhand: 0, open: 0}; d.stock[it.id][c.key] = rec[c.key]; }
        else it[c.key] = rec[c.key];
      });
    });
    d.example = false;
    return {added, updated};
  }

  // ---------- the panel on the Items screen ----------
  P.importPanel = () => {
    if (!state.open) return '';
    const pre = state.preview;
    let body = '';
    if (pre && pre.rows) {
      const n = a => pre.rows.filter(r => r.action === a).length;
      const label = {new: 'New', update: 'Will update', skip: 'Skipped: no Part No', dup: 'Skipped: repeated in file'};
      const cls = {new: 'good', update: 'warn', skip: 'muted', dup: 'muted'};
      body = `<p><b>${n('new')}</b> new, <b>${n('update')}</b> will update existing items${n('skip') + n('dup') ? `, ${n('skip') + n('dup')} skipped` : ''}.
        ${n('update') ? 'Updated items keep any value that is empty in your file.' : ''}</p>
        <div class="scroll" style="max-height:320px"><table class="t"><tr><th>Result</th>${pre.cols.map(c => `<th>${P.esc(c.label)}</th>`).join('')}</tr>
        ${pre.rows.slice(0, 300).map(({rec, action}) => `<tr><td class="${cls[action]}">${label[action]}</td>${pre.cols.map(c => `<td class="${c.num ? '' : 'l'}">${P.esc(rec[c.key] ?? '')}</td>`).join('')}</tr>`).join('')}
        </table></div>${pre.rows.length > 300 ? `<p class="muted">Showing the first 300 of ${pre.rows.length} rows.</p>` : ''}
        ${P.data.example ? '<p class="note">Your items will replace the example data.</p>' : ''}
        <p class="row-actions"><button class="btn" data-act="doImport" ${n('new') + n('update') ? '' : 'disabled'}>Import ${n('new') + n('update')} items</button><button class="btn ghost" data-act="backImport">Back</button></p>`;
    } else {
      body = `<p class="muted">Copy rows from Excel (including the header row) and paste them here, or choose a CSV file.
        Items with a Part No you already have are <b>updated</b>; new Part Nos are <b>added</b>. Stock on hand and open orders are optional.</p>
        <textarea id="impText" rows="7" placeholder="Paste here: Part No, Description, Supplier, Purchase cost ..."></textarea>
        ${state.error ? `<div class="err">${P.esc(state.error)}</div>` : ''}
        <p class="row-actions"><button class="btn" data-act="previewImport">Preview</button>
        <label class="btn ghost">Choose CSV file<input type="file" id="impFile" accept=".csv,.txt,.tsv,text/csv" hidden></label>
        <button class="btn ghost" data-act="templateImport">Download template</button>
        <button class="btn ghost" data-act="closeImport">Cancel</button></p>`;
    }
    if (!pre) setTimeout(bindFile); // re-connect the file picker after every redraw
    return `<div class="card import"><h2>Import items</h2>${body}</div>`;
  };

  P.actions.openImport = () => { state = {open: true, preview: null, error: ''}; P.render(); bindFile(); };
  P.actions.closeImport = () => { state = {open: false, preview: null, error: ''}; P.render(); };
  P.actions.backImport = () => { state.preview = null; P.render(); bindFile(); };
  P.actions.previewImport = () => show(document.getElementById('impText').value);
  P.actions.doImport = () => {
    const r = apply(state.preview, !!P.data.example);
    state = {open: false, preview: null, error: ''};
    P.filter = {q: '', supplier: '', status: ''};
    P.flash = `Import done: ${r.added} added, ${r.updated} updated.`;
    P.save(); P.render();
  };
  P.actions.templateImport = () => {
    const ex = ['WX-500', 'Soy wax 500 g bag', 'WaxCo', '2.40', '6.00', '50', '21', '7', '20', '140', '120', '0'];
    const q = v => '"' + String(v).replace(/"/g, '""') + '"';
    const csv = '﻿' + [COLS.map(c => q(c.label)).join(','), ex.map(q).join(',')].join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], {type: 'text/csv'}));
    a.download = 'planner-items-template.csv'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };

  function show(text) {
    const pre = parse(text || '');
    if (pre.error) { state.error = pre.error; P.render(); bindFile(); return; }
    state.preview = pre; state.error = ''; P.render();
  }
  function bindFile() {
    const f = document.getElementById('impFile');
    if (f) f.onchange = () => { const file = f.files[0]; if (!file) return; const rd = new FileReader(); rd.onload = () => show(String(rd.result).replace(/^﻿/, '')); rd.readAsText(file); };
  }
})();
