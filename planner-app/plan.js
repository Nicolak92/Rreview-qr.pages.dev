// =====================================================================
//  PLANNER SCREEN  -  kits per month on top, then what to order and when.
//  Which columns show comes from plannerBlocks in settings.js.
// =====================================================================
(function () {
  const S = window.PLANNER_SETTINGS, P = window.P;

  // Turn the settings blocks into real columns: [{key, label}]
  function blocks() {
    const d = P.data;
    return S.plannerBlocks.filter(b => b.show).map(b => ({
      title: b.title,
      cols: b.cols.flatMap(c =>
        c === '@kits' ? d.kits.map(k => ({key: 'k_' + k.id, label: k.name})) :
        c === '@monthNeed' ? d.months.map((m, i) => ({key: 'm_' + i, label: 'Need ' + m.name, off: !m.on})) :
        c === '@monthShort' ? d.months.map((m, i) => ({key: 's_' + i, label: 'Short by end ' + m.name, off: !m.on})) :
        [{key: c, label: P.label(c)}]
      ).filter(c => !c.off)
    })).filter(b => b.cols.length);
  }

  P.screens.push({
    id: 'plan', title: 'Planner',
    render() {
      const d = P.data;
      if (!d.items.length || !d.kits.length) return P.empty('Add your parts on the Items screen and your kits on the Kits screen. Then plan here.');

      // --- kits you plan to sell each month
      const demand = `<div class="card"><h2>Kits you plan to sell</h2>
        <p class="muted">Tick a month to include it. Type how many of each kit you expect to sell.</p>
        <div class="scroll"><table class="t">
          <tr><th>Include</th><th class="l">Month</th>${P.gap(true)}${d.kits.map(k => `<th>${P.esc(k.name)}</th>`).join('')}</tr>
          ${d.months.map((m, mi) => `<tr>${P.ic('month|' + mi + '|on', m.on, 'check', {rr: true})}${P.ic('month|' + mi + '|name', m.name, 'text', {rr: true})}${P.gap()}
            ${d.kits.map(k => P.ic('mk|' + mi + '|' + k.id, m.kits[k.id] ?? '', 'number')).join('')}</tr>`).join('')}
          <tr class="total"><td></td><td class="l">Total kits</td>${P.gap()}${d.kits.map(k => P.cc('k', k.id, 'total')).join('')}</tr>
        </table></div></div>`;

      // --- summary
      const chips = `<div class="chips">
        <div class="chip">Parts to order: <b>${'<span data-c="t|x|toOrder"></span>'}</b></div>
        <div class="chip">Urgent (short now): <b><span data-c="t|x|urgent"></span></b></div>
        <div class="chip">Total order cost: <b><span data-c="t|x|orderCost"></span></b></div>
        <button class="btn ghost" data-act="exportCsv">Download for Excel (CSV)</button></div>
        ${P.filterBar()}`;

      // --- results table: blocks with a gap between each
      const bl = blocks();
      const top = `<tr><th class="gap" colspan="3" style="background:none"></th>${bl.map(b => `${P.gap(true)}<th class="blk" colspan="${b.cols.length}">${P.esc(b.title)}</th>`).join('')}</tr>`;
      const head = `<tr>${P.idHead()}${bl.map(b => P.gap(true) + b.cols.map(c => `<th>${P.esc(c.label)}</th>`).join('')).join('')}</tr>`;
      const rows = d.items.map((it, i) => `<tr data-item="${it.id}">${P.idCells(it, i)}${bl.map(b => P.gap() + b.cols.map(c => P.cc('i', it.id, c.key)).join('')).join('')}</tr>`).join('');

      return demand + `<div class="card"><h2>What to order, and when you run short</h2>${chips}
        <div class="scroll"><table class="t">${top}${head}${rows}</table></div>
        <p class="muted" style="font-size:12px">Red = short or needs ordering. Amber = getting low. Green = enough stock.</p></div>`;
    }
  });

  // Download the planner table as a CSV file that opens in Excel
  P.actions.exportCsv = () => {
    const d = P.data, res = P.compute(d), bl = blocks();
    const cols = bl.flatMap(b => b.cols);
    const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const lines = [['#', 'Part No', 'Description', ...cols.map(c => c.label)].map(q).join(',')];
    d.items.forEach((it, i) => {
      const o = res.items[it.id];
      lines.push([i + 1, it.part, it.desc, ...cols.map(c => {
        const v = o[c.key];
        return typeof v === 'number' ? (Number.isInteger(v) ? v : v.toFixed(2)) : (v ?? '');
      })].map(q).join(','));
    });
    const blob = new Blob(['﻿' + lines.join('\r\n')], {type: 'text/csv'});
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'stock-planner-' + new Date().toISOString().slice(0, 10) + '.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
})();
