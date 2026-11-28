// =====================================================================
//  STOCK SCREEN  -  stock on hand, open orders and goods in transit (GIT).
//  The number of shipments comes from "shipments" in settings.js.
// =====================================================================
(function () {
  const P = window.P;

  P.screens.push({
    id: 'stock', title: 'Stock & shipments',
    render() {
      const d = P.data;
      if (!d.items.length) return P.empty('Add your parts on the Items screen first.');
      const monthOpts = d.months.map((m, i) => [i, m.name]);

      const ships = `<div class="card"><h2>Shipments on the way (goods in transit)</h2>
        <p class="muted">Name each shipment and pick the month it arrives. It only counts as stock from that month.</p>
        <div class="scroll"><table class="t">
          <tr><th class="l">Shipment</th><th>Arrives in</th><th>Units</th></tr>
          ${d.shipments.map((s, si) => `<tr>${P.ic('ship|' + si + '|name', s.name, 'text', {rr: true})}${P.sel('ship|' + si + '|month', s.month, monthOpts)}${P.cc('s', si, 'units')}</tr>`).join('')}
        </table></div></div>`;

      const head = `<tr>${P.idHead()}${P.gap(true)}<th>Stock on hand</th><th>Open orders</th>${P.gap(true)}
        ${d.shipments.map(s => `<th>${P.esc(s.name)}</th>`).join('')}<th>Total in transit</th></tr>`;
      const rows = d.items.map((it, i) => {
        const st = d.stock[it.id];
        return `<tr>${P.idCells(it, i)}${P.gap()}
          ${P.ic('stock|' + it.id + '|onhand', st.onhand ?? '', 'number')}${P.ic('stock|' + it.id + '|open', st.open ?? '', 'number')}${P.gap()}
          ${d.shipments.map((s, si) => P.ic('sq|' + si + '|' + it.id, s.qty[it.id] ?? '', 'number')).join('')}${P.cc('i', it.id, 'git')}</tr>`;
      }).join('');

      return ships + `<div class="card"><h2>Stock per part</h2>
        <div class="scroll"><table class="t">${head}${rows}</table></div></div>`;
    }
  });
})();
