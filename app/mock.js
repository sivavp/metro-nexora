/* DEMO MODE ONLY. Used when config.js has no API_URL, or the address has ?demo=1.
 * A tiny pretend backend that lives in the browser tab so you can try every screen.
 * Nothing here touches your real sheet. Stock numbers are made up. */
(function () {
  const rules = {
    owner: ['*'], admin: ['*'],
    staff: ['me', 'logout', 'pin_change', 'catalogue', 'stock', 'customers', 'customer_add', 'bill_create', 'bills_today', 'bill_get', 'my_today', 'product_add', 'day_status', 'day_open', 'day_close', 'cash_move'],
    viewer: ['me', 'logout', 'pin_change', 'catalogue', 'stock', 'bills_today', 'bill_get', 'home']
  };
  const USERS = [
    { username: 'owner', name: 'Demo Owner', role: 'owner', owner: true, pin: 'demo-owner', active: true, email: 'owner@example.com' },
    { username: 'admin', name: 'Demo Admin', role: 'admin', pin: 'demo-admin', active: true },
    { username: 'staff', name: 'Demo Staff', role: 'staff', pin: 'demo-staff', active: true },
    { username: 'viewer', name: 'Demo Viewer', role: 'viewer', pin: 'demo-view', active: true }
  ];
  const state = { products: null, stock: {}, bills: [], audit: [], customers: [{ n: 'Walk-in', ph: '' }], ver: 1, n: 0, tokens: {}, cfg: { maxDisc: 15, bigBill: 20000, backupsKeep: 30, upiId: 'metronexora@okaxis', upiName: 'Metro Nexora' } };
  const MODES = ['Cash', 'GPay / UPI', 'Card', 'Bank Transfer', 'Credit'];
  const now = () => new Date();
  const ymd = d => { const t = new Date(d.getTime() + 330 * 60000); return t.toISOString().slice(0, 10); };
  const hm = d => new Date(d.getTime() + 330 * 60000).toISOString().slice(11, 16);
  const hash = s => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
  const err = (m, code) => { const e = new Error(m); e.code = code || 'ERR'; throw e; };
  function log(u, action, ref, detail) { state.audit.unshift({ time: new Date().toISOString().replace('T', ' ').slice(0, 19), user: u ? u.username : '-', role: u ? u.role : '-', action, ref: ref || '', detail: JSON.stringify(detail || {}) }); }

  async function load() {
    if (state.products) return;
    let items = [];
    try { items = (await (await fetch('../data/catalogue.json')).json()).items; } catch (e) { items = []; }
    state.products = items.map(x => ({ c: x.c, n: x.n, p: x.p, g: 18, k: x.k, r: 2, x: 0, i: x.i || '', rk: '' }));
    state.products.push({ c: 'COMBO 1', n: 'COMBO pack (Trimmer + Water bottle + Torch)', p: 499, g: 0, k: 'Combos', r: 0, x: 1 }, { c: 'MNBAT', n: 'BATTERY 2A / 3A', p: 20, g: 0, k: 'Batteries', r: 0, x: 1 });
    state.products.forEach(p => { state.stock[p.c] = p.x ? 0 : (hash(p.c) % 9); });
    // a few sample bills so the Home screen has something to show
    const d = now();
    for (let i = 0; i < 6; i++) {
      const pr = state.products[(i * 7) % 40];
      state.bills.push({ billNo: 'MN' + ymd(d).slice(2).replace(/-/g, '') + '-' + String(i + 1).padStart(3, '0'), date: ymd(d), time: '1' + i + ':10', type: 'Sale', mode: MODES[i % 3], customer: '', by: 'staff', lines: [{ code: pr.c, name: pr.n, qty: 1, rate: pr.p, amt: pr.p, g: pr.g }], total: pr.p, gstIncluded: Math.round(pr.p * 18 / 118 * 100) / 100, voided: false });
    }
  }
  const user = tok => state.tokens[tok] || null;
  const total = b => b.voided ? 0 : (b.type === 'Return' ? 0 : b.total);

  const H = {
    me: u => ({ user: { username: u.username, name: u.name, role: u.role }, config: config() }),
    logout: (u, p, tok) => { delete state.tokens[tok]; return {}; },
    pin_change: u => { const rec = USERS.find(x => x.username === u.username); rec.pin = 'changed'; return {}; },
    catalogue: (u, p) => (p.ver === state.ver && !p.force) ? { same: true, ver: state.ver, codes: codes() } : { ver: state.ver, products: state.products, top: state.products.slice(0, 12).map(x => x.c), codes: codes() },
    stock: () => ({ at: new Date().toISOString(), s: state.stock }),
    customers: () => state.customers,
    customer_add: (u, p) => { state.customers.push({ n: p.name, ph: p.phone || '' }); return state.customers; },
    bill_create(u, p) {
      const lines = p.lines || []; if (!lines.length) err('Add at least one item.');
            const seen = state.bills.find(b => b.clientId === p.clientId); if (seen) return Object.assign({ replay: true }, seen);
      const force = p.force || {}, conf = [], out = []; let tot = 0;
      lines.forEach((l, i) => {
        const x = state.products.find(q => q.c === String(l.code).toUpperCase()); if (!x) err('Line ' + (i + 1) + ': code not found.');
        if (!(l.qty >= 1) || l.qty !== Math.floor(l.qty)) err('Line ' + (i + 1) + ': quantity must be a whole number.');
        let rate = x.p;
        if (l.price != null && l.price !== '' && Number(l.price) !== x.p) {
          if (!x.x && (l.reason || '').trim().length < 3) err(x.c + ': write the reason for the different price.');
          if (!x.x && u.role !== 'admin' && Number(l.price) < x.p * 0.85) err(x.c + ': discount is more than 15%. Ask the admin.');
          rate = Number(l.price);
        }
        if (!x.x && p.type !== 'Return' && l.qty > state.stock[x.c]) conf.push({ key: 'stock:' + x.c, msg: x.c + ': stock shows ' + state.stock[x.c] + ', you are selling ' + l.qty + '. Stock count may be old. Continue?' });
        const amt = Math.round(l.qty * rate * 100) / 100; out.push({ code: x.c, name: x.n, qty: l.qty, rate, amt, g: x.g, list: x.p, listP: Math.round(l.qty * x.p * 100), amtP: Math.round(l.qty * rate * 100), x: x.x });
      });
      const spread = (T, w) => { let s = w.reduce((a, b) => a + b, 0) || 1; const o = [], rm = []; let acc = 0; w.forEach((x, i) => { const e = T * x / s, f = Math.floor(e); o.push(f); acc += f; rm.push([e - f, i]); }); rm.sort((a, b) => b[0] - a[0]); for (let k = 0; k < T - acc; k++) o[rm[k % rm.length][1]]++; return o; };
      (p.deals || []).forEach(d => { const idx = d.codes.map(c => out.findIndex(o => o.code === c)); if (idx.some(i => i < 0)) err('Combo item is not on the bill.'); const parts = spread(Math.round(d.total * 100), idx.map(i => out[i].amtP)); idx.forEach((i, j) => { out[i].amtP = parts[j]; out[i].note = 'combo'; }); });
      let totP = out.reduce((a, o) => a + o.amtP, 0);
      if (p.finalTotal) { const fp = Math.round(p.finalTotal * 100); const parts = spread(fp, out.map(o => o.amtP)); out.forEach((o, i) => { o.amtP = parts[i]; o.note = 'rounded'; }); totP = fp; }
      out.forEach(o => { if (!o.x && u.role !== 'admin' && o.amtP < o.listP * (1 - 15.5 / 100)) err(o.code + ': total discount is more than 15%. Ask the admin.'); o.amt = o.amtP / 100; o.rate = Math.round(o.amt / o.qty * 100) / 100; });
      tot = totP / 100;
      const pays = (p.payments && p.payments.length ? p.payments : [{ mode: p.mode, amt: tot }]).map(x => ({ mode: x.mode, amt: Number(x.amt) }));
      pays.forEach(x => { if (!MODES.includes(x.mode)) err('Choose how the customer paid.'); if (!(x.amt > 0)) err('Each payment part needs an amount above 0.'); });
      if (Math.abs(pays.reduce((a, x) => a + x.amt, 0) - tot) > 0.01) err('Payment parts do not add up to the bill.');
      if (pays.some(x => x.mode === 'Credit') && !(p.customer || '').trim()) err('Credit bill needs the customer name.');
      if (tot > 20000) conf.push({ key: 'big', msg: 'Bill total is Rs ' + tot + ' - larger than usual. Continue?' });
      const pend = conf.filter(c => !force[c.key]); if (pend.length) return { confirm: pend };
      const d = now(), n = state.bills.length + 1;
      const bill = { clientId: p.clientId, billNo: 'MN' + ymd(d).slice(2).replace(/-/g, '') + '-' + String(n).padStart(3, '0'), date: ymd(d), time: hm(d), type: p.type, mode: pays.length > 1 ? pays.map(x => x.mode + ' ' + x.amt).join(' + ') : pays[0].mode, payments: pays, key: 'DEMOKEY00000', saved: Math.round(out.reduce((a, o) => a + o.listP, 0) - totP) / 100, customer: p.customer || '', phone: p.phone || '', by: u.username, lines: out.map(o => ({ code: o.code, name: o.name, qty: o.qty, rate: o.rate, amt: o.amt, g: o.g, note: o.note || '' })), total: Math.round(tot * 100) / 100, gstIncluded: Math.round(out.reduce((a, l) => a + l.amt * l.g / (100 + l.g), 0) * 100) / 100, voided: false, shop: { name: 'Metro Nexora', gstin: '33ACIFM9066G1ZZ', width: 80 } };
      state.bills.push(bill);
      out.forEach(l => { if (!state.products.find(q => q.c === l.code).x) state.stock[l.code] += (p.type === 'Return' ? l.qty : -l.qty); });
      if (bill.customer && !state.customers.find(c => c.n.toLowerCase() === bill.customer.toLowerCase())) state.customers.push({ n: bill.customer, ph: bill.phone });
      log(u, 'BILL', bill.billNo, { total: bill.total });
      return bill;
    },
    bills_today: (u, p) => state.bills.filter(b => b.date === (p.date || ymd(now())) && (u.role !== 'staff' || b.by === u.username || p.all)).slice().reverse(),
    bill_get(u, p) { const b = state.bills.find(x => x.billNo === p.billNo); if (!b) err('Bill not found.'); return Object.assign({ shop: { name: 'Metro Nexora', gstin: '33ACIFM9066G1ZZ', width: 80 } }, b); },
    day_status(u) {
      const t = ymd(now()); if (!state.day || state.day.date !== t) state.day = { date: t, status: 'Open', opening: 1200, openCount: null, openedBy: 'auto', openedAt: '', counted: null, closedBy: '', closedAt: '', note: '' };
      const d = state.day; state.moves = (state.moves || []).filter(m => m.date === t);
      return { day: { date: d.date, status: d.status, opened: d.openCount != null, openedBy: d.openedBy, openedAt: d.openedAt, closedBy: d.closedBy, closedAt: d.closedAt }, moves: state.moves.map(m => ({ time: m.time.slice(11, 16), kind: m.kind, amt: m.amt, reason: m.reason, by: m.by })) };
    },
    day_open(u, p) { H.day_status(u); const a = Number(p.cash); if (!(a >= 0) || p.cash === '') err('Enter the cash in the drawer in rupees.'); if (state.day.openCount != null && u.role === 'staff') err('The opening count is already done. Ask the admin to correct it.'); Object.assign(state.day, { openCount: a, openedBy: u.username, openedAt: new Date().toISOString().replace('T', ' ').slice(0, 19) }); return H.day_status(u); },
    cash_move(u, p) { H.day_status(u); const a = Number(p.amt); if (!(a > 0)) err('Enter the amount.'); if ((p.reason || '').trim().length < 3) err('Write what the cash was for.'); if (state.day.status !== 'Open') err('Today is already closed.'); state.moves.push({ date: state.day.date, time: new Date().toISOString().replace('T', ' ').slice(0, 19), kind: p.kind === 'out' ? 'Out' : 'In', amt: a, reason: p.reason, by: u.username }); return H.day_status(u); },
    day_close(u, p) { H.day_status(u); const a = Number(p.cash); if (!(a >= 0) || p.cash === '') err('Enter the cash you counted in rupees.'); if (state.day.status !== 'Open' && u.role === 'staff') err('Today is already closed. Ask the admin to correct it.'); Object.assign(state.day, { status: 'Closed', counted: a, closedBy: u.username, closedAt: new Date().toISOString().replace('T', ' ').slice(0, 19), note: p.note || '' }); return { closed: true, status: H.day_status(u) }; },
    owner_day(u, p) {
      H.day_status(u); const date = p.date || ymd(now()), live = state.bills.filter(b => b.date === date && !b.voided), modes = {}, rates = {}, staff = {}, top = {}, r2 = x => Math.round(x * 100) / 100;
      let gross = 0, returns = 0, gst = 0;
      live.forEach(b => { const ret = b.type === 'Return', sg = ret ? -1 : 1, pays = b.payments && b.payments.length ? b.payments : [{ mode: b.mode, amt: b.total }];
        pays.forEach(x => { const m = modes[x.mode] || (modes[x.mode] = { mode: x.mode, sales: 0, refunds: 0, net: 0 }); if (ret) m.refunds += x.amt; else m.sales += x.amt; m.net += sg * x.amt; });
        if (ret) returns += b.total; else gross += b.total;
        b.lines.forEach(l => { const g = l.g ?? 18, ga = l.amt * g / (100 + g), rt = rates[g] || (rates[g] = { rate: g, taxable: 0, gst: 0, total: 0 }); rt.total += sg * l.amt; rt.gst += sg * ga; rt.taxable += sg * (l.amt - ga); gst += sg * ga; if (!ret) { const q = top[l.code] || (top[l.code] = { code: l.code, name: l.name, qty: 0, amt: 0 }); q.qty += l.qty; q.amt += l.amt; } });
        const s = staff[b.by] || (staff[b.by] = { user: b.by, bills: 0, net: 0 }); s.bills++; s.net += sg * b.total; });
      const mv = date === state.day.date ? state.moves : [], cin = mv.filter(m => m.kind === 'In').reduce((a, m) => a + m.amt, 0), cout = mv.filter(m => m.kind === 'Out').reduce((a, m) => a + m.amt, 0);
      const cash = modes.Cash || { sales: 0, refunds: 0 }, d = date === state.day.date ? state.day : null, open = d ? (d.openCount ?? d.opening) : 0, exp = r2(open + cash.sales - cash.refunds + cin - cout);
      const rr = o => { Object.keys(o).forEach(k => { if (typeof o[k] === 'number') o[k] = r2(o[k]); }); return o; };
      return { date, asOf: new Date().toISOString().replace('T', ' ').slice(0, 19), totals: rr({ gross, returns, net: gross - returns, gst, taxable: gross - returns - gst, bills: live.length, voids: state.bills.filter(b => b.date === date && b.voided).length }), voidList: state.bills.filter(b => b.date === date && b.voided).map(b => b.billNo),
        modes: Object.values(modes).map(rr), gst: Object.values(rates).map(rr), staff: Object.values(staff).map(rr), top: Object.values(top).map(rr).slice(0, 10), cashSales: r2(cash.sales), cashRefunds: r2(cash.refunds), cashIn: cin, cashOut: cout,
        moves: mv.map(m => ({ time: m.time, kind: m.kind, amt: m.amt, reason: m.reason, by: m.by })),
        book: d ? { status: d.status, carried: d.opening, openCount: d.openCount, openDiff: d.openCount != null ? r2(d.openCount - d.opening) : null, openedBy: d.openedBy, openedAt: d.openedAt, expected: exp, counted: d.counted, diff: d.counted != null ? r2(d.counted - exp) : null, closedBy: d.closedBy, closedAt: d.closedAt, note: d.note } : null };
    },
    owner_range(u, p) {
      const days = []; let net = 0, gst = 0, bills = 0, diff = 0; const modes = {}, rates = {};
      for (let dt = p.to; dt >= p.from; dt = new Date(new Date(dt + 'T12:00:00Z').getTime() - 864e5).toISOString().slice(0, 10)) {
        const x = H.owner_day(u, { date: dt }); if (!x.totals.bills && !x.book) continue;
        days.push({ date: dt, net: x.totals.net, gross: x.totals.gross, returns: x.totals.returns, gst: x.totals.gst, bills: x.totals.bills, voids: x.totals.voids, modes: x.modes, status: x.book ? x.book.status : '-', expected: x.book ? x.book.expected : 0, counted: x.book ? x.book.counted : null, diff: x.book ? x.book.diff : null });
        net += x.totals.net; gst += x.totals.gst; bills += x.totals.bills; diff += x.book?.diff || 0;
        x.modes.forEach(m => { const a = modes[m.mode] || (modes[m.mode] = { mode: m.mode, sales: 0, refunds: 0, net: 0 }); a.sales += m.sales; a.refunds += m.refunds; a.net += m.net; });
        x.gst.forEach(g => { const a = rates[g.rate] || (rates[g.rate] = { rate: g.rate, taxable: 0, gst: 0, total: 0 }); a.taxable += g.taxable; a.gst += g.gst; a.total += g.total; });
      }
      return { from: p.from, to: p.to, days, totals: { net, gst, taxable: net - gst, bills, diff, gross: net, returns: 0, voids: 0 }, modes: Object.values(modes), gst: Object.values(rates) };
    },
    owner_mail: () => ({ sent: 'o***@example.com', name: 'MetroNexora_demo.csv' }),
    owner_stock() { const st = state.stock || {}; const ps = (state.products || []).filter(p => !p.x); return { asOf: new Date().toISOString(), noPrice: ps.filter(p => !(p.p > 0)).map(p => ({ c: p.c, n: p.n })), toOrder: ps.filter(p => (st[p.c] ?? 5) <= (p.r || 2)).slice(0, 25).map(p => ({ c: p.c, n: p.n, stock: st[p.c] ?? 0, reorder: p.r || 2, sup: p.k })), outOfStock: ps.filter(p => (st[p.c] ?? 5) <= 0).length }; },
    owner_stock_mail: () => ({ sent: 'o***@example.com', noPrice: 0, toOrder: 3 }),
    sales_import: (u, p) => ({ rows: p.rows.length, toAdd: p.rows.length, already: 0, skipped: [], byDay: p.rows.reduce((a, r) => (a[r.date] = (a[r.date] || 0) + 1, a), {}), total: p.rows.reduce((a, r) => a + r.amt, 0), applied: !p.dry }),
    bill_delete(u, p) { if (u.role === 'staff') err('Your login is not allowed to do this.', 'DENIED'); if (String(p.confirm).toUpperCase() !== p.billNo) err('Type the bill number to confirm.'); const i = state.bills.findIndex(b => b.billNo === p.billNo); if (i < 0) err('Bill not found.'); state.bills.splice(i, 1); log(u, 'BILL_DELETE', p.billNo, { reason: p.reason }); return { deleted: p.billNo, lines: 1 }; },
    test_reset(u, p) { if (String(p.confirm).toUpperCase() !== 'DELETE ALL') err('Type DELETE ALL to confirm.'); const n = state.bills.length; state.bills = []; state.day = null; state.moves = []; return { cleared: n, backup: 'Metro Nexora backup (demo)' }; },
    my_today(u) {
      const mine = state.bills.filter(b => b.by === u.username && b.date === ymd(now()) && !b.voided);
      const sum = f => Math.round(mine.filter(f).reduce((a, b) => a + (b.type === 'Return' ? 0 : b.total), 0) * 100) / 100;
      if (u.role !== 'owner') return { bills: mine.length, items: mine.reduce((a, b) => a + b.lines.length, 0) };
      return { sales: sum(() => true), returns: mine.filter(b => b.type === 'Return').reduce((a, b) => a + b.total, 0), cash: sum(b => b.mode === 'Cash'), upi: sum(b => /UPI/.test(b.mode)), other: sum(b => b.mode !== 'Cash' && !/UPI/.test(b.mode)), bills: mine.length };
    },
    home(u) {
      const t = ymd(now()), live = state.bills.filter(b => !b.voided), today = live.filter(b => b.date === t && b.type !== 'Return');
      const sum = a => a.reduce((s, b) => s + b.total, 0);
      const pay = {}; today.forEach(b => pay[b.mode] = (pay[b.mode] || 0) + b.total);
      const low = state.products.filter(p => !p.x && state.stock[p.c] <= 2).map(p => ({ code: p.c, name: p.n, stock: state.stock[p.c], reorder: 2, status: state.stock[p.c] <= 0 ? 'Out' : 'Low' })).sort((a, b) => a.stock - b.stock);
      const top = {}; live.forEach(b => b.lines.forEach(l => { const q = top[l.code] || (top[l.code] = { code: l.code, name: l.name, qty: 0, amt: 0 }); q.qty += l.qty; q.amt += l.amt; }));
      if (u.role !== 'owner') return { asOf: new Date().toISOString(), money: false, kpi: { billsToday: today.length }, pay: [], days: [], top: Object.values(top).slice(0, 8).map(x => ({ code: x.code, name: x.name, qty: x.qty })), lowCount: low.length, low: low.slice(0, 30) };
      return { asOf: new Date().toISOString(), money: true, kpi: { today: sum(today), week: sum(today) * 3, month: sum(today) * 9, returnsMonth: 0, itemsToday: today.length, cashToday: sum(today.filter(b => b.mode === 'Cash')), billsToday: today.length }, pay: Object.keys(pay).map(m => ({ mode: m, amt: pay[m] })), days: [0, 1, 2, 3, 4, 5, 6].map(i => ({ date: ymd(new Date(now().getTime() - i * 864e5)), sales: i ? 1800 + (hash('d' + i) % 4000) : sum(today), returns: i % 3 === 0 ? 0 : 150 })), top: Object.values(top).sort((a, b) => b.amt - a.amt).slice(0, 8), lowCount: low.length, low: low.slice(0, 30), stockValue: 270355 };
    },
    product_add(u, p) {
      if (!(Number(p.price) > 0)) err('Enter the selling price (more than 0).');
      if ((p.name || '').trim().length < 3) err('Enter the product name.');
      const sim = state.products.find(x => x.n.toLowerCase() === String(p.name).trim().toLowerCase());
      if (sim && !(p.force || {}).similar) return { confirm: [{ key: 'similar', msg: 'Looks the same as ' + sim.c + ' - ' + sim.n + '. Add as a new product anyway?' }] };
      const code = 'MN' + String(state.products.filter(x => /^MN\d+$/.test(x.c)).length + 25).padStart(3, '0');
      state.products.push({ c: code, n: p.name, p: Number(p.price), g: Number(p.gst), k: p.category, r: 2, x: 0 }); state.stock[code] = Number(p.opening) || 0; state.ver++;
      log(u, 'PRODUCT_ADD', code, { name: p.name }); return { code, name: p.name, price: Number(p.price) };
    },
    product_hide(u, p) {
      if ((p.reason || '').trim().length < 3) err('Write the reason (for example: duplicate of MN080).');
      const x = state.products.find(q => q.c === p.code); if (!x) err('No such product.');
      if (x.x) err('This item cannot be hidden.');
      if (!!x.h === !!p.hide) return { code: x.c, hidden: !!p.hide, same: true };
      if (p.hide) x.h = 1; else delete x.h; state.ver++;
      log(u, p.hide ? 'PRODUCT_HIDE' : 'PRODUCT_UNHIDE', x.c, { why: p.reason }); return { code: x.c, hidden: !!p.hide };
    },
    product_update(u, p) {
      if ((p.reason || '').trim().length < 3) err('Write the reason for this change.');
      const x = state.products.find(q => q.c === p.code); if (!x) err('No such product.');
      const ch = {}; if (p.price != null && Number(p.price) !== x.p) { ch.price = [x.p, Number(p.price)]; x.p = Number(p.price); }
      if (p.name != null && p.name !== x.n) { ch.name = [x.n, p.name]; x.n = p.name; }
      if (p.gst != null && Number(p.gst) !== x.g) { ch.gst = [x.g, Number(p.gst)]; x.g = Number(p.gst); }
      if (p.category != null && p.category !== x.k) { ch.category = [x.k, p.category]; x.k = p.category; }
      if (p.rack != null && p.rack !== x.rk) { ch.rack = [x.rk, p.rack]; x.rk = p.rack; }
      if (p.hsn != null && p.hsn !== x.hs) { ch.hsn = [x.hs, p.hsn]; x.hs = p.hsn; }
      if (p.details != null && p.details !== (x.d || '')) { ch.details = [x.d || '', p.details]; x.d = p.details; }
      { const gl = x.gl ? x.gl.slice() : x.i ? [x.i] : [], old = gl.join('|');
        if (p.photo) { if (gl.length) gl[0] = p.photo; else gl.push(p.photo); }
        if (p.addPhoto) { if (gl.length >= 6) throw Object.assign(new Error('Up to 6 photos per product. Remove one first.'), { code: 'BAD' }); gl.push(p.addPhoto); }
        if (p.dropPhoto != null) gl.splice(+p.dropPhoto, 1);
        if (p.mainPhoto != null) gl.unshift(gl.splice(+p.mainPhoto, 1)[0]);
        if (gl.join('|') !== old) { ch.photos = [old, gl.join('|')]; x.gl = gl.length > 1 ? gl : undefined; x.i = gl[0] || ''; } }
      if (p.count != null) { ch['stock count'] = [state.stock[x.c], p.count]; state.stock[x.c] = p.count; }
      if (!Object.keys(ch).length) err('Nothing was changed.'); state.ver++; log(u, 'PRODUCT_EDIT', p.code, { why: p.reason, changes: ch }); return { code: p.code, changes: ch };
    },
    product_import(u, p) {
      const changes = [], adds = [], counts = [], skipped = [];
      (p.rows || []).forEach(r => {
        const c = String(r.c).toUpperCase().replace(/\s+/g, ''); if (!/^MN[0-9][0-9A-Z]{1,7}$/.test(c)) { skipped.push({ c: r.c, why: 'code is not like MN123' }); return; }
        const x = state.products.find(q => q.c === c);
        if (x) { const ch = {}; if (r.p > 0 && r.p !== x.p) ch.price = [x.p, r.p]; if (r.rk && r.rk !== x.rk) ch.rack = [x.rk, r.rk]; if (r.ph && r.ph !== x.i) ch.photo = [x.i, r.ph]; if (p.names && r.n && r.n !== x.n) ch.name = [x.n, r.n]; if (Object.keys(ch).length) changes.push({ c, n: x.n, ch, x, r }); if (r.stk !== '' && r.stk !== state.stock[c]) counts.push({ c, n: x.n, from: state.stock[c], to: r.stk, ok: true }); }
        else if (r.p > 0 && r.n) adds.push({ c, n: r.n, p: r.p, stk: r.stk || 0, k: 'Toys', ph: r.ph }); else skipped.push({ c, why: 'new item needs a name and a price' });
      });
      const out = { changes: changes.length, adds: adds.length, counts: counts.length, skipped, changeList: changes.map(c => ({ c: c.c, n: c.n, ch: c.ch })), addList: adds, countList: counts, badCounts: 0 };
      if (p.dry) return out;
      changes.forEach(c => { if (c.ch.price) c.x.p = c.r.p; if (c.ch.rack) c.x.rk = c.r.rk; if (c.ch.photo) c.x.i = c.r.ph; if (c.ch.name) c.x.n = c.r.n; });
      adds.forEach(a => { state.products.push({ c: a.c, n: a.n, p: a.p, g: 18, k: a.k, r: 2, x: 0, i: a.ph || '', rk: '' }); state.stock[a.c] = a.stk; });
      if (p.stock) counts.forEach(c => state.stock[c.c] = c.to);
      state.ver++; log(u, 'PRODUCT_IMPORT', '', { changed: changes.length, added: adds.length }); out.applied = true; out.stockApplied = p.stock ? counts.length : 0; return out;
    },
    bill_void(u, p) {
      const b = state.bills.find(x => x.billNo === p.billNo); if (!b) err('Bill not found.'); if (b.voided) err('This bill is already voided.');
      if ((p.reason || '').trim().length < 4) err('Write the reason for voiding.');
      b.voided = true; b.lines.forEach(l => { if (state.stock[l.code] != null) state.stock[l.code] += b.type === 'Return' ? -l.qty : l.qty; }); log(u, 'VOID', b.billNo, { reason: p.reason }); return { billNo: b.billNo, reversed: b.lines.length };
    },
    users_list: () => USERS.map(x => ({ username: x.username, name: x.name, role: x.role, owner: !!x.owner, active: x.active, email: x.email || '', lastLogin: '', locked: false })),
    user_create(u, p) { if (USERS.find(x => x.username === p.username)) err('That username already exists.'); USERS.push({ username: p.username, name: p.name, role: p.role, pin: p.pin, active: true }); log(u, 'USER_CREATE', p.username, { role: p.role }); return H.users_list(); },
    user_update(u, p) { const x = USERS.find(q => q.username === p.username); if (!x) err('No such user.'); if (p.role) x.role = p.role; if (p.active != null) x.active = !!p.active; if (p.pin) x.pin = p.pin; log(u, 'USER_EDIT', p.username, p); return H.users_list(); },
    audit_list: (u, p) => state.audit.filter(a => (!p.action || a.action === p.action)).slice(0, 200),
    mistakes: () => ({ days: 7, count: 2, items: [{ sev: 'med', kind: 'GST 0% on taxable product', row: 0, date: '', code: '', msg: 'Demo: lines recorded at 0% GST although the product carries GST.' }, { sev: 'low', kind: 'No price', row: 0, date: '', code: 'MN235', msg: 'MN235 Pet hair roller has no selling price.' }] }),
    backup_now: () => ({ name: 'Metro Nexora backup (demo)' }),
    settings_get: () => state.cfg, settings_set: (u, p) => { if (p.upiId != null && p.upiId && !/^[A-Za-z0-9._-]{2,64}@[A-Za-z0-9.-]{2,40}$/.test(p.upiId)) err('UPI ID looks wrong.'); return Object.assign(state.cfg, p); }
  };
  const codes = () => Number(localStorage.getItem('mn.demoCodes')) || 1;
  const config = () => ({ shop: 'Metro Nexora', gstin: '33ACIFM9066G1ZZ', modes: MODES, types: ['Sale', 'Return', 'Exchange'], gstRates: [0, 5, 12, 18, 28], width: 80, categories: [...new Set((state.products || []).map(p => p.k))].filter(k => k && k !== 'CHECK' && k !== 'Combos' && k !== 'Batteries').sort(), maxDisc: 15, bigBill: 20000, defaultReorder: 2, version: 'demo', upiId: state.cfg.upiId, upiName: state.cfg.upiName, codes: codes() });

  window.MN_MOCK = {
    async login(username, pin) {
      await load();
      const u = USERS.find(x => x.username === String(username).toLowerCase());
      if (!u || !u.active || u.pin !== pin) { log(null, 'LOGIN_FAIL', username, {}); err('Wrong username or PIN.', 'LOGIN'); }
      const token = 'demo-' + Math.random().toString(36).slice(2); state.tokens[token] = u; log(u, 'LOGIN', '', {});
      return { token, user: { username: u.username, name: u.name, role: u.role }, config: config() };
    },
    async call(action, p, token) {
      await load(); await new Promise(r => setTimeout(r, 120));
      const u = user(token); if (!u) err('Please sign in again.', 'AUTH');
      if (action === 'catalogue_public') return { updated: ymd(now()), items: state.products.filter(x => !x.x && !x.h).map(x => ({ c: x.c, n: x.n, k: x.k, p: x.p, a: state.stock[x.c] > 0 ? 1 : 0 })) };
      const ok = rules[u.role]; if (!(ok[0] === '*' || ok.includes(action)) || (/^owner_/.test(action) && u.role !== 'owner')) { log(u, 'DENIED', action, {}); err('Your login is not allowed to do this.', 'DENIED'); }
      const f = H[action]; if (!f) err('Unknown request.', 'BAD');
      return JSON.parse(JSON.stringify(f(u, p || {}, token)));
    }
  };
})();
