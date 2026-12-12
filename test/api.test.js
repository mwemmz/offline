// Run "npm run setup:local" and "npm run dev" first, then "npm test".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newDeviceKey, readCert, unb64u, makePayment, randomId } from '../public/protocol.js';

const BASE = process.env.BASE || 'http://localhost:8787';
const phone = () => `09${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`;

async function call(path, body, cookie, expected) {
  const res = await fetch(`${BASE}/api/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body && { 'content-type': 'application/json' }), ...(cookie && { cookie }) },
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (expected) assert.equal(res.status, expected, JSON.stringify(data));
  return { ...data, status_code: res.status, setCookie: res.headers.get('set-cookie')?.split(';')[0] };
}

async function account(name) {
  const r = await call('register', { name, phone: phone(), pin: '123456' }, null, 201);
  return { id: r.user.id, phone: r.user.phone, cookie: r.setCookie };
}

async function wallet(user, amount) {
  const device = await newDeviceKey();
  const r = await call('allowance', { amount, deviceKey: device.publicKey }, user.cookie, 201);
  const cert = readCert(JSON.parse(Buffer.from(unb64u(r.cert.split('.')[0]))));
  return (merchant, value, seq) => makePayment(device.privateKey, r.cert, {
    certId: cert.certId, seq, merchantId: merchant.id, amount: value,
    requestId: randomId(), time: Math.floor(Date.now() / 1000),
  });
}

const balance = async (u) => (await call('me', null, u.cookie, 200)).user.balance;

test('settles once, even when both sides upload it', async () => {
  const [a, b] = [await account('Payer'), await account('Shop')];
  const pay = await wallet(a, 20000);
  assert.equal(await balance(a), 80000);
  const payment = await pay(b, 5000, 1);
  const results = await Promise.all([
    call('settle', { payment }, b.cookie, 200), call('settle', { payment }, a.cookie, 200),
    call('settle', { payment }, b.cookie, 200),
  ]);
  assert.deepEqual(results.map((r) => r.status), ['paid', 'paid', 'paid']);
  assert.equal(await balance(b), 105000);
  assert.equal(await balance(a), 80000);
});

test('spending the same money twice is caught and the payer is blocked', async () => {
  const [a, b, c] = [await account('Cheat'), await account('Shop1'), await account('Shop2')];
  const pay = await wallet(a, 20000);
  assert.equal((await call('settle', { payment: await pay(b, 20000, 1) }, b.cookie, 200)).status, 'paid');
  assert.equal((await call('settle', { payment: await pay(c, 20000, 1) }, c.cookie, 200)).status, 'recovered');
  assert.equal(await balance(c), 120000);
  assert.equal(await balance(a), 60000);
  const device = await newDeviceKey();
  await call('allowance', { amount: 100, deviceKey: device.publicKey }, a.cookie, 403);
});

test('rejects tampering, strangers, over-limit loads and bad logins', async () => {
  const [a, b, c] = [await account('A'), await account('B'), await account('C')];
  const pay = await wallet(a, 10000);
  const payment = await pay(b, 1000, 1);
  await call('settle', { payment: `${payment.slice(0, -3)}AAA` }, b.cookie, 400);
  await call('settle', { payment }, c.cookie, 403);
  await call('settle', { payment: await pay(b, 10001, 2) }, b.cookie, 400);
  const device = await newDeviceKey();
  await call('allowance', { amount: 45000, deviceKey: device.publicKey }, a.cookie, 400);
  await call('me', null, null, 401);
  for (let i = 0; i < 5; i++) await call('login', { phone: a.phone, pin: '000000' }, null, 401);
  await call('login', { phone: a.phone, pin: '123456' }, null, 429);
});

test('personal limits lower the wallet size and per-payment cap, never raise them', async () => {
  const a = await account('Careful');
  await call('settings', { payLimit: 5000, walletLimit: 30000 }, a.cookie, 200);
  await call('settings', { payLimit: 30000, walletLimit: 30000 }, a.cookie, 400);   // over the server maximum
  await call('settings', { payLimit: 5000, walletLimit: 60000 }, a.cookie, 400);
  const device = await newDeviceKey();
  await call('allowance', { amount: 35000, deviceKey: device.publicKey }, a.cookie, 400);
  const r = await call('allowance', { amount: 30000, deviceKey: device.publicKey }, a.cookie, 201);
  assert.equal(readCert(JSON.parse(Buffer.from(unb64u(r.cert.split('.')[0])))).perPayment, 5000);
  assert.equal(r.limits.payLimit, 5000);
});

test('a shop has products, and only its owner can change them', async () => {
  const [a, b] = [await account('Mama Bwalya'), await account('Other')];
  await call('product', { name: 'Bread', price: 1500 }, a.cookie, 400);              // no shop yet
  const shop = await call('shop', { name: ' Mama   Bwalya Groceries ', area: 'Chelston' }, a.cookie, 200);
  assert.equal(shop.shop.name, 'Mama Bwalya Groceries');
  await call('product', { name: 'Bread', price: 1500 }, a.cookie, 201);
  const list = await call('product', { name: 'Airtime K5', price: 500 }, a.cookie, 201);
  assert.deepEqual(list.shop.products.map((p) => p.name), ['Bread', 'Airtime K5']);
  await call('product', { name: 'Free', price: 0 }, a.cookie, 400);
  await call('product/delete', { id: list.shop.products[0].id }, b.cookie, 200);       // someone else's: no effect
  assert.equal((await call('me', null, a.cookie, 200)).shop.products.length, 2);
  const after = await call('product/delete', { id: list.shop.products[0].id }, a.cookie, 200);
  assert.deepEqual(after.shop.products.map((p) => p.name), ['Airtime K5']);
  assert.equal((await call('me', null, b.cookie, 200)).shop, null);
});

test('admin pages are for listed phones only, and money changes are audited', async () => {
  const user = await account('Plain');
  for (const p of ['summary', 'users', 'payments', 'audit']) await call(`admin/${p}`, null, user.cookie, 403);
  await call('admin/credit', { userId: user.id, amount: 1000 }, user.cookie, 403);
  assert.equal((await call('me', null, user.cookie, 200)).isAdmin, false);

  const reg = await call('register', { name: 'Boss', phone: '0970000001', pin: '123456' });
  const admin = reg.status_code === 201 ? reg.setCookie : (await call('login', { phone: '0970000001', pin: '123456' }, null, 200)).setCookie;
  assert.equal((await call('me', null, admin, 200)).isAdmin, true);
  await call('admin/credit', { userId: user.id, amount: 25000, note: 'pilot top-up' }, admin, 200);
  assert.equal(await balance(user), 125000);
  await call('admin/credit', { userId: user.id, amount: 9999999 }, admin, 400);
  await call('admin/flag', { userId: user.id, flagged: true }, admin, 200);
  const device = await newDeviceKey();
  await call('allowance', { amount: 100, deviceKey: device.publicKey }, user.cookie, 403);
  await call('admin/flag', { userId: user.id, flagged: false }, admin, 200);
  await call('allowance', { amount: 100, deviceKey: device.publicKey }, user.cookie, 201);

  const summary = await call('admin/summary', null, admin, 200);
  assert.ok(summary.users.count >= 2 && summary.heldNow >= 100);
  assert.ok((await call('admin/users', null, admin, 200)).users.some((u) => u.id === user.id));
  const log = (await call('admin/audit', null, admin, 200)).audit.map((a) => a.action);
  assert.deepEqual(log.slice(0, 3), ['unblock', 'block', 'credit']);
});

// ---- Store workflow -------------------------------------------------------
async function shopWith(name, products) {
  const owner = await account(name);
  await call('shop', { name, area: 'Chelston' }, owner.cookie, 200);
  let last;
  for (const [n, price] of products) last = await call('product', { name: n, price }, owner.cookie, 201);
  return { owner, products: last.shop.products };
}

test('customers browse shops, favourite one, and see sold-out items', async () => {
  const { owner, products } = await shopWith('Browse Shop', [['Bread', 1500], ['Eggs', 5500]]);
  const customer = await account('Browser');
  const list = await call('shops', null, customer.cookie, 200);
  const found = list.shops.find((s) => s.id === owner.id);
  assert.equal(found.name, 'Browse Shop');
  assert.equal(found.items, 2);
  assert.equal(found.fav, false);
  await call('favorite', { shopId: owner.id, on: true }, customer.cookie, 200);
  assert.equal((await call('shops', null, customer.cookie, 200)).shops[0].id, owner.id);   // favourites first

  await call('product/update', { id: products[1].id, available: false, stock: null }, owner.cookie, 200);
  const view = await call(`shop/view?id=${owner.id}`, null, customer.cookie, 200);
  assert.deepEqual(view.products.map((p) => [p.name, p.soldOut]), [['Bread', false], ['Eggs', true]]);
  await call('shop/open', { open: false }, owner.cookie, 200);
  await call('order', { shopId: owner.id, items: [{ id: products[0].id, qty: 1 }] }, customer.cookie, 400);   // closed
});

test('an order reserves stock, moves through the queue, and is completed by the counter payment', async () => {
  const { owner, products } = await shopWith('Order Shop', [['Bread', 1500], ['Airtime', 500]]);
  const [bread] = products;
  await call('product/update', { id: bread.id, available: true, stock: 3 }, owner.cookie, 200);
  const customer = await account('Orderer');

  await call('order', { shopId: owner.id, items: [{ id: bread.id, qty: 4 }] }, customer.cookie, 400);          // only 3 left
  const placed = await call('order', { shopId: owner.id, items: [{ id: bread.id, qty: 2 }], note: 'no bag' }, customer.cookie, 201);
  assert.equal(placed.total, 3000);
  assert.equal((await call('me', null, owner.cookie, 200)).shop.products[0].stock, 1);

  const queue = await call('orders', null, owner.cookie, 200);
  assert.equal(queue.incoming[0].customer, 'Orderer');
  assert.equal(queue.incoming[0].items[0].qty, 2);
  assert.equal((await call('orders', null, customer.cookie, 200)).mine[0].shop, 'Order Shop');

  await call('order/status', { id: placed.id, status: 'ready' }, customer.cookie, 400);                         // customers can only cancel
  await call('order/status', { id: placed.id, status: 'collected' }, owner.cookie, 400);                        // only a payment can
  await call('order/status', { id: placed.id, status: 'preparing' }, owner.cookie, 200);
  await call('order/status', { id: placed.id, status: 'ready' }, owner.cookie, 200);

  // The shop shows a code whose reference is the order number; the customer pays it.
  const device = await newDeviceKey();
  const loaded = await call('allowance', { amount: 5000, deviceKey: device.publicKey }, customer.cookie, 201);
  const cert = readCert(JSON.parse(Buffer.from(unb64u(loaded.cert.split('.')[0]))));
  const payment = await makePayment(device.privateKey, loaded.cert, {
    certId: cert.certId, seq: 1, merchantId: owner.id, amount: 3000, requestId: `o${placed.id}`, time: Math.floor(Date.now() / 1000),
  });
  await call('settle', { payment }, owner.cookie, 200);
  const after = await call('orders', null, customer.cookie, 200);
  assert.equal(after.mine[0].status, 'collected');
  const receipt = (await call('me', null, customer.cookie, 200)).activity[0];
  assert.equal(receipt.items, '2 × Bread');
  await call('order/status', { id: placed.id, status: 'cancelled' }, owner.cookie, 400);                        // already collected
});

test('cancelling an order puts stock back; a wrong amount does not complete an order', async () => {
  const { owner, products } = await shopWith('Cancel Shop', [['Eggs', 5500]]);
  await call('product/update', { id: products[0].id, available: true, stock: 5 }, owner.cookie, 200);
  const customer = await account('Canceller');
  const o = await call('order', { shopId: owner.id, items: [{ id: products[0].id, qty: 2 }] }, customer.cookie, 201);
  assert.equal((await call('me', null, owner.cookie, 200)).shop.products[0].stock, 3);
  await call('order/status', { id: o.id, status: 'cancelled' }, customer.cookie, 200);                        // customer may cancel a new order
  assert.equal((await call('me', null, owner.cookie, 200)).shop.products[0].stock, 5);

  const o2 = await call('order', { shopId: owner.id, items: [{ id: products[0].id, qty: 1 }] }, customer.cookie, 201);
  const pay = await wallet(customer, 20000);
  await call('settle', { payment: await pay(owner, 5000, 1) }, owner.cookie, 200);   // normal payment, no order reference
  assert.equal((await call('orders', null, customer.cookie, 200)).mine.find((x) => x.id === o2.id).status, 'placed');
});

test('a helper can run the till for a shop but never sees its money', async () => {
  const { owner } = await shopWith('Till Shop', [['Bread', 1500]]);
  const helper = await account('Helper');
  const customer = await account('Till Customer');
  await call('staff/add', { phone: '0000000000' }, owner.cookie, 404);
  const added = await call('staff/add', { phone: helper.phone }, owner.cookie, 201);
  assert.equal(added.shop.staff[0].name, 'Helper');

  const view = await call('me', null, helper.cookie, 200);
  assert.equal(view.till.name, 'Till Shop');
  assert.equal(view.till.products[0].name, 'Bread');
  assert.equal(view.shop, null);
  assert.deepEqual(Object.keys(view.till).sort(), ['area', 'category', 'icon', 'isOpen', 'name', 'ownerId', 'products', 'tagline']);        // no balance, no staff list
  assert.equal(view.user.name, 'Helper');                                                                      // they only see their own account

  const pay = await wallet(customer, 20000);
  const payment = await pay(owner, 1500, 1);
  await call('settle', { payment }, helper.cookie, 200);                                                       // helper uploads for the shop
  assert.equal(await balance(owner), 101500);
  await call('sale/items', { hash: 'nope', items: [] }, helper.cookie, 409);

  const stranger = await account('Stranger');
  await call('settle', { payment }, stranger.cookie, 403);
  await call('staff/remove', { userId: helper.id }, owner.cookie, 200);
  assert.equal((await call('me', null, helper.cookie, 200)).till, null);
  await call('close/today', null, helper.cookie, 400);
});

test('counter sale items drop stock once and feed the end-of-day close', async () => {
  const { owner, products } = await shopWith('Close Shop', [['Bread', 1500], ['Airtime', 500]]);
  await call('product/update', { id: products[0].id, available: true, stock: 10 }, owner.cookie, 200);
  const customer = await account('Closer');
  const pay = await wallet(customer, 20000);
  const payment = await pay(owner, 3500, 1);
  const { hash } = await call('settle', { payment }, owner.cookie, 200).then(async () => (await call('me', null, owner.cookie, 200)).activity[0]);
  const items = [{ id: products[0].id, qty: 2 }, { id: products[1].id, qty: 1 }];
  await call('sale/items', { hash, items }, owner.cookie, 200);
  await call('sale/items', { hash, items }, owner.cookie, 200);                                                // repeat is harmless
  assert.equal((await call('me', null, owner.cookie, 200)).shop.products[0].stock, 8);

  const report = await call('close/today', null, owner.cookie, 200);
  assert.equal(report.app.total, 3500);
  assert.deepEqual(report.byProduct.map((p) => [p.name, p.qty]), [['Bread', 2], ['Airtime', 1]]);
  assert.equal(report.closing, null);
  const closed = await call('close', { cash: 4000, note: 'quiet day' }, owner.cookie, 201);
  assert.equal(closed.closing.cash, 4000);
  assert.equal(closed.recent[0].app_total, 3500);
  await call('close', { cash: -5 }, owner.cookie, 400);
});

// ---- Demo shops ------------------------------------------------------------
test('demo shops fill the directory with distinct shops, icons and figures', async () => {
  const user = await account('Demo Visitor');
  const { shops } = await call('shops', null, user.cookie, 200);
  const demos = shops.filter((s) => s.demo);
  assert.ok(demos.length >= 10, `expected 10 demo shops, got ${demos.length}`);
  assert.equal(new Set(demos.map((s) => s.name)).size, demos.length);
  assert.equal(new Set(demos.map((s) => s.hue)).size, demos.length);          // each has its own colour
  for (const s of demos) {
    assert.ok(s.icon && s.tagline && s.category && s.hours && s.rating >= 4 && s.orders > 100, s.name);
  }
  assert.ok(demos.some((s) => !s.isOpen));                                    // at least one is closed, for variety
  const bakery = demos.find((s) => s.name === 'Lusaka Bakery & Coffee');
  const view = await call(`shop/view?id=${bakery.id}`, null, user.cookie, 200);
  assert.ok(view.products.length >= 7 && view.products.every((p) => p.icon));
  assert.ok(view.products.some((p) => p.tag === 'Popular'));
  const grocer = demos.find((s) => s.name === 'Mama Bwalya Groceries');
  const g = await call(`shop/view?id=${grocer.id}`, null, user.cookie, 200);
  assert.equal(g.products.find((p) => p.name === 'Rice 2kg').soldOut, true);  // sold-out state is shown
  assert.equal(g.products.find((p) => p.name === 'Mealie meal 10kg').left, null);   // plenty in stock: no "left" badge
  assert.equal(view.products.find((p) => p.name === 'Birthday cake').left, 2);        // nearly gone: shows "2 left"
  // Demo accounts cannot be logged into, and they stay out of the admin numbers.
  await call('login', { phone: 'DEMO-01', pin: '123456' }, null, 400);
});

test('an order at a demo shop moves along by itself and the customer can pay it alone', async () => {
  const user = await account('Solo Tester');
  const { shops } = await call('shops', null, user.cookie, 200);
  const shop = shops.find((s) => s.name === 'Kamwala Fresh Market');
  const view = await call(`shop/view?id=${shop.id}`, null, user.cookie, 200);
  const rape = view.products.find((p) => p.name === 'Rape bundle');
  const placed = await call('order', { shopId: shop.id, items: [{ id: rape.id, qty: 2 }] }, user.cookie, 201);
  assert.equal(placed.total, 1200);
  assert.equal((await call('orders', null, user.cookie, 200)).mine[0].status, 'placed');

  // Demo orders move on by themselves (the tests run with a 1 second step).
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal((await call('orders', null, user.cookie, 200)).mine[0].status, 'preparing');
  await new Promise((r) => setTimeout(r, 1200));
  const ready = (await call('orders', null, user.cookie, 200)).mine[0];
  assert.equal(ready.status, 'ready');
  assert.equal(ready.demo, true);
  assert.equal(ready.icon, '🥬');

  // Nobody runs the demo till, so the customer pays it themselves: their own payment settles the order.
  const device = await newDeviceKey();
  const loaded = await call('allowance', { amount: 5000, deviceKey: device.publicKey }, user.cookie, 201);
  const cert = readCert(JSON.parse(Buffer.from(unb64u(loaded.cert.split('.')[0]))));
  const payment = await makePayment(device.privateKey, loaded.cert, {
    certId: cert.certId, seq: 1, merchantId: shop.id, amount: 1200, requestId: `o${placed.id}`, time: Math.floor(Date.now() / 1000),
  });
  assert.equal((await call('settle', { payment }, user.cookie, 200)).status, 'paid');
  assert.equal((await call('orders', null, user.cookie, 200)).mine[0].status, 'collected');
});
