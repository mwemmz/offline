import * as store from './store.js';
import {
  newDeviceKey, randomId, readCert, unb64u, makeRequest, readRequest,
  makePayment, verifyPayment, importPublicJwk,
} from './protocol.js';
import { initMarket } from './market.js';
import { CATEGORIES, SHOP_ICONS, PRODUCT_ICONS } from './catalog.js';

const $ = (id) => document.getElementById(id);

// Skins from the design spec. Saved per device. The font loads without blocking the page.
const SKINS = ['ember', 'volt', 'honey', 'fresh'];
const THEME_COLOR = { ember: '#141416', volt: '#0f1010', honey: '#ebe9e4', fresh: '#e9f4ee' };
function setSkin(name) {
  document.documentElement.dataset.skin = name;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', THEME_COLOR[name]);
  try { localStorage.setItem('skin', name); } catch {}
}
let savedSkin = 'ember';
try { savedSkin = localStorage.getItem('skin') || 'ember'; } catch {}
setSkin(SKINS.includes(savedSkin) ? savedSkin : 'ember');
$('font').onload = () => { $('font').media = 'all'; };
$('theme').onclick = () => setSkin(SKINS[(SKINS.indexOf(document.documentElement.dataset.skin) + 1) % SKINS.length]);
const kwacha = (n) => `K${(n / 100).toFixed(2)}`;
const toNgwee = (v) => Math.round(Number(v) * 100);
const seconds = () => Math.floor(Date.now() / 1000);

let session = null;      // last /api/me answer, kept for offline use
let pendingRequest;      // merchant request the customer is about to pay
let myRequest;           // request this device is waiting to be paid for
let registering = false;
let syncing = false;
let entries = [];        // statement rows for the activity list
let filter = 'all';
let basket = {};         // product id -> quantity

function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => ($('toast').hidden = true), 4000);
}

function setNet(online) {
  $('net').textContent = online ? 'online' : 'offline';
  $('net').className = `pill ${online ? 'on' : 'off'}`;
}

async function api(path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, body === undefined ? {} : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch {
    setNet(false);
    throw Object.assign(new Error('No connection'), { offline: true });
  }
  setNet(true);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: res.status });
  return data;
}

// Run one read-change-write at a time, even across tabs.
const locked = (fn) => (navigator.locks ? navigator.locks.request('offline-pay', fn) : fn());
const key = (name) => `${name}:${session.user.id}`;

async function saveSession(data) {
  const { cert, ...rest } = data;
  session = rest;
  await store.set('session', session);
  await render();
}

async function refresh() {
  try {
    await saveSession(await api('me'));
  } catch (e) {
    if (e.status === 401) {
      await store.del('session');
      session = null;
      await render();
    }
  }
}

async function render() {
  $('auth').hidden = !!session;
  $('app').hidden = !session;
  if (!session) return;
  const { user } = session;
  const wallet = await store.get(key('wallet'));
  const live = wallet && wallet.cert.expires > seconds();
  $('who').textContent = `${user.name} · ${user.phone}`;
  $('balance').textContent = kwacha(user.balance);
  $('offline').textContent = kwacha(live ? wallet.cert.limit - wallet.spent : 0);
  $('expiry').textContent = live ? '' : 'not loaded';
  $('flag').hidden = !user.flagged;
  $('avatar').textContent = user.name.slice(0, 1).toUpperCase();
  $('hello').textContent = 'Hi,';
  $('title').textContent = user.name;
  $('ring').style.strokeDashoffset = live ? 264 * (1 - (wallet.cert.limit - wallet.spent) / wallet.cert.limit) : 264;
  $('show-last').hidden = !wallet?.last;

  entries = await buildEntries();
  renderActivity();
  renderShop();
  renderMe();
  market?.render();
}

// ---- Statement: server rows plus payments still waiting to sync on this phone
async function buildEntries() {
  const { user, activity } = session;
  const notes = (await store.get(key('notes'))) || {};
  const settled = new Set(activity.map((a) => a.hash));
  const rows = [];
  for (const p of (await store.get(key('inbox'))) || []) {
    if (!settled.has(p.hash)) rows.push({ hash: p.hash, kind: 'received', other: p.from, amount: p.amount, time: p.time, status: p.error ? 'problem' : 'pending', error: p.error, note: notes[p.hash] });
  }
  for (const p of (await store.get(key('outbox'))) || []) {
    if (!settled.has(p.hash)) rows.push({ hash: p.hash, kind: 'sent', other: p.to || 'a merchant', amount: p.amount, time: p.time, status: p.error ? 'problem' : 'pending', error: p.error });
  }
  for (const a of activity) {
    const sent = a.payer_id === user.id;
    rows.push({ hash: a.hash, kind: sent ? 'sent' : 'received', other: sent ? a.merchant : a.payer, amount: a.amount, time: a.created_at, status: a.status, note: notes[a.hash] || a.items });
  }
  return rows.sort((x, y) => (y.time ?? 1e12) - (x.time ?? 1e12));
}

const STATUS = {
  paid: 'Completed', pending: 'Waiting to sync', problem: 'Problem',
  recovered: 'Completed (taken from the sender’s balance)', rejected: 'Rejected, not paid',
};
const counts = (e) => e.status === 'paid' || e.status === 'recovered' || e.status === 'pending';
const when = (t) => (t ? new Date(t * 1000).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : 'Not synced yet');

function renderActivity() {
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime() / 1000;
  const sum = (kind) => entries.filter((e) => e.kind === kind && counts(e) && (e.time ?? Infinity) >= monthStart)
    .reduce((n, e) => n + e.amount, 0);
  $('sum-out').textContent = kwacha(sum('sent'));
  $('sum-in').textContent = kwacha(sum('received'));
  if (filter === 'shop') return renderByShop();
  const shown = entries.filter((e) => filter === 'all' || (filter === 'problem'
    ? ['problem', 'rejected', 'recovered'].includes(e.status) : e.kind === filter));
  $('empty').hidden = shown.length > 0;
  $('list').replaceChildren(...shown.map((e) => {
    const li = document.createElement('li');
    li.tabIndex = 0;
    li.setAttribute('role', 'button');
    const left = document.createElement('span');
    left.append(`${e.kind === 'sent' ? 'To' : 'From'} ${e.other}`, Object.assign(document.createElement('small'), { textContent: when(e.time) }));
    li.append(left, Object.assign(document.createElement('span'), {
      textContent: `${e.kind === 'sent' ? '-' : '+'}${kwacha(e.amount)} · ${e.status === 'paid' ? 'paid' : STATUS[e.status].split(' (')[0].toLowerCase()}`,
    }));
    li.onclick = () => openReceipt(e);
    li.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openReceipt(e); } };
    return li;
  }));
}

// Payments grouped by shop (what I spent where), biggest first.
function renderByShop() {
  const groups = new Map();
  for (const e of entries.filter((x) => x.kind === 'sent' && counts(x))) {
    const g = groups.get(e.other) || { name: e.other, n: 0, total: 0 };
    g.n += 1; g.total += e.amount; groups.set(e.other, g);
  }
  const rows = [...groups.values()].sort((a, b) => b.total - a.total);
  $('empty').hidden = rows.length > 0;
  $('list').replaceChildren(...rows.map((g) => {
    const li = document.createElement('li');
    li.append(Object.assign(document.createElement('span'), { textContent: g.name }),
      Object.assign(document.createElement('span'), { textContent: `${kwacha(g.total)} · ${g.n} ${g.n === 1 ? 'payment' : 'payments'}` }));
    return li;
  }));
}

document.querySelectorAll('#filters button').forEach((b) => {
  b.onclick = () => {
    filter = b.dataset.filter;
    document.querySelectorAll('#filters button').forEach((x) => x.classList.toggle('on', x === b));
    renderActivity();
  };
});

function receiptText(e) {
  const lines = [
    `Offline Pay receipt (demo)`, `${e.kind === 'sent' ? 'Paid to' : 'Received from'}: ${e.other}`,
    `Amount: ${kwacha(e.amount)}`, `Date: ${when(e.time)}`, `Status: ${STATUS[e.status]}`,
  ];
  if (e.note) lines.push(`Items: ${e.note}`);
  lines.push(`Reference: ${e.hash.slice(0, 12)}`);
  return lines.join('\n');
}

function openReceipt(e) {
  $('receipt-amount').textContent = `${e.kind === 'sent' ? '-' : '+'}${kwacha(e.amount)}`;
  const rows = [[e.kind === 'sent' ? 'Paid to' : 'Received from', e.other], ['Date', when(e.time)],
    ['Status', e.error ? `${STATUS[e.status]}: ${e.error}` : STATUS[e.status]]];
  if (e.note) rows.push(['Items', e.note]);
  rows.push(['Reference', e.hash.slice(0, 12)]);
  $('receipt-rows').replaceChildren(...rows.flatMap(([k, v]) => [
    Object.assign(document.createElement('dt'), { textContent: k }), Object.assign(document.createElement('dd'), { textContent: v })]));
  $('receipt-share').onclick = guard(async () => {
    const text = receiptText(e);
    if (navigator.share) { try { await navigator.share({ text }); } catch {} return; }
    await navigator.clipboard.writeText(text);
    toast('Receipt copied');
  });
  $('receipt').showModal();
}
$('receipt-close').onclick = () => $('receipt').close();

// ---- Shop: products, basket, today's sales. Owners and helpers (till) share this screen.
const place = () => session.shop || session.till || null;
const soldOut = (p) => !p.available || (p.stock !== null && p.stock <= 0);

function renderShop() {
  const shop = place();
  const owner = !!session.shop;
  $('shop-setup').hidden = !!shop;
  $('shop').hidden = !shop;
  $('request-form').hidden = !!session.till;
  if (!shop) return;
  $('shop-name').textContent = `${shop.icon || '🏪'} ${shop.area ? `${shop.name} · ${shop.area}` : shop.name}`;
  $('shop-edit').hidden = !owner;
  $('owner-tools').hidden = !owner;
  $('till-note').hidden = owner;
  $('till-note').textContent = `You are working the till at ${shop.name}. Payments go to the shop.`;
  $('open-toggle').textContent = shop.isOpen ? '● Open' : '○ Closed';
  const dayStart = new Date().setHours(0, 0, 0, 0) / 1000;
  const today = entries.filter((e) => e.kind === 'received' && counts(e) && (e.time ?? Infinity) >= dayStart);
  // Helpers see a sale count only, never the shop's takings.
  $('today').textContent = owner
    ? `Today: ${today.length} ${today.length === 1 ? 'sale' : 'sales'} · ${kwacha(today.reduce((n, e) => n + e.amount, 0))}`
    : `This phone today: ${today.length} ${today.length === 1 ? 'sale' : 'sales'}`;
  for (const id of Object.keys(basket)) if (!shop.products.some((p) => String(p.id) === id && !soldOut(p))) delete basket[id];
  $('products').replaceChildren(...shop.products.map((p) => {
    const li = document.createElement('li');
    const out = soldOut(p);
    const qty = basket[p.id] || 0;
    li.classList.toggle('picked', qty > 0);
    const label = document.createElement('span');
    label.append(`${p.icon || '🛍️'} ${p.name}`, Object.assign(document.createElement('small'), {
      textContent: kwacha(p.price) + (out ? ' · sold out' : p.stock !== null ? ` · ${p.stock} left` : ''),
    }));
    const step = document.createElement('span');
    step.className = 'stepper';
    const mk = (text, delta, aria) => Object.assign(document.createElement('button'), {
      type: 'button', textContent: text, ariaLabel: `${aria} ${p.name}`, disabled: out,
      onclick: () => { basket[p.id] = Math.max(0, qty + delta); renderShop(); },
    });
    step.append(mk('−', -1, 'Remove'), Object.assign(document.createElement('b'), { textContent: qty }), mk('+', 1, 'Add'));
    li.append(label, step);
    return li;
  }));
  const { total } = basketSummary();
  $('charge').textContent = total ? `Charge ${kwacha(total)}` : 'Pick items to charge';
  $('charge').disabled = !total;
  $('basket-clear').hidden = !total;
}

function basketSummary() {
  const items = (place()?.products || []).filter((p) => basket[p.id] > 0);
  return {
    total: items.reduce((n, p) => n + p.price * basket[p.id], 0),
    note: items.map((p) => `${basket[p.id]} × ${p.name}`).join(', '),
    items: items.map((p) => ({ id: p.id, qty: basket[p.id] })),
  };
}
$('basket-clear').onclick = () => { basket = {}; renderShop(); };

// A request code. For an order, the reference is "o<order id>" so settling completes that order.
function startRequest(amount, note = '', requestId = randomId(6), extra = {}) {
  if (!(amount > 0)) throw new Error('Enter an amount');
  myRequest = {
    merchantId: place()?.ownerId ?? session.user.id, name: place()?.name || session.user.name,
    amount, requestId, note, ...extra,
  };
  $('waiting').hidden = false;
  showCode(`Customer scans this to pay ${kwacha(amount)}`, makeRequest(myRequest));
}
$('charge').onclick = guard(() => { const { total, note, items } = basketSummary(); startRequest(total, note, randomId(6), { items }); });

$('open-toggle').onclick = guard(async () => {
  await saveSession(await api('shop/open', { open: !session.shop.isOpen }));
  toast(session.shop.isOpen ? 'Shop is open' : 'Shop is closed. Customers cannot order ahead.');
});

// Shop editor needs a connection (products are saved on the server so every device sees them).
function openShopEditor() {
  if (!navigator.onLine) return toast('Connect to the internet to edit your shop');
  const shop = session.shop;
  $('shop-form').name.value = shop?.name || '';
  $('shop-form').area.value = shop?.area || '';
  $('shop-form').tagline.value = shop?.tagline || '';
  $('shop-form').category.value = shop?.category || '';
  $('shop-form').icon.value = shop?.icon || '';
  renderProductEditor();
  $('shop-dialog').showModal();
}
function renderProductEditor() {
  const shop = session.shop;
  $('product-editor').hidden = !shop;
  $('staff-editor').hidden = !shop;
  const edit = (p, patch) => guard(async () => {
    await saveSession(await api('product/update', { id: p.id, available: p.available, stock: p.stock, ...patch }));
    renderProductEditor();
  });
  $('product-list').replaceChildren(...(shop?.products || []).map((p) => {
    const li = document.createElement('li');
    li.className = 'editor-row';
    const stock = Object.assign(document.createElement('input'), {
      type: 'number', min: 0, max: 9999, step: 1, inputMode: 'numeric', placeholder: 'Count', value: p.stock ?? '',
      ariaLabel: `Stock of ${p.name}, empty for no count`,
    });
    stock.onchange = () => edit(p, { stock: stock.value === '' ? null : Math.max(0, Math.floor(Number(stock.value))) })();
    const btn = (text, onclick, cls = 'mini') => Object.assign(document.createElement('button'), { type: 'button', className: cls, textContent: text, onclick, ariaLabel: `${text} ${p.name}` });
    const name = document.createElement('span');
    name.append(`${p.icon || '🛍️'} ${p.name} · ${kwacha(p.price)}`, Object.assign(document.createElement('small'), { textContent: soldOut(p) ? 'Sold out' : p.stock !== null ? `${p.stock} in stock` : 'In stock, no count' }));
    const actions = document.createElement('span');
    actions.className = 'actions';
    actions.append(stock, btn(p.available ? 'Sold out' : 'Back in', edit(p, { available: !p.available })),
      btn('Remove', guard(async () => { await saveSession(await api('product/delete', { id: p.id })); renderProductEditor(); })));
    li.append(name, actions);
    return li;
  }));
  $('staff-list').replaceChildren(...(shop?.staff || []).map((m) => {
    const li = document.createElement('li');
    li.append(Object.assign(document.createElement('span'), { textContent: `${m.name} · ${m.phone}` }),
      Object.assign(document.createElement('button'), {
        type: 'button', className: 'mini', textContent: 'Remove', ariaLabel: `Remove helper ${m.name}`,
        onclick: guard(async () => { await saveSession(await api('staff/remove', { userId: m.id })); renderProductEditor(); }),
      }));
    return li;
  }));
}
$('staff-form').onsubmit = guard(async (event) => {
  const f = event.target;
  await saveSession(await api('staff/add', { phone: f.phone.value }));
  f.reset();
  renderProductEditor();
  toast('Helper added. Their Sell tab now shows your till.');
});
$('shop-open-setup').onclick = openShopEditor;
$('shop-edit').onclick = openShopEditor;
$('shop-close').onclick = () => $('shop-dialog').close();
$('shop-form').onsubmit = guard(async (event) => {
  const f = event.target;
  await saveSession(await api('shop', { name: f.name.value, area: f.area.value, tagline: f.tagline.value, category: f.category.value, icon: f.icon.value }));
  renderProductEditor();
  toast('Shop saved');
});
$('product-form').onsubmit = guard(async (event) => {
  const f = event.target;
  await saveSession(await api('product', { name: f.name.value, price: toNgwee(f.price.value), icon: f.icon.value }));
  f.reset();
  renderProductEditor();
});

// Pickers for the shop's look and for product icons.
const fillSelect = (select, values, blank) => {
  select.replaceChildren(...[blank, ...values].filter(Boolean).map((v) => Object.assign(document.createElement('option'), { value: v === blank ? '' : v, textContent: v })));
};
fillSelect($('shop-form').category, CATEGORIES, 'Choose…');
fillSelect($('shop-form').icon, SHOP_ICONS, '🏪');
fillSelect($('product-form').icon, PRODUCT_ICONS, '🛍️');

// ---- Me: limits and admin link
function renderMe() {
  const { limits, isAdmin } = session;
  if (!limits) return;     // saved by an older version; the next sync fills it in
  $('admin-link').hidden = !isAdmin;
  const form = $('limits-form');
  if (document.activeElement?.form !== form) {
    form.wallet.value = limits.walletLimit / 100;
    form.pay.value = limits.payLimit / 100;
  }
  $('limits-hint').textContent = `Highest allowed: ${kwacha(limits.maxWallet)} offline, ${kwacha(limits.maxPay)} per payment.`;
}
$('limits-form').onsubmit = guard(async (event) => {
  const f = event.target;
  await saveSession(await api('settings', { walletLimit: toNgwee(f.wallet.value), payLimit: toNgwee(f.pay.value) }));
  toast('Limits saved');
});

// Tell the server which products a settled counter sale contained (drops stock, feeds the end-of-day report).
async function sendSales() {
  for (const sale of (await store.get(key('sales'))) || []) {
    try {
      await api('sale/items', sale);
    } catch (e) {
      if (e.offline || e.status === 409 || e.status === 401 || e.status >= 500) continue;   // not settled yet: try again later
    }
    await locked(async () => {
      const list = (await store.get(key('sales'))) || [];
      await store.set(key('sales'), list.filter((x) => x.hash !== sale.hash));
    });
  }
}

// Upload accepted payments (as merchant) and my own signed payments (as payer).
async function sync() {
  if (!session || syncing) return;
  syncing = true;
  try {
    for (const name of ['inbox', 'outbox']) {
      for (const item of (await store.get(key(name))) || []) {
        if (item.error) continue;
        try {
          const result = await api('settle', { payment: item.text });
          if (result.status === 'rejected') toast(`Payment of ${kwacha(item.amount)} was rejected`);
          await locked(async () => {
            const list = (await store.get(key(name))) || [];
            await store.set(key(name), list.filter((p) => p.hash !== item.hash));
          });
        } catch (e) {
          if (e.offline || e.status === 401 || e.status >= 500) return;
          await locked(async () => {
            const list = (await store.get(key(name))) || [];
            await store.set(key(name), list.map((p) => (p.hash === item.hash ? { ...p, error: e.message } : p)));
          });
        }
      }
    }
    await sendSales();
    await refresh();
    await market.refresh();
  } finally {
    syncing = false;
  }
}

function showCode(title, text) {
  const qr = window.qrcode(0, 'L');
  qr.addData(text);
  qr.make();
  const size = qr.getModuleCount();
  const scale = 6;
  const canvas = $('code-canvas');
  canvas.width = canvas.height = (size + 8) * scale;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) if (qr.isDark(r, c)) ctx.fillRect((c + 4) * scale, (r + 4) * scale, scale, scale);
  }
  $('code-title').textContent = title;
  $('code-text').value = text;
  $('code').showModal();
}

async function scan(onText) {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
  } catch {
    return toast('Camera not available. Paste the code instead.');
  }
  const video = $('video');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let done = false;
  const stop = () => { done = true; stream.getTracks().forEach((t) => t.stop()); $('scanner').close(); };
  $('scan-cancel').onclick = stop;
  $('scanner').oncancel = stop;
  video.srcObject = stream;
  $('scanner').showModal();
  await video.play();
  (function frame() {
    if (done) return;
    if (video.videoWidth) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      ctx.drawImage(video, 0, 0);
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const found = window.jsQR(image.data, image.width, image.height);
      if (found?.data) { stop(); return void onText(found.data); }
    }
    requestAnimationFrame(frame);
  })();
}

// Show a message instead of failing silently.
function guard(fn) {
  return async (value) => {
    value?.preventDefault?.();
    try { await fn(value); } catch (e) { toast(e.message); }
  };
}

// A device that has never had an account opens on "Create an account".
function setMode(create) {
  registering = create;
  $('name-row').hidden = !create;
  $('auth-title').textContent = create ? 'Create an account' : 'Log in';
  $('auth-switch').textContent = create ? 'I already have an account' : 'Create an account';
}
try { setMode(!localStorage.getItem('hadAccount')); } catch { setMode(true); }
$('auth-switch').onclick = () => setMode(!registering);

$('auth-form').onsubmit = guard(async (event) => {
  const form = event.target;
  const body = Object.fromEntries(new FormData(form));
  await saveSession(await api(registering ? 'register' : 'login', body));
  try { localStorage.setItem('hadAccount', '1'); } catch {}
  form.reset();
  await sync();
});

document.querySelector('nav').onclick = (event) => {
  const tab = event.target.closest('[data-tab]')?.dataset.tab;
  if (!tab) return;
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  document.querySelectorAll('[data-panel]').forEach((p) => (p.hidden = p.dataset.panel !== tab));
  if (tab === 'shops') market.refresh();
};

$('load-form').onsubmit = guard(async (event) => {
  const form = event.target;
  const device = await newDeviceKey();
  const data = await api('allowance', { amount: toNgwee(form.amount.value), deviceKey: device.publicKey });
  const parsed = readCert(JSON.parse(new TextDecoder().decode(unb64u(data.cert.split('.')[0]))));
  await locked(async () => {
    const old = await store.get(key('wallet'));
    await store.set(key('wallet'), {
      token: data.cert, cert: parsed, privateKey: device.privateKey, seq: 0, spent: 0, last: old?.last,
    });
  });
  form.reset();
  await saveSession(data);
  toast('Offline wallet loaded. You can now pay without a connection.');
});

function useRequest(text) {
  pendingRequest = readRequest(text);
  const order = market.orderFor(pendingRequest.requestId);
  $('confirm-text').textContent = `Pay ${kwacha(pendingRequest.amount)} to ${pendingRequest.name}${order ? ` for order #${order.id}` : ''}?`;
  $('confirm').hidden = false;
}
$('scan-request').onclick = () => scan(guard(useRequest));
$('use-request').onclick = guard(() => { useRequest($('request-text').value); $('request-text').value = ''; });

$('confirm-pay').onclick = guard(async () => {
  const request = pendingRequest;
  if (!request) return;
  pendingRequest = null;
  $('confirm').hidden = true;
  const text = await locked(async () => {
    const wallet = await store.get(key('wallet'));
    if (!wallet || wallet.cert.expires <= seconds()) throw new Error('Load your offline wallet first');
    if (request.merchantId === session.user.id) throw new Error('You cannot pay yourself');
    if (request.amount > wallet.cert.perPayment) throw new Error(`Most per payment is ${kwacha(wallet.cert.perPayment)}`);
    if (request.amount > wallet.cert.limit - wallet.spent) throw new Error('Not enough left in your offline wallet');
    const voucher = {
      certId: wallet.cert.certId, seq: wallet.seq + 1, merchantId: request.merchantId,
      amount: request.amount, requestId: request.requestId, time: seconds(),
    };
    const payment = await makePayment(wallet.privateKey, wallet.token, voucher);
    const checked = await verifyPayment(payment, await importPublicJwk(session.serverKey));
    // Save the spend before showing the code.
    await store.set(key('wallet'), { ...wallet, seq: voucher.seq, spent: wallet.spent + voucher.amount, last: payment });
    const outbox = (await store.get(key('outbox'))) || [];
    await store.set(key('outbox'), [...outbox, { hash: checked.hash, text: payment, amount: voucher.amount, to: request.name, time: voucher.time }]);
    return payment;
  });
  await render();
  if (market.orderFor(request.requestId)?.demo) {
    toast('Paid. The order shows as collected once it syncs.');
    if (navigator.onLine) sync();
    return;
  }
  showCode(`Show this to ${request.name}`, text);
  if (navigator.onLine) sync();
});

$('show-last').onclick = guard(async () => showCode('Your last payment', (await store.get(key('wallet'))).last));

$('request-form').onsubmit = guard((event) => startRequest(toNgwee(event.target.amount.value)));

// Merchant check. Needs no network.
const acceptPayment = guard(async (text) => {
  const p = await verifyPayment(text, await importPublicJwk(session.serverKey));
  if (!myRequest || p.voucher.requestId !== myRequest.requestId || p.voucher.merchantId !== myRequest.merchantId) {
    throw new Error('This payment is not for the code you are showing');
  }
  if (p.voucher.amount !== myRequest.amount) throw new Error('Wrong amount');
  if (p.cert.expires < seconds()) throw new Error('Customer’s offline wallet has expired');
  await locked(async () => {
    const seen = (await store.get(key('seen'))) || [];
    const id = `${p.voucher.certId}:${p.voucher.seq}`;
    if (seen.includes(id)) throw new Error('This money was already used here. Do not accept it.');
    const inbox = (await store.get(key('inbox'))) || [];
    await store.set(key('inbox'), [...inbox, { hash: p.hash, text: text.trim(), amount: p.voucher.amount, from: p.cert.name, time: p.voucher.time }]);
    await store.set(key('seen'), [...seen, id]);
    if (myRequest.items?.length) await store.set(key('sales'), [...((await store.get(key('sales'))) || []), { hash: p.hash, items: myRequest.items }]);
    if (myRequest.note) await store.set(key('notes'), { ...((await store.get(key('notes'))) || {}), [p.hash]: myRequest.note });
  });
  if (myRequest.orderId) await market.markCollected(myRequest.orderId);
  myRequest = null;
  basket = {};
  $('waiting').hidden = true;
  $('payment-text').value = '';
  await render();
  toast(`Accepted ${kwacha(p.voucher.amount)} from ${p.cert.name}. It settles when you are online.`);
  sync();
});
$('scan-payment').onclick = () => scan(acceptPayment);
$('use-payment').onclick = () => acceptPayment($('payment-text').value);

$('code-close').onclick = () => $('code').close();
$('code-copy').onclick = guard(async () => {
  await navigator.clipboard.writeText($('code-text').value);
  toast('Code copied');
});
$('sync').onclick = guard(async () => { await sync(); if ($('net').textContent === 'offline') toast('Still offline'); });
$('logout').onclick = guard(async () => {
  await sync();
  await api('logout', {});
  await store.del('session');
  session = null;
  await render();
});

// A demo shop has nobody to show a code, so the customer pays the order from their own phone.
function payNow(order) {
  document.querySelector('nav [data-tab=pay]').click();
  useRequest(makeRequest({ merchantId: order.shopId, name: order.shop, amount: order.total, requestId: `o${order.id}` }));
}

const market = initMarket({
  $, api, toast, kwacha, guard, store, key, session: () => session, startRequest, payNow,
});

window.addEventListener('online', sync);
window.addEventListener('offline', () => setNet(false));
setInterval(sync, 15000);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
session = (await store.get('session')) || null;
if (session) await market.loadCached();
setNet(navigator.onLine);
await render();
await (session ? sync() : refresh());
