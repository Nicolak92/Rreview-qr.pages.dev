// =====================================================================
//  KITS SCREEN  -  your kits, and how many of each part go into ONE kit.
// =====================================================================
(function () {
  const P = window.P;

  P.screens.push({
    id: 'kits', title: 'Kits',
    render() {
      const d = P.data;
      const kitRows = d.kits.map(k => `<tr>
        ${P.ic('kit|' + k.id + '|name', k.name, 'text', {wide: true, rr: true})}
        ${P.ic('kit|' + k.id + '|price', k.price ?? '', 'number')}
        ${P.cc('k', k.id, 'kitCost')}${P.cc('k', k.id, 'kitMargin')}${P.cc('k', k.id, 'total')}
        <td><button class="del" title="Delete this kit" data-act="delKit" data-arg="${k.id}">&times;</button></td></tr>`).join('');

      const list = `<div class="card"><h2>Your kits</h2>
        <div class="scroll"><table class="t">
          <tr><th class="l">Kit name</th><th>Kit sales price</th><th>Parts cost per kit</th><th>Margin per kit</th><th>Kits planned</th><th></th></tr>
          ${kitRows}</table></div>
        <p><button class="btn" data-act="addKit">+ Add kit</button></p></div>`;

      if (!d.kits.length || !d.items.length) return list + P.empty(d.items.length ? 'Add a kit to fill in its parts.' : 'Add your parts on the Items screen first.');

      const grid = `<div class="card"><h2>What goes into ONE kit</h2>
        <p class="muted">Type how many of each part one kit uses. Leave it empty if the part is not in that kit.</p>
        <div class="scroll"><table class="t">
          <tr>${P.idHead()}${P.gap(true)}${d.kits.map(k => `<th>${P.esc(k.name)}</th>`).join('')}</tr>
          ${d.items.map((it, i) => `<tr>${P.idCells(it, i)}${P.gap()}${d.kits.map(k => P.ic('bom|' + k.id + '|' + it.id, d.bom[k.id][it.id] ?? '', 'number')).join('')}</tr>`).join('')}
        </table></div></div>`;
      return list + grid;
    }
  });

  P.actions.addKit = () => {
    const id = P.uid();
    P.data.kits.push({id, name: 'New kit ' + (P.data.kits.length + 1), price: ''});
    P.data.bom[id] = {};
    P.changed();
  };

  P.actions.delKit = id => {
    const k = P.data.kits.find(x => x.id === id);
    if (!confirm('Delete the kit "' + (k ? k.name : '') + '"?')) return;
    P.data.kits = P.data.kits.filter(x => x.id !== id);
    delete P.data.bom[id];
    P.data.months.forEach(m => delete m.kits[id]);
    P.changed();
  };
})();
