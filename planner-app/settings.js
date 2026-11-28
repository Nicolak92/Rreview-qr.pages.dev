// =====================================================================
//  PLANNER SETTINGS  -  edit this file to change the planner.
//  After editing on GitHub, commit, and the site updates in a minute.
// =====================================================================
window.PLANNER_SETTINGS = {

  appName: 'Kit & Bundle Stock Planner',
  currency: '$',          // money symbol, e.g. '$', '€', '£', 'EGP '
  months: 6,              // how many months the planner looks ahead
  shipments: 3,           // how many goods-in-transit shipments
  daysPerMonth: 30,       // used to turn monthly sales into daily sales
  lowStockMonths: 1,      // months of stock BELOW this = red
  okStockMonths: 2,       // below this = amber, at or above = green
  autosaveSeconds: 1.5,   // wait this long after typing, then save

  // ---- Items screen: columns in order. input: 'text' or 'number' = you type it; no input = calculated.
  itemColumns: [
    {key: 'part',     label: 'Part No',              input: 'text'},
    {key: 'desc',     label: 'Description',          input: 'text', wide: true},
    {key: 'supplier', label: 'Supplier',             input: 'text'},
    {key: 'cost',     label: 'Purchase cost',        input: 'number'},
    {key: 'price',    label: 'Sales price',          input: 'number'},
    {key: 'margin',   label: 'Margin'},
    {key: 'marginPct',label: 'Margin %'},
    {key: 'moq',      label: 'Min order qty',        input: 'number'},
    {key: 'lead',     label: 'Lead time (days)',     input: 'number'},
    {key: 'safety',   label: 'Safety stock (days)',  input: 'number'},
    {key: 'loose',    label: 'Loose sales / month',  input: 'number'},
    {key: 'avg',      label: 'Avg monthly sales',    input: 'number'},
    {key: 'rop',      label: 'Reorder point'},
    {key: 'status',   label: 'Status'}
  ],

  // ---- Planner screen: blocks of columns, with a gap between blocks.
  //      show: false hides a whole block.
  //      '@kits' = one column per kit, '@monthNeed' / '@monthShort' = one column per month.
  plannerBlocks: [
    {title: 'Need per kit',     show: true, cols: ['@kits', 'loose', 'need']},
    {title: 'Supply',           show: true, cols: ['onhand', 'git', 'open', 'future']},
    {title: 'Order',            show: true, cols: ['order', 'orderCost']},
    {title: 'Need by month',    show: true, cols: ['@monthNeed']},
    {title: 'Shortage (after stock, transit and open orders)', show: true, cols: ['@monthShort', 'spareShort', 'shortNow']},
    {title: 'Stock health',     show: true, cols: ['avg', 'mosS', 'mosF', 'status']}
  ],

  // ---- Column names used on the Planner screen (change the words freely).
  labels: {
    loose: 'Spare parts (loose)', need: 'Total need',
    onhand: 'Stock on hand', git: 'Goods in transit', open: 'Open orders', future: 'Total future stock',
    order: 'To order (MOQ)', orderCost: 'Order cost',
    spareShort: 'Spare-parts short', shortNow: 'Short now (stock only)',
    avg: 'Avg monthly sales', mosS: 'Months of stock (sales)', mosF: 'Months of stock (forecast)',
    status: 'Status'
  },

  // ---- How numbers show: 'money', 'dec' (1 decimal), 'pct', 'text'. Anything else = whole number.
  formats: {cost: 'money', price: 'money', margin: 'money', marginPct: 'pct', orderCost: 'money',
            mosS: 'dec', mosF: 'dec', status: 'text', kitCost: 'money', kitMargin: 'money'}
};
