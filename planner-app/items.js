// =====================================================================
//  ITEMS SCREEN  -  one row per part: cost, price, lead time, reorder point.
//  Columns come from itemColumns in settings.js.
// =====================================================================
(function () {
  const S = window.PLANNER_SETTINGS, P = window.P;

  P.screens.push({
    id: 'items', title: 'Items',
    render() {
      const d = P.data, cols = S.itemColumns;
      const head = `<tr><th class="sticky s0">#</th>${cols.map((c, i) => `<th class="${c.input === 'text' ? 'l' : ''} ${i === 0 ? 'sticky s1' : ''}">${P.esc(c.label)}</th>`).join('')}<th></th></tr>`;
      const rows = d.items.map((it, i) => `<tr data-item="${it.id}"><td class="sticky s0 muted">${i + 1}</td>${cols.map((c, ci) => {
        if (c.input) {
          const cell = P.ic('item|' + it.id + '|' + c.key, it[c.key] ?? '', c.input, {wide: c.wide});
          return ci === 0 ? cell.replace('<td>', '<td class="sticky s1">') : cell;
        }
        return P.cc('i', it.id, c.key);
      }).join('')}<td><button class="del" title="Delete this item" data-act="delItem" data-arg="${it.id}">&times;</button></td></tr>`).join('');
      return `<div class="card">
        <h2>Items</h2>
        <p class="muted">One row per part. Yellow boxes are for typing. The reorder point is worked out from average sales over the lead time plus safety stock.</p>
        <div class="row-actions"><button class="btn" data-act="addItem">+ Add item</button><button class="btn ghost" data-act="openImport">Import from Excel or CSV</button></div>
        ${P.importPanel ? P.importPanel() : ''}
        ${P.filterBar()}
        <div class="scroll"><table class="t">${head}${rows}</table></div>
      </div>`;
    }
  });

  P.actions.addItem = () => {
    P.filter = {q: '', supplier: '', status: ''};
    const id = P.uid();
    P.data.items.push({id, part: '', desc: '', supplier: '', cost: '', price: '', moq: '', lead: '', safety: '', loose: '', avg: ''});
    P.data.stock[id] = {onhand: 0, open: 0};
    P.changed();
    const boxes = document.querySelectorAll(`[data-p="item|${id}|part"]`);
    if (boxes[0]) boxes[0].focus();
  };

  P.actions.delItem = id => {
    const it = P.data.items.find(x => x.id === id);
    if (!confirm('Delete ' + (it && it.part ? it.part : 'this item') + '? Its kit quantities and stock go too.')) return;
    P.data.items = P.data.items.filter(x => x.id !== id);
    delete P.data.stock[id];
    Object.values(P.data.bom).forEach(b => delete b[id]);
    P.data.shipments.forEach(s => delete s.qty[id]);
    P.changed();
  };
})();
