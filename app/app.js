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
  const j = await rawPost({ action, p: Object.assign({ codes: S.codes || 1 }, p), token, dev });
  if (!j.ok) {
    if (j.code === 'AUTH') authLost();
    if (j.code === 'RELOAD') setTimeout(() => refreshCatalogue(true), 0);   // product codes changed on the server: drop the cart, load the new list
    throw new ApiError(j.error, j.code);
  }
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
  user: null, config: null, cat: store.get('mn.cat', null), codes: store.get('mn.codes', 0), stock: { s: {} }, tab: 'bill',
  cart: Object.assign(newCart(), store.get('mn.cart', null) || {}), bills: [], customers: [], notice: ''
};
function newCart() { return { cid: uid(), type: 'Sale', mode: '', split: false, pays: [], deals: [], final: '', customer: '', phone: '', lines: [], force: {} }; }
const saveCart = () => store.set('mn.cart', S.cart);
const prodMap = () => { if (!S._pm || S._pmv !== S.cat?.ver) { S._pm = {}; (S.cat?.products || []).forEach(p => S._pm[p.c.toUpperCase()] = p); S._pmv = S.cat?.ver; } return S._pm; };
const stockOf = c => S.stock.s?.[c];
const barMap = () => { if (!S._bm || S._bmv !== S.cat?.ver) { S._bm = {}; (S.cat?.products || []).forEach(p => { if (p.b) S._bm[String(p.b).toUpperCase()] = p; }); S._bmv = S.cat?.ver; } return S._bm; };
/** A scanned or typed code: our MN code, the box barcode, or an MN code inside a longer text. */
const findCode = raw => { const c = String(raw || '').trim().toUpperCase(); return prodMap()[c] || barMap()[c] || barMap()[c.replace(/^0+/, '')] || prodMap()[(c.match(/MN\d{3,}/) || [''])[0]] || null; };
const isAdmin = () => S.user?.role === 'admin' || S.user?.role === 'owner';
const isOwner = () => S.user?.role === 'owner';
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
/* Photos: a site path (img/p/MN001.jpg) or a Drive link saved from the app. */
const SITE = (C.SITE_URL || new URL('../', location.href).href).replace(/\/?$/, '/');
const imgUrl = i => !i ? '' : /^(https:\/\/|data:image\/)/.test(i) ? i : SITE + i;
const sized = (u, w) => /drive\.google\.com\/thumbnail/.test(u) ? u.replace(/sz=w\d+/, 'sz=w' + w) : u;
const photosOf = p => (p?.gl?.length ? p.gl : p?.i ? [p.i] : []);
const thumb = (p, cls = 'th') => p?.i ? `<img class="${cls}" src="${esc(sized(imgUrl(p.i), 200))}" loading="lazy" alt="" onerror="this.classList.add('noimg');this.removeAttribute('src')">` : `<span class="${cls} noimg"></span>`;
const loaded = {};
function loadScript(src) { return loaded[src] || (loaded[src] = new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => { delete loaded[src]; rej(new Error('Could not load ' + src)); }; document.head.append(s); })); }
/** Phone camera photos are big: shrink to 1600 px (clear enough to zoom) JPEG before upload. */
async function shrinkPhoto(file, max = 1600) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not read that picture.')); i.src = url; });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)), cv = document.createElement('canvas');
    cv.width = Math.round(img.naturalWidth * k); cv.height = Math.round(img.naturalHeight * k);
    const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(img, 0, 0, cv.width, cv.height);
    return cv.toDataURL('image/jpeg', 0.85);
  } finally { URL.revokeObjectURL(url); }
}

/* ------------------------------ login ------------------------------ */
function showLogin(msg) {
  $('#top').hidden = true; $('#tabs').hidden = true;
  $('#view').innerHTML = `<div class="login card">
    <div class="logo"><img src="${SITE}img/logo-sm.png" alt="Metro Nexora: Global products for a better India" style="width:min(260px,80%);height:auto"><div class="mute" style="margin-top:6px">Shop app. Sign in with your own login.</div></div>
    ${msg ? `<div class="err">${esc(msg)}</div>` : ''}
    <form id="lf" autocomplete="on">
      <label for="u">Username</label><input id="u" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" required>
      <label for="p">PIN / password</label><input id="p" name="password" type="password" autocomplete="current-password" required>
      <div id="lerr"></div>
      <button class="btn pri block" style="margin-top:14px">Sign in</button>
    </form>
    <p style="text-align:center;margin:12px 0 0"><button class="btn link" id="forgot" type="button">Forgot PIN?</button></p>
    ${isInstalled() ? '' : /Android/i.test(navigator.userAgent) ? '<p style="text-align:center;margin:4px 0 0"><a class="btn link" href="../download/">📲 Get the Android app</a></p>' : '<p style="text-align:center;margin:4px 0 0"><button class="btn link" id="inst" type="button">📲 Install as phone app</button></p>'}
    ${DEMO ? `<div class="note" style="margin-top:14px"><b>Demo mode</b> (fake data, nothing is saved).<br>admin / demo-admin<br>staff / demo-staff<br>viewer / demo-view</div>` : ''}
    <p class="mute small" style="text-align:center;margin-top:14px">Every sign-in and every change is recorded with your name.</p></div>`;
  const f = $('#lf');
  f.addEventListener('submit', async e => {
    e.preventDefault(); const b = $('button', f); b.disabled = true; $('#lerr').innerHTML = '';
    try { const d = await doLogin($('#u').value.trim(), $('#p').value); await start(d); }
    catch (err) { $('#lerr').innerHTML = `<div class="err">${esc(err.message)}</div>`; $('#p').value = ''; } finally { b.disabled = false; }
  });
  $('#forgot').onclick = () => forgotPin($('#u').value.trim());
  if ($('#inst')) $('#inst').onclick = installApp;
  $('#u').focus();
}
/* Forgot PIN: a 6-digit code goes to the email saved for this login; with it you set a new PIN. */
async function pubPost(body) {
  if (DEMO) { if (body.action === 'pin_forgot') return { ok: true, data: { sent: true, msg: 'Demo: the code is 123456.' } }; return body.code === '123456' ? { ok: true, data: { done: true } } : { ok: false, error: 'Wrong code. Check the email and try again.' }; }
  return rawPost(body);
}
function forgotPin(name) {
  modal(`<h2>Forgot PIN</h2>
    <p class="mute small">We email a 6-digit code to the address saved for your login. No email saved? Your admin gets a message and can reset your PIN in Admin › Users.</p>
    <label>Username</label><input id="fu" autocapitalize="none" autocorrect="off" value="${esc(name || '')}">
    <div id="fstep2" hidden>
      <div class="note" id="fmsg"></div>
      <label>6-digit code from the email</label><input id="fc" inputmode="numeric" maxlength="6" autocomplete="one-time-code">
      <label>New PIN (at least 6 characters, not all the same)</label><input id="fp" type="password" autocomplete="new-password">
      <label>New PIN again</label><input id="fp2" type="password" autocomplete="new-password">
    </div>
    <div id="ferr"></div>
    <div class="row" style="margin-top:14px"><button class="btn ghost grow" data-close="null" type="button">Cancel</button><button class="btn pri grow" id="fgo" type="button">Send code</button></div>`, {
    onMount(el, close) {
      let sent = false;
      $('#fgo', el).onclick = async () => {
        const b = $('#fgo', el), u = $('#fu', el).value.trim().toLowerCase(); $('#ferr', el).innerHTML = '';
        if (!u) { $('#ferr', el).innerHTML = '<div class="err">Enter your username.</div>'; return; }
        b.disabled = true;
        try {
          if (!sent) {
            const j = await pubPost({ action: 'pin_forgot', username: u });
            if (!j.ok) throw new Error(j.error);
            $('#fmsg', el).textContent = j.data.msg; $('#fstep2', el).hidden = false; $('#fu', el).readOnly = true;
            sent = true; b.textContent = 'Set new PIN'; $('#fc', el).focus();
          } else {
            const code = $('#fc', el).value.replace(/\D/g, ''), p1 = $('#fp', el).value;
            if (code.length !== 6) throw new Error('Type the 6-digit code from the email.');
            if (p1 !== $('#fp2', el).value) throw new Error('The two new PINs do not match.');
            const j = await pubPost({ action: 'pin_reset', username: u, code, pin: p1 });
            if (!j.ok) throw new Error(j.error);
            close(); toast('PIN changed. Sign in with your new PIN.', 'ok');
            $('#u').value = u; $('#p').value = ''; $('#p').focus();
          }
        } catch (e) { $('#ferr', el).innerHTML = `<div class="err">${esc(e.message)}</div>`; }
        finally { b.disabled = false; }
      };
    }
  });
}
/* Install as a phone app (Android: Chrome's install prompt; iPhone: Safari > Share > Add to Home Screen). */
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; });
window.addEventListener('appinstalled', () => { installEvt = null; toast('Installed. Open "MN Shop" from your home screen.', 'ok'); });
function isInstalled() { return /MNShopApp/.test(navigator.userAgent) || matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; }
async function installApp() {
  if (installEvt) { installEvt.prompt(); const r = await installEvt.userChoice; installEvt = null; if (r.outcome !== 'accepted') toast('Not installed. You can do it later from the menu.'); return; }
  const ua = navigator.userAgent, ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1), inApp = /FBAN|FBAV|Instagram|WhatsApp|Line\//.test(ua);
  const steps = inApp ? `<p>This page is open inside another app. Open it in ${ios ? 'Safari' : 'Chrome'} first: tap the <b>⋯</b> menu › <b>Open in browser</b>. Then tap Install again.</p>`
    : ios ? `<ol class="steps"><li>This must be open in <b>Safari</b>.</li><li>Tap the <b>Share</b> button <span class="kbd">⬆︎</span> (bottom of the screen, or top on iPad).</li><li>Scroll down and tap <b>Add to Home Screen</b>.</li><li>Tap <b>Add</b>. The <b>MN Shop</b> icon appears on your home screen.</li></ol>`
    : `<ol class="steps"><li>Open this page in <b>Chrome</b>.</li><li>Tap the <b>⋮</b> menu (top right).</li><li>Tap <b>Install app</b> (or <b>Add to Home screen</b>).</li><li>Tap <b>Install</b>. The <b>MN Shop</b> icon appears with your apps.</li></ol>`;
  await modal(`<h2 style="margin-top:0">Install MN Shop on this phone</h2>${steps}<p class="mute small">It opens full screen like a normal app, keeps you signed in, and updates itself. Nothing to download from a store.</p><div class="row" style="margin-top:12px"><button class="btn pri grow" data-close="null">OK</button></div>`);
}
function authLost() { token = null; store.del('mn.sess'); S.user = null; showLogin('Your session ended. Sign in again. Your unsaved bill is kept.'); }
async function start(d) {
  token = d.token; S.user = d.user; S.config = d.config;
  store.set('mn.sess', { token, user: d.user, config: d.config });
  $('#top').hidden = false; $('#tabs').hidden = false; $('#userBtn').textContent = S.user.name.split(' ')[0] + ' · ' + S.user.role;
  S.tab = S.user.role === 'viewer' ? 'home' : 'bill';
  buildTabs(); go(S.tab); refreshCatalogue(); refreshStock();
  if (S.user.role !== 'viewer' && S.config.version >= '1.3') call('day_status').then(d => { S.day = d.day; if (S.tab === 'bill') dayBanner(); }).catch(() => { });
}

/* ------------------------------ tabs ------------------------------ */
const ICON = {
  bill: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
  items: '<path d="M3 7l9-4 9 4-9 4z"/><path d="M3 7v10l9 4 9-4V7"/>',
  bills: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>',
  admin: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
  day: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"/>',
  owner: '<path d="M3 20h18"/><path d="M6 16v-5M11 16V7M16 16v-8M21 16V4"/>'
};
function buildTabs() {
  const r = S.user.role, t = [];
  if (r !== 'viewer') t.push(['bill', 'Bill']);
  t.push(['items', 'Items'], ['bills', 'Bills']);
  if (r === 'owner') t.push(['owner', 'Owner']);
  if (r === 'viewer') t.push(['home', 'Stock']); else t.push(['day', 'Day']);
  if (r === 'admin' || r === 'owner') t.push(['admin', 'Admin']);
  $('#tabs').innerHTML = t.map(([k, n]) => `<button data-t="${k}" class="${k === S.tab ? 'on' : ''}"><svg viewBox="0 0 24 24">${ICON[k]}</svg>${n}</button>`).join('');
  $$('#tabs button').forEach(b => b.addEventListener('click', () => go(b.dataset.t)));
}
function go(t) {
  stopCamera(); S.tab = t;
  $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
  ({ bill: screenBill, items: screenItems, bills: screenBills, home: screenHome, admin: screenAdmin, day: screenDay, owner: screenOwner }[t])();
  if (t === 'bill') dayBanner();
  $('#view').scrollTop = 0;
}

/* ------------------------------ catalogue + stock ------------------------------ */
/* Photos: if the sheet has no photo for a code, use the website's img/p/<code>.jpg when it exists. */
let photoSet = null;
async function loadPhotoSet() {
  if (photoSet) return photoSet;
  try { photoSet = new Set(await (await fetch(SITE + 'img/p/index.json', { cache: 'no-cache' })).json()); } catch { photoSet = new Set(); }
  return photoSet;
}
function fillPhotos(products) {
  if (!photoSet) return;
  (products || []).forEach(p => { if (!p.i) { const k = String(p.c).toUpperCase().replace(/\s+/g, ''); if (photoSet.has(k)) p.i = 'img/p/' + k + '.jpg'; } });
}
/* Product-code set (server CODES_EPOCH). When the codes are renumbered the set goes up: the saved unfinished
 * bill and the saved product list were made with the old codes, so both are dropped and the new list is loaded. */
function syncCodes(e) {
  e = Number(e) || 0; if (!e || e === S.codes) return false;
  const drop = !!S.codes || e > 1;
  S.codes = e; store.set('mn.codes', e);
  if (!drop) return false;
  const had = S.cart.lines.length;
  S.cart = newCart(); saveCart(); S.billStep = 'items';
  S.cat = null; store.del('mn.cat');
  if (S.user && S.tab === 'bill') go('bill');
  toast('Product codes were updated.' + (had ? ' The unsaved bill was cleared. Please add the items again.' : ''), had ? 'bad' : 'ok');
  return true;
}
async function refreshCatalogue(force) {
  try {
    let [d] = await Promise.all([call('catalogue', { ver: S.cat?.ver, force: !!force }), loadPhotoSet()]);
    if (syncCodes(d.codes) && d.same) d = await call('catalogue', { force: true });
    if (d.same && S.cat && S.cat.products.some(p => !p.i)) { fillPhotos(S.cat.products); S._pmv = -1; if (S.tab === 'bill') renderTiles(); }
    if (!d.same) { S.cat = { ver: d.ver, products: d.products, top: d.top || [] }; fillPhotos(S.cat.products); store.set('mn.cat', S.cat); if (S.tab === 'bill') renderTiles(); if (S.tab === 'items') screenItems(); }
  } catch (e) { if (e.code !== 'AUTH' && !S.cat) toast('Could not load the product list: ' + e.message, 'bad'); }
}
async function refreshStock() {
  try { S.stock = await call('stock'); if (S.tab === 'bill') renderCart(); } catch (e) { /* stock is advisory */ }
}
setInterval(() => { if (S.user && document.visibilityState === 'visible') refreshStock(); }, 60000);

/* ------------------------------ search ------------------------------ */
/* Hidden items (h) stay in the catalogue only so old bills keep their names: never offered for billing or in lists. */
const shown = p => p && !p.h;
function search(q, limit = 8, all = false) {
  const prods = (S.cat?.products || []).filter(p => all || !p.h);
  q = q.trim().toLowerCase(); if (!q) return [];
  const toks = q.split(/\s+/);
  const out = [];
  for (const p of prods) {
    const code = p.c.toLowerCase(), name = p.n.toLowerCase();
    if (code === q || (p.b && String(p.b).toLowerCase() === q)) { out.push([100, p]); continue; }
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

/* ------------------------------ money engine (same rules as the server, worked in paise) ------------------------------ */
const P = x => Math.round(Number(x || 0) * 100);
const rs = p => money(p / 100);
function spread(totalP, w) {
  let sum = w.reduce((a, b) => a + Math.max(0, b), 0); if (sum <= 0) { w = w.map(() => 1); sum = w.length; }
  const out = [], rem = []; let acc = 0;
  w.forEach((x, i) => { const e = totalP * Math.max(0, x) / sum, f = Math.floor(e); out.push(f); acc += f; rem.push([e - f, i]); });
  rem.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; k < totalP - acc; k++) out[rem[k % rem.length][1]]++;
  return out;
}
/** Every figure on the bill, after combos and the round figure. The server repeats this and has the last word. */
function priced() {
  const c = S.cart;
  const L = c.lines.map(l => ({ l, listP: P(l.qty * l.list), amtP: P(l.qty * l.rate), deal: null }));
  (c.deals || []).forEach(d => {
    const idx = d.codes.map(code => L.findIndex(x => x.l.code === code)).filter(i => i >= 0); if (!idx.length) return;
    const parts = spread(P(d.total), idx.map(i => L[i].amtP)); idx.forEach((i, j) => { L[i].amtP = parts[j]; L[i].deal = d; });
  });
  let totP = L.reduce((a, x) => a + x.amtP, 0); const beforeRound = totP;
  if (c.final !== '' && c.final != null && P(c.final) > 0 && P(c.final) !== totP) { const parts = spread(P(c.final), L.map(x => x.amtP)); L.forEach((x, i) => { x.amtP = parts[i]; x.rounded = true; }); totP = P(c.final); }
  let gst = 0; L.forEach(x => { gst += (x.amtP / 100) * x.l.g / (100 + x.l.g); });
  const listP = L.reduce((a, x) => a + x.listP, 0);
  const over = isAdmin() ? [] : L.filter(x => !x.l.x && x.listP > 0 && x.amtP < x.listP * (1 - (S.config.maxDisc + 0.5) / 100));
  return { L, totP, beforeRound, tot: totP / 100, gst: Math.round(gst * 100) / 100, savedP: listP - totP, over };
}
const calcTotals = () => { const t = priced(); return { tot: t.tot, gst: t.gst }; };
const v11 = () => /^(\d+)\.(\d+)/.test(S.config?.version || '') && (+RegExp.$1 > 1 || +RegExp.$2 >= 1) || S.config?.version === 'demo';
const isUpi = m => /upi|gpay|phonepe|paytm/i.test(m || '');
/** 10-digit Indian mobile -> 91XXXXXXXXXX. '' when empty, null when it looks wrong. */
function normPhone(v) {
  const d = String(v || '').replace(/\D/g, ''); if (!d) return '';
  if (d.length === 10 && /^[6-9]/.test(d)) return '91' + d;
  if (d.length === 12 && /^91[6-9]/.test(d)) return d;
  if (d.length === 11 && d[0] === '0' && /^[6-9]/.test(d[1])) return '91' + d.slice(1);
  return null;
}
const phoneKey = v => String(v || '').replace(/\D/g, '').slice(-10);
/** Changing items clears offers that no longer fit, so nobody is surprised by an old combo price. */
function adjustChanged(code) {
  const c = S.cart; let msg = '';
  const before = (c.deals || []).length; c.deals = (c.deals || []).filter(d => !code || !d.codes.includes(code));
  if (c.deals.length < before) msg = 'Combo price removed because its items changed.';
  if (c.final !== '' && c.final != null) { c.final = ''; msg = msg || 'Round-off amount cleared because the bill changed.'; }
  if (msg) toast(msg);
}
function payParts() {
  const c = S.cart, t = priced().totP;
  if (!c.split) return c.mode ? [{ mode: c.mode, p: t }] : [];
  let used = 0;
  return c.pays.map((r, i) => { if (i === c.pays.length - 1) return { mode: r.mode, p: t - used }; const p = P(r.amt); used += p; return { mode: r.mode, p }; });
}

/* ------------------------------ BILL screen ------------------------------ */
function screenBill() {
  if (!canBill()) return go('home');
  S.billStep = S.billStep || 'items';
  $('#view').innerHTML = `
  <div class="card" id="scanCard"><div class="row"><input id="q" placeholder="Scan, or type code / name" autocomplete="off" autocapitalize="none" autocorrect="off" enterkeyhint="search"><button class="btn pri" id="camBtn" style="white-space:nowrap">Camera</button></div>
  <div id="res" class="list"></div></div>
  <div id="tiles"></div>
  <div class="card" id="cartBox"></div>
  <div class="foot"><div id="footBox"></div></div>`;
  const q = $('#q');
  q.addEventListener('input', renderResults);
  q.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return; e.preventDefault();
    const v = q.value.trim(); if (!v) return;
    const hit = findCode(v) || (() => { const r = search(v, 3); return r.length === 1 ? r[0] : null; })();
    if (hit) addToCart(hit); else if (!/\s/.test(v) && /^[A-Za-z0-9 ]{3,}$/.test(v) && !search(v, 1).length) toast('Code "' + v + '" is not in the product list.', 'bad');
  });
  $('#camBtn').addEventListener('click', openCamera);
  renderTiles(); renderCart();
  if (matchMedia('(pointer:fine)').matches) q.focus();
}
function renderResults() {
  const q = $('#q').value, r = search(q);
  $('#res').innerHTML = !q.trim() ? '' : r.length ? r.map(p => `<div class="it" data-c="${esc(p.c)}">${thumb(p)}<div class="grow"><div class="nm">${esc(p.n)}</div><div class="cd">${esc(p.c)} · ${p.p ? money(p.p) : 'no price'}${p.rk ? ' · ' + esc(p.rk) : ''}</div></div>${stockPill(p)}<button class="info" data-info aria-label="Details and photos">i</button></div>`).join('') : '<div class="empty">No match. Check the spelling, or add it in Items.</div>';
  $$('#res .it').forEach(el => el.addEventListener('click', e => { const p = prodMap()[el.dataset.c.toUpperCase()]; if (e.target.closest('[data-info]')) itemModal(p); else addToCart(p); }));
  $('#tiles').style.display = q.trim() ? 'none' : '';
}
function renderTiles() {
  const box = $('#tiles'); if (!box) return;
  const top = (S.cat?.top || []).map(c => prodMap()[c.toUpperCase()]).filter(shown);
  box.innerHTML = top.length ? `<div class="mute small" style="margin:2px 2px 4px">Quick add: best sellers</div><div class="tiles">${top.map(p => `<button class="tile" data-c="${esc(p.c)}">${p.i ? `<img src="${esc(sized(imgUrl(p.i), 300))}" loading="lazy" alt="">` : ''}<b>${esc(p.n)}</b><span>${money(p.p)}</span></button>`).join('')}</div>` : '';
  $$('.tile', box).forEach(el => el.addEventListener('click', () => addToCart(prodMap()[el.dataset.c.toUpperCase()])));
}
function addToCart(p, silent) {
  if (!p) return;
  if (p.h) { toast(p.c + ' is hidden (not for sale). ' + (isAdmin() ? 'Unhide it in Items › Hidden.' : 'Ask the admin.'), 'bad'); return; }
  if (!p.p && !p.x) { toast(p.c + ' has no selling price yet. Ask the admin to set it.', 'bad'); return; }
  const l = S.cart.lines.find(x => x.code === p.c);
  adjustChanged(l ? p.c : null);
  if (l) l.qty++; else S.cart.lines.push({ code: p.c, name: p.n, qty: 1, list: p.p, rate: p.p, g: p.g, x: p.x, reason: '' });
  saveCart(); if (!silent) beep();
  const q = $('#q'); if (q) { q.value = ''; renderResults(); if (matchMedia('(pointer:fine)').matches) q.focus(); }
  renderCart(l ? S.cart.lines.indexOf(l) : S.cart.lines.length - 1);
}
function setStep(st) {
  S.billStep = st;
  const pay = st === 'pay';
  if ($('#scanCard')) $('#scanCard').hidden = pay;
  if ($('#tiles')) $('#tiles').hidden = pay;
  renderCart(); $('#view').scrollTop = 0; window.scrollTo(0, 0);
}
function payStepSummary(t) {
  const c = S.cart;
  return `<div class="row" style="justify-content:space-between;align-items:center"><button class="btn ghost sm" id="backItems">‹ Back to items</button><b>${c.lines.length} item${c.lines.length > 1 ? 's' : ''} · ${t.L.reduce((a, x) => a + x.l.qty, 0)} pcs</b></div>
    <div class="list" style="margin-top:8px">${t.L.map(x => `<div class="row small" style="justify-content:space-between;padding:5px 0;border-bottom:1px solid var(--line)"><span class="grow">${esc(x.l.name.slice(0, 48))} <span class="mute">× ${x.l.qty}</span></span><b class="mono">${rs(x.amtP)}</b></div>`).join('')}</div>
    ${(c.deals || []).length || (c.final !== '' && c.final != null) ? `<div class="mute small" style="margin-top:6px">${(c.deals || []).length ? 'Combo price applied. ' : ''}${c.final !== '' && c.final != null ? 'Rounded to ' + money(c.final) + '.' : ''}</div>` : ''}`;
}
function renderCart(flashIdx) {
  const box = $('#cartBox'); if (!box) return;
  const c = S.cart, t = priced();
  if (S.billStep === 'pay') {
    if (!c.lines.length) return setStep('items');
    box.innerHTML = payStepSummary(t); $('#backItems').onclick = () => setStep('items'); renderFoot(); return;
  }

  let h = c.type !== 'Sale' ? `<div class="retbar">${c.type === 'Return' ? 'RETURN: stock goes back, money goes back to the customer' : 'EXCHANGE'}</div>` : '';
  h += c.lines.length ? t.L.map((x, i) => {
    const l = x.l, p = prodMap()[l.code.toUpperCase()], st = stockOf(l.code), over = c.type !== 'Return' && !l.x && st != null && l.qty > st;
    const changed = x.amtP !== P(l.qty * l.rate);
    return `<div class="cartline ${i === flashIdx ? 'flash' : ''}" data-i="${i}">
      <div class="row" style="align-items:flex-start">${thumb(p)}<div class="grow"><div class="nm" style="font-weight:600">${esc(l.name)}</div><div class="mute small">${esc(l.code)}${p?.rk ? ' · ' + esc(p.rk) : ''}${l.rate !== l.list ? ` · list ${money(l.list)}` : ''}${over ? ` <span class="warn">stock shows ${st}</span>` : ''}${l.reason ? ` <span class="mute">(${esc(l.reason)})</span>` : ''}${x.deal ? ' <span class="pill">combo</span>' : ''}${x.rounded ? ' <span class="pill">rounded</span>' : ''}</div></div></div>
      <div class="right mono">${changed ? `<s class="mute small">${rs(P(l.qty * l.rate))}</s><br>` : ''}<b>${rs(x.amtP)}</b></div>
      <div class="row"><div class="qty"><button data-a="dec" aria-label="less">−</button><input data-a="qty" value="${l.qty}" inputmode="numeric" aria-label="quantity"><button data-a="inc" aria-label="more">+</button></div>
        <button class="btn ghost sm" data-a="price" style="${l.rate !== l.list ? 'border-color:var(--orange);color:var(--orange)' : ''}">${money(l.rate)} ✎</button></div>
      <div class="right"><button class="btn ghost sm" data-a="del">Remove</button></div></div>`;
  }).join('') : '<div class="empty">Scan or search an item to start the bill.</div>';
  if (c.lines.length && v11()) {
    h += `<div class="adj">${(c.deals || []).map((d, k) => `<span class="pill deal">Combo ${esc(d.codes.join(' + '))} for ${money(d.total)} <button data-deal="${k}" aria-label="remove combo">✕</button></span>`).join('')}
      ${c.final !== '' && c.final != null ? `<span class="pill deal">Customer pays ${money(c.final)} <button data-final aria-label="remove round-off">✕</button></span>` : ''}
      <div class="row" style="margin-top:6px"><button class="btn ghost sm grow" id="dealBtn">Combo / offer price</button><button class="btn ghost sm grow" id="roundBtn">Round off</button></div>
      ${t.savedP > 0 ? `<div class="mute small" style="margin-top:4px">Customer saves ${rs(t.savedP)} on list price.</div>` : ''}
      ${t.over.length ? `<div class="err">Discount on ${esc(t.over.map(x => x.l.code).join(', '))} is more than ${S.config.maxDisc}%. Ask the admin, or change the price.</div>` : ''}</div>`;
  }
  box.innerHTML = h;
  $$('.cartline', box).forEach(el => {
    const i = +el.dataset.i, l = c.lines[i];
    el.addEventListener('click', async e => {
      const a = e.target.closest('[data-a]')?.dataset.a; if (!a || a === 'qty') return;
      if (a === 'price') return priceModal(i);
      adjustChanged(l.code);
      if (a === 'inc') l.qty = Math.min(999, l.qty + 1); else if (a === 'dec') l.qty = Math.max(1, l.qty - 1);
      else if (a === 'del') c.lines.splice(i, 1);
      saveCart(); renderCart();
    });
    $('[data-a=qty]', el)?.addEventListener('change', e => { const n = Math.floor(Number(e.target.value)); if (n >= 1 && n <= 999 && n !== l.qty) { adjustChanged(l.code); l.qty = n; } saveCart(); renderCart(); });
  });
  $$('[data-deal]', box).forEach(b => b.addEventListener('click', () => { c.deals.splice(+b.dataset.deal, 1); saveCart(); renderCart(); }));
  $('[data-final]', box)?.addEventListener('click', () => { c.final = ''; saveCart(); renderCart(); });
  $('#dealBtn', box)?.addEventListener('click', () => dealModal());
  $('#roundBtn', box)?.addEventListener('click', () => roundModal());
  renderFoot();
}
function renderFoot() {
  const box = $('#footBox'); if (!box) return;
  const c = S.cart, t = priced(), cfg = S.config, parts = payParts();
  const foot = box.closest('.foot'); if (foot) foot.classList.toggle('payfoot', S.billStep === 'pay');
  if (S.billStep !== 'pay') {
    const pcs = c.lines.reduce((a, l) => a + l.qty, 0);
    box.innerHTML = `<div class="row" style="align-items:center;gap:10px"><div class="grow"><div class="mute small">${c.lines.length ? c.lines.length + ' item' + (c.lines.length > 1 ? 's' : '') + ' · ' + pcs + ' pcs' : 'No items yet'}${c.type !== 'Sale' ? ' · ' + esc(c.type) : ''}</div><div class="total mono" style="font-size:26px">${money(t.tot)}</div></div>
      <button class="btn ok" id="toPay" style="min-width:150px" ${c.lines.length ? '' : 'disabled'}>Payment ›</button></div>`;
    $('#toPay').addEventListener('click', () => { if (t.over.length) return toast('Discount is more than ' + cfg.maxDisc + '% on ' + t.over.map(x => x.l.code).join(', ') + '. Ask the admin.', 'bad'); setStep('pay'); });
    return;
  }

  const usedP = c.split ? c.pays.slice(0, -1).reduce((a, r) => a + P(r.amt), 0) : 0, lastP = t.totP - usedP;
  const payOk = c.split ? c.pays.slice(0, -1).every(r => P(r.amt) > 0) && lastP > 0 : !!c.mode;
  const upiP = parts.filter(x => isUpi(x.mode)).reduce((a, x) => a + x.p, 0);
  const ph = normPhone(c.phone);
  box.innerHTML = `
  <div class="row" style="justify-content:space-between;margin:6px 0"><div><div class="mute small">Total (GST included ${money(t.gst)})</div><div class="total mono">${money(t.tot)}</div></div>
  <div class="seg ret" id="typeSeg" style="width:62%">${cfg.types.map(x => `<button data-v="${esc(x)}" class="${c.type === x ? 'on' : ''}">${esc(x)}</button>`).join('')}</div></div>
  <div class="chips ${payOk ? '' : 'need'}" id="modeChips">${cfg.modes.map(m => `<button data-v="${esc(m)}" class="${!c.split && c.mode === m ? 'on' : ''}">${esc(m)}</button>`).join('')}${v11() ? `<button data-split class="${c.split ? 'on' : ''}">Split ½</button>` : ''}</div>
  ${c.split ? `<div class="split">${c.pays.map((r, i) => { const last = i === c.pays.length - 1; return `<div class="row prow" data-i="${i}"><select data-k="mode">${cfg.modes.map(m => `<option ${r.mode === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>
      ${last ? `<div class="auto mono ${lastP > 0 ? '' : 'bad'}" title="fills itself">${rs(lastP)}<small>rest</small></div>` : `<input data-k="amt" inputmode="decimal" placeholder="₹ amount" value="${esc(r.amt)}">`}
      ${isUpi(r.mode) && cfg.upiId ? `<button class="btn ghost sm" data-qr="${last ? lastP : P(r.amt)}">QR</button>` : ''}${c.pays.length > 2 && !last ? '<button class="btn ghost sm" data-del>✕</button>' : ''}</div>`; }).join('')}
      <div class="row" style="justify-content:space-between"><button class="btn ghost sm" id="addPay" ${c.pays.length >= 4 ? 'disabled' : ''}>+ another way</button><span class="small ${lastP > 0 ? 'mute' : 'warn'}">${lastP > 0 ? 'The last line fills itself.' : 'Parts are more than the bill.'}</span></div></div>` : ''}
  ${!c.split && isUpi(c.mode) ? (cfg.upiId ? `<button class="btn ghost block" id="qrBtn" style="margin-top:8px">Show payment QR for ${money(t.tot)}</button>` : isAdmin() ? '<div class="note">Add the shop UPI ID in Admin › Settings to show a payment QR here.</div>' : '') : ''}
  <div class="row" style="margin-top:8px"><input id="ph" placeholder="WhatsApp no." inputmode="tel" autocomplete="off" value="${esc(c.phone)}" maxlength="14" style="max-width:46%"><input id="cust" list="custList" placeholder="Customer name (optional)" value="${esc(c.customer)}" autocomplete="off"></div>
  <div class="mute small" id="phHint" style="min-height:16px;margin-top:2px">${ph ? '✓ Bill goes to this WhatsApp after saving' : c.phone.trim() ? '<span class="warn">Enter a 10-digit mobile number</span>' : ''}</div>
  <datalist id="custList">${S.customers.map(x => `<option value="${esc(x.n)}">`).join('')}</datalist>
  <div class="row" style="margin-top:4px"><button class="btn ghost" id="clr">Clear</button><button class="btn ok grow" id="save">${payOk ? 'Save bill ' + money(t.tot) : 'Choose payment, then save'}</button></div>`;
  $$('#typeSeg button').forEach(b => b.addEventListener('click', () => { c.type = b.dataset.v; saveCart(); renderCart(); }));
  $$('#modeChips button').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.split != null) {
      c.split = !c.split;
      if (c.split) { const first = c.mode && c.mode !== 'Cash' ? c.mode : cfg.modes.find(isUpi) || cfg.modes[1] || cfg.modes[0]; c.pays = [{ mode: first, amt: '' }, { mode: first === 'Cash' ? (cfg.modes.find(isUpi) || cfg.modes[1]) : 'Cash', amt: '' }]; }
      saveCart(); renderFoot(); if (c.split) setTimeout(() => $('.prow input')?.focus(), 30); return;
    }
    c.split = false; c.mode = b.dataset.v; saveCart(); renderFoot();
    if (isUpi(c.mode) && cfg.upiId && t.totP > 0) qrModal(t.totP);
  }));
  $$('.prow').forEach(row => {
    const i = +row.dataset.i, r = c.pays[i];
    $('[data-k=mode]', row).addEventListener('change', e => { r.mode = e.target.value; saveCart(); renderFoot(); });
    const amt = $('[data-k=amt]', row);
    amt?.addEventListener('input', e => { r.amt = e.target.value.replace(/[^0-9.]/g, ''); saveCart(); const left = $('.split .auto'); const nl = t.totP - c.pays.slice(0, -1).reduce((a, x) => a + P(x.amt), 0); if (left) { left.firstChild.textContent = rs(nl); left.classList.toggle('bad', nl <= 0); } });
    amt?.addEventListener('change', () => renderFoot());
    $('[data-del]', row)?.addEventListener('click', () => { c.pays.splice(i, 1); saveCart(); renderFoot(); });
    $('[data-qr]', row)?.addEventListener('click', e => { const v = +e.target.dataset.qr; v > 0 ? qrModal(v) : toast('Type the UPI amount first.', 'bad'); });
  });
  $('#addPay')?.addEventListener('click', () => { const used = c.pays.map(x => x.mode); c.pays.splice(c.pays.length - 1, 0, { mode: cfg.modes.find(m => !used.includes(m) && m !== 'Credit') || cfg.modes[0], amt: '' }); saveCart(); renderFoot(); });
  $('#qrBtn')?.addEventListener('click', () => qrModal(t.totP));
  $('#cust').addEventListener('input', e => { c.customer = e.target.value; const m = S.customers.find(x => x.n.toLowerCase() === c.customer.trim().toLowerCase()); if (m && m.ph && !c.phone) { c.phone = String(m.ph).replace(/^'/, ''); $('#ph').value = c.phone; phHint(); } saveCart(); });
  const phHint = () => { const v = normPhone(c.phone); $('#phHint').innerHTML = v ? '✓ Bill goes to this WhatsApp after saving' : c.phone.trim() ? '<span class="warn">Enter a 10-digit mobile number</span>' : ''; };
  $('#ph').addEventListener('input', e => {
    c.phone = e.target.value.replace(/[^0-9+ ]/g, ''); if (e.target.value !== c.phone) e.target.value = c.phone;
    const k = phoneKey(c.phone);
    if (k.length === 10 && !c.customer.trim()) { const m = S.customers.find(x => phoneKey(x.ph) === k); if (m) { c.customer = m.n; $('#cust').value = m.n; toast('Customer: ' + m.n); } }
    phHint(); saveCart();
  });
  $('#clr').addEventListener('click', async () => { if (!c.lines.length || await askYes('Clear this bill?', 'All items on this bill will be removed.', 'Clear')) { S.cart = newCart(); saveCart(); setStep('items'); } });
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
      const v = Number($('#np', el).value), rs2 = $('#rs', el)?.value.trim() || '';
      const e = m => $('#pe', el).innerHTML = `<div class="err">${m}</div>`;
      if (!(v > 0)) return e('Enter a price above 0.');
      if (v !== l.list && !l.x) { if (rs2.length < 3) return e('Write the reason.'); if (!isAdmin() && v < l.list * (1 - max / 100)) return e('More than ' + max + '% off needs the admin.'); }
      close({ v, rs: rs2 });
    })
  });
  if (r) { adjustChanged(l.code); l.rate = r.v; l.reason = r.v === l.list ? '' : r.rs; saveCart(); renderCart(); }
}
async function dealModal() {
  const c = S.cart, taken = new Set((c.deals || []).flatMap(d => d.codes));
  const free = c.lines.filter(l => !taken.has(l.code));
  if (!free.length) return toast('Every item is already in a combo. Remove one first.', 'bad');
  const r = await modal(`<h2 style="margin-top:0">Combo / offer price</h2><p class="mute small" style="margin-top:0">Tick the items sold together and type one price for all of them. The app shares the price across the items, so stock and GST stay correct.</p>
    <div class="list">${free.map(l => `<label class="it" style="margin:0;color:inherit"><input type="checkbox" value="${esc(l.code)}" style="width:auto;min-height:0" ${free.length <= 3 ? 'checked' : ''}><div class="grow"><div class="nm">${esc(l.name)}</div><div class="cd">${esc(l.code)} · ${l.qty} × ${money(l.rate)}</div></div><b class="mono">${money(l.qty * l.rate)}</b></label>`).join('')}</div>
    <label>Combo price for the ticked items (₹)</label><input id="dp" inputmode="decimal" placeholder="e.g. 499"><div id="dv" class="small" style="min-height:20px;margin-top:6px"></div>
    <div class="row" style="margin-top:12px"><button class="btn ghost grow" data-close="null">Cancel</button><button class="btn pri grow" id="ok">Apply combo</button></div>`, {
    onMount: (el, close) => {
      const read = () => { const codes = $$('input[type=checkbox]:checked', el).map(x => x.value), norm = c.lines.filter(l => codes.includes(l.code)).reduce((a, l) => a + P(l.qty * l.rate), 0), dp = P($('#dp', el).value); return { codes, norm, dp }; };
      const show = () => { const { codes, norm, dp } = read(); const pct = norm ? Math.round((1 - dp / norm) * 1000) / 10 : 0;
        $('#dv', el).innerHTML = !codes.length ? '<span class="warn">Tick at least one item.</span>' : !dp ? `Normal price ${rs(norm)}` : `Normal ${rs(norm)} → combo ${rs(dp)} · ${dp <= norm ? 'saves ' + rs(norm - dp) + ' (' + pct + '%)' : '<span class="warn">higher than normal</span>'}${!isAdmin() && pct > S.config.maxDisc ? ` <span class="warn">more than ${S.config.maxDisc}%: needs the admin</span>` : ''}`; };
      $$('input', el).forEach(i => i.addEventListener('input', show)); show(); setTimeout(() => $('#dp', el).focus(), 50);
      $('#ok', el).addEventListener('click', () => { const { codes, norm, dp } = read();
        if (!codes.length) return; if (!(dp > 0)) return $('#dv', el).innerHTML = '<span class="warn">Type the combo price.</span>';
        if (!isAdmin() && dp < norm * (1 - S.config.maxDisc / 100)) return $('#dv', el).innerHTML = `<span class="warn">More than ${S.config.maxDisc}% off needs the admin.</span>`;
        if (dp > norm * 1.5) return $('#dv', el).innerHTML = '<span class="warn">Combo price is far above the normal price.</span>';
        close({ codes, total: dp / 100 }); });
    }
  });
  if (r) { c.deals = (c.deals || []).concat([r]); if (c.final !== '') c.final = ''; saveCart(); renderCart(); }
}
async function roundModal() {
  const c = S.cart, t = priced(), base = t.beforeRound / 100, opts = [];
  [10, 50, 100].forEach(m => { const v = Math.floor(base / m) * m; if (v > 0 && v < base && !opts.includes(v)) opts.push(v); });
  const r = await modal(`<h2 style="margin-top:0">Round off</h2><p class="mute small" style="margin-top:0">Bill is ${money(base)}. Type what the customer pays; the difference is shared across the items automatically.</p>
    <div class="chips">${opts.map(v => `<button data-v="${v}">${money(v)}</button>`).join('')}</div>
    <label>Customer pays (₹)</label><input id="fv" inputmode="decimal" value="${esc(c.final || '')}"><div id="fe"></div>
    <div class="row" style="margin-top:12px"><button class="btn ghost grow" data-close="null">Cancel</button><button class="btn pri grow" id="ok">Set amount</button></div>`, {
    onMount: (el, close) => {
      $$('.chips button', el).forEach(b => b.addEventListener('click', () => { $('#fv', el).value = b.dataset.v; }));
      $('#ok', el).addEventListener('click', () => { const v = Number($('#fv', el).value), e = m => $('#fe', el).innerHTML = `<div class="err">${m}</div>`;
        if (!(v > 0)) return e('Type the amount.');
        const listP = t.L.reduce((a, x) => a + (x.l.x ? x.amtP : x.listP), 0);
        if (!isAdmin() && P(v) < listP * (1 - S.config.maxDisc / 100)) return e(`More than ${S.config.maxDisc}% off needs the admin.`);
        close({ v }); });
      setTimeout(() => $('#fv', el).focus(), 50);
    }
  });
  if (r) { c.final = r.v === base ? '' : r.v; saveCart(); renderCart(); }
}
/** Payment QR with the amount filled in. Works with GPay, PhonePe, Paytm and any UPI app. */
async function qrModal(amountP) {
  const cfg = S.config;
  if (!cfg.upiId) return toast(isAdmin() ? 'Add the shop UPI ID in Admin › Settings first.' : 'Ask the admin to add the shop UPI ID.', 'bad');
  try { await loadScript('vendor/qrcode.js'); } catch (e) { return toast('Could not load the QR maker. Check the internet.', 'bad'); }
  const amt = (amountP / 100).toFixed(2);
  const uri = `upi://pay?pa=${cfg.upiId}&pn=${encodeURIComponent(cfg.upiName || cfg.shop)}&am=${amt}&cu=INR&tn=${encodeURIComponent((cfg.shop || 'Metro Nexora') + ' bill')}`;
  const q = qrcode(0, 'M'); q.addData(uri); q.make();
  await modal(`<div style="text-align:center"><h2 style="margin:0 0 4px">Scan to pay</h2><div class="mute small">${esc(cfg.upiName || cfg.shop)} · ${esc(cfg.upiId)}</div>
    <div class="qrbox">${q.createSvgTag({ cellSize: 6, margin: 2, scalable: true, alt: 'UPI payment QR for ' + amt })}</div>
    <div class="total mono" style="font-size:30px">₹${Number(amt).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</div>
    <p class="mute small">Customer scans with GPay, PhonePe or Paytm; the amount fills itself. Check the money has arrived on the shop phone before saving.</p></div>
    <button class="btn ok block" data-close="ok">Done</button>`);
}
async function saveBill() {
  const c = S.cart, t = priced(), parts = payParts();
  if (!c.lines.length) return toast('Add at least one item.', 'bad');
  if (!parts.length) return toast('Choose how the customer paid.', 'bad');
  if (c.split && parts.some(x => !(x.p > 0))) return toast('Type the amount for each payment. The last line fills itself and must be above 0.', 'bad');
  if (parts.some(x => x.mode === 'Credit') && c.customer.trim().length < 2) return toast('Credit bill needs the customer name.', 'bad');
  if (t.over.length) return toast('Discount is more than ' + S.config.maxDisc + '% on ' + t.over.map(x => x.l.code).join(', ') + '. Ask the admin.', 'bad');
  const ph = normPhone(c.phone); if (ph === null) return toast('WhatsApp number should be a 10-digit mobile number.', 'bad');
  const adv = v11();
  if (!adv && (c.split || (c.deals || []).length || c.final)) return toast('Split / combo needs the server update (Code.gs 1.1).', 'bad');
  const payload = () => ({ clientId: c.cid, type: c.type, mode: parts[0].mode, customer: c.customer.trim(), phone: ph, force: c.force,
    payments: adv ? parts.map(x => ({ mode: x.mode, amt: x.p / 100 })) : undefined,
    deals: adv && (c.deals || []).length ? c.deals.map(d => ({ codes: d.codes, total: d.total })) : undefined,
    finalTotal: adv && c.final !== '' && c.final != null ? Number(c.final) : undefined,
    lines: c.lines.map(l => ({ code: l.code, qty: l.qty, price: l.rate !== l.list ? l.rate : undefined, reason: l.reason })) });
  try {
    let r = await call('bill_create', payload());
    while (r.confirm) {
      const msgs = r.confirm.map(x => `<li>${esc(x.msg)}</li>`).join('');
      const yes = await askYes('Please check', `<ul style="padding-left:18px;margin:0">${msgs}</ul>`, 'Yes, save anyway');
      if (!yes) return;
      r.confirm.forEach(x => c.force[x.key] = true); saveCart();
      r = await call('bill_create', payload());
    }
    if (ph && !r.phone) r.phone = ph;
    billSaved(r);
  } catch (e) {
    if (e.code === 'NET') toast('Not sure it saved. Press Save again. It will not bill twice.', 'bad'); else fail(e);
  }
}
async function billSaved(b) {
  b.lines.forEach(l => { const p = prodMap()[l.code.toUpperCase()]; if (p && !p.x && S.stock.s?.[l.code] != null && !b.replay) S.stock.s[l.code] += (b.type === 'Return' ? l.qty : -l.qty); });
  S.cart = newCart(); saveCart(); S.customers = []; S.billStep = 'items'; if ($('#scanCard')) setStep('items'); else renderCart();
  beep();
  // Send the bill to the customer's WhatsApp straight away. Browsers allow this right after the Save tap;
  // if one blocks it, the receipt shows a big WhatsApp button instead.
  if (b.phone && !b.replay) { try { b._wa = await sendBillPdf(b, b.phone); } catch (e) { b._wa = 'blocked'; } }
  await showBill(b, true);
  const q = $('#q'); if (q && matchMedia('(pointer:fine)').matches) q.focus();
}

/* ------------------------------ receipt ------------------------------ */
const payText = b => (b.payments && b.payments.length > 1) ? b.payments.map(x => `${x.mode} ${money(x.amt)}`).join(' + ') : (b.payments?.[0]?.mode || b.mode);
const billUrl = b => b.key ? `${SITE}bill.html?b=${encodeURIComponent(b.billNo)}&k=${encodeURIComponent(b.key)}` : '';
function receiptHtml(b) {
  const w = (b.shop?.width || 80) === 58 ? 'w58' : 'w80';
  return `<div class="rc ${w}"><h3>${esc(b.shop?.name || 'Metro Nexora')}</h3><div style="text-align:center">GSTIN ${esc(b.shop?.gstin || '')}</div><hr>
  <div>Bill: ${esc(b.billNo)}${b.voided ? ' (VOID)' : ''}<br>${esc(b.date)} ${esc(b.time || '')}${b.customer ? '<br>' + esc(b.customer) : ''}${b.type !== 'Sale' ? '<br><b>' + esc(b.type.toUpperCase()) + '</b>' : ''}</div><hr>
  ${b.lines.map(l => `<div>${esc(l.name)}</div><div class="l"><span>${l.qty} x ${Number(l.rate).toFixed(2)}</span><span>${Number(l.amt).toFixed(2)}</span></div>`).join('')}
  <hr><div class="l"><b>TOTAL</b><b>${Number(b.total).toFixed(2)}</b></div>${b.saved > 0 ? `<div>You saved ${Number(b.saved).toFixed(2)}</div>` : ''}
  <div>Paid: ${(b.payments && b.payments.length > 1) ? b.payments.map(x => `${esc(x.mode)} ${Number(x.amt).toFixed(2)}`).join('<br>&nbsp;&nbsp;') : esc(payText(b))}<br>GST included: ${Number(b.gstIncluded || 0).toFixed(2)}</div><hr><div style="text-align:center">Thank you. Visit again.</div></div>`;
}
/* ------------------------------ INVOICE (80 mm, logo, GST) -> PDF / print / WhatsApp ------------------------------
 * Drawn on a canvas at the thermal-printer width (80 mm roll = 576 dots), twice the resolution so it is
 * sharp on phones. The same picture becomes the PDF sent on WhatsApp and the print-out. */
const C_ = window.MN_CONFIG || {};
let logoImg = null;
function loadLogo() { return logoImg || (logoImg = new Promise(res => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = SITE + 'img/logo-sm.png'; })); }
const rup = n => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function inWords(n) {
  const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const t = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = x => x < 20 ? a[x] : t[Math.floor(x / 10)] + (x % 10 ? ' ' + a[x % 10] : '');
  const three = x => (x >= 100 ? a[Math.floor(x / 100)] + ' Hundred' + (x % 100 ? ' ' : '') : '') + (x % 100 ? two(x % 100) : '');
  const w = x => { if (!x) return 'Zero'; let out = []; const cr = Math.floor(x / 1e7); x %= 1e7; const la = Math.floor(x / 1e5); x %= 1e5; const th = Math.floor(x / 1000); x %= 1000;
    if (cr) out.push(w(cr) + ' Crore'); if (la) out.push(two(la) + ' Lakh'); if (th) out.push(two(th) + ' Thousand'); if (x) out.push(three(x)); return out.join(' '); };
  const r = Math.floor(Math.abs(n)), p = Math.round((Math.abs(n) - r) * 100);
  return 'Rupees ' + w(r) + (p ? ' and ' + two(p) + ' Paise' : '') + ' Only';
}
async function invoiceCanvas(b) {
  const K = 2, W = 576 * K, M = 22 * K, cw = W - 2 * M, logo = await loadLogo();
  const cv = document.createElement('canvas'), g = cv.getContext('2d');
  const font = (sz, wt = 400) => `${wt} ${sz * K}px Inter, "Segoe UI", Roboto, Arial, sans-serif`;
  const ops = []; let y = M;   // two passes: measure, then draw
  const pm = prodMap();
  const text = (t, x, sz, wt, align = 'left', color = '#000') => ops.push(() => { g.font = font(sz, wt); g.fillStyle = color; g.textAlign = align; g.fillText(t, x, y); });
  const wrap = (t, maxW, sz, wt) => { g.font = font(sz, wt); const words = String(t).split(/\s+/), lines = []; let cur = ''; words.forEach(w => { const tr = cur ? cur + ' ' + w : w; if (g.measureText(tr).width > maxW && cur) { lines.push(cur); cur = w; } else cur = tr; }); if (cur) lines.push(cur); return lines; };
  const line = (dash, th = 1) => { const yy = y; ops.push(() => { g.strokeStyle = '#000'; g.lineWidth = th * K; g.setLineDash(dash ? [6 * K, 4 * K] : []); g.beginPath(); g.moveTo(M, yy); g.lineTo(W - M, yy); g.stroke(); g.setLineDash([]); }); };
  const gap = h => { y += h * K; };
  const row = (l, r, sz, wt, color) => { gap(sz + 4); const yy = y; ops.push(() => { g.font = font(sz, wt); g.fillStyle = color || '#000'; g.textAlign = 'left'; g.fillText(l, M, yy); g.textAlign = 'right'; g.fillText(r, W - M, yy); }); };
  const center = (t, sz, wt, color) => { wrap(t, cw, sz, wt).forEach(l => { gap(sz + 5); const yy = y; ops.push(() => { g.font = font(sz, wt); g.fillStyle = color || '#000'; g.textAlign = 'center'; g.fillText(l, W / 2, yy); }); }); };
  // header
  if (logo) { const lw = cw * 0.78, lh = lw * logo.height / logo.width, yy = y; ops.push(() => g.drawImage(logo, (W - lw) / 2, yy, lw, lh)); gap(lh / K + 4); }
  else center(b.shop?.name || 'METRO NEXORA', 26, 800);
  center('IMPORT • DISTRIBUTE • DELIVER', 12, 700, '#1b2a5a');
  gap(4);
  if (C_.ADDRESS) center(C_.ADDRESS, 13, 400);
  center([C_.WHATSAPP ? 'Ph / WhatsApp: +' + String(C_.WHATSAPP).replace(/^91/, '91 ') : '', 'www.metronexora.com'].filter(Boolean).join('  ·  '), 12, 400);
  if (b.shop?.gstin) center('GSTIN: ' + b.shop.gstin, 13, 700);
  gap(8); line(false, 2); gap(4);
  center(b.type === 'Return' ? 'CREDIT NOTE (RETURN)' : b.type === 'Exchange' ? 'TAX INVOICE (EXCHANGE)' : 'TAX INVOICE', 18, 800);
  gap(10); line(true);
  const when = (b.date || '') + (b.time ? '  ' + String(b.time).slice(0, 5) : '');
  row('Bill No: ' + b.billNo, when, 14, 600);
  if (b.customer || b.phone) row('Customer: ' + (b.customer || '-').slice(0, 28), b.phone ? '+' + String(b.phone).replace(/\D/g, '').replace(/^(\d{2})(\d{5})(\d{5})$/, '$1 $2 $3') : '', 13, 400);
  if (b.by) row('Billed by: ' + b.by, '', 12, 400, '#333');
  gap(6); line(true);
  // items
  const cQ = W - M - cw * 0.47, cR = W - M - cw * 0.22;
  gap(18); { const yy = y; ops.push(() => { g.font = font(13, 700); g.fillStyle = '#000'; g.textAlign = 'left'; g.fillText('Item', M, yy); g.textAlign = 'right'; g.fillText('Qty', cQ, yy); g.fillText('Rate', cR, yy); g.fillText('Amount', W - M, yy); }); }
  gap(6); line(true);
  let qty = 0; const rates = {};
  b.lines.forEach((l, i) => {
    const p = pm[String(l.code).toUpperCase()] || {}, nm = (l.name && l.name !== l.code ? l.name : p.n) || l.code;
    wrap((i + 1) + '. ' + nm, cw, 14, 600).forEach(t => { gap(19); const yy = y; ops.push(() => { g.font = font(14, 600); g.fillStyle = '#000'; g.textAlign = 'left'; g.fillText(t, M, yy); }); });
    const gr = Number(l.g ?? p.g ?? 0), sub = [l.code, p.hs ? 'HSN ' + p.hs : '', 'GST ' + gr + '%'].filter(Boolean).join(' · ');
    gap(18); { const yy = y, q = l.qty, r = Number(l.rate), am = Number(l.amt); ops.push(() => { g.font = font(12, 400); g.fillStyle = '#444'; g.textAlign = 'left'; g.fillText(sub, M + 12 * K, yy); g.font = font(13, 400); g.fillStyle = '#000'; g.textAlign = 'right'; g.fillText(String(q), cQ, yy); g.fillText(r.toFixed(2), cR, yy); g.font = font(13, 700); g.fillText(am.toFixed(2), W - M, yy); }); }
    qty += Number(l.qty) || 0;
    const ga = Number(l.amt) * gr / (100 + gr), k = String(gr); rates[k] = rates[k] || { r: gr, tax: 0, gst: 0 }; rates[k].gst += ga; rates[k].tax += Number(l.amt) - ga;
    gap(4);
  });
  gap(6); line(true);
  row('Items: ' + b.lines.length + '   Qty: ' + qty, '', 13, 400);
  gap(4); row('TOTAL', rup(b.total), 22, 800); gap(6);
  if (b.saved > 0) row('You saved', rup(b.saved), 13, 600, '#0a7a4f');
  center(inWords(b.total), 12, 400, '#333');
  gap(6); line(true);
  // GST summary
  gap(16); { const yy = y, c1 = M + cw * 0.18, c2 = M + cw * 0.48, c3 = M + cw * 0.74; ops.push(() => { g.font = font(12, 700); g.fillStyle = '#000'; g.textAlign = 'left'; g.fillText('GST %', M, yy); g.textAlign = 'right'; g.fillText('Taxable', c2, yy); g.fillText('CGST', c3, yy); g.fillText('SGST', W - M, yy); }); }
  Object.values(rates).sort((x, z) => x.r - z.r).forEach(v => { gap(17); const yy = y, c2 = M + cw * 0.48, c3 = M + cw * 0.74; ops.push(() => { g.font = font(12, 400); g.fillStyle = '#000'; g.textAlign = 'left'; g.fillText(v.r + '%', M, yy); g.textAlign = 'right'; g.fillText(v.tax.toFixed(2), c2, yy); g.fillText((v.gst / 2).toFixed(2), c3, yy); g.fillText((v.gst / 2).toFixed(2), W - M, yy); }); });
  gap(4); row('GST included in total', rup(b.gstIncluded || Object.values(rates).reduce((a2, v) => a2 + v.gst, 0)), 12, 600);
  gap(6); line(true);
  const pays = b.payments && b.payments.length ? b.payments : [{ mode: b.mode, amt: b.total }];
  gap(2); pays.forEach(x => row('Paid by ' + x.mode, rup(x.amt), 14, 600));
  gap(8); line(false, 2); gap(8);
  center('Thank you for shopping with us!', 15, 700);
  center('Global products for a better India', 12, 400, '#333');
  center('This is a computer generated invoice.', 10, 400, '#666');
  gap(14);
  cv.width = W; cv.height = Math.ceil(y);
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, cv.height); g.textBaseline = 'alphabetic';
  y = 0; ops.forEach(f => f());   // ops captured their own y
  if (b.voided) { g.save(); g.translate(W / 2, cv.height / 2); g.rotate(-0.5); g.font = font(90, 800); g.fillStyle = 'rgba(200,0,0,.25)'; g.textAlign = 'center'; g.fillText('CANCELLED', 0, 0); g.restore(); }
  return cv;
}
async function invoicePdf(b) {
  const cv = await invoiceCanvas(b);
  await loadScript('vendor/jspdf.umd.min.js');
  const wmm = 80, hmm = wmm * cv.height / cv.width;
  const doc = new window.jspdf.jsPDF({ unit: 'mm', format: [wmm, Math.max(hmm, 60)], orientation: 'portrait', compress: true });
  doc.addImage(cv.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, wmm, hmm);
  doc.setProperties({ title: 'Metro Nexora bill ' + b.billNo, author: 'Metro Nexora' });
  const blob = doc.output('blob'), name = 'MetroNexora_' + b.billNo + '.pdf';
  return { blob, name, cv, b64: () => doc.output('datauristring').split(',')[1] };
}
/** Send the PDF bill. Android app: opens the customer's WhatsApp chat with the PDF attached.
 *  Phone browser: share sheet (pick WhatsApp). Computer: downloads the PDF and opens the chat. */
async function sendBillPdf(b, phone) {
  const ph = phone ? String(phone).replace(/\D/g, '').replace(/^(\d{10})$/, '91$1') : '';
  const pdf = await invoicePdf(b), caption = `${b.shop?.name || 'Metro Nexora'} bill ${b.billNo} · ${rup(b.total)}. Thank you for shopping with us!`;
  if (window.MNNative?.sharePdf) {
    const r = window.MNNative.sharePdf(pdf.b64(), pdf.name, ph, caption); if (r === 'ok') return 'app';
    if (ph) { location.href = `https://wa.me/${ph}?text=${encodeURIComponent(caption)}`; return 'text'; }   // phones older than Android 10
  }
  const file = new File([pdf.blob], pdf.name, { type: 'application/pdf' });
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: pdf.name, text: caption }); return 'share'; } catch (e) { if (e.name === 'AbortError') return 'cancel'; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(pdf.blob); a.download = pdf.name; document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  if (ph) window.open(`https://wa.me/${ph}?text=${encodeURIComponent(caption + ' (PDF attached)')}`, '_blank');
  return 'download';
}
async function printBill(b) {
  try {
    if (window.MNNative?.sharePdf) { const pdf = await invoicePdf(b); if (window.MNNative.sharePdf(pdf.b64(), pdf.name, '', 'print') === 'ok') return; }
    const cv = await invoiceCanvas(b);
    $('#printArea').innerHTML = `<img src="${cv.toDataURL('image/png')}" style="width:72mm;display:block;margin:0 auto">`;
    setTimeout(() => window.print(), 80);
  } catch (e) { fail(e); }
}
async function showBill(b, fresh) {
  const wa = `<button class="btn ${b.phone && (b._wa === 'blocked' || !fresh) ? 'ok' : 'ghost'} grow" data-close="wa">${b._wa && b._wa !== 'blocked' ? 'WhatsApp PDF again' : 'Send PDF on WhatsApp'}</button>`;
  const act = await modal(`<div class="row" style="justify-content:space-between"><h2 style="margin:0">${fresh ? 'Bill saved' : 'Bill'} ${b.voided ? '<span class="pill void">VOID</span>' : ''}</h2><span class="pill ${b.type === 'Return' ? 'void' : 'ok'}">${esc(b.type)}</span></div>
    <div class="mute small">${esc(b.billNo)} · ${esc(b.date)} ${esc(b.time || '')}${b.customer ? ' · ' + esc(b.customer) : ''}${b.by ? ' · by ' + esc(b.by) : ''}${b.replay ? ' · (already saved earlier)' : ''}</div>
    ${b._wa === 'app' || b._wa === 'share' ? '<div class="note">WhatsApp opened with the PDF bill. Press <b>Send</b> there.</div>' : b._wa === 'download' ? '<div class="note">PDF bill downloaded. Attach it in the WhatsApp chat that opened.</div>' : b._wa === 'blocked' ? '<div class="note">Tap <b>Send PDF on WhatsApp</b> to send the bill.</div>' : ''}
    <table style="margin-top:8px">${b.lines.map(l => `<tr><td>${esc(l.name)}<div class="mute small">${l.qty} × ${money(l.rate)}${l.note ? ' · ' + esc(l.note) : ''}</div></td><td class="right mono">${money(l.amt)}</td></tr>`).join('')}</table>
    <div class="row" style="justify-content:space-between;margin:10px 0 2px"><b>Total</b><b class="total mono" style="font-size:22px">${money(b.total)}</b></div>
    <div class="mute small" style="margin-bottom:10px">Paid: ${esc(payText(b))}${b.saved > 0 ? ` · customer saved ${money(b.saved)}` : ''}</div>
    <div class="row wrap"><button class="btn ghost grow" data-close="print">Print</button><button class="btn ghost grow" data-close="pdf">PDF</button>${wa}</div>
    ${isAdmin() ? `<div class="row" style="margin-top:8px">${!b.voided ? '<button class="btn ghost grow" data-close="void" style="color:var(--red)">Cancel bill</button>' : ''}${S.config.version >= '1.4' ? '<button class="btn bad grow" data-close="del">Delete bill</button>' : ''}</div>` : ''}
    <div class="row" style="margin-top:8px"><button class="btn ok grow" data-close="done">${fresh ? 'New bill' : 'Close'}</button></div>`);
  if (act === 'print') { await printBill(b); return showBill(b, fresh); }
  if (act === 'pdf') { try { await sendBillPdf(b, ''); } catch (e) { fail(e); } return showBill(b, fresh); }
  if (act === 'void') return voidFlow(b);
  if (act === 'del') return deleteFlow(b);
  if (act === 'wa') {
    let ph = b.phone;
    if (!ph) ph = await modal(`<h2 style="margin-top:0">Send PDF bill on WhatsApp</h2><label>Customer WhatsApp number</label><input id="wp" inputmode="tel" placeholder="10-digit mobile"><div id="we"></div><div class="row" style="margin-top:12px"><button class="btn ghost grow" data-close="null">Cancel</button><button class="btn ok grow" id="ok">Send PDF</button></div>`, {
      onMount: (el, close) => $('#ok', el).addEventListener('click', () => { const p = normPhone($('#wp', el).value); if (!p) return $('#we', el).innerHTML = '<div class="err">Enter a 10-digit mobile number.</div>'; close(p); })
    });
    if (ph) { b.phone = ph; try { b._wa = await sendBillPdf(b, ph); } catch (e) { fail(e); } }
    return showBill(b, fresh);
  }
}
async function voidFlow(b) {
  const r = await modal(`<h2 style="margin-top:0">Cancel ${esc(b.billNo)}</h2><p class="mute">The bill stays on record marked CANCELLED, and money and stock are reversed. To remove a test bill completely, use <b>Delete bill</b> instead.</p><label>Reason</label><input id="vr" placeholder="e.g. wrong item scanned"><div id="ve"></div><div class="row" style="margin-top:14px"><button class="btn ghost grow" data-close="null">Cancel</button><button class="btn bad grow" id="vo">Cancel bill</button></div>`, {
    onMount: (el, close) => $('#vo', el).addEventListener('click', async e => {
      const reason = $('#vr', el).value.trim(); if (reason.length < 4) return $('#ve', el).innerHTML = '<div class="err">Write the reason.</div>';
      e.target.disabled = true;
      try { await call('bill_void', { billNo: b.billNo, reason }); close('ok'); } catch (err) { $('#ve', el).innerHTML = `<div class="err">${esc(err.message)}</div>`; e.target.disabled = false; }
    })
  });
  if (r === 'ok') { toast('Bill cancelled.', 'ok'); refreshStock(); if (S.tab === 'bills') screenBills(); }
}

async function deleteFlow(b) {
  const r = await modal(`<h2 style="margin-top:0">Delete ${esc(b.billNo)}?</h2><p>This removes the bill <b>completely</b> from the records (use it for test or wrong bills). Stock goes back. The delete itself is written in the Audit log with your name.</p>
    <label>Reason</label><input id="dr" placeholder="e.g. test bill"><label>Type the bill number to confirm</label><input id="dc" placeholder="${esc(b.billNo)}" autocapitalize="characters"><div id="de"></div>
    <div class="row" style="margin-top:14px"><button class="btn ghost grow" data-close="null">Keep it</button><button class="btn bad grow" id="dg">Delete for ever</button></div>`, {
    onMount: (el, close) => $('#dg', el).addEventListener('click', async e => {
      const reason = $('#dr', el).value.trim(), conf = $('#dc', el).value.trim().toUpperCase();
      if (reason.length < 3) return $('#de', el).innerHTML = '<div class="err">Write the reason.</div>';
      if (conf !== b.billNo) return $('#de', el).innerHTML = '<div class="err">Type the bill number exactly.</div>';
      e.target.disabled = true;
      try { await call('bill_delete', { billNo: b.billNo, reason, confirm: conf }); close('ok'); } catch (err) { $('#de', el).innerHTML = `<div class="err">${esc(err.message)}</div>`; e.target.disabled = false; }
    })
  });
  if (r === 'ok') { toast('Bill deleted.', 'ok'); refreshStock(); if (S.tab === 'bills') screenBills(); }
}

/* ------------------------------ camera ------------------------------ */
let camStream = null, camStop = null;
function stopCamera() { try { camStop?.(); } catch { } camStop = null; camStream?.getTracks().forEach(t => t.stop()); camStream = null; }
async function cameraModal(title, hint, onCode) {
  if (!navigator.mediaDevices?.getUserMedia) { toast('Camera is not available here. Use the scanner gun or type the code.', 'bad'); return null; }
  const done = modal(`<h2 style="margin-top:0">${esc(title)}</h2><video id="cam" playsinline muted autoplay></video><div id="camStatus" class="mute" style="margin:8px 0">${esc(hint)}</div><button class="btn ok block" data-close="done">Done</button>`, {
    cancel: false,
    onMount: async (el, close) => {
      try {
        camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        const v = $('#cam', el); v.srcObject = camStream; await v.play();
        let last = '', lastT = 0;
        const hit = raw => { const c = String(raw).trim(), now = Date.now(); if (!c || (c === last && now - lastT < 1600)) return; last = c; lastT = now; onCode(c, close); };
        if ('BarcodeDetector' in window) {
          const det = new BarcodeDetector({ formats: ['code_128', 'code_39', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'itf', 'qr_code'] }); let run = true;
          camStop = () => { run = false; };
          (async function loop() { while (run) { try { const r = await det.detect(v); if (r[0]) hit(r[0].rawValue); } catch { } await new Promise(r => setTimeout(r, 200)); } })();
        } else {
          await new Promise((res, rej) => { const s2 = document.createElement('script'); s2.src = 'https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js'; s2.onload = res; s2.onerror = () => rej(new Error('Could not load the scanner. Check the internet.')); document.head.append(s2); });
          const rd = new ZXing.BrowserMultiFormatReader(); camStop = () => rd.reset();
          rd.decodeFromVideoElement(v, r => { if (r) hit(r.getText()); });
        }
      } catch (e) { $('#camStatus', el).innerHTML = `<div class="err">${esc(e.name === 'NotAllowedError' ? 'Camera is off for this app. Allow the camera in phone Settings › Apps › MN Shop (or the browser) › Permissions.' : e.message || 'Camera failed.')}</div>`; }
    }
  });
  const r = await done; stopCamera(); return r;
}
/** Bill screen: every scan adds one item. */
async function openCamera() {
  const added = [];
  await cameraModal('Scan items', 'Point at the barcode. Each scan adds one.', raw => {
    const p = findCode(raw);
    if (!p) { toast('"' + raw.slice(0, 20) + '" is not in the product list. Add it in Items › Scan.', 'bad'); return; }
    addToCart(p, true); beep(); added.push(p.c); const s2 = $('#camStatus'); if (s2) s2.innerHTML = `Added <b>${esc(p.n.slice(0, 40))}</b> · ${added.length} scanned`;
  });
}
/** Scan one barcode and return its text (or null). */
async function scanOnce(title = 'Scan barcode') {
  const r = await cameraModal(title, 'Point at the barcode on the box.', (raw, close) => { beep(); close('code:' + raw); });
  return r && String(r).startsWith('code:') ? String(r).slice(5).trim() : null;
}

/* ------------------------------ ITEMS ------------------------------ */
function screenItems() {
  const nHid = (S.cat?.products || []).filter(p => p.h).length; let onlyHid = false;
  $('#view').innerHTML = `<div class="row"><input id="iq" placeholder="Search items" autocomplete="off" autocapitalize="none"><button class="btn ghost" id="scanIt" style="white-space:nowrap">Scan</button><button class="btn pri" id="newIt" style="white-space:nowrap">+ New</button></div>${isAdmin() && nHid ? `<button class="btn ghost sm" id="hidIt" style="margin-top:8px">Hidden items (${nHid})</button>` : ''}<div class="card list" id="il" style="margin-top:10px"></div>`;
  const draw = () => {
    const q = $('#iq').value, fc = findCode(q);
    const list = onlyHid ? (S.cat?.products || []).filter(p => p.h && (!q.trim() || search(q, 999, true).includes(p)))
      : q.trim() ? (shown(fc) && !q.includes(' ') ? [fc] : search(q, 60)) : (S.cat?.products || []).filter(p => !p.x && !p.h).slice(0, 80);
    $('#il').innerHTML = list.length ? list.map(p => `<div class="it" data-c="${esc(p.c)}">${thumb(p)}<div class="grow"><div class="nm">${esc(p.n)}</div><div class="cd">${esc(p.c)} · ${esc(p.k || '')}${p.rk ? ' · ' + esc(p.rk) : ''} · GST ${p.g}%</div></div><div class="right"><b>${p.p ? money(p.p) : '<span class="warn">no price</span>'}</b><div>${p.h ? '<span class="pill out">Hidden</span>' : stockPill(p)}</div></div></div>`).join('') : '<div class="empty">Nothing found.</div>';
    $$('#il .it').forEach(el => el.addEventListener('click', () => itemModal(prodMap()[el.dataset.c.toUpperCase()])));
  };
  $('#iq').addEventListener('input', draw); $('#newIt').addEventListener('click', () => newItemModal());
  $('#hidIt')?.addEventListener('click', () => { onlyHid = !onlyHid; $('#hidIt').textContent = onlyHid ? 'Back to all items' : `Hidden items (${nHid})`; draw(); }); draw();
  $('#scanIt').addEventListener('click', async () => {
    const code = await scanOnce('Scan a product'); if (!code) return;
    const p = findCode(code);
    if (p) return itemModal(p);
    if (await askYes('New product?', `Barcode <b>${esc(code)}</b> is not in the list yet. Add it as a new product?`, 'Add product')) newItemModal({ barcode: code });
  });
  if (!S.cat) refreshCatalogue().then(draw);
}
async function itemModal(p) {
  if (!p) return;
  const st = stockOf(p.c), ph = photosOf(p), adm = isAdmin() && v11();
  const a = await modal(`<div class="gal">${ph.length ? `<div class="g-strip">${ph.map((u, n) => `<div class="g-slide"><img src="${esc(sized(imgUrl(u), 1600))}" alt="" data-z="${n}"></div>`).join('')}</div>` : '<div class="g-none">No photo yet</div>'}
    ${ph.length > 1 ? `<div class="g-thumbs">${ph.map((u, n) => `<button data-t="${n}" class="${n ? '' : 'on'}"><img src="${esc(sized(imgUrl(u), 200))}" alt=""></button>`).join('')}</div>` : ''}
    ${ph.length ? '<div class="mute small" style="text-align:center;margin-top:4px">Tap the photo for full screen · swipe for more views</div>' : ''}</div>
    ${p.h ? '<div class="note" style="margin-top:10px"><b>Hidden item.</b> Not shown in billing, search, quick add or lists. Old bills and stock are unchanged.</div>' : ''}
    <h2 style="margin:10px 0 2px">${esc(p.n)}</h2><div class="mute">${esc(p.c)} · ${esc(p.k || '')}${p.rk ? ' · rack ' + esc(p.rk) : ''}${p.hs ? ' · HSN ' + esc(p.hs) : ''}</div>
    ${p.d ? `<p class="pdet">${esc(p.d)}</p>` : ''}
    <div class="kpis" style="margin:12px 0"><div class="kpi k4"><small>Price</small><b>${p.p ? money(p.p) : '-'}</b></div><div class="kpi k1"><small>In stock</small><b>${p.x ? '-' : st ?? '?'}</b></div></div>
    <div class="mute small">GST ${p.g}% included in the price${p.x ? '' : ` · reorder at ${p.r}`}</div>
    ${adm ? `<details class="phman"><summary>Photos (${ph.length} of 6)</summary>
      <div class="phgrid">${ph.map((u, n) => `<div class="phc"><img src="${esc(sized(imgUrl(u), 200))}" alt="">${n ? `<button class="btn ghost sm" data-main="${n}">Make main</button>` : '<span class="pill">Main</span>'}<button class="btn ghost sm" data-drop="${n}">Remove</button></div>`).join('')}</div>
      ${ph.length < 6 ? `<div class="row"><label class="btn ghost sm grow" style="text-align:center;margin:0">Take photo<input type="file" accept="image/*" capture="environment" data-addph hidden></label><label class="btn ghost sm grow" style="text-align:center;margin:0">From gallery<input type="file" accept="image/*" data-addph hidden></label></div>` : ''}
      <div class="mute small" style="margin-top:6px">Use photos you took or got from your supplier. Photos are saved in HD (up to 1600 px).</div><div id="phmsg"></div></details>` : ''}
    <div class="row" style="margin-top:14px">${isAdmin() ? '<button class="btn ghost grow" data-close="edit">Edit</button>' : ''}${canBill() && !p.h ? '<button class="btn pri grow" data-close="add">Add to bill</button>' : ''}<button class="btn ghost grow" data-close="null">Close</button></div>
    ${adm && !p.x ? `<div class="row" style="margin-top:8px"><button class="btn ghost grow" data-close="${p.h ? 'unhide' : 'hide'}">${p.h ? 'Unhide item' : 'Hide item'}</button></div>` : ''}`, {
    onMount(el, close) {
      const strip = $('.g-strip', el);
      $$('[data-t]', el).forEach(b => b.onclick = () => strip.scrollTo({ left: strip.clientWidth * +b.dataset.t, behavior: 'smooth' }));
      strip?.addEventListener('scroll', () => { const n = Math.round(strip.scrollLeft / strip.clientWidth); $$('[data-t]', el).forEach(b => b.classList.toggle('on', +b.dataset.t === n)); }, { passive: true });
      $$('[data-z]', el).forEach(img => img.onclick = () => zoomView(ph.map(u => sized(imgUrl(u), 1600)), +img.dataset.z));
      const upd = async (body, label) => {
        $('#phmsg', el).innerHTML = `<div class="note">${esc(label)}...</div>`;
        try { await call('product_update', Object.assign({ code: p.c, reason: 'Photos updated in the app' }, body)); close('photos'); }
        catch (e) { $('#phmsg', el).innerHTML = `<div class="err">${esc(e.message)}</div>`; }
      };
      $$('[data-main]', el).forEach(b => b.onclick = () => upd({ mainPhoto: +b.dataset.main }, 'Saving'));
      $$('[data-drop]', el).forEach(b => b.onclick = async () => { if (await askYes('Remove this photo?', 'The photo file stays in Drive; it is only taken off this product.', 'Remove')) upd({ dropPhoto: +b.dataset.drop }, 'Removing'); });
      $$('[data-addph]', el).forEach(inp => inp.onchange = async () => { const f = inp.files?.[0]; if (!f) return; try { upd({ addPhoto: await shrinkPhoto(f) }, 'Uploading photo'); } catch (e) { toast(e.message, 'bad'); } });
    }
  });
  if (a === 'add') { go('bill'); addToCart(p); }
  else if (a === 'edit') editItemModal(p);
  else if (a === 'hide' || a === 'unhide') hideItemModal(p, a === 'hide');
  else if (a === 'photos') { toast('Photos saved.', 'ok'); await refreshCatalogue(true); itemModal(prodMap()[p.c.toUpperCase()]); }
}
/** Admin: hide a product (for example a duplicate code) or bring it back. Nothing is deleted. */
async function hideItemModal(p, hide) {
  const r = await modal(`<h2 style="margin-top:0">${hide ? 'Hide' : 'Unhide'} ${esc(p.c)}?</h2><div class="mute small">${esc(p.n)}</div>
    <p class="small">${hide ? 'It will not show in billing, search, quick add, the item list, order lists or the shop page. Old bills, stock and price stay as they are. You can unhide it any time in Items › Hidden items.' : 'It will show again in billing, search and lists.'}</p>
    <label>Reason</label><input id="hr" placeholder="${hide ? 'e.g. duplicate of MN080' : 'e.g. back on sale'}">
    <div id="hm"></div><div class="row" style="margin-top:12px"><button class="btn pri grow" data-go>${hide ? 'Hide item' : 'Unhide item'}</button><button class="btn ghost grow" data-close="null">Cancel</button></div>`, {
    onMount(el, close) {
      $('[data-go]', el).onclick = async () => {
        const why = $('#hr', el).value.trim(); if (why.length < 3) { $('#hm', el).innerHTML = '<div class="err">Write the reason.</div>'; return; }
        $('[data-go]', el).disabled = true;
        try { await call('product_hide', { code: p.c, hide, reason: why }); close('ok'); }
        catch (e) { $('[data-go]', el).disabled = false; $('#hm', el).innerHTML = `<div class="err">${esc(e.message)}</div>`; }
      };
    }
  });
  if (r !== 'ok') return;
  toast(p.c + (hide ? ' hidden.' : ' is back.'), 'ok'); await refreshCatalogue(true);
  S.cart.lines = S.cart.lines.filter(l => !prodMap()[l.code.toUpperCase()]?.h); saveCart();
  if (S.tab === 'items') screenItems();
}
/* Full-screen photo: tap to zoom in/out, drag to look around, arrows for other views. */
function zoomView(list, n) {
  const z = document.createElement('div'); z.className = 'zv';
  z.innerHTML = `<div class="zv-scroll"><img alt=""></div><button class="zv-x" aria-label="Close">✕</button>${list.length > 1 ? '<button class="zv-a zv-p" aria-label="Previous">‹</button><button class="zv-a zv-nx" aria-label="Next">›</button>' : ''}<div class="zv-n"></div>`;
  const set = () => { $('img', z).src = list[n]; $('.zv-n', z).textContent = list.length > 1 ? (n + 1) + ' / ' + list.length : 'Tap to zoom'; z.classList.remove('in'); };
  document.body.append(z); set();
  $('.zv-x', z).onclick = () => z.remove();
  $('.zv-p', z)?.addEventListener('click', () => { n = (n - 1 + list.length) % list.length; set(); });
  $('.zv-nx', z)?.addEventListener('click', () => { n = (n + 1) % list.length; set(); });
  const sc = $('.zv-scroll', z);
  $('img', z).onclick = e => { const r = e.target.getBoundingClientRect(), fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height; z.classList.toggle('in'); if (z.classList.contains('in')) requestAnimationFrame(() => { sc.scrollLeft = fx * sc.scrollWidth - sc.clientWidth / 2; sc.scrollTop = fy * sc.scrollHeight - sc.clientHeight / 2; }); };
}
function photoField(p) {
  return `<label>${p ? 'Main photo (more views: open the item › Photos)' : 'Photo'}</label><div class="row photo"><span class="pv">${p?.i ? `<img src="${esc(imgUrl(p.i))}" alt="">` : '<span class="mute small">No photo</span>'}</span>
    <div class="grow"><label class="btn ghost sm block" style="margin:0 0 6px;text-align:center;color:var(--navy)">Take photo<input type="file" accept="image/*" capture="environment" data-ph hidden></label>
    <label class="btn ghost sm block" style="margin:0;text-align:center;color:var(--navy)">Choose from gallery<input type="file" accept="image/*" data-ph hidden></label></div></div>`;
}
function wirePhoto(el) {
  const st = { data: '' };
  $$('[data-ph]', el).forEach(inp => inp.addEventListener('change', async () => {
    const f = inp.files?.[0]; if (!f) return;
    try { st.data = await shrinkPhoto(f); $('.pv', el).innerHTML = `<img src="${st.data}" alt="">`; } catch (e) { toast(e.message, 'bad'); }
  }));
  return st;
}
function fieldsForItem(p) {
  const cfg = S.config, cats = cfg.categories;
  return `<label>Name</label><input id="f_name" value="${esc(p?.n || '')}" maxlength="140">
  <label>Category</label><select id="f_cat">${!p ? '<option value="">Choose</option>' : ''}${cats.map(c => `<option ${p?.k === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}${p && !cats.includes(p.k) ? `<option selected>${esc(p.k)}</option>` : ''}</select>
  <div class="row"><div class="grow"><label>Selling price ₹ (GST included)</label><input id="f_price" inputmode="decimal" value="${p?.p || ''}"></div><div class="grow"><label>GST %</label><select id="f_gst">${cfg.gstRates.map(g => `<option ${(p ? p.g : 18) === g ? 'selected' : ''}>${g}</option>`).join('')}</select></div></div>
  <div class="mute small">Check the supplier bill: many toys carry 5% GST, most other items 18%.</div>
  ${v11() ? `<div class="row"><div class="grow"><label>Rack / column</label><input id="f_rack" value="${esc(p?.rk || '')}" placeholder="e.g. R2C3" maxlength="20"></div><div class="grow"><label>HSN code</label><input id="f_hsn" inputmode="numeric" value="${esc(p?.hs || '')}" placeholder="4-8 digits" maxlength="8"></div></div>
  ${S.config.version >= '1.5' ? `<label>Barcode on the box (optional)</label><div class="row"><input id="f_bar" value="${esc(p?.b || p?.barcode || '')}" placeholder="scan or type" autocapitalize="characters"><button class="btn ghost" type="button" id="f_barScan">Scan</button></div>` : ''}${photoField(p?.c ? p : null)}` : ''}`;
}
function wireBar(el) {
  $('#f_barScan', el)?.addEventListener('click', async () => {
    const c = await scanOnce('Scan the box barcode'); if (!c) return;
    const other = barMap()[c.toUpperCase()];
    if (other) toast('Careful: this barcode is already on ' + other.c + ' - ' + other.n.slice(0, 30), 'bad');
    $('#f_bar', el).value = c;
  });
}
async function newItemModal(pre) {
  let ph;
  const r = await modal(`<h2 style="margin-top:0">New item</h2><div class="mute small">The product code (MN…) is given automatically.</div>${fieldsForItem(pre ? { barcode: pre.barcode, g: 18 } : null)}
    <div class="row"><div class="grow"><label>Opening stock</label><input id="f_open" inputmode="numeric" value="0"></div><div class="grow"><label>Supplier</label><input id="f_sup"></div></div>
    <label>Notes (optional)</label><input id="f_notes"><div id="fe"></div>
    <div class="row" style="margin-top:14px"><button class="btn ghost grow" data-close="null">Cancel</button><button class="btn ok grow" id="fs">Add item</button></div>`, {
    onMount: (el, close) => {
      ph = wirePhoto(el); wireBar(el);
      $('#fs', el).addEventListener('click', async e => {
        const b = e.target, show = m => $('#fe', el).innerHTML = `<div class="err">${esc(m)}</div>`;
        const body = { name: $('#f_name', el).value, category: $('#f_cat', el).value, price: $('#f_price', el).value, gst: $('#f_gst', el).value, opening: $('#f_open', el).value, supplier: $('#f_sup', el).value, notes: $('#f_notes', el).value };
        if ($('#f_rack', el)) { body.rack = $('#f_rack', el).value; body.hsn = $('#f_hsn', el).value; if (ph.data) body.photo = ph.data; }
        if ($('#f_bar', el)?.value.trim()) body.barcode = $('#f_bar', el).value.trim();
        if (body.name.trim().length < 3) return show('Enter the product name.'); if (!body.category) return show('Choose a category.'); if (!(Number(body.price) > 0)) return show('Enter the selling price.');
        b.disabled = true; b.textContent = 'Saving...';
        try {
          let d = await call('product_add', body);
          if (d.confirm) { if (!await askYes('Check', esc(d.confirm[0].msg), 'Add anyway')) { b.disabled = false; b.textContent = 'Add item'; return; } d = await call('product_add', Object.assign(body, { force: { similar: true } })); }
          close(d);
        } catch (err) { show(err.message); b.disabled = false; b.textContent = 'Add item'; }
      });
    }
  });
  if (r) { toast('Added ' + r.code + ' - ' + r.name, 'ok'); await refreshCatalogue(true); refreshStock(); screenItems(); }
}
async function editItemModal(p) {
  const st = stockOf(p.c);
  let ph;
  const r = await modal(`<h2 style="margin-top:0">Edit ${esc(p.c)}</h2>${fieldsForItem(p)}
    ${v11() ? `<label>Details for customers (optional: material, size, age, what is in the box)</label><textarea id="f_det" rows="3" maxlength="600">${esc(p.d || '')}</textarea>` : ''}
    ${v11() && !p.x ? `<label>Counted stock now (optional) · system shows ${st ?? '?'}</label><input id="f_cnt" inputmode="numeric" placeholder="leave empty if not counted">` : ''}
    <label>Reason for this change (required)</label><input id="f_why" placeholder="e.g. supplier price rise, shelf count"><div id="fe"></div>
    <div class="row" style="margin-top:14px"><button class="btn ghost grow" data-close="null">Cancel</button><button class="btn pri grow" id="fs">Save change</button></div>`, {
    onMount: (el, close) => {
      ph = wirePhoto(el); wireBar(el);
      $('#fs', el).addEventListener('click', async e => {
        const b = e.target, show = m => $('#fe', el).innerHTML = `<div class="err">${esc(m)}</div>`;
        const body = { code: p.c, reason: $('#f_why', el).value };
        const n = $('#f_name', el).value, k = $('#f_cat', el).value, pr = Number($('#f_price', el).value), g = Number($('#f_gst', el).value);
        if (n !== p.n) body.name = n; if (k !== p.k) body.category = k; if (pr !== p.p) body.price = pr; if (g !== p.g) body.gst = g;
        if ($('#f_rack', el)) {
          const rk = $('#f_rack', el).value.trim(), hs = $('#f_hsn', el).value.trim();
          if (rk !== (p.rk || '')) body.rack = rk; if (hs !== (p.hs || '')) body.hsn = hs; if (ph.data) body.photo = ph.data;
          const dt = $('#f_det', el)?.value.trim(); if (dt != null && dt !== (p.d || '')) body.details = dt;
          const bc = $('#f_bar', el)?.value.trim().toUpperCase(); if (bc != null && bc !== (p.b || '')) body.barcode = bc;
          const cnt = $('#f_cnt', el)?.value.trim(); if (cnt) { if (!/^\d+$/.test(cnt)) return show('Counted stock must be a whole number.'); if (+cnt !== st) body.count = +cnt; }
        }
        if (body.reason.trim().length < 3) return show('Write the reason.'); if (Object.keys(body).length < 3) return show('Nothing was changed.');
        b.disabled = true; b.textContent = 'Saving...';
        try { close(await call('product_update', body)); } catch (err) { show(err.message); b.disabled = false; b.textContent = 'Save change'; }
      });
    }
  });
  if (r) { toast('Saved. Change is recorded.', 'ok'); await refreshCatalogue(true); refreshStock(); screenItems(); }
}

/* ------------------------------ BILLS ------------------------------ */
let billsDate = '';
async function screenBills() {
  $('#view').innerHTML = `<div class="row"><input id="bq" placeholder="Find bill e.g. MN261218-004" autocapitalize="characters" autocomplete="off"><button class="btn pri" id="bf">Find</button></div>${isAdmin() ? `<div class="row" style="margin-top:10px;align-items:center"><b class="grow">Bills on</b><input type="date" id="bd" value="${esc(billsDate || todayStr())}" max="${todayStr()}" style="max-width:180px"></div>` : `<h2>Today's bills</h2>`}<div id="bl" class="card" style="margin-top:10px"><div class="empty">Loading...</div></div>`;
  $('#bd')?.addEventListener('change', e => { billsDate = e.target.value; screenBills(); });
  const find = async () => { const v = $('#bq').value.trim().toUpperCase(); if (!v) return; try { showBill(await call('bill_get', { billNo: v }), false); } catch (e) { fail(e); } };
  $('#bf').addEventListener('click', find); $('#bq').addEventListener('keydown', e => e.key === 'Enter' && find());
  try {
    const list = await call('bills_today', isAdmin() && billsDate ? { date: billsDate } : {}); if (S.tab !== 'bills') return;
    $('#bl').innerHTML = list.length ? `<div class="list">${list.map((b, i) => `<div class="it" data-i="${i}"><div class="grow"><div class="nm">${esc(b.billNo)} ${b.voided ? '<span class="pill void">CANCELLED</span>' : ''} ${b.type !== 'Sale' ? `<span class="pill">${esc(b.type)}</span>` : ''}</div><div class="cd">${esc(b.mode)}${b.customer ? ' · ' + esc(b.customer) : ''}${b.by ? ' · ' + esc(b.by) : ''} · ${b.lines.length} item${b.lines.length > 1 ? 's' : ''}</div></div><b class="mono" style="${b.voided ? 'text-decoration:line-through' : ''}">${money(b.total)}</b></div>`).join('')}</div>` : `<div class="empty">No bills ${billsDate && billsDate !== todayStr() ? 'on this date' : 'yet today'}.</div>`;
    $$('#bl .it').forEach(el => el.addEventListener('click', async () => { try { showBill(await call('bill_get', { billNo: list[+el.dataset.i].billNo }), false); } catch (e) { fail(e); } }));
  } catch (e) { $('#bl').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

/* ------------------------------ HOME / TODAY ------------------------------ */
async function screenHome() {
  $('#view').innerHTML = '<div class="empty">Loading...</div>';
  try {
    if (S.user.role === 'staff') {
      return go('day');
    }
    const h = await call('home'); if (S.tab !== 'home') return;
    if (h.money === false) { $('#view').innerHTML = stockHtml(h) + pinCard(); return wirePin(); }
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

/* ------------------------------ DAY (open, cash in/out, close) ------------------------------ */
function stockHtml(h) {
  return `<h2>Need to order (${h.lowCount})</h2><div class="card">${h.low.length ? h.low.map(l => `<div class="row" style="justify-content:space-between;padding:5px 0"><span class="grow">${esc(l.name.slice(0, 60))}<div class="mute small">${esc(l.code)}</div></span><span class="pill ${l.status === 'Out' ? 'out' : 'low'}">${l.stock} left</span></div>`).join('') : '<div class="empty">Stock looks fine.</div>'}</div>
  ${h.top?.length ? `<h2>Best sellers this month</h2><div class="card">${h.top.map(t => `<div class="row" style="justify-content:space-between;padding:5px 0"><span class="grow">${esc(t.name)}<div class="mute small">${esc(t.code)}</div></span><b>${t.qty} sold</b></div>`).join('')}</div>` : ''}`;
}
function dayBanner() {
  const v = $('#view'); if (!v || !S.day || S.day.opened || S.day.status !== 'Open' || $('#dayBan')) return;
  v.insertAdjacentHTML('afterbegin', `<div class="note" id="dayBan" style="display:flex;gap:10px;align-items:center;justify-content:space-between"><span>☀️ <b>Start the day:</b> count the cash in the drawer.</span><button class="btn pri sm" id="dayGo">Open day</button></div>`);
  $('#dayGo').onclick = () => go('day');
}
async function screenDay() {
  $('#view').innerHTML = '<div class="empty">Loading...</div>';
  if (!(S.config.version >= '1.3')) { $('#view').innerHTML = '<div class="note">Update the server to version 1.3 for the day book.</div>'; return; }
  try {
    const [d, me, h] = await Promise.all([call('day_status'), call('my_today').catch(() => null), isAdmin() ? call('home').catch(() => null) : null]);
    if (S.tab !== 'day') return;
    S.day = d.day; const day = d.day || {}, open = day.status === 'Open';
    const when = (by, at) => by ? `${esc(by)} at ${esc(String(at).slice(11, 16))}` : '';
    $('#view').innerHTML = `<h1>Today · ${esc(day.date || '')}</h1>
    <div class="card"><div class="row" style="justify-content:space-between"><b>Day</b><span class="pill ${open ? 'ok' : 'deal'}">${esc(open ? 'Open' : day.status || '-')}</span></div>
      <div class="mute small" style="margin-top:4px">${day.opened ? 'Opening cash counted by ' + when(day.openedBy, day.openedAt) : open ? 'Opening cash not counted yet.' : ''}${!open && day.closedBy ? '<br>Closed by ' + when(day.closedBy, day.closedAt) : ''}</div>
      ${me ? `<div class="mute small" style="margin-top:4px">Your bills today: <b>${me.bills}</b></div>` : ''}</div>
    ${open && (!day.opened || isAdmin()) ? `<h2>${day.opened ? 'Correct the opening count' : '1. Open the day'}</h2><div class="card"><label>Count all the cash in the drawer now (₹)</label><div class="row"><input id="oc" inputmode="decimal" placeholder="e.g. 1500"><button class="btn pri" id="ob">${day.opened ? 'Save' : 'Open day'}</button></div><div class="mute small">Count notes and coins carefully. This starts today's cash book.</div></div>` : ''}
    ${open ? `<h2>${day.opened ? '' : '2. '}Cash in / out during the day</h2><div class="card">
      <div class="seg" id="mk"><button data-k="out" class="on">Cash taken out</button><button data-k="in">Cash added</button></div>
      <div class="row" style="margin-top:8px"><input id="ma" inputmode="decimal" placeholder="₹ amount" style="max-width:120px"><input id="mr" placeholder="What for? e.g. tea, courier, change"></div>
      <button class="btn ghost block" id="mb" style="margin-top:8px">Save</button>
      ${d.moves.length ? `<div class="list" style="margin-top:10px">${d.moves.map(m => `<div class="row" style="justify-content:space-between;padding:4px 0"><span class="grow">${esc(m.reason)}<div class="mute small">${esc(m.time)} · ${esc(m.by)}</div></span><b class="mono ${m.kind === 'Out' ? 'warn' : ''}">${m.kind === 'Out' ? '−' : '+'}${money(m.amt)}</b></div>`).join('')}</div>` : '<div class="mute small" style="margin-top:6px">Nothing yet. Record every rupee that leaves or enters the drawer, so the day closes right.</div>'}</div>` : ''}
    ${open || isAdmin() ? `<h2>${open ? (day.opened ? '' : '3. ') + 'Close the day' : 'Correct the closing count'}</h2><div class="card"><label>At closing time, count all the cash in the drawer (₹)</label><div class="row"><input id="cc" inputmode="decimal" placeholder="Counted cash"><button class="btn ok" id="cb">${open ? 'Close day' : 'Save'}</button></div>
      <input id="cn" placeholder="Note (optional)" style="margin-top:8px"><div class="mute small" style="margin-top:6px">Just type what you count. The app works out the rest and sends the day report to the owner.</div></div>` : '<div class="note">Day closed. Thank you! 🙏</div>'}
    ${h && h.low ? stockHtml(h) : ''}${pinCard()}`;
    wirePin();
    let kind = 'out';
    $$('#mk button').forEach(b => b.onclick = () => { kind = b.dataset.k; $$('#mk button').forEach(x => x.classList.toggle('on', x === b)); });
    const run = (btn, fn) => btn && (btn.onclick = busyBtn(btn, async () => { try { await fn(); screenDay(); } catch (e) { fail(e); } }));
    run($('#ob'), async () => { await call('day_open', { cash: $('#oc').value }); toast('Day opened. Have a good day!', 'ok'); });
    run($('#mb'), async () => { await call('cash_move', { kind, amt: $('#ma').value, reason: $('#mr').value }); toast('Saved.', 'ok'); });
    run($('#cb'), async () => { const v = $('#cc').value.trim(); if (!v) throw new Error('Type the cash you counted.'); if (!await askYes('Close the day?', `Counted cash: <b>${money(v)}</b>. ${open ? 'After closing, only the admin can correct it.' : ''}`, open ? 'Close day' : 'Save')) return; await call('day_close', { cash: v, note: $('#cn').value }); toast('Day closed. Report sent to the owner.', 'ok'); });
  } catch (e) { $('#view').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

/* ------------------------------ OWNER (money reports) ------------------------------ */
let ownerDate = '', ownerView = 'day';
const todayStr = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const shiftDate = (d, n) => new Date(new Date(d + 'T12:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);
const diffHtml = v => v == null ? '<span class="mute">not counted</span>' : Math.abs(v) < 0.5 ? '<b class="ok-t">✓ matches</b>' : v < 0 ? `<b class="bad-t">${money(-v)} short</b>` : `<b class="warn">${money(v)} extra</b>`;
async function screenOwner() {
  ownerDate = ownerDate || todayStr();
  $('#view').innerHTML = `<div class="seg" id="ov"><button data-v="day" class="${ownerView === 'day' ? 'on' : ''}">Day</button><button data-v="month" class="${ownerView === 'month' ? 'on' : ''}">Month</button>${S.config.version >= '1.5' ? `<button data-v="stock" class="${ownerView === 'stock' ? 'on' : ''}">Stock</button>` : ''}</div><div id="ob" style="margin-top:10px"><div class="empty">Loading...</div></div>`;
  $$('#ov button').forEach(b => b.onclick = () => { ownerView = b.dataset.v; screenOwner(); });
  try { ownerView === 'day' ? await ownerDayView() : ownerView === 'stock' ? await ownerStockView() : await ownerMonthView(); } catch (e) { $('#ob').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
const modeIcon = m => /cash/i.test(m) ? '💵' : /upi|gpay|phonepe|paytm/i.test(m) ? '📱' : /card/i.test(m) ? '💳' : /credit/i.test(m) ? '📒' : '•';
async function ownerDayView() {
  const d = await call('owner_day', { date: ownerDate }); if (S.tab !== 'owner' || ownerView !== 'day') return;
  const t = d.totals, b = d.book;
  $('#ob').innerHTML = `<div class="row" style="align-items:center"><button class="btn ghost sm" id="dp">‹</button><input type="date" id="dd" value="${esc(d.date)}" max="${todayStr()}" class="grow"><button class="btn ghost sm" id="dn" ${d.date >= todayStr() ? 'disabled' : ''}>›</button></div>
  <div class="kpis" style="margin-top:10px"><div class="kpi k1"><small>Net sales</small><b>${money(t.net)}</b></div><div class="kpi k2"><small>Bills</small><b>${t.bills}</b></div><div class="kpi k3"><small>GST included</small><b>${money(t.gst)}</b></div><div class="kpi k4"><small>Returns</small><b>${money(t.returns)}</b></div></div>
  ${t.voids ? `<div class="note">${t.voids} bill${t.voids > 1 ? 's' : ''} voided (not counted): ${d.voidList.map(esc).join(', ')}</div>` : ''}
  <h2>By payment</h2><div class="card">${d.modes.length ? d.modes.map(m => `<div class="row" style="justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--line)"><span>${modeIcon(m.mode)} ${esc(m.mode)}${m.refunds ? `<div class="mute small">sales ${money(m.sales)} · refunds ${money(m.refunds)}</div>` : ''}</span><b class="mono">${money(m.net)}</b></div>`).join('') + `<div class="row" style="justify-content:space-between;padding:6px 0"><b>Total</b><b class="mono">${money(t.net)}</b></div>` : '<div class="empty">No sales.</div>'}</div>
  <h2>Cash drawer</h2><div class="card">${b ? `<table class="small">
    <tr><td>Opening cash${b.openCount != null && Math.abs(b.openDiff) >= 0.5 ? ` <span class="mute">(carried ${money(b.carried)}, counted ${diffHtml(b.openDiff)})</span>` : b.openCount == null ? ' <span class="mute">(carried, not counted)</span>' : ''}</td><td class="right mono">${money(b.openCount ?? b.carried)}</td></tr>
    <tr><td>+ Cash sales</td><td class="right mono">${money(d.cashSales)}</td></tr>${d.cashRefunds ? `<tr><td>− Cash refunds</td><td class="right mono">${money(d.cashRefunds)}</td></tr>` : ''}
    <tr><td>+ Cash added</td><td class="right mono">${money(d.cashIn)}</td></tr><tr><td>− Cash taken out</td><td class="right mono">${money(d.cashOut)}</td></tr>
    <tr><th>Should be in the drawer</th><th class="right mono">${money(b.expected)}</th></tr><tr><td>Counted at closing</td><td class="right mono">${b.counted != null ? money(b.counted) : '-'}</td></tr>
    <tr><td>Difference</td><td class="right">${diffHtml(b.diff)}</td></tr></table>
    <div class="mute small" style="margin-top:6px">${esc(b.status)}${b.openedBy ? ' · opened by ' + esc(b.openedBy) + ' ' + esc(String(b.openedAt).slice(11, 16)) : ''}${b.closedBy ? ' · closed by ' + esc(b.closedBy) + ' ' + esc(String(b.closedAt).slice(11, 16)) : ''}${b.note ? ' · ' + esc(b.note) : ''}</div>` : '<div class="empty">No day book for this date.</div>'}
    ${d.moves.length ? `<div style="margin-top:10px"><b class="small">Cash in / out</b>${d.moves.map(m => `<div class="row small" style="justify-content:space-between;padding:3px 0"><span>${esc(m.reason)} <span class="mute">· ${esc(m.by)} ${esc(m.time.slice(11, 16))}</span></span><span class="mono">${/out/i.test(m.kind) ? '−' : '+'}${money(m.amt)}</span></div>`).join('')}</div>` : ''}</div>
  <h2>GST</h2><div class="card">${d.gst.length ? `<table class="small"><tr><th>Rate</th><th class="right">Taxable</th><th class="right">GST</th><th class="right">Total</th></tr>${d.gst.map(g => `<tr><td>${g.rate}%</td><td class="right mono">${money(g.taxable)}</td><td class="right mono">${money(g.gst)}</td><td class="right mono">${money(g.total)}</td></tr>`).join('')}<tr><th>All</th><th class="right mono">${money(t.taxable)}</th><th class="right mono">${money(t.gst)}</th><th class="right mono">${money(t.net)}</th></tr></table><div class="mute small" style="margin-top:4px">Prices include GST. CGST and SGST are half each.</div>` : '<div class="empty">No sales.</div>'}</div>
  ${d.staff.length ? `<h2>By staff</h2><div class="card">${d.staff.map(x => `<div class="row" style="justify-content:space-between;padding:4px 0"><span>${esc(x.user)} <span class="mute small">· ${x.bills} bills</span></span><b class="mono">${money(x.net)}</b></div>`).join('')}</div>` : ''}
  ${d.top.length ? `<h2>Top items</h2><div class="card">${d.top.map(x => `<div class="row small" style="justify-content:space-between;padding:3px 0"><span class="grow">${esc(x.name.slice(0, 50))} <span class="mute">× ${x.qty}</span></span><span class="mono">${money(x.amt)}</span></div>`).join('')}</div>` : ''}
  <div class="mute small" style="margin:10px 0">Updated ${esc(String(d.asOf).slice(11, 16))}. Voided bills are left out.</div>`;
  $('#dd').onchange = e => { if (e.target.value) { ownerDate = e.target.value; screenOwner(); } };
  $('#dp').onclick = () => { ownerDate = shiftDate(ownerDate, -1); screenOwner(); };
  $('#dn').onclick = () => { ownerDate = shiftDate(ownerDate, 1); screenOwner(); };
}
async function ownerStockView() {
  const a = await call('owner_stock'); if (S.tab !== 'owner' || ownerView !== 'stock') return;
  const bySup = {}; a.toOrder.forEach(x => (bySup[x.sup || 'No supplier'] = bySup[x.sup || 'No supplier'] || []).push(x));
  $('#ob').innerHTML = `<div class="kpis"><div class="kpi k2"><small>No price</small><b>${a.noPrice.length}</b></div><div class="kpi k1"><small>To order</small><b>${a.toOrder.length}</b></div><div class="kpi k4"><small>Out of stock</small><b>${a.outOfStock}</b></div></div>
    <button class="btn pri block" id="sme" style="margin-top:10px">✉️ Email this list to me</button>
    <div class="mute small" style="margin-top:4px">The same list is added to the day report email every evening.</div>
    ${a.noPrice.length ? `<h2>No selling price (cannot be billed)</h2><div class="card">${a.noPrice.map(x => `<div class="it" data-c="${esc(x.c)}"><div class="grow"><div class="nm">${esc(x.n)}</div><div class="cd">${esc(x.c)}${x.s ? ' · ' + esc(x.s) : ''}</div></div><span class="pill out">set price</span></div>`).join('')}</div>` : ''}
    <h2>To order</h2>${a.toOrder.length ? Object.keys(bySup).sort().map(sp => `<div class="card"><b>${esc(sp)}</b>${bySup[sp].map(x => `<div class="it" data-c="${esc(x.c)}"><div class="grow"><div class="nm">${esc(x.n)}</div><div class="cd">${esc(x.c)} · reorder at ${x.reorder}</div></div><span class="pill ${x.stock <= 0 ? 'out' : 'low'}">${x.stock} left</span></div>`).join('')}</div>`).join('') : '<div class="card"><div class="empty">Nothing to order. 👍</div></div>'}`;
  $$('#ob .it').forEach(el => el.addEventListener('click', () => { const p = prodMap()[el.dataset.c.toUpperCase()]; p ? editItemModal(p) : toast('Pull to refresh the list.'); }));
  $('#sme').onclick = busyBtn($('#sme'), async () => { try { const r = await call('owner_stock_mail'); toast('Sent to ' + r.sent, 'ok'); } catch (e) { fail(e); } });
}
/** Owner: read a sales sheet (date, product code, amount, mode) and add the bills on their real dates. */
async function salesImportFlow(file) {
  await loadScript('vendor/xlsx.mini.min.js');
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true }), rows = [];
  wb.SheetNames.forEach(sn => {
    const a = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: '', raw: true });
    let cols = null;
    a.forEach((r, i) => {
      const low = r.map(v => String(v).trim().toLowerCase());
      if (low.some(v => /^date/.test(v)) && low.some(v => /product|code/.test(v))) { cols = { d: low.findIndex(v => /^date/.test(v)), c: low.findIndex(v => /product|code/.test(v)), a: low.findIndex(v => /amount|price/.test(v)), m: low.findIndex(v => /^mode/.test(v)), q: low.findIndex(v => /^qty|quantity/.test(v)) }; return; }
      if (!cols) return;
      const dv = r[cols.d], code = String(r[cols.c] ?? '').trim(), amt = Number(r[cols.a]);
      if (!code || !(amt > 0) || /^total|^cash$|^g ?pay$/i.test(code)) return;
      const d = dv instanceof Date ? new Date(dv.getTime() - dv.getTimezoneOffset() * 6e4).toISOString().slice(0, 10) : /^\d{4}-\d{2}-\d{2}/.test(String(dv)) ? String(dv).slice(0, 10) : '';
      rows.push({ date: d, code, amt, mode: cols.m >= 0 ? r[cols.m] : '', qty: cols.q >= 0 ? r[cols.q] : '', ref: sn.replace(/\s+/g, '') + '-r' + (i + 1) });
    });
  });
  if (!rows.length) return toast('No sales rows found. The sheet needs columns DATE, PRODUCT NO (or CODE), AMOUNT and MODE.', 'bad');
  const src = file.name.replace(/\.[^.]+$/, '').slice(0, 40), d = await call('sales_import', { rows, source: src, dry: true });
  const days = Object.keys(d.byDay).sort();
  const ok = await modal(`<h2 style="margin-top:0">Add paper sales</h2><p>${d.toAdd} sale(s) to add, total <b>${money(d.total)}</b>${d.already ? `, ${d.already} already added before (skipped)` : ''}.</p>
    ${days.length ? `<table class="small">${days.map(x => `<tr><td>${esc(x)}</td><td class="right">${d.byDay[x]} sale(s)</td></tr>`).join('')}</table>` : ''}
    ${d.skipped.length ? `<details><summary>${d.skipped.length} row(s) skipped</summary>${d.skipped.map(x => `<div class="small">${esc(x.code || '')} ${esc(x.why)}</div>`).join('')}</details>` : ''}
    <p class="mute small">Each row becomes one bill on its own date (numbers MNyymmdd-501…). The same file can never be added twice.</p>
    <div class="row"><button class="btn ghost grow" data-close="null">Cancel</button><button class="btn ok grow" data-close="go" ${d.toAdd ? '' : 'disabled'}>Add ${d.toAdd} sale(s)</button></div>`);
  if (ok !== 'go') return;
  const r = await call('sales_import', { rows, source: src });
  toast(`Added ${r.toAdd} sale(s), ${money(r.total)}.`, 'ok'); refreshStock();
}
let ownerMonth = '';
async function ownerMonthView() {
  ownerMonth = ownerMonth || todayStr().slice(0, 7);
  const last = new Date(Date.UTC(+ownerMonth.slice(0, 4), +ownerMonth.slice(5, 7), 0)).toISOString().slice(0, 10);
  const to = last > todayStr() ? todayStr() : last, from = ownerMonth + '-01';
  const r = await call('owner_range', { from, to }); if (S.tab !== 'owner' || ownerView !== 'month') return;
  const t = r.totals;
  $('#ob').innerHTML = `<div class="row"><input type="month" id="mm" value="${esc(ownerMonth)}" max="${todayStr().slice(0, 7)}" class="grow"><button class="btn ghost" id="me">✉️ Email report</button></div>
  <div class="kpis" style="margin-top:10px"><div class="kpi k1"><small>Net sales</small><b>${money(t.net)}</b></div><div class="kpi k2"><small>Bills</small><b>${t.bills}</b></div><div class="kpi k3"><small>GST included</small><b>${money(t.gst)}</b></div><div class="kpi k4"><small>Cash short / extra</small><b>${Math.abs(t.diff) < 0.5 ? '₹0' : (t.diff < 0 ? '−' : '+') + money(Math.abs(t.diff))}</b></div></div>
  <h2>By payment</h2><div class="card">${r.modes.map(m => `<div class="row" style="justify-content:space-between;padding:5px 0"><span>${modeIcon(m.mode)} ${esc(m.mode)}</span><b class="mono">${money(m.net)}</b></div>`).join('') || '<div class="empty">No sales.</div>'}</div>
  <h2>GST for the month</h2><div class="card">${r.gst.length ? `<table class="small"><tr><th>Rate</th><th class="right">Taxable</th><th class="right">CGST</th><th class="right">SGST</th><th class="right">Total</th></tr>${r.gst.map(g => `<tr><td>${g.rate}%</td><td class="right mono">${money(g.taxable)}</td><td class="right mono">${money(g.gst / 2)}</td><td class="right mono">${money(g.gst / 2)}</td><td class="right mono">${money(g.total)}</td></tr>`).join('')}<tr><th>All</th><th class="right mono">${money(t.taxable)}</th><th class="right mono">${money(t.gst / 2)}</th><th class="right mono">${money(t.gst / 2)}</th><th class="right mono">${money(t.net)}</th></tr></table><div class="mute small" style="margin-top:4px">For your GST return. Check with your accountant before filing.</div>` : '<div class="empty">No sales.</div>'}</div>
  <h2>Day by day</h2><div class="card" style="overflow-x:auto"><table class="small"><tr><th>Date</th><th class="right">Net</th><th class="right">Bills</th><th>Cash drawer</th></tr>${r.days.map(d => `<tr data-d="${esc(d.date)}" style="cursor:pointer"><td>${esc(d.date.slice(5))}</td><td class="right mono">${money(d.net)}</td><td class="right">${d.bills}</td><td>${d.status === 'Auto-closed' ? '<span class="mute">not counted</span>' : diffHtml(d.diff)}</td></tr>`).join('')}</table><div class="mute small" style="margin-top:4px">Tap a day for details.</div></div>`;
  $('#mm').onchange = e => { if (e.target.value) { ownerMonth = e.target.value; screenOwner(); } };
  $$('tr[data-d]').forEach(tr => tr.onclick = () => { ownerDate = tr.dataset.d; ownerView = 'day'; screenOwner(); });
  $('#me').onclick = busyBtn($('#me'), async () => { try { const x = await call('owner_mail', { from, to }); toast('Report sent to ' + x.sent, 'ok'); } catch (e) { fail(e); } });
}

/* ------------------------------ ADMIN ------------------------------ */
let adminTab = 'users';
function screenAdmin() {
  const tabs = [['users', 'Users'], ['products', 'Products'], ['checks', 'Checks'], ['audit', 'Audit'], ['rules', 'Settings']];
  $('#view').innerHTML = `<div class="seg" id="as">${tabs.map(([k, n]) => `<button data-k="${k}" class="${adminTab === k ? 'on' : ''}">${n}</button>`).join('')}</div><div id="ab" style="margin-top:12px"></div>`;
  $$('#as button').forEach(b => b.addEventListener('click', () => { adminTab = b.dataset.k; screenAdmin(); }));
  ({ users: adminUsers, products: adminProducts, checks: adminChecks, audit: adminAudit, rules: adminRules }[adminTab])();
}
/** Reads the supplier Excel list: every sheet that has a "Code" header row. Supplier = sheet name. */
function nextFreeCode() { let m = 0; (S.cat?.products || []).forEach(p => { const x = /^MN(\d+)$/i.exec(p.c); if (x) m = Math.max(m, +x[1]); }); return 'MN' + String(m + 1).padStart(3, '0'); }
async function downloadProducts() {
  await refreshCatalogue(true); await refreshStock();
  await loadScript('vendor/xlsx.mini.min.js');
  const head = ['Code', 'Description', 'Category', 'Selling price', 'GST %', 'Stock now', 'Rack', 'HSN', 'Barcode', 'Supplier'];
  const prods = (S.cat?.products || []).filter(p => !p.x && !p.h).slice().sort((a, b) => (parseInt(a.c.slice(2)) || 0) - (parseInt(b.c.slice(2)) || 0));
  const rows = prods.map(p => [p.c, p.n, p.k || '', p.p || '', p.g, stockOf(p.c) ?? '', p.rk || '', p.hs || '', p.b || '', p.s || '']);
  rows.push([]); rows.push(['', 'NEW ITEMS: type below. Leave Code empty, the app gives ' + nextFreeCode() + ' onwards.']);
  for (let i = 0; i < 30; i++) rows.push(['', '', '', '', 18]);
  const ws = XLSX.utils.aoa_to_sheet([head].concat(rows));
  ws['!cols'] = [{ wch: 9 }, { wch: 55 }, { wch: 18 }, { wch: 12 }, { wch: 7 }, { wch: 10 }, { wch: 9 }, { wch: 10 }, { wch: 16 }, { wch: 18 }];
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Products');
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }), name = 'MetroNexora_products_' + todayStr() + '.xlsx';
  const blob = new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  if (window.MNNative && !window.MNNative.shareFile) { const r = await call('product_list_mail'); toast('Product list emailed to ' + r.sent + '. Open it in Excel.', 'ok'); return; }
  if (window.MNNative?.shareFile) { const b64 = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(',')[1]); fr.readAsDataURL(blob); }); if (window.MNNative.shareFile(b64, name, blob.type) === 'ok') return; }
  const f = new File([blob], name, { type: blob.type });
  if (/Android|iPhone|iPad/i.test(navigator.userAgent) && navigator.canShare?.({ files: [f] })) { try { await navigator.share({ files: [f], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  toast('Downloaded ' + name, 'ok');
}
/** Same item? Compares the words of two names (model numbers count). */
function sameItem(a, b) {
  const w = x => new Set(String(x).toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter(t => t.length >= 2 || /\d/.test(t)));
  const A = w(a), B = w(b); if (!A.size || !B.size) return true;
  let k = 0; A.forEach(t => { if (B.has(t)) k++; });
  return k / Math.min(A.size, B.size) >= 0.34;
}
/** A code in the file that the app already uses for a different product gets the next free MN number,
 *  so nothing is overwritten. The same product under a new code is reported as a possible repeat. */
function fixClashes(rows) {
  const pm = prodMap(), used = new Set(Object.keys(pm)), moved = [], repeats = [];
  rows.forEach(r => { if (r.c) used.add(r.c.toUpperCase().replace(/\s+/g, '')); });
  let top = 0; used.forEach(c => { const m = /^MN(\d+)$/.exec(c); if (m) top = Math.max(top, +m[1]); });
  const byName = {}; Object.values(pm).forEach(p => { byName[p.n.toLowerCase().replace(/\s+/g, ' ').trim()] = p; });
  rows.forEach(r => {
    const k = String(r.c || '').toUpperCase().replace(/\s+/g, ''), p = pm[k];
    if (p && r.n && !sameItem(p.n, r.n)) { top++; const nc = 'MN' + String(top).padStart(3, '0'); moved.push({ from: k, to: nc, file: r.n, app: p.n }); r.c = nc; return; }
    if (!p && r.n) { const q = byName[r.n.toLowerCase().replace(/\s+/g, ' ').trim()]; if (q) repeats.push({ c: k || '(no code)', n: r.n, same: q.c }); }
  });
  return { moved, repeats };
}
function parseBook(wb) {
  const out = [];
  wb.SheetNames.forEach(name => {
    const a = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: true });
    let h = -1; for (let r = 0; r < Math.min(8, a.length); r++) if (a[r].some(v => String(v).trim().toLowerCase() === 'code')) { h = r; break; }
    if (h < 0) return;
    const hd = a[h].map(v => String(v).trim().toLowerCase()), col = (...ks) => hd.findIndex(x => ks.some(k => x.startsWith(k)));
    const ci = col('code'), di = col('description', 'product', 'item', 'name'), si = col('stock'), pi = col('selling', 'price', 'rate'), ri = col('rack'), hi = col('hsn'), bi = col('barcode', 'ean'), ui = col('supplier'), gi = col('gst');
    if (ci < 0 || pi < 0) return;
    for (let r = h + 1; r < a.length; r++) {
      const row = a[r], c = String(row[ci] ?? '').trim(), nm = di >= 0 ? String(row[di] ?? '').split('\n')[0].replace(/\s+/g, ' ').trim() : '';
      if (!c && !nm) continue;
      if (!c && /^(note|new items|leave)/i.test(nm)) continue;
      out.push({ c, n: nm, p: Number(String(row[pi]).replace(/[₹,\s]/g, '')) || 0, stk: si >= 0 && row[si] !== '' && row[si] != null ? Number(row[si]) : '', rk: ri >= 0 ? String(row[ri]).trim() : '', hs: hi >= 0 ? String(row[hi]).trim() : '', bc: bi >= 0 ? String(row[bi] ?? '').trim() : '', g: gi >= 0 && String(row[gi] ?? '').trim() !== '' ? String(row[gi]).replace('%', '').trim() : '', sup: ui >= 0 && String(row[ui] ?? '').trim() ? String(row[ui]).trim() : name.trim().replace(/\s*\(\d+\)$/, '') });
    }
  });
  // The same code can appear on two sheets (e.g. "JSS" and a copy "JSS (2)"): merge them, filling blanks from the other copy.
  const by = new Map();
  out.forEach((r, i) => {
    const k = r.c ? r.c.toUpperCase().replace(/\s+/g, '') : '#new' + i, o = by.get(k);
    if (!o) { by.set(k, r); return; }
    if (!o.p && r.p) o.p = r.p; if (o.g === '' && r.g !== '') o.g = r.g; if (o.stk === '' && r.stk !== '') o.stk = r.stk; if (!o.n && r.n) o.n = r.n; if (!o.rk && r.rk) o.rk = r.rk; if (!o.hs && r.hs) o.hs = r.hs;
  });
  return [...by.values()];
}
async function adminProducts() {
  const box = $('#ab');
  if (!v11()) { box.innerHTML = '<div class="note">Update the server (Code.gs version 1.1) to use the list import.</div>'; return; }
  box.innerHTML = `<div class="card"><h2 style="margin-top:0">1. Download the product list</h2>
    <p class="mute small">All products with code, description, category, price, GST, stock now, rack, HSN, barcode and supplier, as an Excel file. Change prices or details in it, and <b>type new products at the bottom with the Code left empty</b>: they get the next codes automatically (${esc(nextFreeCode())} onwards).</p>
    <button class="btn ghost block" id="xdl">⬇ Download product list (Excel)</button></div>
    <div class="card"><h2 style="margin-top:0">2. Upload the list (or a supplier list)</h2>
    <p class="mute small">Choose the product list file (.xlsx). Every sheet with a <b>Code</b> column is read: code, description, stock, selling price, rack, HSN. You see a preview first; nothing changes until you press Apply. Products not in the file are left alone. Nothing is deleted.</p>
    <label class="btn pri block" style="text-align:center;color:#fff;margin:0">Choose Excel file<input type="file" id="xf" accept=".xlsx,.xls,.csv" hidden></label></div><div id="xp"></div>
    <div class="note">Day-to-day changes (one price, a new photo, a shelf count) are quicker in <b>Items › tap the item › Edit</b>.</div>`;
  let rows = null, clash = { moved: [], repeats: [] };
  $('#xdl').addEventListener('click', busyBtn($('#xdl'), async () => { try { await downloadProducts(); } catch (e) { fail(e); } }));
  const preview = async () => {
    const out = $('#xp'); out.innerHTML = '<div class="empty">Comparing with the product list...</div>';
    try {
      const d = await call('product_import', { rows, dry: true, names: $('#xn')?.checked, dupNames: $('#xdn')?.checked });
      const tbl = (head, body) => `<div style="overflow-x:auto"><table class="small"><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr>${body}</table></div>`;
      const f = v => v === '' || v == null ? '-' : esc(v);
      out.innerHTML = `<div class="card"><h2 style="margin-top:0">Preview</h2>
        <div class="kpis"><div class="kpi k4"><small>Changes</small><b>${d.changes}</b></div><div class="kpi k1"><small>New items</small><b>${d.adds}</b></div><div class="kpi k3"><small>Stock differs</small><b>${d.counts}</b></div><div class="kpi k2"><small>Skipped</small><b>${d.skipped.length}</b></div></div>
        ${clash.moved.length ? `<div class="note"><b>${clash.moved.length} code(s) in the file are already used in the app for a different product.</b> They are added with the next free numbers instead, so nothing is overwritten:${tbl(['File code', 'In the file', 'Already in the app', 'New code'], clash.moved.map(m => `<tr><td>${esc(m.from)}</td><td>${esc(m.file.slice(0, 34))}</td><td>${esc(m.app.slice(0, 34))}</td><td><b>${esc(m.to)}</b></td></tr>`).join(''))}</div>` : ''}
        ${clash.repeats.length ? `<div class="note"><b>Possible repeats:</b> ${clash.repeats.map(x => `${esc(x.c)} "${esc(x.n.slice(0, 30))}" has the same name as ${esc(x.same)}`).join('; ')}.</div>` : ''}
        ${d.changes ? `<details open><summary><b>Price, rack, HSN, photo changes (${d.changes})</b></summary>${tbl(['Code', 'Item', 'What changes'], d.changeList.map(c => `<tr><td>${esc(c.c)}</td><td>${esc(c.n.slice(0, 40))}</td><td>${Object.keys(c.ch).map(k => `${k}: ${f(c.ch[k][0])} → <b>${f(c.ch[k][1])}</b>`).join('<br>')}</td></tr>`).join(''))}</details>` : ''}
        ${d.adds ? `<details open><summary><b>New items (${d.adds})</b> · category is a best guess, fix it later in Items</summary>${d.noPrice ? `<div class="note">${d.noPrice} new item(s) have no selling price yet. They are added now and listed in Owner › Stock; they can be billed once you set the price in Items › Edit.</div>` : ''}${tbl(['Code', 'Name', 'Price', 'GST', 'Stock', 'Category'], d.addList.map(x => `<tr><td>${esc(x.c)}</td><td>${esc(x.n.slice(0, 40))}</td><td>${x.p > 0 ? money(x.p) : '<span class="warn">no price</span>'}</td><td>${x.g != null ? x.g + '%' : '18% <span class="mute">(default)</span>'}</td><td>${x.stk}</td><td>${esc(x.k)}</td></tr>`).join(''))}</details>` : ''}
        ${d.counts ? `<details><summary><b>Stock in the file differs from the app (${d.counts})</b></summary>${tbl(['Code', 'Item', 'App', 'File'], d.countList.map(x => `<tr><td>${esc(x.c)}</td><td>${esc(x.n.slice(0, 40))}</td><td>${x.from}</td><td>${x.to}${x.ok ? '' : ' <span class="warn">too low</span>'}</td></tr>`).join(''))}</details>` : ''}
        ${d.skipped.length ? `<details><summary><b>Skipped (${d.skipped.length})</b></summary>${d.skipped.map(x => `<div class="small">${esc(x.c)}: ${esc(x.why)}</div>`).join('')}</details>` : ''}
        <label style="display:flex;gap:8px;align-items:center;color:inherit"><input id="xn" type="checkbox" style="width:auto;min-height:0" ${$('#xn')?.checked ? 'checked' : ''}> Also replace product names with the file's descriptions</label>
        <label style="display:flex;gap:8px;align-items:center;color:inherit"><input id="xdn" type="checkbox" style="width:auto;min-height:0" ${$('#xdn')?.checked ? 'checked' : ''}> Allow new items with the same name as an existing one</label>
        <label style="display:flex;gap:8px;align-items:flex-start;color:inherit"><input id="xs" type="checkbox" style="width:auto;min-height:0;margin-top:3px"> Also set stock to the counts in the file. Only tick this if the file's Stock Qty is a fresh shelf count.</label>
        <button class="btn ok block" id="xa" style="margin-top:12px" ${d.changes + d.adds + d.counts ? '' : 'disabled'}>Apply to the product list</button></div>`;
      $('#xn').addEventListener('change', preview); $('#xdn').addEventListener('change', preview);
      const xa = $('#xa'); xa.addEventListener('click', busyBtn(xa, async () => {
        if (!await askYes('Apply the list?', `${d.changes} change(s), ${d.adds} new item(s)${$('#xs').checked ? `, ${d.counts} stock correction(s)` : ''}. Every change is recorded in the audit with your name.`, 'Apply')) return;
        try {
          const r = await call('product_import', { rows, names: $('#xn').checked, stock: $('#xs').checked, dupNames: $('#xdn').checked });
          toast(`Done: ${r.changes} changed, ${r.adds} added${r.stockApplied ? ', ' + r.stockApplied + ' stock corrected' : ''}.`, 'ok');
          await refreshCatalogue(true); refreshStock(); $('#xp').innerHTML = '<div class="note">Product list updated. Open Items to see the photos and prices.</div>';
        } catch (e) { fail(e); }
      }));
    } catch (e) { out.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  };
  $('#xf').addEventListener('change', async e => {
    const file = e.target.files?.[0]; if (!file) return;
    $('#xp').innerHTML = '<div class="empty">Reading the file...</div>';
    try {
      await loadScript('vendor/xlsx.mini.min.js');
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      rows = parseBook(wb);
      clash = fixClashes(rows);
      if (!rows.length) { $('#xp').innerHTML = '<div class="err">No sheet with a "Code" column and a price column was found.</div>'; return; }
      // photos already on the website (img/p/<code>.jpg) are linked automatically
      let have = new Set(); try { have = new Set(await (await fetch(SITE + 'img/p/index.json', { cache: 'no-cache' })).json()); } catch { }
      rows.forEach(r => { const k = r.c.toUpperCase().replace(/\s+/g, ''); if (have.has(k)) r.ph = 'img/p/' + k + '.jpg'; });
      toast(`Read ${rows.length} rows from ${new Set(rows.map(r => r.sup)).size} sheet(s).`);
      preview();
    } catch (err) { $('#xp').innerHTML = `<div class="err">${esc(err.message || 'Could not read the file.')}</div>`; }
  });
}
const shortTime = v => { if (!v) return 'never'; const d = new Date(v); return isNaN(d) ? String(v).slice(0, 16) : d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };
async function adminUsers() {
  const box = $('#ab'); box.innerHTML = '<div class="empty">Loading...</div>';
  try {
    const u = await call('users_list');
    box.innerHTML = `<button class="btn pri block" id="nu">+ Add a person</button><div class="card" style="margin-top:10px"><div class="list">${u.map(x => `<div class="it" data-u="${esc(x.username)}"><div class="grow"><div class="nm">${esc(x.name)} ${x.locked ? '<span class="pill out">locked</span>' : ''}</div><div class="cd">${esc(x.username)} · last in ${esc(shortTime(x.lastLogin))}</div></div><span class="pill ${x.owner ? 'deal' : x.active ? 'ok' : 'out'}">${x.owner ? '★ owner' : esc(x.role)}${x.active ? '' : ' · off'}</span></div>`).join('')}</div></div>
    <div class="note"><b>staff</b> = bill, add new items, open and close the day. <b>viewer</b> = look only. <b>admin</b> = everything except money reports. <b>owner</b> = everything, plus sales, GST, payments and the cash drawer. Nobody can delete anything.</div>`;
    $('#nu').addEventListener('click', () => userModal()); $$('.it', box).forEach(el => el.addEventListener('click', () => userModal(u.find(x => x.username === el.dataset.u))));
  } catch (e) { box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
async function userModal(u) {
  const edit = !!u;
  if (edit && u.owner) return ownerUserModal(u);
  const r = await modal(`<h2 style="margin-top:0">${edit ? esc(u.name) : 'Add a person'}</h2>
    ${edit ? '' : '<label>Username (small letters, no spaces)</label><input id="un" autocapitalize="none" maxlength="20">'}
    <label>Full name</label><input id="nm" value="${esc(u?.name || '')}" maxlength="40"><label>Role</label><select id="rl">${['staff', 'viewer', 'admin'].map(x => `<option ${u?.role === x ? 'selected' : ''}>${x}</option>`).join('')}</select>
    <label>Email (for 'Forgot PIN' codes${edit ? '' : '. Owner login: the owner\'s email; he sets his own PIN'})</label><input id="em" type="email" value="${esc(u?.email || '')}">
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
async function ownerUserModal(u) {
  if (!isOwner()) { await modal(`<h2 style="margin-top:0">${esc(u.name)} · owner</h2><p>This is the owner login. Only the owner can change it. The owner resets his own PIN with <b>Forgot PIN</b> on the sign-in screen.</p><div class="row"><button class="btn pri grow" data-close="null">OK</button></div>`); return; }
  const r = await modal(`<h2 style="margin-top:0">${esc(u.name)} · owner</h2>
    <label>Full name</label><input id="nm" value="${esc(u.name)}" maxlength="40"><label>Email (day reports and PIN reset codes)</label><input id="em" type="email" value="${esc(u.email || '')}">
    <div class="mute small">To change your PIN use <b>Change my PIN</b> in the menu.</div><div id="ue"></div>
    <div class="row" style="margin-top:14px"><button class="btn ghost grow" data-close="null">Cancel</button><button class="btn ok grow" id="us">Save</button></div>`, {
    onMount: (el, close) => $('#us', el).addEventListener('click', async e => { e.target.disabled = true; try { close(await call('user_update', { username: u.username, name: $('#nm', el).value, email: $('#em', el).value })); } catch (err) { $('#ue', el).innerHTML = `<div class="err">${esc(err.message)}</div>`; e.target.disabled = false; } })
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
    box.innerHTML = `<select id="af">${['', 'BILL', 'VOID', 'PRODUCT_ADD', 'PRODUCT_EDIT', 'PRODUCT_IMPORT', 'SETTINGS', 'PURCHASE_ADD', 'USER_CREATE', 'USER_EDIT', 'LOGIN', 'LOGIN_FAIL', 'DENIED', 'BACKUP'].map(x => `<option value="${x}" ${x === action ? 'selected' : ''}>${x || 'All actions'}</option>`).join('')}</select>
    <div class="card" style="margin-top:10px">${a.length ? a.map(r => `<div style="padding:7px 0;border-bottom:1px solid var(--line)"><div class="row" style="justify-content:space-between"><b class="small">${esc(r.action)} ${esc(r.ref)}</b><span class="mute small">${esc(String(r.time).slice(5, 16))}</span></div><div class="mute small">${esc(r.user)} (${esc(r.role)}) ${esc(String(r.detail).slice(0, 160))}</div></div>`).join('') : '<div class="empty">Nothing yet.</div>'}</div>`;
    $('#af').addEventListener('change', e => adminAudit(e.target.value));
  } catch (e) { box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
async function adminRules() {
  const box = $('#ab'); box.innerHTML = '<div class="empty">Loading...</div>';
  try {
    const t = await call('settings_get');
    box.innerHTML = `${isOwner() && S.config.version >= '1.5' ? `<div class="card"><h2 style="margin-top:0">Add paper / Excel sales</h2><p class="mute small">For days billed on paper or in Excel. Choose the sheet with columns <b>DATE, PRODUCT NO (or CODE), AMOUNT, MODE</b>. You see a preview first, and the same sheet can't be added twice.</p><label class="btn pri block" style="text-align:center;color:#fff;margin:0">Choose sales Excel<input type="file" id="sif" accept=".xlsx,.xls" hidden></label></div>` : ''}${isOwner() && S.config.version >= '1.4' ? `<div class="card" style="border:1.5px solid var(--red)"><h2 style="margin-top:0">Start fresh (clear test data)</h2><p class="mute small">Deletes <b>all bills, payments, cash in/out and the day book</b>, and restarts bill numbers. Products, stock opening, users and the Audit log stay. A full backup copy of the workbook is saved to Drive first. Use this once, before the shop goes live.</p><label>Type <b>DELETE ALL</b> to confirm</label><div class="row"><input id="rz" autocapitalize="characters"><button class="btn bad" id="rzb">Clear test data</button></div></div>` : ''}${v11() ? `<div class="card"><h2 style="margin-top:0">Payment QR (UPI)</h2><p class="mute small">The bill screen shows a QR with the exact amount when GPay / UPI is chosen. Use the shop's UPI ID (from GPay / PhonePe / bank app), like <b>metronexora@okaxis</b>.</p>
      <label>Shop UPI ID</label><input id="ui" value="${esc(t.upiId || '')}" placeholder="name@bank" autocapitalize="none"><label>Name shown on the payment</label><input id="un2" value="${esc(t.upiName || S.config.shop || '')}" maxlength="40">
      <div class="row" style="margin-top:12px"><button class="btn pri grow" id="usv">Save UPI</button><button class="btn ghost grow" id="utest">Test QR ₹1</button></div></div>` : ''}
    <div class="card"><h2 style="margin-top:0">Backup</h2><p class="mute small">A full copy of the workbook is saved to Drive every night at 2 am (last ${t.backupsKeep} kept). Press to make one right now.</p><button class="btn ok block" id="bk">Back up now</button></div>
    <div class="card"><h2 style="margin-top:0">Billing rules</h2><label>Most discount staff can give (%) - also applies to combos and round-off</label><input id="md" inputmode="numeric" value="${t.maxDisc}"><label>Ask to confirm when a bill is above (₹)</label><input id="bb" inputmode="numeric" value="${t.bigBill}"><button class="btn pri block" id="sv" style="margin-top:12px">Save rules</button></div>`;
    const bk = $('#bk'); bk.addEventListener('click', busyBtn(bk, async () => { try { const r = await call('backup_now'); toast('Saved: ' + r.name, 'ok'); } catch (e) { fail(e); } }));
    const sv = $('#sv'); sv.addEventListener('click', busyBtn(sv, async () => { try { await call('settings_set', { maxDisc: $('#md').value, bigBill: $('#bb').value }); S.config.maxDisc = Number($('#md').value); toast('Rules saved.', 'ok'); } catch (e) { fail(e); } }));
    $('#sif')?.addEventListener('change', async e => { const f = e.target.files?.[0]; if (!f) return; try { await salesImportFlow(f); } catch (err) { fail(err); } e.target.value = ''; });
    const rzb = $('#rzb'); rzb?.addEventListener('click', busyBtn(rzb, async () => { const v = $('#rz').value.trim().toUpperCase(); if (v !== 'DELETE ALL') return toast('Type DELETE ALL to confirm.', 'bad'); if (!await askYes('Clear all test data?', 'All bills, payments, cash in/out and the day book will be removed. A backup copy is saved to Drive first. This cannot be undone from the app.', 'Yes, clear everything')) return; try { const r = await call('test_reset', { confirm: v }); S.day = null; toast(`Cleared ${r.cleared} bill lines. Backup: ${r.backup}`, 'ok'); refreshStock(); adminRules(); } catch (e) { fail(e); } }));
    const usv = $('#usv'); usv?.addEventListener('click', busyBtn(usv, async () => { try { const r = await call('settings_set', { upiId: $('#ui').value.trim(), upiName: $('#un2').value.trim() }); S.config.upiId = r.upiId; S.config.upiName = r.upiName || S.config.shop; store.set('mn.sess', { token, user: S.user, config: S.config }); toast('UPI saved. The QR now shows on the bill screen.', 'ok'); } catch (e) { fail(e); } }));
    $('#utest')?.addEventListener('click', () => { if (!S.config.upiId) return toast('Save the UPI ID first.', 'bad'); qrModal(100); });
  } catch (e) { box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

/* ------------------------------ boot ------------------------------ */
$('#userBtn').addEventListener('click', async () => {
  const a = await modal(`<h2 style="margin-top:0">${esc(S.user.name)}</h2><div class="mute">${esc(S.user.username)} · ${esc(S.user.role)}</div><div class="row" style="margin-top:14px;flex-direction:column;align-items:stretch"><button class="btn ghost" data-close="pin">Change my PIN</button>${isInstalled() ? '' : '<button class="btn ghost" data-close="install">📲 Install as phone app</button>'}<button class="btn bad" data-close="out">Sign out</button><button class="btn ghost" data-close="null">Close</button></div>`);
  if (a === 'install') installApp();
  else if (a === 'pin') changePin();
  if (a === 'out') { try { await call('logout'); } catch { } token = null; store.del('mn.sess'); S.user = null; showLogin(''); }
});
const setOnline = () => { $('#offline').hidden = navigator.onLine; };
addEventListener('online', setOnline); addEventListener('offline', setOnline); setOnline();
if (DEMO) $('#demoTag').hidden = false;
if ('serviceWorker' in navigator && !DEMO && location.protocol === 'https:') {
  const hadCtl = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').then(reg => {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => { }); });
  }).catch(() => { });
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadCtl && !reloaded) { reloaded = true; location.reload(); } });   // the bill in progress is saved on the phone
}
const APP_VER = '1.8';
/* Update check: version.json on the website names the newest version. Checked when the app opens,
 * every time it comes back to the front, and every 5 minutes. A newer one reloads the app at once
 * (the bill in progress is kept on the phone), so nobody has to log out or reinstall. */
async function checkVersion(fromTimer) {
  if (DEMO || !navigator.onLine) return;
  try {
    const j = await (await fetch('version.json', { cache: 'no-store' })).json();
    if (!j.v || j.v === APP_VER) return;
    if (fromTimer && ($('#modalRoot').children.length || S.cart.lines.length)) return;   // never in the middle of a bill
    if (Date.now() - Number(store.get('mn.updTry', 0)) < 120000) return;                // no reload loops
    store.set('mn.updTry', Date.now());
    toast('New version ' + j.v + ' found. Updating...', 'ok');
    try { const reg = await navigator.serviceWorker?.getRegistration(); await reg?.update(); } catch { }
    setTimeout(() => location.reload(), 1200);
  } catch { /* offline or blocked: try again later */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkVersion(); });
addEventListener('focus', () => checkVersion());
setInterval(() => { if (document.visibilityState === 'visible') checkVersion(true); }, 300000);
setTimeout(() => checkVersion(), 1500);
const WHATS_NEW = ['Product codes now match the 2 Jan 2027 product list. An unfinished bill saved on this phone was cleared, because it used the old codes. Old bills still show the right items.'];
(async () => {
  const sess = store.get('mn.sess', null), seen = store.get('mn.appver', '');
  if ((seen || sess) && seen !== APP_VER) setTimeout(() => modal(`<h2 style="margin-top:0">✨ App updated to ${APP_VER}</h2><ul style="padding-left:18px;line-height:1.5">${WHATS_NEW.map(x => `<li>${x}</li>`).join('')}</ul><div class="row" style="margin-top:12px"><button class="btn pri grow" data-close="null">OK</button></div>`), 600);
  store.set('mn.appver', APP_VER);
  if (sess && sess.token && !DEMO) {
    token = sess.token;
    await start({ token, user: sess.user, config: sess.config });   // open at once from this phone's saved session
    call('me').then(d => {                                          // then refresh role and settings from the server
      const roleChanged = d.user.role !== S.user.role;
      S.user = d.user; S.config = d.config; store.set('mn.sess', { token, user: d.user, config: d.config });
      if (syncCodes(d.config?.codes)) refreshCatalogue(true);
      $('#userBtn').textContent = S.user.name.split(' ')[0] + ' · ' + S.user.role;
      if (roleChanged) { buildTabs(); go(S.tab); }
    }).catch(() => { /* AUTH already sends the user to sign in */ });
    return;
  }
  showLogin('');
})();
})();
