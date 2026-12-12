import * as store from './store.js';
import {
  newDeviceKey, randomId, readCert, unb64u, makeRequest, readRequest,
  makePayment, verifyPayment, importPublicJwk,
} from './protocol.js';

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
    rows.push({ hash: a.hash, kind: sent ? 'sent' : 'received', other: sent ? a.merchant : a.payer, amount: a.amount, time: a.created_at, status: a.status, note: notes[a.hash] });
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

// ---- Shop: products, basket, today's sales
function renderShop() {
  const shop = session.shop;
  $('shop-setup').hidden = !!shop;
  $('shop').hidden = !shop;
  if (!shop) return;
  $('shop-name').textContent = shop.area ? `${shop.name} · ${shop.area}` : shop.name;
  const dayStart = new Date().setHours(0, 0, 0, 0) / 1000;
  const today = entries.filter((e) => e.kind === 'received' && counts(e) && (e.time ?? Infinity) >= dayStart);
  $('today').textContent = `Today: ${today.length} ${today.length === 1 ? 'sale' : 'sales'} · ${kwacha(today.reduce((n, e) => n + e.amount, 0))}`;
  for (const id of Object.keys(basket)) if (!shop.products.some((p) => String(p.id) === id)) delete basket[id];
  $('products').replaceChildren(...shop.products.map((p) => {
    const li = document.createElement('li');
    const qty = basket[p.id] || 0;
    li.classList.toggle('picked', qty > 0);
    const label = document.createElement('span');
    label.append(p.name, Object.assign(document.createElement('small'), { textContent: kwacha(p.price) }));
    const step = document.createElement('span');
    step.className = 'stepper';
    const mk = (text, delta, aria) => Object.assign(document.createElement('button'), {
      type: 'button', textContent: text, ariaLabel: `${aria} ${p.name}`, onclick: () => { basket[p.id] = Math.max(0, qty + delta); renderShop(); },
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
  const items = (session.shop?.products || []).filter((p) => basket[p.id] > 0);
  return {
    total: items.reduce((n, p) => n + p.price * basket[p.id], 0),
    note: items.map((p) => `${basket[p.id]} × ${p.name}`).join(', '),
  };
}
$('basket-clear').onclick = () => { basket = {}; renderShop(); };

function startRequest(amount, note = '') {
  if (!(amount > 0)) throw new Error('Enter an amount');
  myRequest = { merchantId: session.user.id, name: session.shop?.name || session.user.name, amount, requestId: randomId(6), note };
  $('waiting').hidden = false;
  showCode(`Customer scans this to pay ${kwacha(amount)}`, makeRequest(myRequest));
}
$('charge').onclick = guard(() => { const { total, note } = basketSummary(); startRequest(total, note); });

// Shop editor needs a connection (products are saved on the server so every device sees them).
function openShopEditor() {
  if (!navigator.onLine) return toast('Connect to the internet to edit your shop');
  const shop = session.shop;
  $('shop-form').name.value = shop?.name || '';
  $('shop-form').area.value = shop?.area || '';
  renderProductEditor();
  $('shop-dialog').showModal();
}
function renderProductEditor() {
  const shop = session.shop;
  $('product-editor').hidden = !shop;
  $('product-list').replaceChildren(...(shop?.products || []).map((p) => {
    const li = document.createElement('li');
    li.append(Object.assign(document.createElement('span'), { textContent: `${p.name} · ${kwacha(p.price)}` }),
      Object.assign(document.createElement('button'), {
        type: 'button', className: 'mini', textContent: 'Remove', ariaLabel: `Remove ${p.name}`,
        onclick: guard(async () => { await saveSession(await api('product/delete', { id: p.id })); renderProductEditor(); }),
      }));
    return li;
  }));
}
$('shop-open-setup').onclick = openShopEditor;
$('shop-edit').onclick = openShopEditor;
$('shop-close').onclick = () => $('shop-dialog').close();
$('shop-form').onsubmit = guard(async (event) => {
  const f = event.target;
  await saveSession(await api('shop', { name: f.name.value, area: f.area.value }));
  renderProductEditor();
  toast('Shop saved');
});
$('product-form').onsubmit = guard(async (event) => {
  const f = event.target;
  await saveSession(await api('product', { name: f.name.value, price: toNgwee(f.price.value) }));
  f.reset();
  renderProductEditor();
});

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
    await refresh();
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
  $('confirm-text').textContent = `Pay ${kwacha(pendingRequest.amount)} to ${pendingRequest.name}?`;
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
  showCode(`Show this to ${request.name}`, text);
  if (navigator.onLine) sync();
});

$('show-last').onclick = guard(async () => showCode('Your last payment', (await store.get(key('wallet'))).last));

$('request-form').onsubmit = guard((event) => startRequest(toNgwee(event.target.amount.value)));

// Merchant check. Needs no network.
const acceptPayment = guard(async (text) => {
  const p = await verifyPayment(text, await importPublicJwk(session.serverKey));
  if (!myRequest || p.voucher.requestId !== myRequest.requestId || p.voucher.merchantId !== session.user.id) {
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
    if (myRequest.note) await store.set(key('notes'), { ...((await store.get(key('notes'))) || {}), [p.hash]: myRequest.note });
  });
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

window.addEventListener('online', sync);
window.addEventListener('offline', () => setNet(false));
setInterval(sync, 15000);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
session = (await store.get('session')) || null;
setNet(navigator.onLine);
await render();
await (session ? sync() : refresh());
