/* Metro Nexora shop app. Plain JavaScript, no build step, no paid service.
 * Every rule that matters (who may do what, prices, stock, void) is enforced
 * again on the server. This file only makes the counter fast and hard to get wrong. */
(() => {
'use strict';
const C = window.MN_CONFIG || {};
const DEMO = !C.API_URL || /[?&]demo=1/.test(location.search);
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10));
const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } }, del: k => { try { localStorage.removeItem(k); } catch { } } };

/* ------------------------------ API ------------------------------ */
class ApiError extends Error { constructor(m, code) { super(m); this.code = code; } }
let token = null;
const dev = (navigator.userAgent.match(/\(([^)]+)\)/) || [])[1]?.slice(0, 50) || '';
async function rawPost(body, timeout = 25000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeout);
  let res;
  try { res = await fetch(C.API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), signal: ctl.signal }); }
  catch (e) { throw new ApiError(e.name === 'AbortError' ? 'The server is slow. Check the internet and try again.' : 'No internet connection.', 'NET'); }
  finally { clearTimeout(t); }
  try { return await res.json(); } catch { throw new ApiError('Unexpected reply from the server.', 'BAD'); }
}
async function call(action, p = {}) {
  if (DEMO) { try { return await window.MN_MOCK.call(action, p, token); } catch (e) { if (e.code === 'AUTH') authLost(); throw new ApiError(e.message, e.code); } }
  const j = await rawPost({ action, p, token, dev });
  if (!j.ok) { if (j.code === 'AUTH') authLost(); throw new ApiError(j.error, j.code); }
  return j.data;
}
async function doLogin(username, pin) {
  if (DEMO) { try { return await window.MN_MOCK.login(username, pin); } catch (e) { throw new ApiError(e.message, e.code); } }
  const j = await rawPost({ action: 'login', username, pin, dev });
  if (!j.ok) throw new ApiError(j.error, j.code);
  return j.data;
}

/* ------------------------------ state ------------------------------ */
const S = {
  user: null, config: null, cat: store.get('mn.cat', null), stock: { s: {} }, tab: 'bill',
  cart: store.get('mn.cart', null) || newCart(), bills: [], customers: [], notice: ''
};
function newCart() { return { cid: uid(), type: 'Sale', mode: '', customer: '', phone: '', lines: [], force: {} }; }
const saveCart = () => store.set('mn.cart', S.cart);
const prodMap = () => { if (!S._pm || S._pmv !== S.cat?.ver) { S._pm = {}; (S.cat?.products || []).forEach(p => S._pm[p.c.toUpperCase()] = p); S._pmv = S.cat?.ver; } return S._pm; };
const stockOf = c => S.stock.s?.[c];
const isAdmin = () => S.user?.role === 'admin';
const canBill = () => S.user && S.user.role !== 'viewer';

/* ------------------------------ UI helpers ------------------------------ */
function toast(msg, kind = '') { const d = document.createElement('div'); d.className = 'toast ' + kind; d.textContent = msg; $('#toastRoot').append(d); setTimeout(() => d.remove(), kind === 'bad' ? 5000 : 2600); }
function modal(html, { onMount, cancel = true } = {}) {
  return new Promise(resolve => {
    const back = document.createElement('div'); back.className = 'back';
    back.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
    const close = v => { back.remove(); resolve(v); };
    if (cancel) back.addEventListener('click', e => { if (e.target === back) close(null); });
    $('#modalRoot').append(back);
    $$('[data-close]', back).forEach(b => b.addEventListener('click', () => close(b.dataset.close === 'null' ? null : b.dataset.close)));
    if (onMount) onMount(back, close);
  });
}
const askYes = (title, msg, yes = 'Yes, continue') => modal(`<h2 style="margin-top:0">${esc(title)}</h2><p>${msg}</p><div class="row"><button class="btn ghost grow" data-close="null">Cancel</button><button class="btn pri grow" data-close="yes">${esc(yes)}</button></div>`).then(v => v === 'yes');
function busyBtn(btn, fn) { return async (...a) => { if (btn.disabled) return; btn.disabled = true; const old = btn.textContent; btn.textContent = 'Please wait...'; try { return await fn(...a); } finally { btn.disabled = false; btn.textContent = old; } }; }
function beep() { try { const a = new (window.AudioContext || window.webkitAudioContext)(), o = a.createOscillator(); o.frequency.value = 1100; o.connect(a.destination); o.start(); setTimeout(() => { o.stop(); a.close(); }, 90); navigator.vibrate?.(40); } catch { } }
function fail(e) { toast(e.message || 'Something went wrong.', 'bad'); }

/* ------------------------------ login ------------------------------ */
function showLogin(msg) {
  $('#top').hidden = true; $('#tabs').hidden = true;
  $('#view').innerHTML = `<div class="login card">
    <div class="logo"><svg viewBox="0 0 32 32" width="56" height="56"><rect width="32" height="32" rx="8" fill="#e8772e"/><path d="M7 23V9l9 9 9-9v14" fill="none" stroke="#fff" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/></svg>
    <h1 style="margin:0">Metro Nexora</h1><div class="mute">Shop app. Sign in with your own login.</div></div>
    ${msg ? `<div class="err">${esc(msg)}</div>` : ''}
    <form id="lf" autocomplete="on">
      <label for="u">Username</label><input id="u" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" required>
      <label for="p">PIN / password</label><input id="p" name="password" type="password" autocomplete="current-password" required>
      <div id="lerr"></div>
      <button class="btn pri block" style="margin-top:14px">Sign in</button>
    </form>
    ${DEMO ? `<div class="note" style="margin-top:14px"><b>Demo mode</b> (fake data, nothing is saved).<br>admin / demo-admin<br>staff / demo-staff<br>viewer / demo-view</div>` : ''}
    <p class="mute small" style="text-align:center;margin-top:14px">Every sign-in and every change is recorded with your name.</p></div>`;
  const f = $('#lf');
  f.addEventListener('submit', async e => {
    e.preventDefault(); const b = $('button', f); b.disabled = true; $('#lerr').innerHTML = '';
    try { const d = await doLogin($('#u').value.trim(), $('#p').value); await start(d); }
    catch (err) { $('#lerr').innerHTML = `<div class="err">${esc(err.message)}</div>`; $('#p').value = ''; } finally { b.disabled = false; }
  });
  $('#u').focus();
}
function authLost() { token = null; store.del('mn.sess'); S.user = null; showLogin('Your session ended. Sign in again. Your unsaved bill is kept.'); }
async function start(d) {
  token = d.token; S.user = d.user; S.config = d.config;
  store.set('mn.sess', { token, user: d.user, config: d.config });
  $('#top').hidden = false; $('#tabs').hidden = false; $('#userBtn').textContent = S.user.name.split(' ')[0] + ' · ' + S.user.role;
  S.tab = S.user.role === 'viewer' ? 'home' : 'bill';
  buildTabs(); go(S.tab); refreshCatalogue(); refreshStock();
}

/* ------------------------------ tabs ------------------------------ */
const ICON = {
  bill: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
  items: '<path d="M3 7l9-4 9 4-9 4z"/><path d="M3 7v10l9 4 9-4V7"/>',
  bills: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>',
  admin: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>'
};
function buildTabs() {
  const r = S.user.role, t = [];
  if (r !== 'viewer') t.push(['bill', 'Bill']);
  t.push(['items', 'Items'], ['bills', 'Bills']);
  t.push(['home', r === 'staff' ? 'Today' : 'Home']);
  if (r === 'admin') t.push(['admin', 'Admin']);
  $('#tabs').innerHTML = t.map(([k, n]) => `<button data-t="${k}" class="${k === S.tab ? 'on' : ''}"><svg viewBox="0 0 24 24">${ICON[k]}</svg>${n}</button>`).join('');
  $$('#tabs button').forEach(b => b.addEventListener('click', () => go(b.dataset.t)));
}
function go(t) {
  stopCamera(); S.tab = t;
  $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
  ({ bill: screenBill, items: screenItems, bills: screenBills, home: screenHome, admin: screenAdmin }[t])();
  $('#view').scrollTop = 0;
}

/* ------------------------------ catalogue + stock ------------------------------ */
async function refreshCatalogue(force) {
  try {
    const d = await call('catalogue', { ver: S.cat?.ver, force: !!force });
    if (!d.same) { S.cat = { ver: d.ver, products: d.products, top: d.top || [] }; store.set('mn.cat', S.cat); if (S.tab === 'bill') renderTiles(); }
  } catch (e) { if (e.code !== 'AUTH' && !S.cat) toast('Could not load the product list: ' + e.message, 'bad'); }
}
async function refreshStock() {
  try { S.stock = await call('stock'); if (S.tab === 'bill') renderCart(); } catch (e) { /* stock is advisory */ }
}
setInterval(() => { if (S.user && document.visibilityState === 'visible') refreshStock(); }, 60000);

/* ------------------------------ search ------------------------------ */
function search(q, limit = 8) {
  const prods = S.cat?.products || [];
  q = q.trim().toLowerCase(); if (!q) return [];
  const toks = q.split(/\s+/);
  const out = [];
  for (const p of prods) {
    const code = p.c.toLowerCase(), name = p.n.toLowerCase();
    if (code === q) { out.push([100, p]); continue; }
    let score = 0, ok = true;
    for (const t of toks) {
      let s = 0;
      if (code.startsWith(t)) s = 6; else if (code.includes(t)) s = 4;
      else if (name.split(/[^a-z0-9]+/).some(w => w.startsWith(t))) s = 3;
      else if (name.includes(t)) s = 2;
      else if (t.length >= 4 && name.split(/[^a-z0-9]+/).some(w => w.length >= 4 && lev1(w, t))) s = 1;
      if (!s) { ok = false; break; } score += s;
    }
    if (ok) out.push([score + ((S.cat.top || []).indexOf(p.c) >= 0 ? 0.5 : 0), p]);
  }
  return out.sort((a, b) => b[0] - a[0] || a[1].n.localeCompare(b[1].n)).slice(0, limit).map(x => x[1]);
}
function lev1(a, b) { if (Math.abs(a.length - b.length) > 1) return false; let i = 0, j = 0, d = 0; while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; continue; } if (++d > 1) return false; if (a.length > b.length) i++; else if (a.length < b.length) j++; else { i++; j++; } } return d + (a.length - i) + (b.length - j) <= 1; }
function stockPill(p) {
  if (p.x) return '';
  const s = stockOf(p.c); if (s == null) return '';
  return s <= 0 ? '<span class="pill out">Out</span>' : s <= (p.r || 2) ? `<span class="pill low">${s} left</span>` : `<span class="pill ok">${s}</span>`;
}

/* ------------------------------ BILL screen ------------------------------ */
function screenBill() {
  if (!canBill()) return go('home');
  $('#view').innerHTML = `
  <div class="card"><div class="row"><input id="q" placeholder="Scan, or type code / name" autocomplete="off" autocapitalize="none" autocorrect="off" enterkeyhint="search"><button class="btn pri" id="camBtn" style="white-space:nowrap">Camera</button></div>
  <div id="res" class="list"></div></div>
  <div id="tiles"></div>
  <div class="card" id="cartBox"></div>
  <div class="foot"><div id="footBox"></div></div>`;
  const q = $('#q');
  q.addEventListener('input', renderResults);
  q.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return; e.preventDefault();
    const v = q.value.trim(); if (!v) return;
    const hit = prodMap()[v.toUpperCase()] || (() => { const r = search(v, 3); return r.length === 1 ? r[0] : null; })();
    if (hit) addToCart(hit); else if (!/\s/.test(v) && /^[A-Za-z0-9 ]{3,}$/.test(v) && !search(v, 1).length) toast('Code "' + v + '" is not in the product list.', 'bad');
  });
  $('#camBtn').addEventListener('click', openCamera);
  renderTiles(); renderCart();
  if (matchMedia('(pointer:fine)').matches) q.focus();
}
function renderResults() {
  const q = $('#q').value, r = search(q);
  $('#res').innerHTML = !q.trim() ? '' : r.length ? r.map(p => `<div class="it" data-c="${esc(p.c)}"><div class="grow"><div class="nm">${esc(p.n)}</div><div class="cd">${esc(p.c)} · ${p.p ? money(p.p) : 'no price'}</div></div>${stockPill(p)}</div>`).join('') : '<div class="empty">No match. Check the spelling, or add it in Items.</div>';
  $$('#res .it').forEach(el => el.addEventListener('click', () => addToCart(prodMap()[el.dataset.c.toUpperCase()])));
  $('#tiles').style.display = q.trim() ? 'none' : '';
}
function renderTiles() {
  const box = $('#tiles'); if (!box) return;
  const top = (S.cat?.top || []).map(c => prodMap()[c.toUpperCase()]).filter(Boolean);
  box.innerHTML = top.length ? `<div class="mute small" style="margin:2px 2px 4px">Quick add: best sellers</div><div class="tiles">${top.map(p => `<button class="tile" data-c="${esc(p.c)}"><b>${esc(p.n)}</b><span>${money(p.p)}</span></button>`).join('')}</div>` : '';
  $$('.tile', box).forEach(el => el.addEventListener('click', () => addToCart(prodMap()[el.dataset.c.toUpperCase()])));
}
function addToCart(p, silent) {
  if (!p) return;
  if (!p.p && !p.x) { toast(p.c + ' has no selling price yet. Ask the admin to set it.', 'bad'); return; }
  const l = S.cart.lines.find(x => x.code === p.c);
  if (l) l.qty++; else S.cart.lines.push({ code: p.c, name: p.n, qty: 1, list: p.p, rate: p.p, g: p.g, x: p.x, reason: '' });
  saveCart(); if (!silent) beep();
  const q = $('#q'); if (q) { q.value = ''; renderResults(); if (matchMedia('(pointer:fine)').matches) q.focus(); }
  renderCart(l ? S.cart.lines.indexOf(l) : S.cart.lines.length - 1);
}
function calcTotals() {
  let tot = 0, gst = 0; S.cart.lines.forEach(l => { const a = l.qty * l.rate; tot += a; gst += a * l.g / (100 + l.g); });
  return { tot: Math.round(tot * 100) / 100, gst: Math.round(gst * 100) / 100 };
}
function renderCart(flashIdx) {
  const box = $('#cartBox'); if (!box) return;
  const c = S.cart;
  box.innerHTML = c.type !== 'Sale' ? `<div class="retbar">${c.type === 'Return' ? 'RETURN: stock goes back, money goes back to the customer' : 'EXCHANGE'}</div>` : '';
  box.innerHTML += c.lines.length ? c.lines.map((l, i) => {
    const st = stockOf(l.code), over = c.type !== 'Return' && !l.x && st != null && l.qty > st;
    return `<div class="cartline ${i === flashIdx ? 'flash' : ''}" data-i="${i}">
      <div><div class="nm" style="font-weight:600">${esc(l.name)}</div><div class="mute small">${esc(l.code)}${l.rate !== l.list ? ` · list ${money(l.list)}` : ''}${over ? ` <span class="warn">stock shows ${st}</span>` : ''}${l.reason ? ` <span class="mute">(${esc(l.reason)})</span>` : ''}</div></div>
      <div class="right mono"><b>${money(l.qty * l.rate)}</b></div>
      <div class="row"><div class="qty"><button data-a="dec" aria-label="less">−</button><input data-a="qty" value="${l.qty}" inputmode="numeric" aria-label="quantity"><button data-a="inc" aria-label="more">+</button></div>
        <button class="btn ghost sm" data-a="price" style="${l.rate !== l.list ? 'border-color:var(--orange);color:var(--orange)' : ''}">${money(l.rate)} ✎</button></div>
      <div class="right"><button class="btn ghost sm" data-a="del">Remove</button></div></div>`;
  }).join('') : '<div class="empty">Scan or search an item to start the bill.</div>';
  $$('.cartline', box).forEach(el => {
    const i = +el.dataset.i, l = c.lines[i];
    el.addEventListener('click', async e => {
      const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return;
      if (a === 'inc') l.qty = Math.min(999, l.qty + 1); else if (a === 'dec') l.qty = Math.max(1, l.qty - 1);
      else if (a === 'del') c.lines.splice(i, 1); else if (a === 'price') return priceModal(i);
      saveCart(); renderCart();
    });
    $('[data-a=qty]', el)?.addEventListener('change', e => { const n = Math.floor(Number(e.target.value)); l.qty = n >= 1 && n <= 999 ? n : l.qty; saveCart(); renderCart(); });
  });
  renderFoot();
}
function renderFoot() {
  const box = $('#footBox'); if (!box) return;
  const c = S.cart, t = calcTotals(), cfg = S.config;
  box.innerHTML = `
  <div class="row" style="justify-content:space-between;margin:6px 0"><div><div class="mute small">Total (GST included ${money(t.gst)})</div><div class="total mono">${money(t.tot)}</div></div>
  <div class="seg ret" id="typeSeg" style="width:62%">${cfg.types.map(x => `<button data-v="${esc(x)}" class="${c.type === x ? 'on' : ''}">${esc(x)}</button>`).join('')}</div></div>
  <div class="chips ${c.mode ? '' : 'need'}" id="modeChips">${cfg.modes.map(m => `<button data-v="${esc(m)}" class="${c.mode === m ? 'on' : ''}">${esc(m)}</button>`).join('')}</div>
  <div class="row" style="margin-top:8px"><input id="cust" list="custList" placeholder="Customer name (optional)" value="${esc(c.customer)}" autocomplete="off"><input id="ph" placeholder="Phone" inputmode="tel" value="${esc(c.phone)}" style="max-width:38%"></div>
  <datalist id="custList">${S.customers.map(x => `<option value="${esc(x.n)}">`).join('')}</datalist>
  <div class="row" style="margin-top:8px"><button class="btn ghost" id="clr">Clear</button><button class="btn ok grow" id="save">${c.mode ? 'Save bill' : 'Choose payment, then save'}</button></div>`;
  $$('#typeSeg button').forEach(b => b.addEventListener('click', () => { c.type = b.dataset.v; saveCart(); renderCart(); }));
  $$('#modeChips button').forEach(b => b.addEventListener('click', () => { c.mode = b.dataset.v; saveCart(); renderFoot(); }));
  $('#cust').addEventListener('input', e => { c.customer = e.target.value; const m = S.customers.find(x => x.n.toLowerCase() === c.customer.trim().toLowerCase()); if (m && m.ph && !c.phone) { c.phone = m.ph; $('#ph').value = m.ph; } saveCart(); });
  $('#ph').addEventListener('input', e => { c.phone = e.target.value; saveCart(); });
  $('#clr').addEventListener('click', async () => { if (!c.lines.length || await askYes('Clear this bill?', 'All items on this bill will be removed.', 'Clear')) { S.cart = newCart(); saveCart(); renderCart(); } });
  const sb = $('#save'); sb.addEventListener('click', busyBtn(sb, saveBill));
  if (!S.customers.length && canBill()) call('customers').then(d => { S.customers = d; }).catch(() => { });
}
async function priceModal(i) {
  const l = S.cart.lines[i], max = S.config.maxDisc;
  const r = await modal(`<h2 style="margin-top:0">Price for ${esc(l.code)}</h2><div class="mute small">${esc(l.name)}<br>List price ${money(l.list)}${l.x ? ' (free price item)' : isAdmin() ? '' : ` · you can give up to ${max}% off`}</div>
    <label>Price per piece (₹)</label><input id="np" inputmode="decimal" value="${l.rate}">
    ${l.x ? '' : `<label>Reason (required if different)</label><input id="rs" placeholder="e.g. festival offer, damaged box" value="${esc(l.reason)}">`}
    <div id="pe"></div><div class="row" style="margin-top:14px"><button class="btn ghost grow" data-close="null">Cancel</button><button class="btn pri grow" id="ok">Set price</button></div>`, {
    onMount: (el, close) => $('#ok', el).addEventListener('click', () => {
      const v = Number($('#np', el).value), rs = $('#rs', el)?.value.trim() || '';
      const e = m => $('#pe', el).innerHTML = `<div class="err">${m}</div>`;
      if (!(v > 0)) return e('Enter a price above 0.');
      if (v !== l.list && !l.x) { if (rs.length < 3) return e('Write the reason.'); if (!isAdmin() && v < l.list * (1 - max / 100)) return e('More than ' + max + '% off needs the admin.'); }
      close({ v, rs });
    })
  });
  if (r) { l.rate = r.v; l.reason = r.v === l.list ? '' : r.rs; saveCart(); renderCart(); }
}
async function saveBill() {
  const c = S.cart;
  if (!c.lines.length) return toast('Add at least one item.', 'bad');
  if (!c.mode) { toast('Choose how the customer paid.', 'bad'); return; }
  if (c.mode === 'Credit' && c.customer.trim().length < 2) return toast('Credit bill needs the customer name.', 'bad');
  const ph = c.phone.trim(); if (ph && !/^[0-9+ ]{8,15}$/.test(ph)) return toast('Phone number looks wrong.', 'bad');
  const payload = () => ({ clientId: c.cid, type: c.type, mode: c.mode, customer: c.customer.trim(), phone: ph, force: c.force, lines: c.lines.map(l => ({ code: l.code, qty: l.qty, price: l.rate !== l.list ? l.rate : undefined, reason: l.reason })) });
  try {
    let r = await call('bill_create', payload());
    while (r.confirm) {
      const msgs = r.confirm.map(x => `<li>${esc(x.msg)}</li>`).join('');
      const yes = await askYes('Please check', `<ul style="padding-left:18px;margin:0">${msgs}</ul>`, 'Yes, save anyway');
      if (!yes) return;
      r.confirm.forEach(x => c.force[x.key] = true); saveCart();
      r = await call('bill_create', payload());
    }
    billSaved(r);
  } catch (e) {
    if (e.code === 'NET') toast('Not sure it saved. Press Save again. It will not bill twice.', 'bad'); else fail(e);
  }
}
async function billSaved(b) {
  b.lines.forEach(l => { const p = prodMap()[l.code.toUpperCase()]; if (p && !p.x && S.stock.s?.[l.code] != null && !b.replay) S.stock.s[l.code] += (b.type === 'Return' ? l.qty : -l.qty); });
  S.cart = newCart(); saveCart(); S.customers = []; renderCart();
  beep(); await showBill(b, true);
  const q = $('#q'); if (q && matchMedia('(pointer:fine)').matches) q.focus();
}

/* ------------------------------ receipt ------------------------------ */
function receiptHtml(b) {
  const w = (b.shop?.width || 80) === 58 ? 'w58' : 'w80';
  return `<div class="rc ${w}"><h3>${esc(b.shop?.name || 'Metro Nexora')}</h3><div style="text-align:center">GSTIN ${esc(b.shop?.gstin || '')}</div><hr>
  <div>Bill: ${esc(b.billNo)}${b.voided ? ' (VOID)' : ''}<br>${esc(b.date)} ${esc(b.time || '')}${b.customer ? '<br>' + esc(b.customer) : ''}${b.type !== 'Sale' ? '<br><b>' + esc(b.type.toUpperCase()) + '</b>' : ''}</div><hr>
  ${b.lines.map(l => `<div>${esc(l.name)}</div><div class="l"><span>${l.qty} x ${Number(l.rate).toFixed(2)}</span><span>${Number(l.amt).toFixed(2)}</span></div>`).join('')}
  <hr><div class="l"><b>TOTAL</b><b>${Number(b.total).toFixed(2)}</b></div><div>Paid by ${esc(b.mode)}<br>GST included: ${Number(b.gstIncluded || 0).toFixed(2)}</div><hr><div style="text-align:center">Thank you. Visit again.</div></div>`;
}
function printBill(b) { $('#printArea').innerHTML = receiptHtml(b); setTimeout(() => window.print(), 50); }
function waLink(b) {
  const lines = b.lines.map(l => `${l.qty} x ${l.name} = ${Number(l.amt).toFixed(2)}`).join('\n');
  const text = `*${b.shop?.name || 'Metro Nexora'}*\nBill ${b.billNo} (${b.date})\n${lines}\n*Total: Rs ${Number(b.total).toFixed(2)}* (${b.mode})\nThank you!`;
  let ph = String(b.phone || '').replace(/\D/g, ''); if (ph.length === 10) ph = '91' + ph;
  return `https://wa.me/${ph}?text=${encodeURIComponent(text)}`;
}
async function showBill(b, fresh) {
  const act = await modal(`<div class="row" style="justify-content:space-between"><h2 style="margin:0">${fresh ? 'Bill saved' : 'Bill'} ${b.voided ? '<span class="pill void">VOID</span>' : ''}</h2><span class="pill ${b.type === 'Return' ? 'void' : 'ok'}">${esc(b.type)}</span></div>
    <div class="mute small">${esc(b.billNo)} · ${esc(b.date)} ${esc(b.time || '')} · ${esc(b.mode)}${b.customer ? ' · ' + esc(b.customer) : ''}${b.by ? ' · by ' + esc(b.by) : ''}${b.replay ? ' · (already saved earlier)' : ''}</div>
    <table style="margin-top:8px">${b.lines.map(l => `<tr><td>${esc(l.name)}<div class="mute small">${l.qty} × ${money(l.rate)}</div></td><td class="right mono">${money(l.amt)}</td></tr>`).join('')}</table>
    <div class="row" style="justify-content:space-between;margin:10px 0"><b>Total</b><b class="total mono" style="font-size:22px">${money(b.total)}</b></div>
    <div class="row wrap"><button class="btn ghost grow" data-close="print">Print receipt</button><a class="btn ghost grow" style="text-align:center;text-decoration:none" href="${waLink(b)}" target="_blank" rel="noopener">WhatsApp</a></div>
    <div class="row" style="margin-top:8px">${!fresh && isAdmin() && !b.voided ? '<button class="btn bad grow" data-close="void">Void this bill</button>' : ''}<button class="btn ok grow" data-close="done">${fresh ? 'New bill' : 'Close'}</button></div>`);
  if (act === 'print') { printBill(b); return showBill(b, fresh); }
  if (act === 'void') return voidFlow(b);
}
async function voidFlow(b) {
  const r = await modal(`<h2 style="margin-top:0">Void ${esc(b.billNo)}</h2><p class="mute">Nothing is deleted. Reversing lines are added and your name and reason are recorded.</p><label>Reason</label><input id="vr" placeholder="e.g. wrong item scanned"><div id="ve"></div><div class="row" style="margin-top:14px"><button class="btn ghost grow" data-close="null">Cancel</button><button class="btn bad grow" id="vo">Void bill</button></div>`, {
    onMount: (el, close) => $('#vo', el).addEventListener('click', async e => {
      const reason = $('#vr', el).value.trim(); if (reason.length < 4) return $('#ve', el).innerHTML = '<div class="err">Write the reason.</div>';
      e.target.disabled = true;
      try { await call('bill_void', { billNo: b.billNo, reason }); close('ok'); } catch (err) { $('#ve', el).innerHTML = `<div class="err">${esc(err.message)}</div>`; e.target.disabled = false; }
    })
  });
  if (r === 'ok') { toast('Bill voided.', 'ok'); refreshStock(); if (S.tab === 'bills') screenBills(); }
}

/* ------------------------------ camera ------------------------------ */
let camStream = null, camStop = null;
function stopCamera() { try { camStop?.(); } catch { } camStop = null; camStream?.getTracks().forEach(t => t.stop()); camStream = null; }
async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) return toast('Camera is not available in this browser. Use the scanner gun or type the code.', 'bad');
  const added = []; let last = '', lastT = 0;
  const onCode = raw => {
    const code = String(raw).trim().toUpperCase(), now = Date.now();
    if (code === last && now - lastT < 1600) return; last = code; lastT = now;
    const p = prodMap()[code] || prodMap()[(code.match(/MN\d{3,}/) || [''])[0]];
    if (!p) { toast('"' + code.slice(0, 20) + '" is not in the product list.', 'bad'); return; }
    addToCart(p, true); beep(); added.push(p.c); const s = $('#camStatus'); if (s) s.innerHTML = `Added <b>${esc(p.n.slice(0, 40))}</b> · ${added.length} scanned`;
  };
  const done = modal(`<h2 style="margin-top:0">Scan items</h2><video id="cam" playsinline muted autoplay></video><div id="camStatus" class="mute" style="margin:8px 0">Point at the barcode. Each scan adds one.</div><button class="btn ok block" data-close="done">Done</button>`, {
    cancel: false,
    onMount: async el => {
      try {
        camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        const v = $('#cam', el); v.srcObject = camStream; await v.play();
        if ('BarcodeDetector' in window) {
          const det = new BarcodeDetector({ formats: ['code_128', 'code_39', 'ean_13', 'ean_8', 'upc_a', 'qr_code'] }); let run = true;
          camStop = () => { run = false; };
          (async function loop() { while (run) { try { const r = await det.detect(v); if (r[0]) onCode(r[0].rawValue); } catch { } await new Promise(r => setTimeout(r, 220)); } })();
        } else {
          await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js'; s.onload = res; s.onerror = () => rej(new Error('Could not load the scanner library. Check the internet.')); document.head.append(s); });
          const rd = new ZXing.BrowserMultiFormatReader(); camStop = () => rd.reset();
          rd.decodeFromVideoElement(v, r => { if (r) onCode(r.getText()); });
        }
      } catch (e) { $('#camStatus', el).innerHTML = `<div class="err">${esc(e.name === 'NotAllowedError' ? 'Camera permission was refused. Allow it in the browser settings for this site.' : e.message || 'Camera failed.')}</div>`; }
    }
  });
  await done; stopCamera();
}

/* ------------------------------ ITEMS ------------------------------ */
function screenItems() {
  $('#view').innerHTML = `<div class="row"><input id="iq" placeholder="Search items" autocomplete="off" autocapitalize="none"><button class="btn pri" id="newIt" style="white-space:nowrap">+ New</button></div><div class="card list" id="il" style="margin-top:10px"></div>`;
  const draw = () => {
    const q = $('#iq').value, list = q.trim() ? search(q, 60) : (S.cat?.products || []).filter(p => !p.x).slice(0, 60);
    $('#il').innerHTML = list.length ? list.map(p => `<div class="it" data-c="${esc(p.c)}"><div class="grow"><div class="nm">${esc(p.n)}</div><div class="cd">${esc(p.c)} · ${esc(p.k || '')} · GST ${p.g}%</div></div><div class="right"><b>${p.p ? money(p.p) : '<span class="warn">no price</span>'}</b><div>${stockPill(p)}</div></div></div>`).join('') : '<div class="empty">Nothing found.</div>';
    $$('#il .it').forEach(el => el.addEventListener('click', () => itemModal(prodMap()[el.dataset.c.toUpperCase()])));
  };
  $('#iq').addEventListener('input', draw); $('#newIt').addEventListener('click', newItemModal); draw();
  if (!S.cat) refreshCatalogue().then(draw);
}
async function itemModal(p) {
  if (!p) return;
  const st = stockOf(p.c);
  const a = await modal(`<h2 style="margin-top:0">${esc(p.n)}</h2><div class="mute">${esc(p.c)} · ${esc(p.k || '')}</div>
    <div class="kpis" style="margin:12px 0"><div class="kpi k4"><small>Price</small><b>${p.p ? money(p.p) : '-'}</b></div><div class="kpi k1"><small>In stock</small><b>${p.x ? '-' : st ?? '?'}</b></div></div>
    <div class="mute small">GST ${p.g}% included in the price${p.x ? '' : ` · reorder at ${p.r}`}</div>
    <div class="row" style="margin-top:14px">${isAdmin() ? '<button class="btn ghost grow" data-close="edit">Edit</button>' : ''}${canBill() ? '<button class="btn pri grow" data-close="add">Add to bill</button>' : ''}<button class="btn ghost grow" data-close="null">Close</button></div>`);
  if (a === 'add') { go('bill'); addToCart(p); } else if (a === 'edit') editItemModal(p);
}
function fieldsForItem(p) {
  const cfg = S.config, cats = cfg.categories;
  return `<label>Name</label><input id="f_name" value="${esc(p?.n || '')}" maxlength="140">
  <label>Category</label><select id="f_cat">${!p ? '<option value="">Choose</option>' : ''}${cats.map(c => `<option ${p?.k === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}${p && !cats.includes(p.k) ? `<option selected>${esc(p.k)}</option>` : ''}</select>
  <div class="row"><div class="grow"><label>Selling price ₹ (GST included)</label><input id="f_price" inputmode="decimal" value="${p?.p || ''}"></div><div class="grow"><label>GST %</label><select id="f_gst">${cfg.gstRates.map(g => `<option ${(p ? p.g : 18) === g ? 'selected' : ''}>${g}</option>`).join('')}</select></div></div>
  <div class="mute small">Check the supplier bill: many toys carry 5% GST, most other items 18%.</div>`;
}
async function newItemModal() {
  const r = await modal(`<h2 style="margin-top:0">New item</h2>${fieldsForItem(null)}
    <div class="row"><div class="grow"><label>Opening stock</label><input id="f_open" inputmode="numeric" value="0"></div><div class="grow"><label>Supplier</label><input id="f_sup"></div></div>
    <label>Notes (optional)</label><input id="f_notes"><div id="fe"></div>
    <div class="row" style="margin-top:14px"><button class="btn ghost grow" data-close="null">Cancel</button><button class="btn ok grow" id="fs">Add item</button></div>`, {
    onMount: (el, close) => $('#fs', el).addEventListener('click', async e => {
      const b = e.target, show = m => $('#fe', el).innerHTML = `<div class="err">${esc(m)}</div>`;
      const body = { name: $('#f_name', el).value, category: $('#f_cat', el).value, price: $('#f_price', el).value, gst: $('#f_gst', el).value, opening: $('#f_open', el).value, supplier: $('#f_sup', el).value, notes: $('#f_notes', el).value };
      if (body.name.trim().length < 3) return show('Enter the product name.'); if (!body.category) return show('Choose a category.'); if (!(Number(body.price) > 0)) return show('Enter the selling price.');
      b.disabled = true;
      try {
        let d = await call('product_add', body);
        if (d.confirm) { if (!await askYes('Check', esc(d.confirm[0].msg), 'Add anyway')) { b.disabled = false; return; } d = await call('product_add', Object.assign(body, { force: { similar: true } })); }
        close(d);
      } catch (err) { show(err.message); b.disabled = false; }
    })
  });
  if (r) { toast('Added ' + r.code + ' - ' + r.name, 'ok'); await refreshCatalogue(true); refreshStock(); screenItems(); }
}
async function editItemModal(p) {
  const r = await modal(`<h2 style="margin-top:0">Edit ${esc(p.c)}</h2>${fieldsForItem(p)}
    <label>Reason for this change (required)</label><input id="f_why" placeholder="e.g. supplier price rise"><div id="fe"></div>
    <div class="row" style="margin-top:14px"><button class="btn ghost grow" data-close="null">Cancel</button><button class="btn pri grow" id="fs">Save change</button></div>`, {
    onMount: (el, close) => $('#fs', el).addEventListener('click', async e => {
      const b = e.target, show = m => $('#fe', el).innerHTML = `<div class="err">${esc(m)}</div>`;
      const body = { code: p.c, reason: $('#f_why', el).value };
      const n = $('#f_name', el).value, k = $('#f_cat', el).value, pr = Number($('#f_price', el).value), g = Number($('#f_gst', el).value);
      if (n !== p.n) body.name = n; if (k !== p.k) body.category = k; if (pr !== p.p) body.price = pr; if (g !== p.g) body.gst = g;
      if (body.reason.trim().length < 3) return show('Write the reason.'); if (Object.keys(body).length < 3) return show('Nothing was changed.');
      b.disabled = true; try { close(await call('product_update', body)); } catch (err) { show(err.message); b.disabled = false; }
    })
  });
  if (r) { toast('Saved. Change is recorded.', 'ok'); await refreshCatalogue(true); screenItems(); }
}

/* ------------------------------ BILLS ------------------------------ */
async function screenBills() {
  $('#view').innerHTML = `<div class="row"><input id="bq" placeholder="Find bill e.g. MN261218-004" autocapitalize="characters" autocomplete="off"><button class="btn pri" id="bf">Find</button></div><h2>Today's bills</h2><div id="bl" class="card"><div class="empty">Loading...</div></div>`;
  const find = async () => { const v = $('#bq').value.trim().toUpperCase(); if (!v) return; try { showBill(await call('bill_get', { billNo: v }), false); } catch (e) { fail(e); } };
  $('#bf').addEventListener('click', find); $('#bq').addEventListener('keydown', e => e.key === 'Enter' && find());
  try {
    const list = await call('bills_today', {}); if (S.tab !== 'bills') return;
    $('#bl').innerHTML = list.length ? `<div class="list">${list.map((b, i) => `<div class="it" data-i="${i}"><div class="grow"><div class="nm">${esc(b.billNo)} ${b.voided ? '<span class="pill void">VOID</span>' : ''} ${b.type !== 'Sale' ? `<span class="pill">${esc(b.type)}</span>` : ''}</div><div class="cd">${esc(b.mode)}${b.customer ? ' · ' + esc(b.customer) : ''}${b.by ? ' · ' + esc(b.by) : ''} · ${b.lines.length} item${b.lines.length > 1 ? 's' : ''}</div></div><b class="mono" style="${b.voided ? 'text-decoration:line-through' : ''}">${money(b.total)}</b></div>`).join('')}</div>` : '<div class="empty">No bills yet today.</div>';
    $$('#bl .it').forEach(el => el.addEventListener('click', async () => { try { showBill(await call('bill_get', { billNo: list[+el.dataset.i].billNo }), false); } catch (e) { fail(e); } }));
  } catch (e) { $('#bl').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

/* ------------------------------ HOME / TODAY ------------------------------ */
async function screenHome() {
  $('#view').innerHTML = '<div class="empty">Loading...</div>';
  try {
    if (S.user.role === 'staff') {
      const t = await call('my_today'); if (S.tab !== 'home') return;
      $('#view').innerHTML = `<h1>My sales today</h1><div class="kpis"><div class="kpi k1"><small>Sales</small><b>${money(t.sales)}</b></div><div class="kpi k2"><small>Bills</small><b>${t.bills}</b></div><div class="kpi k3"><small>Cash in hand</small><b>${money(t.cash)}</b></div><div class="kpi k4"><small>UPI / other</small><b>${money(t.upi + t.other)}</b></div></div>
      ${t.returns ? `<div class="note">Returns today: ${money(t.returns)}</div>` : ''}<p class="mute small">Hand over the cash shown above at the end of the day. Voids are done by the admin.</p>${pinCard()}`;
      return wirePin();
    }
    const h = await call('home'); if (S.tab !== 'home') return;
    const k = h.kpi, max = Math.max(1, ...h.days.map(d => d.sales));
    $('#view').innerHTML = `<h1>Home</h1><div class="mute small" style="margin:-8px 0 10px">As at ${esc(String(h.asOf).slice(0, 16))}. Voided bills are not counted.</div>
    <div class="kpis"><div class="kpi k1"><small>Sales today</small><b>${money(k.today)}</b></div><div class="kpi k2"><small>This month</small><b>${money(k.month)}</b></div><div class="kpi k3"><small>Bills today</small><b>${k.billsToday}</b></div><div class="kpi k4"><small>Cash sales today</small><b>${money(k.cashToday)}</b></div>
    <div class="kpi k3"><small>Returns this month</small><b>${money(k.returnsMonth)}</b></div><div class="kpi k2"><small>Stock value (selling)</small><b>${money(h.stockValue)}</b></div></div>
    <h2>Last 7 trading days</h2><div class="card"><div class="bars" style="margin-bottom:22px">${h.days.slice().reverse().map(d => `<i style="height:${Math.max(4, d.sales / max * 100)}%" title="${esc(d.date)}"><span>${esc(d.date.slice(8))}</span></i>`).join('')}</div>
    <table><tr><th>Date</th><th class="right">Sales</th><th class="right">Returns</th></tr>${h.days.map(d => `<tr><td>${esc(d.date)}</td><td class="right mono">${money(d.sales)}</td><td class="right mono">${d.returns ? money(d.returns) : '-'}</td></tr>`).join('')}</table></div>
    ${h.pay.length ? `<h2>Today by payment</h2><div class="card">${h.pay.map(p => `<div class="row" style="justify-content:space-between;padding:4px 0"><span>${esc(p.mode)}</span><b class="mono">${money(p.amt)}</b></div>`).join('')}</div>` : ''}
    <h2>Top sellers this month</h2><div class="card">${h.top.length ? h.top.map(t => `<div class="row" style="justify-content:space-between;padding:5px 0"><span class="grow">${esc(t.name)}<div class="mute small">${esc(t.code)} · ${t.qty} sold</div></span><b class="mono">${money(t.amt)}</b></div>`).join('') : '<div class="empty">No sales yet this month.</div>'}</div>
    <h2>Need to order (${h.lowCount})</h2><div class="card">${h.low.length ? h.low.map(l => `<div class="row" style="justify-content:space-between;padding:5px 0"><span class="grow">${esc(l.name.slice(0, 60))}<div class="mute small">${esc(l.code)}</div></span><span class="pill ${l.status === 'Out' ? 'out' : 'low'}">${l.stock} left</span></div>`).join('') : '<div class="empty">Stock looks fine.</div>'}</div>${pinCard()}`;
    wirePin();
  } catch (e) { $('#view').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
const pinCard = () => '<h2>My login</h2><div class="card"><button class="btn ghost block" id="chPin">Change my PIN</button></div>';
function wirePin() { $('#chPin')?.addEventListener('click', changePin); }
async function changePin() {
  await modal(`<h2 style="margin-top:0">Change my PIN</h2><label>Old PIN</label><input id="o" type="password" autocomplete="current-password"><label>New PIN (6 or more characters)</label><input id="n" type="password" autocomplete="new-password"><div id="pe"></div><div class="row" style="margin-top:14px"><button class="btn ghost grow" data-close="null">Cancel</button><button class="btn pri grow" id="ok">Change</button></div>`, {
    onMount: (el, close) => $('#ok', el).addEventListener('click', async () => { try { await call('pin_change', { old: $('#o', el).value, neu: $('#n', el).value }); toast('PIN changed.', 'ok'); close(1); } catch (e) { $('#pe', el).innerHTML = `<div class="err">${esc(e.message)}</div>`; } })
  });
}

/* ------------------------------ ADMIN ------------------------------ */
let adminTab = 'users';
function screenAdmin() {
  $('#view').innerHTML = `<div class="seg" id="as">${[['users', 'Users'], ['checks', 'Checks'], ['audit', 'Audit'], ['rules', 'Backup']].map(([k, n]) => `<button data-k="${k}" class="${adminTab === k ? 'on' : ''}">${n}</button>`).join('')}</div><div id="ab" style="margin-top:12px"></div>`;
  $$('#as button').forEach(b => b.addEventListener('click', () => { adminTab = b.dataset.k; screenAdmin(); }));
  ({ users: adminUsers, checks: adminChecks, audit: adminAudit, rules: adminRules }[adminTab])();
}
async function adminUsers() {
  const box = $('#ab'); box.innerHTML = '<div class="empty">Loading...</div>';
  try {
    const u = await call('users_list');
    box.innerHTML = `<button class="btn pri block" id="nu">+ Add a person</button><div class="card" style="margin-top:10px"><div class="list">${u.map(x => `<div class="it" data-u="${esc(x.username)}"><div class="grow"><div class="nm">${esc(x.name)} ${x.locked ? '<span class="pill out">locked</span>' : ''}</div><div class="cd">${esc(x.username)} · last in ${esc(x.lastLogin || 'never')}</div></div><span class="pill ${x.active ? 'ok' : 'out'}">${esc(x.role)}${x.active ? '' : ' · off'}</span></div>`).join('')}</div></div>
    <div class="note"><b>staff</b> = bill and add new items only. <b>viewer</b> = look only. <b>admin</b> = everything. Nobody can delete anything.</div>`;
    $('#nu').addEventListener('click', userModal); $$('.it', box).forEach(el => el.addEventListener('click', () => userModal(u.find(x => x.username === el.dataset.u))));
  } catch (e) { box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
async function userModal(u) {
  const edit = !!u;
  const r = await modal(`<h2 style="margin-top:0">${edit ? esc(u.name) : 'Add a person'}</h2>
    ${edit ? '' : '<label>Username (small letters, no spaces)</label><input id="un" autocapitalize="none" maxlength="20">'}
    <label>Full name</label><input id="nm" value="${esc(u?.name || '')}" maxlength="40"><label>Role</label><select id="rl">${['staff', 'viewer', 'admin'].map(x => `<option ${u?.role === x ? 'selected' : ''}>${x}</option>`).join('')}</select>
    <label>Email (for the day-close report, admins only)</label><input id="em" type="email" value="${esc(u?.email || '')}">
    <label>${edit ? 'Reset PIN (leave empty to keep)' : 'PIN / password (6 or more characters)'}</label><input id="pn" type="text" autocomplete="off">
    ${edit ? `<label style="display:flex;gap:8px;align-items:center"><input id="ac" type="checkbox" style="width:auto;min-height:0" ${u.active ? 'checked' : ''}> Can sign in</label>${u.locked ? '<label style="display:flex;gap:8px;align-items:center"><input id="ul" type="checkbox" style="width:auto;min-height:0"> Unlock (too many wrong tries)</label>' : ''}` : ''}
    <div id="ue"></div><div class="row" style="margin-top:14px"><button class="btn ghost grow" data-close="null">Cancel</button><button class="btn ok grow" id="us">${edit ? 'Save' : 'Create'}</button></div>`, {
    onMount: (el, close) => $('#us', el).addEventListener('click', async e => {
      e.target.disabled = true;
      try {
        if (edit) { const p = { username: u.username, name: $('#nm', el).value, role: $('#rl', el).value, email: $('#em', el).value, active: $('#ac', el).checked }; if ($('#pn', el).value) p.pin = $('#pn', el).value; if ($('#ul', el)?.checked) p.unlock = true; close(await call('user_update', p)); }
        else close(await call('user_create', { username: $('#un', el).value, name: $('#nm', el).value, role: $('#rl', el).value, email: $('#em', el).value, pin: $('#pn', el).value }));
      } catch (err) { $('#ue', el).innerHTML = `<div class="err">${esc(err.message)}</div>`; e.target.disabled = false; }
    })
  });
  if (r) { toast('Saved.', 'ok'); adminUsers(); }
}
async function adminChecks(days = 7) {
  const box = $('#ab'); box.innerHTML = '<div class="empty">Checking the books...</div>';
  try {
    const m = await call('mistakes', { days });
    const col = { high: 'out', med: 'low', low: '' };
    box.innerHTML = `<div class="row"><div class="seg grow" id="ds">${[1, 7, 30].map(d => `<button data-d="${d}" class="${d === days ? 'on' : ''}">${d === 1 ? 'Today' : d + ' days'}</button>`).join('')}</div></div>
    <h2>${m.count} thing${m.count === 1 ? '' : 's'} to check</h2><div class="card">${m.items.length ? m.items.map(i => `<div style="padding:8px 0;border-bottom:1px solid var(--line)"><span class="pill ${col[i.sev]}">${esc(i.kind)}</span> <span class="mute small">${esc(i.date)} ${esc(i.code)}${i.row ? ' · ENTRY row ' + i.row : ''}</span><div class="small" style="margin-top:3px">${esc(i.msg)}</div></div>`).join('') : '<div class="empty">All clear.</div>'}</div>`;
    $$('#ds button').forEach(b => b.addEventListener('click', () => adminChecks(+b.dataset.d)));
  } catch (e) { box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
async function adminAudit(action = '') {
  const box = $('#ab'); box.innerHTML = '<div class="empty">Loading...</div>';
  try {
    const a = await call('audit_list', { action, limit: 200 });
    box.innerHTML = `<select id="af">${['', 'BILL', 'VOID', 'PRODUCT_ADD', 'PRODUCT_EDIT', 'PURCHASE_ADD', 'USER_CREATE', 'USER_EDIT', 'LOGIN', 'LOGIN_FAIL', 'DENIED', 'BACKUP'].map(x => `<option value="${x}" ${x === action ? 'selected' : ''}>${x || 'All actions'}</option>`).join('')}</select>
    <div class="card" style="margin-top:10px">${a.length ? a.map(r => `<div style="padding:7px 0;border-bottom:1px solid var(--line)"><div class="row" style="justify-content:space-between"><b class="small">${esc(r.action)} ${esc(r.ref)}</b><span class="mute small">${esc(String(r.time).slice(5, 16))}</span></div><div class="mute small">${esc(r.user)} (${esc(r.role)}) ${esc(String(r.detail).slice(0, 160))}</div></div>`).join('') : '<div class="empty">Nothing yet.</div>'}</div>`;
    $('#af').addEventListener('change', e => adminAudit(e.target.value));
  } catch (e) { box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
async function adminRules() {
  const box = $('#ab'); box.innerHTML = '<div class="empty">Loading...</div>';
  try {
    const t = await call('settings_get');
    box.innerHTML = `<div class="card"><h2 style="margin-top:0">Backup</h2><p class="mute small">A full copy of the workbook is saved to Drive every night at 2 am (last ${t.backupsKeep} kept). Press to make one right now.</p><button class="btn ok block" id="bk">Back up now</button></div>
    <div class="card"><h2 style="margin-top:0">Billing rules</h2><label>Most discount staff can give (%)</label><input id="md" inputmode="numeric" value="${t.maxDisc}"><label>Ask to confirm when a bill is above (₹)</label><input id="bb" inputmode="numeric" value="${t.bigBill}"><button class="btn pri block" id="sv" style="margin-top:12px">Save rules</button></div>`;
    const bk = $('#bk'); bk.addEventListener('click', busyBtn(bk, async () => { try { const r = await call('backup_now'); toast('Saved: ' + r.name, 'ok'); } catch (e) { fail(e); } }));
    const sv = $('#sv'); sv.addEventListener('click', busyBtn(sv, async () => { try { await call('settings_set', { maxDisc: $('#md').value, bigBill: $('#bb').value }); toast('Rules saved.', 'ok'); } catch (e) { fail(e); } }));
  } catch (e) { box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

/* ------------------------------ boot ------------------------------ */
$('#userBtn').addEventListener('click', async () => {
  const a = await modal(`<h2 style="margin-top:0">${esc(S.user.name)}</h2><div class="mute">${esc(S.user.username)} · ${esc(S.user.role)}</div><div class="row" style="margin-top:14px;flex-direction:column;align-items:stretch"><button class="btn ghost" data-close="pin">Change my PIN</button><button class="btn bad" data-close="out">Sign out</button><button class="btn ghost" data-close="null">Close</button></div>`);
  if (a === 'pin') changePin();
  if (a === 'out') { try { await call('logout'); } catch { } token = null; store.del('mn.sess'); S.user = null; showLogin(''); }
});
const setOnline = () => { $('#offline').hidden = navigator.onLine; };
addEventListener('online', setOnline); addEventListener('offline', setOnline); setOnline();
if (DEMO) $('#demoTag').hidden = false;
if ('serviceWorker' in navigator && !DEMO && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { });
(async () => {
  const sess = store.get('mn.sess', null);
  if (sess && !DEMO) {
    token = sess.token; S.user = sess.user; S.config = sess.config;
    try { const d = await call('me'); S.user = d.user; S.config = d.config; await start({ token, user: d.user, config: d.config }); return; } catch (e) { token = null; }
  }
  showLogin('');
})();
})();
