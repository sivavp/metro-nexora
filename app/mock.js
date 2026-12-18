/* DEMO MODE ONLY. Used when config.js has no API_URL, or the address has ?demo=1.
 * A tiny pretend backend that lives in the browser tab so you can try every screen.
 * Nothing here touches your real sheet. Stock numbers are made up. */
(function () {
  const rules = {
    admin: ['*'],
    staff: ['me', 'logout', 'pin_change', 'catalogue', 'stock', 'customers', 'customer_add', 'bill_create', 'bills_today', 'bill_get', 'my_today', 'product_add'],
    viewer: ['me', 'logout', 'pin_change', 'catalogue', 'stock', 'bills_today', 'bill_get', 'home']
  };
  const USERS = [
    { username: 'admin', name: 'Demo Admin', role: 'admin', pin: 'demo-admin', active: true },
    { username: 'staff', name: 'Demo Staff', role: 'staff', pin: 'demo-staff', active: true },
    { username: 'viewer', name: 'Demo Viewer', role: 'viewer', pin: 'demo-view', active: true }
  ];
  const state = { products: null, stock: {}, bills: [], audit: [], customers: [{ n: 'Walk-in', ph: '' }], ver: 1, n: 0, tokens: {}, cfg: { maxDisc: 15, bigBill: 20000, backupsKeep: 30 } };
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
    state.products = items.map(x => ({ c: x.c, n: x.n, p: x.p, g: 18, k: x.k, r: 2, x: 0 }));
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
    catalogue: (u, p) => (p.ver === state.ver && !p.force) ? { same: true, ver: state.ver } : { ver: state.ver, products: state.products, top: state.products.slice(0, 12).map(x => x.c) },
    stock: () => ({ at: new Date().toISOString(), s: state.stock }),
    customers: () => state.customers,
    customer_add: (u, p) => { state.customers.push({ n: p.name, ph: p.phone || '' }); return state.customers; },
    bill_create(u, p) {
      const lines = p.lines || []; if (!lines.length) err('Add at least one item.');
      if (p.mode === 'Credit' && !(p.customer || '').trim()) err('Credit bill needs the customer name.');
      if (!MODES.includes(p.mode)) err('Choose how the customer paid.');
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
        const amt = Math.round(l.qty * rate * 100) / 100; tot += amt; out.push({ code: x.c, name: x.n, qty: l.qty, rate, amt, g: x.g });
      });
      if (tot > 20000) conf.push({ key: 'big', msg: 'Bill total is Rs ' + tot + ' - larger than usual. Continue?' });
      const pend = conf.filter(c => !force[c.key]); if (pend.length) return { confirm: pend };
      const d = now(), n = state.bills.length + 1;
      const bill = { clientId: p.clientId, billNo: 'MN' + ymd(d).slice(2).replace(/-/g, '') + '-' + String(n).padStart(3, '0'), date: ymd(d), time: hm(d), type: p.type, mode: p.mode, customer: p.customer || '', phone: p.phone || '', by: u.username, lines: out, total: Math.round(tot * 100) / 100, gstIncluded: Math.round(out.reduce((a, l) => a + l.amt * l.g / (100 + l.g), 0) * 100) / 100, voided: false, shop: { name: 'Metro Nexora', gstin: '33ACIFM9066G1ZZ', width: 80 } };
      state.bills.push(bill);
      out.forEach(l => { if (!state.products.find(q => q.c === l.code).x) state.stock[l.code] += (p.type === 'Return' ? l.qty : -l.qty); });
      if (bill.customer && !state.customers.find(c => c.n.toLowerCase() === bill.customer.toLowerCase())) state.customers.push({ n: bill.customer, ph: bill.phone });
      log(u, 'BILL', bill.billNo, { total: bill.total });
      return bill;
    },
    bills_today: (u, p) => state.bills.filter(b => b.date === ymd(now()) && (u.role !== 'staff' || b.by === u.username || p.all)).slice().reverse(),
    bill_get(u, p) { const b = state.bills.find(x => x.billNo === p.billNo); if (!b) err('Bill not found.'); return Object.assign({ shop: { name: 'Metro Nexora', gstin: '33ACIFM9066G1ZZ', width: 80 } }, b); },
    my_today(u) {
      const mine = state.bills.filter(b => b.by === u.username && b.date === ymd(now()) && !b.voided);
      const sum = f => Math.round(mine.filter(f).reduce((a, b) => a + (b.type === 'Return' ? 0 : b.total), 0) * 100) / 100;
      return { sales: sum(() => true), returns: mine.filter(b => b.type === 'Return').reduce((a, b) => a + b.total, 0), cash: sum(b => b.mode === 'Cash'), upi: sum(b => /UPI/.test(b.mode)), other: sum(b => b.mode !== 'Cash' && !/UPI/.test(b.mode)), bills: mine.length };
    },
    home() {
      const t = ymd(now()), live = state.bills.filter(b => !b.voided), today = live.filter(b => b.date === t && b.type !== 'Return');
      const sum = a => a.reduce((s, b) => s + b.total, 0);
      const pay = {}; today.forEach(b => pay[b.mode] = (pay[b.mode] || 0) + b.total);
      const low = state.products.filter(p => !p.x && state.stock[p.c] <= 2).map(p => ({ code: p.c, name: p.n, stock: state.stock[p.c], reorder: 2, status: state.stock[p.c] <= 0 ? 'Out' : 'Low' })).sort((a, b) => a.stock - b.stock);
      const top = {}; live.forEach(b => b.lines.forEach(l => { const q = top[l.code] || (top[l.code] = { code: l.code, name: l.name, qty: 0, amt: 0 }); q.qty += l.qty; q.amt += l.amt; }));
      return { asOf: new Date().toISOString(), kpi: { today: sum(today), week: sum(today) * 3, month: sum(today) * 9, returnsMonth: 0, itemsToday: today.length, cashToday: sum(today.filter(b => b.mode === 'Cash')), billsToday: today.length }, pay: Object.keys(pay).map(m => ({ mode: m, amt: pay[m] })), days: [0, 1, 2, 3, 4, 5, 6].map(i => ({ date: ymd(new Date(now().getTime() - i * 864e5)), sales: i ? 1800 + (hash('d' + i) % 4000) : sum(today), returns: i % 3 === 0 ? 0 : 150 })), top: Object.values(top).sort((a, b) => b.amt - a.amt).slice(0, 8), lowCount: low.length, low: low.slice(0, 30), stockValue: 270355 };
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
    product_update(u, p) {
      if ((p.reason || '').trim().length < 3) err('Write the reason for this change.');
      const x = state.products.find(q => q.c === p.code); if (!x) err('No such product.');
      const ch = {}; if (p.price != null && Number(p.price) !== x.p) { ch.price = [x.p, Number(p.price)]; x.p = Number(p.price); }
      if (p.name != null && p.name !== x.n) { ch.name = [x.n, p.name]; x.n = p.name; }
      if (p.gst != null && Number(p.gst) !== x.g) { ch.gst = [x.g, Number(p.gst)]; x.g = Number(p.gst); }
      if (p.category != null && p.category !== x.k) { ch.category = [x.k, p.category]; x.k = p.category; }
      if (!Object.keys(ch).length) err('Nothing was changed.'); state.ver++; log(u, 'PRODUCT_EDIT', p.code, { why: p.reason, changes: ch }); return { code: p.code, changes: ch };
    },
    bill_void(u, p) {
      const b = state.bills.find(x => x.billNo === p.billNo); if (!b) err('Bill not found.'); if (b.voided) err('This bill is already voided.');
      if ((p.reason || '').trim().length < 4) err('Write the reason for voiding.');
      b.voided = true; b.lines.forEach(l => { if (state.stock[l.code] != null) state.stock[l.code] += b.type === 'Return' ? -l.qty : l.qty; }); log(u, 'VOID', b.billNo, { reason: p.reason }); return { billNo: b.billNo, reversed: b.lines.length };
    },
    users_list: () => USERS.map(x => ({ username: x.username, name: x.name, role: x.role, active: x.active, email: '', lastLogin: '', locked: false })),
    user_create(u, p) { if (USERS.find(x => x.username === p.username)) err('That username already exists.'); USERS.push({ username: p.username, name: p.name, role: p.role, pin: p.pin, active: true }); log(u, 'USER_CREATE', p.username, { role: p.role }); return H.users_list(); },
    user_update(u, p) { const x = USERS.find(q => q.username === p.username); if (!x) err('No such user.'); if (p.role) x.role = p.role; if (p.active != null) x.active = !!p.active; if (p.pin) x.pin = p.pin; log(u, 'USER_EDIT', p.username, p); return H.users_list(); },
    audit_list: (u, p) => state.audit.filter(a => (!p.action || a.action === p.action)).slice(0, 200),
    mistakes: () => ({ days: 7, count: 2, items: [{ sev: 'med', kind: 'GST 0% on taxable product', row: 0, date: '', code: '', msg: 'Demo: lines recorded at 0% GST although the product carries GST.' }, { sev: 'low', kind: 'No price', row: 0, date: '', code: 'MN235', msg: 'MN235 Pet hair roller has no selling price.' }] }),
    backup_now: () => ({ name: 'Metro Nexora backup (demo)' }),
    settings_get: () => state.cfg, settings_set: (u, p) => Object.assign(state.cfg, p)
  };
  const config = () => ({ shop: 'Metro Nexora', gstin: '33ACIFM9066G1ZZ', modes: MODES, types: ['Sale', 'Return', 'Exchange'], gstRates: [0, 5, 12, 18, 28], width: 80, categories: [...new Set((state.products || []).map(p => p.k))].filter(k => k && k !== 'CHECK' && k !== 'Combos' && k !== 'Batteries').sort(), maxDisc: 15, bigBill: 20000, defaultReorder: 2, version: 'demo' });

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
      if (action === 'catalogue_public') return { updated: ymd(now()), items: state.products.filter(x => !x.x).map(x => ({ c: x.c, n: x.n, k: x.k, p: x.p, a: state.stock[x.c] > 0 ? 1 : 0 })) };
      const ok = rules[u.role]; if (!(ok[0] === '*' || ok.includes(action))) { log(u, 'DENIED', action, {}); err('Your login is not allowed to do this.', 'DENIED'); }
      const f = H[action]; if (!f) err('Unknown request.', 'BAD');
      return JSON.parse(JSON.stringify(f(u, p || {}, token)));
    }
  };
})();
